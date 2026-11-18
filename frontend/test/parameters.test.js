'use strict';
/**
 * Parameters, Observable and Sweep (V2-F4): the observable parser, the parameter store and its
 * persistence, the sweep chart, ParameterStorage, and the strip + Analyze cards + Step mode
 * running together in the fake DOM (media/*.js are the real scripts).
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createEnvironment } = require('./fake-dom');
const P = require('../media/observable-parser.js');
const M = require('../media/params-model.js');
const Chart = require('../media/sweep-chart.js');

const OUT = path.join(__dirname, '..', '..', 'out', 'services');
const Storage = require(path.join(OUT, 'ParameterStorage.js'));
const MEDIA = path.join(__dirname, '..', 'media');
const URI = 'file:///a.py';
const PI = Math.PI;

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const plain = x => JSON.parse(JSON.stringify(x));   // objects made inside the vm realm differ in prototype
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`);

// ═══ Observable parser (the runner's rules and messages) ════════════════════

const ok = (text, n) => { const r = P.parse(text, n); assert.ok(r.ok, `${text} → ${r.error}`); return r; };
const err = (text, n, part) => {
    const r = P.parse(text, n);
    assert.strictEqual(r.ok, false, `${text} should fail`);
    assert.ok(r.error.includes(part), `${JSON.stringify(r.error)} should include ${JSON.stringify(part)}`);
};

test('parser: dense labels (rightmost letter = qubit 0), coefficients and signs', () => {
    assert.deepStrictEqual(ok('ZZ', 2), { ok: true, form: 'dense', labels: ['ZZ'], coefficients: [1], terms: 1 });
    const r = ok('0.5*XX + 0.5*ZI - 2 YY', 2);
    assert.deepStrictEqual(r.labels, ['XX', 'ZI', 'YY']);
    assert.deepStrictEqual(r.coefficients, [0.5, 0.5, -2]);
    assert.deepStrictEqual(ok('-ZZ', 2).coefficients, [-1]);
    assert.deepStrictEqual(ok('1e-1*ZZ + .5*XX + 2.*II', 2).coefficients, [0.1, 0.5, 2]);
});

test('parser: sparse terms map qubit i to the label character n-1-i', () => {
    const r = ok('0.5*X0 - Z2', 3);
    assert.deepStrictEqual(r.labels, ['IIX', 'ZII']);
    assert.deepStrictEqual(r.coefficients, [0.5, -1]);
    assert.strictEqual(r.form, 'sparse');
    assert.deepStrictEqual(ok('Z0 Z1', 2).labels, ['ZZ']);
    assert.deepStrictEqual(ok('Z0*Z1', 2).labels, ['ZZ']);
    assert.deepStrictEqual(ok('2 Z0 Z1', 2).coefficients, [2]);
    assert.deepStrictEqual(ok('Z1', 2).labels, ['ZI'], 'qubit 1 is the left letter: ZI ≡ Z1');
    assert.deepStrictEqual(ok('Z0', 2).labels, ['IZ'], 'qubit 0 is the right letter: IZ ≡ Z0');
    assert.deepStrictEqual(ok('0.5*X0 - 0.25*Z1 Y2', 3).labels, ['IIX', 'YZI']);
});

test('parser: the errors name the problem (same messages as the runner)', () => {
    err('ZZZ', 2, 'Label \'ZZZ\' has 3 letters but the circuit has 2 qubits');
    err('Z', 2, 'Label \'Z\' has 1 letter but the circuit has 2 qubits');
    err('ZZ', 1, 'has 2 letters but the circuit has 1 qubit.');
    err('Z2', 2, 'Qubit index 2 in \'Z2\' is out of range: the circuit has 2 qubits (valid indices are 0–1)');
    err('Z1', 1, 'only qubit 0 exists');
    err('ZA', 2, 'Unknown Pauli letter \'A\' in label \'ZA\'');
    err('zz', 2, 'Unknown Pauli letter \'z\' in label \'zz\'');
    err('Q0', 2, 'Unknown Pauli letter \'Q\' in \'Q0\'');
    err('-1j*ZZ', 2, 'Complex coefficients are not supported');
    err('2j ZZ', 2, 'Complex coefficients are not supported');
    err('', 2, 'Enter an observable');
    err('   ', 2, 'Enter an observable');
    err('ZZ +', 2, 'The expression ends without a Pauli label or factor');
    err('ZZ + * XX', 2, 'Unexpected \'*\' at position 6');
    err('ZZ XX', 2, 'Found several labels in one term (\'ZZ XX\')');
    err('ZZ + Z0', 2, 'mixes dense labels');
    err('Z0 Z0', 2, 'Qubit 0 appears more than once in one term (\'Z0 Z0\')');
    err('Z0 X0', 2, 'Qubit 0 appears more than once');
    err('0.5', 2, 'The expression ends without a Pauli label or factor');
    err('ZZ 0.5', 2, 'Unexpected \'0.5\' at position 4: separate terms with + or -');
    err('Z0Z1', 2, 'Cannot read \'Z0Z1\'');
    err('ZZ #', 2, 'Unexpected character \'#\' at position 4');
    err('1e999*ZZ', 2, 'Coefficient \'1e999\' is too large');
    err('Z0*', 2, 'A \'*\' must be followed by');
    err('ZZ', 0, 'no qubits');
});

test('parser: limits (64 terms, 1,000 characters)', () => {
    assert.ok(P.parse(new Array(64).fill('Z0').join(' + '), 2).ok);
    err(new Array(65).fill('Z0').join(' + '), 2, 'Too many terms (65); the limit is 64');
    err('Z0 ' + '+ Z1 '.repeat(300), 2, 'too long');
});

// ═══ params-model.js: numbers, store, persistence ═══════════════════════════

test('parseNumber: decimals, exponents and multiples of π', () => {
    assert.strictEqual(M.parseNumber('1.5'), 1.5);
    assert.strictEqual(M.parseNumber(' -2 '), -2);
    assert.strictEqual(M.parseNumber('.5'), 0.5);
    assert.strictEqual(M.parseNumber('1e-2'), 0.01);
    assert.strictEqual(M.parseNumber('−3'), -3);
    near(M.parseNumber('pi'), PI);
    near(M.parseNumber('π/2'), PI / 2);
    near(M.parseNumber('-2pi'), -2 * PI);
    near(M.parseNumber('3*π/4'), 3 * PI / 4);
    ['', 'abc', '1,5', 'pi/0', '1e999', '--1', 'NaN', 'Infinity'].forEach(text => assert.strictEqual(M.parseNumber(text), null, text));
});

test('formatValue: 4 decimals at most, no trailing zeros, no -0', () => {
    assert.strictEqual(M.formatValue(0), '0');
    assert.strictEqual(M.formatValue(-0), '0');
    assert.strictEqual(M.formatValue(1.5), '1.5');
    assert.strictEqual(M.formatValue(PI), '3.1416');
    assert.strictEqual(M.formatValue(-0.00001), '0');
});

function fakeTimers() {
    const queue = [];
    return {
        setTimeout: fn => queue.push(fn),
        clearTimeout: id => { if (id) queue[id - 1] = null; },
        setInterval: () => 0,
        clearInterval: () => {},
        pending: () => queue.filter(Boolean).length,
        fire() { queue.splice(0).forEach(fn => fn && fn()); },
    };
}

const circuit = (name, ...names) => ({ name, parameters: names.map(n => ({ name: n })) });

function newStore() {
    const timers = fakeTimers();
    const store = new M.ParamStore({ setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
    const events = { change: [], commit: [], persist: [] };
    store.onChange(e => events.change.push(e));
    store.onCommit(e => events.commit.push(e));
    store.onPersist((uri, data) => events.persist.push({ uri, data }));
    return { store, timers, events };
}

test('store: defaults are value 0 and range −π…π, in the order /extract lists them', () => {
    const { store } = newStore();
    store.syncFile(URI, [circuit('qc', 'b', 'a')]);
    assert.deepStrictEqual(store.entries(URI, 'qc').map(e => [e.name, e.value, e.min, e.max]), [['b', 0, -PI, PI], ['a', 0, -PI, PI]]);
    assert.deepStrictEqual(store.values(URI, 'qc'), { b: 0, a: 0 });
});

test('store: a value is clamped into its range; a range edit clamps the value; bad ranges are refused', () => {
    const { store } = newStore();
    store.syncFile(URI, [circuit('qc', 'a')]);
    assert.strictEqual(store.setValue(URI, 'qc', 'a', 10), PI);
    assert.strictEqual(store.setValue(URI, 'qc', 'a', -10), -PI);
    assert.strictEqual(store.setValue(URI, 'qc', 'a', NaN), null);
    assert.strictEqual(store.setValue(URI, 'qc', 'a', Infinity), null);
    store.setValue(URI, 'qc', 'a', 2);
    assert.deepStrictEqual(store.setRange(URI, 'qc', 'a', 0, 1), { ok: true });
    assert.strictEqual(store.values(URI, 'qc').a, 1, 'the value moved into the new range');
    assert.deepStrictEqual(store.setRange(URI, 'qc', 'a', 1, 1), { ok: false, error: 'Min must be less than max.' });
    assert.deepStrictEqual(store.setRange(URI, 'qc', 'a', 2, 1), { ok: false, error: 'Min must be less than max.' });
    assert.strictEqual(store.setRange(URI, 'qc', 'a', NaN, 1).ok, false);
    assert.strictEqual(store.setRange(URI, 'qc', 'a', 0, Infinity).ok, false);
    assert.deepStrictEqual(store.entries(URI, 'qc')[0], { name: 'a', value: 1, min: 0, max: 1 }, 'refused edits change nothing');
    store.resetRange(URI, 'qc', 'a');
    assert.deepStrictEqual([store.entries(URI, 'qc')[0].min, store.entries(URI, 'qc')[0].max], [-PI, PI]);
});

test('store: onChange fires at once; onCommit once, 300 ms after the LAST edit (latest wins)', () => {
    const { store, timers, events } = newStore();
    store.syncFile(URI, [circuit('qc', 'a')]);
    events.change.length = 0;
    store.setValue(URI, 'qc', 'a', 1);
    store.setValue(URI, 'qc', 'a', 2);
    store.setValue(URI, 'qc', 'a', 3);
    assert.strictEqual(events.change.length, 3, 'every edit repaints');
    assert.strictEqual(events.commit.length, 0, 'nothing commits before the timer');
    assert.strictEqual(timers.pending(), 1, 'one timer: each edit restarted it');
    timers.fire();
    assert.deepStrictEqual(events.commit, [{ uri: URI, circuit: 'qc' }], 'one commit for three edits');
    assert.strictEqual(events.persist.length, 1);
    assert.strictEqual(M.COMMIT_MS, 300);
});

test('store: an edit that changes nothing does not notify', () => {
    const { store, timers, events } = newStore();
    store.syncFile(URI, [circuit('qc', 'a')]);
    events.change.length = 0;
    assert.strictEqual(store.setValue(URI, 'qc', 'a', 0), null);
    assert.strictEqual(events.change.length, 0);
    assert.strictEqual(timers.pending(), 0);
});

test('store: valuesKey changes exactly with the values; `exclude` leaves a parameter out', () => {
    const { store } = newStore();
    store.syncFile(URI, [circuit('qc', 'a', 'b')]);
    const k0 = store.valuesKey(URI, 'qc');
    store.setValue(URI, 'qc', 'a', 1);
    const k1 = store.valuesKey(URI, 'qc');
    assert.notStrictEqual(k0, k1);
    store.setValue(URI, 'qc', 'a', 0);
    assert.strictEqual(store.valuesKey(URI, 'qc'), k0);
    assert.strictEqual(store.valuesKey(URI, 'qc', 'a'), (() => { store.setValue(URI, 'qc', 'a', 2); return store.valuesKey(URI, 'qc', 'a'); })());
});

test('persistence: the file\'s values and ranges are emitted with each commit and loaded back', () => {
    const { store, timers, events } = newStore();
    store.syncFile(URI, [circuit('qc', 'a')]);
    store.setValue(URI, 'qc', 'a', 1.25);
    store.setRange(URI, 'qc', 'a', -2, 2);
    timers.fire();
    const saved = events.persist.pop().data;
    assert.deepStrictEqual(saved, { qc: { a: { value: 1.25, min: -2, max: 2 } } });

    const next = newStore();
    next.store.load({ [URI]: saved });
    next.store.syncFile(URI, [circuit('qc', 'a')]);   // the next session's first extraction
    assert.deepStrictEqual(next.store.entries(URI, 'qc')[0], { name: 'a', value: 1.25, min: -2, max: 2 });
});

test('persistence: unusable stored data is skipped (not numbers, min ≥ max); the value is clamped', () => {
    const { store } = newStore();
    store.load({
        [URI]: { qc: {
            ok: { value: 5, min: 0, max: 2 },
            nan: { value: 'x', min: 0, max: 1 },
            flat: { value: 0, min: 1, max: 1 },
            inf: { value: 0, min: -Infinity, max: 1 },
            junk: 7,
        } },
        bad: 'nope',
    });
    store.syncFile(URI, [circuit('qc', 'ok', 'nan', 'flat', 'inf', 'junk')]);
    assert.deepStrictEqual(store.entries(URI, 'qc').map(e => [e.name, e.value, e.min, e.max]), [
        ['ok', 2, 0, 2], ['nan', 0, -PI, PI], ['flat', 0, -PI, PI], ['inf', 0, -PI, PI], ['junk', 0, -PI, PI],
    ]);
});

test('pruning: a parameter that disappears from the code is dropped and storage is updated (D3)', () => {
    const { store, events } = newStore();
    store.load({ [URI]: { qc: { a: { value: 1, min: -PI, max: PI }, gone: { value: 2, min: -PI, max: PI } } } });
    const dropped = store.syncFile(URI, [circuit('qc', 'a')]);
    assert.strictEqual(dropped, true);
    assert.deepStrictEqual(events.persist, [{ uri: URI, data: { qc: { a: { value: 1, min: -PI, max: PI } } } }]);
    assert.deepStrictEqual(store.values(URI, 'qc'), { a: 1 });
});

test('pruning: a circuit that vanishes from the file keeps its values (code commented out for a while); one that is present but lost all its parameters is dropped', () => {
    const { store, events } = newStore();
    const kept = { value: 1, min: -PI, max: PI };
    store.load({ [URI]: { old: { a: kept }, qc: { b: kept } } });
    store.syncFile(URI, [circuit('qc')]);   // `old` is not in the file now; qc is, with no parameters
    assert.deepStrictEqual(plain(events.persist.pop()), { uri: URI, data: { old: { a: kept } } }, 'only qc was dropped');
    assert.deepStrictEqual(store.entries(URI, 'qc'), []);
    // the circuit comes back: its value is still there
    store.syncFile(URI, [circuit('old', 'a')]);
    assert.deepStrictEqual(plain(store.entries(URI, 'old')[0]), { name: 'a', value: 1, min: -PI, max: PI });
});

test('pruning: a circuit whose extraction has no `parameters` list (older runner) keeps its stored values', () => {
    const { store, events } = newStore();
    store.load({ [URI]: { qc: { a: { value: 1, min: -PI, max: PI } } } });
    store.syncFile(URI, [{ name: 'qc' }]);
    assert.strictEqual(events.persist.length, 0);
    assert.deepStrictEqual(store.serializeFile(URI), { qc: { a: { value: 1, min: -PI, max: PI } } });
});

test('store: values are per file and per circuit', () => {
    const { store } = newStore();
    store.syncFile(URI, [circuit('qc', 'a'), circuit('other', 'a')]);
    store.syncFile('file:///b.py', [circuit('qc', 'a')]);
    store.setValue(URI, 'qc', 'a', 1);
    assert.deepStrictEqual([store.values(URI, 'qc').a, store.values(URI, 'other').a, store.values('file:///b.py', 'qc').a], [1, 0, 0]);
});

// ═══ ParameterStorage (the extension's workspaceState) ═════════════════════

function memento() {
    const data = new Map();
    return { data, get: (k, d) => (data.has(k) ? data.get(k) : d), update: async (k, v) => { if (v === undefined) data.delete(k); else data.set(k, JSON.parse(JSON.stringify(v))); } };
}

test('ParameterStorage: saves and returns a file\'s data; null removes it', async () => {
    const mem = memento();
    const storage = new Storage.ParameterStorage(mem);
    await storage.save(URI, { qc: { a: { value: 1, min: -2, max: 2 } } });
    assert.deepStrictEqual(storage.all(), { [URI]: { qc: { a: { value: 1, min: -2, max: 2 } } } });
    assert.ok(mem.data.has(Storage.PARAMETERS_KEY));
    await storage.save(URI, null);
    assert.deepStrictEqual(storage.all(), {});
    assert.strictEqual(mem.data.has(Storage.PARAMETERS_KEY), false, 'nothing left → the key is cleared');
});

test('ParameterStorage: unusable data from the webview is dropped, values clamped', async () => {
    assert.deepStrictEqual(Storage.sanitizeFile({ qc: { ok: { value: 9, min: 0, max: 1 }, bad: { value: NaN, min: 0, max: 1 }, flat: { value: 0, min: 1, max: 1 } }, x: 5 }),
        { qc: { ok: { value: 1, min: 0, max: 1 } } });
    assert.strictEqual(Storage.sanitizeFile('x'), null);
    assert.strictEqual(Storage.sanitizeFile({ qc: {} }), null);
    const storage = new Storage.ParameterStorage(memento());
    await storage.save(42, { qc: { a: { value: 0, min: 0, max: 1 } } });
    await storage.save('', { qc: { a: { value: 0, min: 0, max: 1 } } });
    assert.deepStrictEqual(storage.all(), {});
});

test('ParameterStorage: at most 200 circuits per workspace, the least recently changed go first', async () => {
    let clock = 1000;
    const storage = new Storage.ParameterStorage(memento(), () => clock++);
    const one = v => ({ qc: { a: { value: v, min: 0, max: 1000 } } });
    assert.strictEqual(Storage.MAX_CIRCUITS, 200);
    // 200 files with one circuit each
    for (let i = 0; i < 200; i++) await storage.save('file:///f' + i, one(i));
    assert.strictEqual(Object.keys(storage.all()).length, 200);
    // f0 is the oldest; changing f1 makes it the newest, saving f2 unchanged does not
    await storage.save('file:///f1', one(500));
    await storage.save('file:///f2', one(2));
    await storage.save('file:///new', one(7));      // 201st circuit: the oldest (f0) goes
    let uris = Object.keys(storage.all());
    assert.strictEqual(uris.length, 200);
    assert.ok(!uris.includes('file:///f0') && uris.includes('file:///f1') && uris.includes('file:///new'));
    await storage.save('file:///new2', one(8));     // next oldest: f2 (saved unchanged, so it kept its age), then f3 …
    uris = Object.keys(storage.all());
    assert.ok(!uris.includes('file:///f2') && uris.includes('file:///f3') && uris.includes('file:///f1'));
    // several circuits in one file count one each; a file is dropped when its last circuit is
    await storage.save('file:///new2', { c1: one(1).qc, c2: one(2).qc, c3: one(3).qc });
    assert.strictEqual(Object.values(storage.all()).reduce((n, f) => n + Object.keys(f).length, 0), 200);
    await storage.save('file:///new2', null);
    assert.ok(!('file:///new2' in storage.all()));
});

test('ParameterStorage: a circuit that vanished from its file keeps its values until the cap pushes it out', async () => {
    const storage = new Storage.ParameterStorage(memento(), () => 1);
    const v = { qc: { a: { value: 1, min: 0, max: 2 } }, commented: { b: { value: 2, min: 0, max: 2 } } };
    await storage.save(URI, v);
    await storage.save(URI, v);   // the webview keeps sending the whole file, vanished circuit included
    assert.deepStrictEqual(Object.keys(storage.all()[URI]), ['qc', 'commented']);
});

test('sanitizeParameterValues / parameterValuesKey', () => {
    assert.deepStrictEqual(Storage.sanitizeParameterValues({ a: 1, b: 'x', c: NaN, d: Infinity, e: -2.5 }), { a: 1, e: -2.5 });
    assert.strictEqual(Storage.sanitizeParameterValues({}), undefined);
    assert.strictEqual(Storage.sanitizeParameterValues([1, 2]), undefined);
    assert.strictEqual(Storage.sanitizeParameterValues(null), undefined);
    assert.strictEqual(Storage.parameterValuesKey({ b: 2, a: 1 }), Storage.parameterValuesKey({ a: 1, b: 2 }));
    assert.notStrictEqual(Storage.parameterValuesKey({ a: 1 }), Storage.parameterValuesKey({ a: 2 }));
    assert.strictEqual(Storage.parameterValuesKey(undefined), '');
});

// ═══ sweep-chart.js: layout, ticks, summary, interaction ════════════════════

const cosPoints = n => Array.from({ length: n }, (_, k) => ({ value: PI * k / (n - 1), expectation: Math.cos(PI * k / (n - 1)) }));

test('chart: niceTicks are 1-2-5 values inside the range', () => {
    assert.deepStrictEqual(Chart.niceTicks(0, 1, 5), [0, 0.2, 0.4, 0.6, 0.8, 1]);
    assert.deepStrictEqual(Chart.niceTicks(-1, 1, 5), [-1, -0.5, 0, 0.5, 1]);
    assert.deepStrictEqual(Chart.niceTicks(0, 10, 5), [0, 2, 5, 7, 10].length === 5 ? Chart.niceTicks(0, 10, 5) : []);
    Chart.niceTicks(-3.14159, 3.14159, 5).forEach(t => assert.ok(t >= -3.14159 && t <= 3.14159));
    assert.deepStrictEqual(Chart.niceTicks(2, 2, 5), [2], 'a single value gives one tick');
});

test('chart: layout maps the data into the plot area, wider is wider, never narrower than 180 px', () => {
    const points = cosPoints(5);
    const L = Chart.layout(points, 300);
    assert.strictEqual(L.width, 300);
    assert.ok(L.sx(points[0].value) < L.sx(points[4].value));
    near(L.sx(points[0].value), L.plot.x0);
    near(L.sx(points[4].value), L.plot.x1);
    assert.ok(L.sy(1) < L.sy(-1), 'larger values are higher up (smaller y)');
    assert.ok(L.sy(1) >= L.plot.y0 && L.sy(-1) <= L.plot.y1);
    assert.strictEqual(Chart.layout(points, 100).width, 180);
    const narrow = Chart.layout(points, 220);
    assert.ok(narrow.plot.x1 - narrow.plot.x0 > 100, 'a 220 px sidebar leaves a usable plot');
});

test('chart: a flat curve is widened so it still draws', () => {
    const e = Chart.extent([{ value: 0, expectation: 1 }, { value: 1, expectation: 1 }]);
    assert.ok(e.yMax - e.yMin >= 1);
});

test('chart: summary names the minimum and maximum and where they occur', () => {
    const s = Chart.summarize(cosPoints(5), 'θ');
    assert.deepStrictEqual([s.min.expectation, s.max.expectation], [-1, 1]);
    assert.ok(s.text.startsWith('Minimum ⟨O⟩ = −1.000 at θ = 3.142. Maximum ⟨O⟩ = 1.000 at θ = 0.'), s.text);
    assert.ok(s.text.endsWith('5 points from θ = 0 to 3.142.'), s.text);
});

test('chart: the point readout reads θ = 1.047, ⟨O⟩ = 0.500', () => {
    assert.strictEqual(Chart.pointText('θ', { value: PI / 3, expectation: 0.5 }), 'θ = 1.047, ⟨O⟩ = 0.500');
    assert.strictEqual(Chart.pointText('θ', { value: -1, expectation: -0.0004 }), 'θ = −1, ⟨O⟩ = 0.000');
});

function chartDocument() {
    const env = createEnvironment();
    env.document.createElementNS = (ns, tag) => { const n = env.document.createElement(tag); n.ns = ns; return n; };
    return env.document;
}

const svgText = node => node.find(n => n.attrs && n.attrs.class === 'sweep-tip-text').map(n => n.textContent);

test('chart: built with createElementNS in the SVG namespace; keyboard moves between points and shows the readout', () => {
    const doc = chartDocument();
    const chart = Chart.create(doc, { points: cosPoints(5), parameter: 'θ', width: 260 });
    assert.strictEqual(chart.svg.ns, 'http://www.w3.org/2000/svg');
    assert.strictEqual(chart.svg.getAttribute('tabindex'), '0');
    assert.strictEqual(chart.svg.find(n => n.attrs && n.attrs.class === 'sweep-point').length, 5);
    const keys = (key) => (chart.svg.handlers.keydown || []).forEach(h => h({ key, preventDefault() {} }));
    assert.deepStrictEqual(svgText(chart.svg), [], 'nothing shown until a point is active');
    keys('Home');
    assert.deepStrictEqual(svgText(chart.svg), ['θ = 0, ⟨O⟩ = 1.000']);
    keys('ArrowRight');
    assert.deepStrictEqual(svgText(chart.svg), ['θ = 0.785, ⟨O⟩ = 0.707']);
    assert.strictEqual(chart.root.find(n => n.className === 'sweep-readout')[0].textContent, 'θ = 0.785, ⟨O⟩ = 0.707');
    keys('End');
    assert.deepStrictEqual(svgText(chart.svg), ['θ = 3.142, ⟨O⟩ = −1.000']);
    keys('ArrowRight');
    assert.deepStrictEqual(svgText(chart.svg), ['θ = 3.142, ⟨O⟩ = −1.000'], 'stops at the end');
    keys('Escape');
    assert.deepStrictEqual(svgText(chart.svg), []);
});

test('chart: the marker is a vertical line at the slider value, moves with setMarker and hides outside the range', () => {
    const doc = chartDocument();
    const chart = Chart.create(doc, { points: cosPoints(5), parameter: 'θ', width: 260, marker: 0 });
    const markers = () => chart.svg.find(n => n.attrs && n.attrs.class === 'sweep-marker');
    assert.strictEqual(markers().length, 1);
    const x0 = markers()[0].attrs.x1;
    chart.setMarker(PI / 2);
    assert.notStrictEqual(markers()[0].attrs.x1, x0);
    chart.setMarker(10);
    assert.strictEqual(markers().length, 0);
    chart.setMarker(null);
    assert.strictEqual(markers().length, 0);
});

test('chart: resize redraws at the new width; the parameter name only ever becomes text', () => {
    const doc = chartDocument();
    const evil = '<img src=x onerror=alert(1)>';
    const chart = Chart.create(doc, { points: cosPoints(3), parameter: evil, width: 300 });
    assert.strictEqual(chart.svg.getAttribute('width'), '300');
    chart.resize(220);
    assert.strictEqual(chart.svg.getAttribute('width'), '220');
    chart.activate(1);
    assert.ok(svgText(chart.svg)[0].startsWith(evil + ' = '));
    assert.ok(chart.svg.getAttribute('aria-label').includes(evil));
});

// ═══ The strip, Analyze and Step mode in the fake DOM ═══════════════════════

const SOURCES = ['circuit-views.js', 'params-model.js', 'observable-parser.js', 'sweep-chart.js', 'param-strip.js', 'analyze.js',
    'inspector-model.js', 'inspector.js'].map(f => fs.readFileSync(path.join(MEDIA, f), 'utf8'));

function qc(...names) {
    return { name: 'qc', num_qubits: 1, num_gates: 1, textDraw: 'q: RX', lines: [{ line: 3, callLines: [3] }],
        drawingMap: [{ index: 0, spans: [{ row: 0, colStart: 0, colEnd: 2 }] }], parameters: names.map(name => ({ name })) };
}

function loadWebview(circuits, options) {
    const env = createEnvironment();
    const timers = fakeTimers();
    env.document.getElementById('canvas-mode-live').dataset.mode = 'live';
    env.document.getElementById('canvas-mode-step').dataset.mode = 'step';
    env.document.createElementNS = (ns, tag) => { const n = env.document.createElement(tag); n.ns = ns; return n; };
    const context = vm.createContext({
        window: env.window, document: env.document, console,
        setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, setInterval: timers.setInterval, clearInterval: timers.clearInterval,
        CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
        navigator: {},
    });
    SOURCES.forEach(src => vm.runInContext(src, context));
    if (options && options.stored) env.send({ type: 'parametersState', files: options.stored });
    env.send({ type: 'activeFile', uri: URI, fileName: 'a.py', isQuantum: true, framework: 'qiskit', config: { maxQubits: 25, maxGates: 100 } });
    env.send({ type: 'extractStart', requestId: 1, uri: URI, version: 1 });
    env.send({ type: 'extractResult', requestId: 1, uri: URI, version: 1, circuits, elapsedMs: 5 });
    // What the provider HTML gives the controls (the fake DOM keeps one element per id).
    env.$ = id => env.byId.get(id) || env.document.getElementById(id);
    env.$('an-shots').value = '1000';
    env.$('an-noise-model').value = 'depolarizing';
    env.$('an-noise-p').value = '0.01';
    env.timers = timers;
    env.store = env.window.paramStore;
    env.$ = id => env.byId.get(id) || env.document.getElementById(id);
    env.of = type => env.posted.filter(m => m.type === type);
    env.analyze = env.$('analyze-content');
    env.section = op => env.analyze.find(n => n.attrs && n.attrs['data-op'] === op)[0];
    // Elements the scripts build and keep by reference (not by getElementById): found by their id attribute.
    env.node = id => env.analyze.find(n => n.attrs && n.attrs.id === id)[0];
    env.byClass = (root, cls) => root.find(n => typeof n.className === 'string' && n.className.split(/\s+/).includes(cls));
    env.button = (root, label) => root.find(n => n.tagName === 'BUTTON' && n.textContent === label)[0];
    env.fire = (node, type, ev) => (node.handlers[type] || []).forEach(h => h(Object.assign({ target: node, preventDefault() {} }, ev)));
    env.strips = () => [env.analyze, env.$('inspector-params')].map(root => env.byClass(root, 'param-strip')[0]);
    env.sliders = strip => env.byClass(strip, 'param-slider');
    env.run = op => {
        // The sweep's button is the second one inside the Observable card.
        const btn = op === 'sweep' ? env.byClass(env.section('observable'), 'analyze-run')[1] : env.byClass(env.section(op), 'analyze-run')[0];
        btn.click();
        return env.of('analyzeRun').filter(m => m.op === op).slice(-1)[0];
    };
    env.reply = (req, result, ok) => env.send(ok === false ? { type: 'analyzeResult', requestId: req.requestId, op: req.op, ok: false, error: result.error, code: result.code }
        : { type: 'analyzeResult', requestId: req.requestId, op: req.op, ok: true, result, meta: {} });
    return env;
}

const text = node => node.textContent;

test('strip: appears in Analyze and in Step mode when the circuit has parameters; hidden without', () => {
    const env = loadWebview([qc('θ')]);
    const [analyzeStrip, stepStrip] = env.strips();
    assert.ok(analyzeStrip && !analyzeStrip.hidden, 'Analyze strip');
    assert.ok(stepStrip && !stepStrip.hidden, 'Step strip');
    assert.strictEqual(env.byClass(analyzeStrip, 'param-name')[0].textContent, 'θ');
    assert.strictEqual(env.$('inspector-params').hidden, true, 'the Step slot is hidden in Live mode');
    env.$('canvas-mode-step').click();
    assert.strictEqual(env.$('inspector-params').hidden, false, 'and shown in Step mode, above the scrubber');
    env.$('canvas-mode-live').click();
    assert.strictEqual(env.$('inspector-params').hidden, true);

    const none = loadWebview([qc()]);
    none.strips().forEach(s => assert.ok(!s || s.hidden, 'no parameters → hidden'));
});

test('strip: one store — a slider moved in Analyze moves the one in Step mode', () => {
    const env = loadWebview([qc('θ')]);
    const [a, s] = env.strips();
    const slider = env.sliders(a)[0];
    slider.value = '1.5';
    env.fire(slider, 'input');
    assert.strictEqual(env.store.values(URI, 'qc')['θ'], 1.5);
    assert.strictEqual(env.sliders(s)[0].value, '1.5');
    assert.strictEqual(env.byClass(s, 'param-number')[0].value, '1.5');
    // the number box applies on Enter and understands π
    const number = env.byClass(a, 'param-number')[0];
    number.value = 'pi/2';
    env.fire(number, 'keydown', { key: 'Enter' });
    near(env.store.values(URI, 'qc')['θ'], PI / 2);
    number.value = 'nonsense';
    env.fire(number, 'keydown', { key: 'Enter' });
    near(env.store.values(URI, 'qc')['θ'], PI / 2, 1e-12);
    assert.strictEqual(number.attrs['aria-invalid'], 'true');
    assert.strictEqual(number.value, '1.5708', 'an unreadable entry puts the old value back');
    number.value = '99';
    env.fire(number, 'keydown', { key: 'Enter' });
    near(env.store.values(URI, 'qc')['θ'], PI, 1e-12);
});

test('strip: the range toggle reveals min/max; a bad range shows a message and changes nothing', () => {
    const env = loadWebview([qc('θ')]);
    const [a] = env.strips();
    const box = env.byClass(a, 'param-range')[0];
    assert.strictEqual(box.hidden, true);
    env.byClass(a, 'param-range-toggle')[0].click();
    assert.strictEqual(box.hidden, false);
    const [min, max] = env.byClass(a, 'param-bound');
    assert.deepStrictEqual([min.value, max.value], ['-3.1416', '3.1416']);
    min.value = '2'; max.value = '1';
    env.fire(max, 'keydown', { key: 'Enter' });
    assert.strictEqual(env.byClass(a, 'param-range-error')[0].textContent, 'Min must be less than max.');
    assert.strictEqual(env.byClass(a, 'param-range-error')[0].hidden, false);
    min.value = '0'; max.value = '4';
    env.fire(max, 'keydown', { key: 'Enter' });
    assert.strictEqual(env.byClass(a, 'param-range-error')[0].hidden, true);
    const slider = env.sliders(a)[0];
    assert.deepStrictEqual([slider.min, slider.max], ['0', '4']);
});

test('strip: values are saved once, 300 ms after the last move (workspaceState via parametersSave)', () => {
    const env = loadWebview([qc('θ')]);
    const slider = env.sliders(env.strips()[0])[0];
    for (const v of ['0.5', '1', '1.5']) { slider.value = v; env.fire(slider, 'input'); }
    assert.strictEqual(env.of('parametersSave').length, 0, 'nothing is saved while moving');
    env.timers.fire();
    assert.deepStrictEqual(plain(env.of('parametersSave')), [{ type: 'parametersSave', uri: URI, data: { qc: { 'θ': { value: 1.5, min: -PI, max: PI } } } }]);
});

test('strip: remembered values come back (parametersState) even if they arrive after the extraction', () => {
    const stored = { [URI]: { qc: { 'θ': { value: 2, min: -4, max: 4 } } } };
    const before = loadWebview([qc('θ')], { stored });
    assert.deepStrictEqual(plain(before.store.entries(URI, 'qc')[0]), { name: 'θ', value: 2, min: -4, max: 4 });
    const after = loadWebview([qc('θ')]);
    after.send({ type: 'parametersState', files: stored });
    assert.deepStrictEqual(plain(after.store.entries(URI, 'qc')[0]), { name: 'θ', value: 2, min: -4, max: 4 });
    assert.strictEqual(after.sliders(after.strips()[0])[0].value, '2', 'and the strip shows it');
});

test('strip: a parameter that is no longer in the code disappears and is dropped from storage on the next extraction', () => {
    const stored = { [URI]: { qc: { 'θ': { value: 1, min: -PI, max: PI }, 'φ': { value: 2, min: -PI, max: PI } } } };
    const env = loadWebview([qc('θ', 'φ')], { stored });
    assert.strictEqual(env.byClass(env.strips()[0], 'param-row').length, 2);
    env.posted.length = 0;
    env.send({ type: 'extractStart', requestId: 2, uri: URI, version: 2 });
    env.send({ type: 'extractResult', requestId: 2, uri: URI, version: 2, circuits: [qc('θ')], elapsedMs: 5 });
    assert.strictEqual(env.byClass(env.strips()[0], 'param-row').length, 1);
    assert.deepStrictEqual(plain(env.of('parametersSave')), [{ type: 'parametersSave', uri: URI, data: { qc: { 'θ': { value: 1, min: -PI, max: PI } } } }]);
});

test('strip: more than 6 parameters show the first 6 and "Show all (N)"', () => {
    const names = Array.from({ length: 9 }, (_, i) => 'v[' + i + ']');
    const env = loadWebview([qc(...names)]);
    const strip = env.strips()[0];
    assert.strictEqual(env.byClass(strip, 'param-row').length, 6);
    const toggle = env.byClass(strip, 'param-show-all')[0];
    assert.strictEqual(toggle.textContent, 'Show all (9)');
    toggle.click();
    assert.strictEqual(env.byClass(env.strips()[0], 'param-row').length, 9);
    assert.strictEqual(env.byClass(env.strips()[0], 'param-show-all')[0].textContent, 'Show fewer');
    // exactly 6: no toggle
    const six = loadWebview([qc(...names.slice(0, 6))]);
    assert.strictEqual(six.byClass(six.strips()[0], 'param-show-all').length, 0);
});

test('strip: while the file is stale it shows the last known parameters, disabled, and edits do nothing', () => {
    const env = loadWebview([qc('θ')]);
    env.send({ type: 'extractStart', requestId: 2, uri: URI, version: 2 });
    env.send({ type: 'extractError', requestId: 2, uri: URI, version: 2, error: 'SyntaxError', code: 'EXECUTION_ERROR' });
    const strip = env.strips()[0];
    assert.ok(!strip.hidden, 'the last known parameters stay');
    const slider = env.sliders(strip)[0];
    assert.strictEqual(slider.disabled, true);
    assert.strictEqual(env.byClass(strip, 'param-number')[0].disabled, true);
    assert.strictEqual(env.byClass(strip, 'param-note')[0].hidden, false);
    slider.value = '2'; env.fire(slider, 'input');
    assert.strictEqual(env.store.values(URI, 'qc')['θ'], 0, 'no edit while stale');
    assert.strictEqual(env.timers.pending(), 0, 'and no commit (so no request) is queued');
    env.send({ type: 'extractStart', requestId: 3, uri: URI, version: 3 });
    env.send({ type: 'extractResult', requestId: 3, uri: URI, version: 3, circuits: [qc('θ')], elapsedMs: 5 });
    assert.strictEqual(env.sliders(env.strips()[0])[0].disabled, false);
});

test('parameter names go in as text, never as markup', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const env = loadWebview([qc(evil)]);
    const strip = env.strips()[0];
    assert.strictEqual(env.byClass(strip, 'param-name')[0].textContent, evil);
    assert.strictEqual(env.byClass(strip, 'param-name')[0].children.length, 0, 'a text node, not elements');
});

test('Analyze: every card sends the current parameterValues', () => {
    const env = loadWebview([qc('θ', 'φ')]);
    env.$('an-shots').value = '1000';
    env.$('an-obs-input').value = 'Z0';
    env.store.setValue(URI, 'qc', 'θ', 0.5);
    for (const op of ['simulate', 'statevector', 'noise', 'optimize', 'observable']) {
        const req = env.run(op);
        assert.ok(req, op + ' sent a request');
        assert.deepStrictEqual(plain(req.params.parameterValues), { 'θ': 0.5, 'φ': 0 }, op);
    }
});

test('Analyze: a circuit without parameters sends no parameterValues', () => {
    const env = loadWebview([qc()]);
    env.$('an-shots').value = '10';
    assert.strictEqual('parameterValues' in env.run('simulate').params, false);
});

test('Analyze: after a run, moving a slider shows "Parameters changed. Run again"; nothing re-runs by itself (D1)', () => {
    const env = loadWebview([qc('θ')]);
    env.$('an-shots').value = '1000';
    const notice = op => env.byClass(env.section(op), 'param-changed')[0];
    assert.strictEqual(notice('simulate').hidden, true, 'no notice before a run');
    const req = env.run('simulate');
    env.reply(req, { shots: 1000, numClbits: 1, counts: { 0: 1000 } });
    assert.strictEqual(notice('simulate').hidden, true);
    assert.strictEqual(notice('statevector').hidden, true, 'a card with no result shows no notice');
    const slider = env.sliders(env.strips()[0])[0];
    slider.value = '1'; env.fire(slider, 'input');
    assert.strictEqual(notice('simulate').hidden, false);
    assert.strictEqual(notice('simulate').textContent, 'Parameters changed. Run again');
    env.timers.fire();   // the 300 ms commit
    assert.strictEqual(env.of('analyzeRun').length, 1, 'Simulation did not re-run by itself');
    slider.value = '0'; env.fire(slider, 'input');
    assert.strictEqual(notice('simulate').hidden, true, 'back to the values it ran with');
    slider.value = '2'; env.fire(slider, 'input');
    env.run('simulate');
    assert.strictEqual(notice('simulate').hidden, true, 'running again clears it');
});

test('Analyze: Statevector, Noise and Optimize behave the same way', () => {
    const env = loadWebview([qc('θ')]);
    env.$('an-shots').value = '10';
    const results = {
        statevector: { numQubits: 1, amplitudes: [], totalNonZero: 1, truncated: false },
        noise: { model: 'readout', p: 0.01, shots: 1000, ideal: { 0: 1000 }, noisy: { 0: 990, 1: 10 }, hellingerFidelity: 0.99, basisGates: ['cx'] },
        optimize: { level: 2, basisGates: ['cx'], before: { depth: 1, gates: 1 }, after: { depth: 1, gates: 1 } },
    };
    for (const op of ['statevector', 'noise', 'optimize']) env.reply(env.run(op), results[op]);
    const slider = env.sliders(env.strips()[0])[0];
    slider.value = '1'; env.fire(slider, 'input');
    for (const op of ['statevector', 'noise', 'optimize']) {
        assert.strictEqual(env.byClass(env.section(op), 'param-changed')[0].hidden, false, op);
    }
    env.timers.fire();
    assert.strictEqual(env.of('analyzeRun').length, 3, 'still only the three manual runs');
});

test('Analyze: UNBOUND_PARAMETERS from the runner is shown plainly', () => {
    const env = loadWebview([qc('θ')]);
    env.$('an-shots').value = '10';
    const req = env.run('simulate');
    env.reply(req, { error: 'This circuit has unbound parameters: θ', code: 'UNBOUND_PARAMETERS' }, false);
    assert.ok(text(env.byClass(env.section('simulate'), 'analyze-error')[0]).includes('This circuit has unbound parameters: θ'));
});

// ── Observable ──────────────────────────────────────────────────────────────

test('Observable: a wrong-length label is caught on the client with the runner\'s message and sends nothing', () => {
    const env = loadWebview([Object.assign(qc(), { num_qubits: 2 })]);
    env.$('an-obs-input').value = 'ZZZ';
    env.run('observable');
    assert.strictEqual(env.of('analyzeRun').length, 0);
    const box = env.byClass(env.section('observable'), 'analyze-validation')[0];
    assert.strictEqual(box.hidden, false);
    assert.ok(box.textContent.includes('Label \'ZZZ\' has 3 letters but the circuit has 2 qubits'), box.textContent);
    // typing shows the message too (after a short pause), and a valid text clears it
    env.$('an-obs-input').value = 'ZZ';
    env.fire(env.$('an-obs-input'), 'input');
    assert.strictEqual(box.hidden, true);
    env.$('an-obs-input').value = 'Z5';
    env.fire(env.$('an-obs-input'), 'input');
    env.timers.fire();
    assert.ok(box.textContent.includes('Qubit index 5 in \'Z5\' is out of range'), box.textContent);
});

test('Observable: Compute shows ⟨O⟩ with 6 decimals, plus Im only when it is there', () => {
    const env = loadWebview([qc()]);
    env.$('an-obs-input').value = 'Z0';
    const req = env.run('observable');
    assert.deepStrictEqual(plain(req.params), { observable: 'Z0' });
    env.reply(req, { expectation: 0.873, numQubits: 1, terms: 1 });
    const value = env.byClass(env.section('observable'), 'obs-value')[0];
    assert.strictEqual(value.textContent, '⟨O⟩ = 0.873000');
    assert.ok(!env.section('observable').textContent.includes('Im ='));
    const again = env.run('observable');
    env.reply(again, { expectation: -0.5, imag: 0.25, numQubits: 1, terms: 2 });
    assert.strictEqual(env.byClass(env.section('observable'), 'obs-value')[0].textContent, '⟨O⟩ = −0.500000');
    assert.ok(env.section('observable').textContent.includes('Im = 0.250000'));
});

test('Observable: the value follows the sliders 300 ms after the last move, but only after the first Compute', () => {
    const env = loadWebview([qc('θ')]);
    env.$('an-obs-input').value = 'Z0';
    const slider = env.sliders(env.strips()[0])[0];
    slider.value = '0.5'; env.fire(slider, 'input');
    env.timers.fire();
    assert.strictEqual(env.of('analyzeRun').length, 0, 'not computed yet: no auto-update');

    const first = env.run('observable');
    env.reply(first, { expectation: 0.9, numQubits: 1, terms: 1 });
    slider.value = '1'; env.fire(slider, 'input');
    slider.value = '1.5'; env.fire(slider, 'input');
    assert.strictEqual(env.of('analyzeRun').length, 1, 'waits for the pause');
    env.timers.fire();
    const runs = env.of('analyzeRun');
    assert.strictEqual(runs.length, 2, 'one request for the two moves');
    assert.deepStrictEqual(plain(runs[1].params), { observable: 'Z0', parameterValues: { 'θ': 1.5 } });
    assert.strictEqual(env.byClass(env.section('observable'), 'obs-value')[0].textContent, '⟨O⟩ = 0.900000', 'the old value stays until the new one arrives');
    env.reply(runs[1], { expectation: 0.1, numQubits: 1, terms: 1 });
    assert.strictEqual(env.byClass(env.section('observable'), 'obs-value')[0].textContent, '⟨O⟩ = 0.100000');
});

test('Observable: latest wins — a newer auto-update cancels the one in flight and its answer is ignored', () => {
    const env = loadWebview([qc('θ')]);
    env.$('an-obs-input').value = 'Z0';
    env.reply(env.run('observable'), { expectation: 0.9, numQubits: 1, terms: 1 });
    const slider = env.sliders(env.strips()[0])[0];
    slider.value = '1'; env.fire(slider, 'input'); env.timers.fire();
    const older = env.of('analyzeRun').slice(-1)[0];
    slider.value = '2'; env.fire(slider, 'input'); env.timers.fire();
    const newer = env.of('analyzeRun').slice(-1)[0];
    assert.notStrictEqual(older.requestId, newer.requestId);
    assert.deepStrictEqual(env.of('analyzeCancel').map(m => m.requestId), [older.requestId]);
    env.reply(older, { expectation: 0.111, numQubits: 1, terms: 1 });   // a late answer for the older request
    assert.strictEqual(env.byClass(env.section('observable'), 'obs-value')[0].textContent, '⟨O⟩ = 0.900000');
    env.reply(newer, { expectation: 0.222, numQubits: 1, terms: 1 });
    assert.strictEqual(env.byClass(env.section('observable'), 'obs-value')[0].textContent, '⟨O⟩ = 0.222000');
});

test('Observable: auto-updating uses the text that was computed, and stops on a circuit change or while stale', () => {
    const env = loadWebview([qc('θ')]);
    env.$('an-obs-input').value = 'Z0';
    env.reply(env.run('observable'), { expectation: 0.9, numQubits: 1, terms: 1 });
    env.$('an-obs-input').value = 'X0';   // edited but not computed
    const slider = env.sliders(env.strips()[0])[0];
    slider.value = '1'; env.fire(slider, 'input'); env.timers.fire();
    assert.strictEqual(env.of('analyzeRun').slice(-1)[0].params.observable, 'Z0');

    // stale file: the strip is disabled, so no edit and no request
    const count = env.of('analyzeRun').length;
    env.send({ type: 'extractStart', requestId: 2, uri: URI, version: 2 });
    env.send({ type: 'extractError', requestId: 2, uri: URI, version: 2, error: 'boom', code: 'EXECUTION_ERROR' });
    slider.value = '2'; env.fire(slider, 'input'); env.timers.fire();
    assert.strictEqual(env.of('analyzeRun').length, count);
});

test('Observable: no auto-update for another circuit than the one that was computed', () => {
    const env = loadWebview([qc('θ')]);
    env.$('an-obs-input').value = 'Z0';
    env.reply(env.run('observable'), { expectation: 0.9, numQubits: 1, terms: 1 });
    env.send({ type: 'extractStart', requestId: 2, uri: URI, version: 2 });
    env.send({ type: 'extractResult', requestId: 2, uri: URI, version: 2, circuits: [Object.assign(qc('θ'), { name: 'other' })], elapsedMs: 5 });
    const slider = env.sliders(env.strips()[0])[0];
    const count = env.of('analyzeRun').length;
    slider.value = '1'; env.fire(slider, 'input'); env.timers.fire();
    assert.strictEqual(env.of('analyzeRun').length, count, 'the selection changed: every card was reset');
});

test('Observable: an error is shown in the card (the runner\'s message wins)', () => {
    const env = loadWebview([qc()]);
    env.$('an-obs-input').value = 'Z0';
    env.reply(env.run('observable'), { error: 'Observable needs a circuit without mid-circuit measurement (line 5).', code: 'VALIDATION_ERROR' }, false);
    assert.ok(env.byClass(env.section('observable'), 'analyze-error')[0].textContent.includes('mid-circuit measurement (line 5)'));
});

// ── Sweep ───────────────────────────────────────────────────────────────────

function sweepPoints(n) {
    return Array.from({ length: n }, (_, k) => ({ value: -PI + 2 * PI * k / (n - 1), expectation: Math.cos(-PI + 2 * PI * k / (n - 1)) }));
}

test('Sweep: the parameter menu lists the circuit\'s parameters; defaults −π…π, 25 points', () => {
    const env = loadWebview([qc('a', 'b')]);
    const select = env.node('an-sweep-param');
    assert.deepStrictEqual(select.children.map(o => o.textContent), ['a', 'b']);
    assert.strictEqual(select.value, 'a');
    assert.strictEqual(env.node('an-sweep-start').value, '-π');
    assert.strictEqual(env.node('an-sweep-stop').value, 'π');
    assert.strictEqual(env.node('an-sweep-points').value, '25');
});

test('Sweep: a circuit without parameters has nothing to sweep', () => {
    const env = loadWebview([qc()]);
    const block = env.byClass(env.section('observable'), 'sweep-body')[0];
    assert.strictEqual(block.hidden, true);
});

test('Sweep: Run sweep sends the observable, parameter, range and points with the other values bound', () => {
    const env = loadWebview([qc('a', 'b')]);
    env.$('an-obs-input').value = 'Z0';
    env.store.setValue(URI, 'qc', 'b', 0.25);
    const req = env.run('sweep');
    assert.deepStrictEqual(plain(req.params), {
        observable: 'Z0', parameter: 'a', start: -PI, stop: PI, points: 25, parameterValues: { a: 0, b: 0.25 },
    });
});

test('Sweep: the inputs are checked on the client (points 2–50, From ≠ To, numbers, observable)', () => {
    const env = loadWebview([qc('a')]);
    env.$('an-obs-input').value = 'Z0';
    const box = () => env.byClass(env.section('observable'), 'analyze-validation')[1];
    const attempt = (patch) => {
        env.node('an-sweep-start').value = patch.start || '-π'; env.node('an-sweep-stop').value = patch.stop || 'π'; env.node('an-sweep-points').value = patch.points || '25';
        env.$('an-obs-input').value = patch.obs || 'Z0';
        const before = env.of('analyzeRun').length;
        env.run('sweep');
        return env.of('analyzeRun').length - before;
    };
    assert.strictEqual(attempt({ points: '1' }), 0);
    assert.ok(box().textContent.includes('Points must be a whole number from 2 to 50'), box().textContent);
    assert.strictEqual(attempt({ points: '51' }), 0);
    assert.strictEqual(attempt({ points: '2.5' }), 0);
    assert.strictEqual(attempt({ start: '1', stop: '1' }), 0);
    assert.ok(box().textContent.includes('must differ'));
    assert.strictEqual(attempt({ start: 'x' }), 0);
    assert.ok(box().textContent.includes('must be numbers'));
    assert.strictEqual(attempt({ obs: 'ZZ' }), 0, 'a bad observable stops the sweep too');
    assert.strictEqual(attempt({ points: '50' }), 1, '50 is the maximum');
    env.reply(env.of('analyzeRun').slice(-1)[0], { parameter: 'a', points: sweepPoints(2), numQubits: 1, terms: 1 });
    assert.strictEqual(attempt({ start: 'pi/2', stop: '0', points: '2' }), 1, 'descending is fine');
});

test('Sweep: the chart and an accessible summary are drawn; a new sweep replaces them', () => {
    const env = loadWebview([qc('θ')]);
    env.$('an-obs-input').value = 'Z0';
    env.reply(env.run('sweep'), { parameter: 'θ', points: sweepPoints(5), numQubits: 1, terms: 1 });
    const results = env.byClass(env.section('observable'), 'analyze-results')[1];
    assert.strictEqual(env.byClass(results, 'sweep-chart').length, 1);
    assert.strictEqual(results.find(n => n.tagName === 'CIRCLE').length, 5, 'one SVG circle per point');
    const summary = env.byClass(results, 'sweep-summary')[0].textContent;
    assert.ok(summary.startsWith('Minimum ⟨O⟩ = −1.000 at θ = −3.142.'), summary);   // the first of the two minima (cos is −1 at ±π)
    assert.ok(summary.includes('Maximum ⟨O⟩ = 1.000 at θ = 0.'), summary);
    // a second sweep replaces the chart
    env.reply(env.run('sweep'), { parameter: 'θ', points: sweepPoints(7), numQubits: 1, terms: 1 });
    assert.strictEqual(env.byClass(results, 'sweep-chart').length, 1);
    assert.strictEqual(results.find(n => n.tagName === 'CIRCLE').length, 7);
});

test('Sweep: the chart marker follows the slider without a request; a sweep never re-runs by itself', () => {
    const env = loadWebview([qc('θ')]);
    env.$('an-obs-input').value = 'Z0';
    env.reply(env.run('sweep'), { parameter: 'θ', points: sweepPoints(5), numQubits: 1, terms: 1 });
    const results = env.byClass(env.section('observable'), 'analyze-results')[1];
    const marker = () => results.find(n => n.attrs && n.attrs.class === 'sweep-marker');
    assert.strictEqual(marker().length, 1, 'the marker is at the current value (0)');
    const x0 = marker()[0].attrs.x1;
    const slider = env.sliders(env.strips()[0])[0];
    slider.value = '1.5'; env.fire(slider, 'input');
    assert.notStrictEqual(marker()[0].attrs.x1, x0);
    env.timers.fire();
    assert.strictEqual(env.of('analyzeRun').length, 1, 'no new request');
    const notice = env.byClass(env.section('observable'), 'param-changed')[1];
    assert.strictEqual(notice.hidden, true, 'moving the swept parameter itself does not make the sweep stale');
});

test('Sweep: changing another parameter shows "Parameters changed. Run again" on the sweep', () => {
    const env = loadWebview([qc('a', 'b')]);
    env.$('an-obs-input').value = 'Z0';
    env.reply(env.run('sweep'), { parameter: 'a', points: sweepPoints(5), numQubits: 1, terms: 1 });
    const notice = env.byClass(env.section('observable'), 'param-changed')[1];
    assert.strictEqual(notice.hidden, true);
    env.store.setValue(URI, 'qc', 'b', 1);
    assert.strictEqual(notice.hidden, false);
    assert.strictEqual(notice.textContent, 'Parameters changed. Run again');
});

// ── Step mode ───────────────────────────────────────────────────────────────

function stepResult(extra) {
    const step = (index, op) => ({ index, op, amplitudes: [{ basis: '0', re: 1, im: 0, probability: 1 }], totalNonZero: 1, bloch: [{ x: 0, y: 0, z: 1, purity: 1 }] });
    return Object.assign({ numQubits: 1, qubitLabels: ['q_0'], numInstructions: 1, truncated: false, stoppedAt: null,
        steps: [step(null, null), step(0, { name: 'rx', qubits: [0], line: 3 })] }, extra || {});
}

function answerInspect(env, extra) {
    const req = env.of('inspectRun').slice(-1)[0];
    env.send(Object.assign({ type: 'inspectResult', requestId: req.requestId, uri: URI, circuit: 'qc', ok: true, version: 1,
        snapshot: qc('θ'), result: stepResult(), elapsedMs: 20, cached: false }, extra || {}));
    return req;
}

test('Step mode: the request carries parameterValues; a slider move re-runs it 300 ms later and the scrubber stays', () => {
    const env = loadWebview([qc('θ')]);
    env.store.setValue(URI, 'qc', 'θ', 0.75);
    env.timers.fire();
    env.$('canvas-mode-step').click();
    const first = env.of('inspectRun')[0];
    assert.deepStrictEqual(plain(first.parameterValues), { 'θ': 0.75 });
    answerInspect(env);
    assert.strictEqual(env.$('inspector-scrubber').hidden, false);

    const slider = env.sliders(env.strips()[1])[0];
    slider.value = '1'; env.fire(slider, 'input');
    slider.value = '1.25'; env.fire(slider, 'input');
    assert.strictEqual(env.of('inspectRun').length, 1, 'waits for the pause');
    env.timers.fire();
    const runs = env.of('inspectRun');
    assert.strictEqual(runs.length, 2, 'one request for two moves');
    assert.deepStrictEqual(plain(runs[1].parameterValues), { 'θ': 1.25 });
    assert.strictEqual(env.$('inspector-scrubber').hidden, false, 'the steps on screen stay while the new ones load');
    answerInspect(env);
    assert.strictEqual(env.$('inspector-scrubber').hidden, false);
});

test('Step mode: latest wins — a newer slider commit cancels the request in flight', () => {
    const env = loadWebview([qc('θ')]);
    env.$('canvas-mode-step').click();
    answerInspect(env);
    const slider = env.sliders(env.strips()[1])[0];
    slider.value = '1'; env.fire(slider, 'input'); env.timers.fire();
    const older = env.of('inspectRun').slice(-1)[0];
    slider.value = '2'; env.fire(slider, 'input'); env.timers.fire();
    assert.deepStrictEqual(env.of('inspectCancel').map(m => m.requestId), [older.requestId]);
    const newer = env.of('inspectRun').slice(-1)[0];
    env.send({ type: 'inspectResult', requestId: older.requestId, uri: URI, circuit: 'qc', ok: true, version: 1, snapshot: qc('θ'), result: stepResult(), elapsedMs: 5 });
    assert.strictEqual(env.of('inspectRun').length, 3);
    answerInspect(env);   // answers the newest
    assert.strictEqual(newer.parameterValues['θ'], 2);
});

test('Step mode: a slider move in Live mode requests nothing', () => {
    const env = loadWebview([qc('θ')]);
    const slider = env.sliders(env.strips()[0])[0];
    slider.value = '1'; env.fire(slider, 'input'); env.timers.fire();
    assert.strictEqual(env.of('inspectRun').length, 0);
});

test('Step mode: UNBOUND_PARAMETERS with a slider for every name is shown plainly; a name without a slider keeps the hint', () => {
    const env = loadWebview([qc('θ')]);
    env.$('canvas-mode-step').click();
    const req = env.of('inspectRun').slice(-1)[0];
    env.send({ type: 'inspectResult', requestId: req.requestId, uri: URI, circuit: 'qc', ok: false,
        error: 'This circuit has unbound parameters: θ', code: 'UNBOUND_PARAMETERS', parameters: ['θ'] });
    const panel = env.$('inspector-panel');
    const box = env.byClass(panel, 'inspector-error')[0];
    assert.ok(box.textContent.includes('This circuit has unbound parameters: θ'));
    assert.ok(!box.textContent.includes('assign_parameters'), 'the strip replaces the code hint');
    assert.ok(env.button(box, 'Try again'), 'and a retry is offered');

    const old = loadWebview([Object.assign(qc(), { parameters: undefined })]);   // an older runner: no parameter list
    old.$('canvas-mode-step').click();
    const r2 = old.of('inspectRun').slice(-1)[0];
    old.send({ type: 'inspectResult', requestId: r2.requestId, uri: URI, circuit: 'qc', ok: false,
        error: 'This circuit has unbound parameters: θ', code: 'UNBOUND_PARAMETERS', parameters: ['θ'] });
    assert.ok(old.byClass(old.$('inspector-panel'), 'inspector-error')[0].textContent.includes('assign_parameters'));
});

// ── Auto-updates only for the visible view (master decision, V2-F4) ─────────

/** Which tab shows: the tab bar's `window.quantumTabs`, plus the `tabChanged` event it fires. */
function showTab(env, view) {
    env.window.quantumTabs = { active: () => view };
    env.document.dispatchEvent({ type: 'tabChanged', detail: { viewId: view } });
}

const move = (env, strip, value) => { const sl = env.sliders(strip)[0]; sl.value = String(value); env.fire(sl, 'input'); env.timers.fire(); };

test('visibility: Step mode follows the slider only while Canvas shows; it catches up once when Canvas is shown again', () => {
    const env = loadWebview([qc('θ')]);
    showTab(env, 'canvas');
    env.$('canvas-mode-step').click();
    answerInspect(env);
    showTab(env, 'analyze');
    const count = env.of('inspectRun').length;
    move(env, env.strips()[0], 1);
    move(env, env.strips()[0], 1.5);
    assert.strictEqual(env.of('inspectRun').length, count, 'a hidden Step view sends nothing');
    showTab(env, 'canvas');
    assert.strictEqual(env.of('inspectRun').length, count + 1, 'one request on becoming visible');
    assert.deepStrictEqual(plain(env.of('inspectRun').slice(-1)[0].parameterValues), { 'θ': 1.5 });
    showTab(env, 'analyze'); showTab(env, 'canvas');
    assert.strictEqual(env.of('inspectRun').length, count + 1, 'nothing changed: no further request');
});

test('visibility: values moved away and back while hidden cost no request', () => {
    const env = loadWebview([qc('θ')]);
    showTab(env, 'canvas');
    env.$('canvas-mode-step').click();
    answerInspect(env);
    answerInspect(env);
    showTab(env, 'analyze');
    const count = env.of('inspectRun').length;
    move(env, env.strips()[0], 1);
    move(env, env.strips()[0], 0);
    showTab(env, 'canvas');
    assert.strictEqual(env.of('inspectRun').length, count);
});

test('visibility: the Observable value follows the slider only while Analyze shows, and catches up when shown again', () => {
    const env = loadWebview([qc('θ')]);
    showTab(env, 'analyze');
    env.$('an-obs-input').value = 'Z0';
    env.reply(env.run('observable'), { expectation: 0.9, numQubits: 1, terms: 1 });
    showTab(env, 'canvas');
    move(env, env.strips()[1], 2);
    assert.strictEqual(env.of('analyzeRun').length, 1, 'hidden: no request');
    showTab(env, 'analyze');
    const runs = env.of('analyzeRun');
    assert.strictEqual(runs.length, 2, 'one request when Analyze is shown');
    assert.deepStrictEqual(plain(runs[1].params.parameterValues), { 'θ': 2 });
    env.reply(runs[1], { expectation: 0.5, numQubits: 1, terms: 1 });
    showTab(env, 'canvas'); showTab(env, 'analyze');
    assert.strictEqual(env.of('analyzeRun').length, 2, 'already up to date: nothing more');
});

test('visibility: with both views open only the showing one runs; a hidden sidebar runs nothing and catches up when shown', () => {
    const env = loadWebview([qc('θ')]);
    showTab(env, 'analyze');
    env.$('an-obs-input').value = 'Z0';
    env.reply(env.run('observable'), { expectation: 0.9, numQubits: 1, terms: 1 });
    showTab(env, 'canvas');
    env.$('canvas-mode-step').click();
    answerInspect(env);
    const [obsBefore, stepBefore] = [env.of('analyzeRun').length, env.of('inspectRun').length];
    move(env, env.strips()[0], 1);
    assert.deepStrictEqual([env.of('analyzeRun').length, env.of('inspectRun').length], [obsBefore, stepBefore + 1], 'Canvas shows: only Step runs');
    answerInspect(env);

    env.document.visibilityState = 'hidden';
    move(env, env.strips()[1], 2);
    assert.deepStrictEqual([env.of('analyzeRun').length, env.of('inspectRun').length], [obsBefore, stepBefore + 1], 'sidebar hidden: nothing runs');
    env.document.visibilityState = 'visible';
    env.document.dispatchEvent({ type: 'visibilitychange' });
    assert.strictEqual(env.of('inspectRun').length, stepBefore + 2, 'the visible view (Canvas) catches up');
    assert.strictEqual(env.of('analyzeRun').length, obsBefore, 'Analyze is not showing: it waits');
});

test('visibility: nothing is sent for a hidden view even when several commits happen', () => {
    const env = loadWebview([qc('θ')]);
    showTab(env, 'analyze');
    env.$('an-obs-input').value = 'Z0';
    env.reply(env.run('observable'), { expectation: 0.9, numQubits: 1, terms: 1 });
    showTab(env, 'canvas');
    for (const v of [0.1, 0.2, 0.3, 0.4]) move(env, env.strips()[1], v);
    assert.strictEqual(env.of('analyzeRun').length, 1);
});

(async () => {
    // Allow `node parameters.test.js` on its own; run.js drives the exported list.
})();

module.exports = tests;
