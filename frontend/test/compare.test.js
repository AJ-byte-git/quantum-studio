'use strict';
/**
 * Compare card and the Optimize self-check line (V2-F6): the wording model (compare-model.js) and the
 * cards running in the fake DOM with the real media/*.js scripts (circuit-views, params, analyze).
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createEnvironment } = require('./fake-dom');
const C = require('../media/compare-model.js');

const MEDIA = path.join(__dirname, '..', 'media');
const URI = 'file:///a.py';
const PI = Math.PI;

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ═══ Wording model ══════════════════════════════════════════════════════════

test('defaultPair: A = the selected circuit, B = the next one (wrapping); null below two circuits', () => {
    assert.deepStrictEqual(C.defaultPair(['a', 'b', 'c'], 'a'), { a: 'a', b: 'b' });
    assert.deepStrictEqual(C.defaultPair(['a', 'b', 'c'], 'b'), { a: 'b', b: 'c' });
    assert.deepStrictEqual(C.defaultPair(['a', 'b', 'c'], 'c'), { a: 'c', b: 'a' });
    assert.deepStrictEqual(C.defaultPair(['a', 'b'], 'zzz'), { a: 'a', b: 'b' }, 'an unknown selection falls back to the first');
    assert.strictEqual(C.defaultPair(['only'], 'only'), null);
    assert.strictEqual(C.defaultPair([], null), null);
    assert.deepStrictEqual(C.validPair(['a', 'b'], 'b', 'a'), { a: 'b', b: 'a' });
    assert.strictEqual(C.validPair(['a', 'b'], 'a', 'gone'), null);
});

test('describe: equivalent, different with a fidelity, and different sizes', () => {
    let d = C.describe({ equivalent: true, processFidelity: 1, numQubits: [2, 2], measurementsIgnored: false });
    assert.deepStrictEqual([d.kind, d.icon, d.headline], ['ok', 'pass', 'Equivalent (up to global phase)']);
    assert.deepStrictEqual(d.extra, []);
    assert.strictEqual(d.details, 'Process fidelity 1.000000 · exact, ideal');

    d = C.describe({ equivalent: false, processFidelity: 0.73, numQubits: [1, 1], measurementsIgnored: true });
    assert.deepStrictEqual([d.kind, d.icon, d.headline], ['bad', 'error', 'Different · process fidelity 0.7300']);
    assert.strictEqual(d.details, 'Process fidelity 0.730000 · exact, ideal · measurements ignored');

    d = C.describe({ equivalent: false, processFidelity: 0, numQubits: [1, 1] });
    assert.strictEqual(d.headline, 'Different · process fidelity 0.0000');

    d = C.describe({ equivalent: false, processFidelity: null, numQubits: [3, 2], reason: 'A has 3 qubits, B has 2 qubits' });
    assert.deepStrictEqual([d.kind, d.headline], ['bad', 'Different: A has 3 qubits, B has 2 qubits']);
    assert.ok(!d.headline.includes('fidelity'));
});

test('describe: a global phase difference is spelled as a multiple of π', () => {
    const d = C.describe({ equivalent: true, processFidelity: 1, globalPhaseDiff: PI / 2 });
    assert.deepStrictEqual(d.extra, ['Global phase differs by π/2']);
    assert.deepStrictEqual(C.describe({ equivalent: true, processFidelity: 1, globalPhaseDiff: -PI / 4 }).extra, ['Global phase differs by π/4']);
    assert.deepStrictEqual(C.describe({ equivalent: true, processFidelity: 1, globalPhaseDiff: PI }).extra, ['Global phase differs by π']);
    assert.deepStrictEqual(C.describe({ equivalent: true, processFidelity: 1 }).extra, [], 'no phase field: no line');
});

test('formatPhase: small multiples of π, else radians', () => {
    assert.strictEqual(C.formatPhase(PI / 2), 'π/2');
    assert.strictEqual(C.formatPhase(3 * PI / 4), '3π/4');
    assert.strictEqual(C.formatPhase(PI / 6), 'π/6');
    assert.strictEqual(C.formatPhase(2 * PI / 3), '2π/3');
    assert.strictEqual(C.formatPhase(0.25), '0.2500 rad');
    assert.strictEqual(C.formatPhase(NaN), '—');
});

test('formatFidelity: a fidelity below 1 never rounds up to 1.0000', () => {
    assert.strictEqual(C.formatFidelity(0.73), '0.7300');
    assert.strictEqual(C.formatFidelity(1), '1.0000');
    assert.strictEqual(C.formatFidelity(0.99999999, 4), '>0.9999');
    assert.strictEqual(C.formatFidelity(0.99999999, 6), '>0.999999');
    assert.strictEqual(C.formatFidelity(0.9999000001, 4), '0.9999');
    assert.strictEqual(C.formatFidelity(undefined), '—');
    const d = C.describe({ equivalent: false, processFidelity: 0.99999999 });
    assert.strictEqual(d.headline, 'Different · process fidelity >0.9999', 'Different never reads 1.0000');
});

test('selfCheckLine: preserved, changed (with the fidelity), skipped (with the reason), and absent', () => {
    assert.deepStrictEqual(C.selfCheckLine({ status: 'preserved' }), { kind: 'ok', icon: 'pass', text: 'Behaviour preserved' });
    assert.deepStrictEqual(C.selfCheckLine({ status: 'changed', processFidelity: 0.98 }),
        { kind: 'bad', icon: 'error', text: 'Behaviour changed (fidelity 0.9800)' });
    assert.strictEqual(C.selfCheckLine({ status: 'changed' }).text, 'Behaviour changed');
    assert.deepStrictEqual(C.selfCheckLine({ status: 'skipped', reason: 'more than 10 qubits' }),
        { kind: 'skipped', icon: 'info', text: 'Self-check skipped: more than 10 qubits' });
    assert.strictEqual(C.selfCheckLine({ status: 'skipped' }).text, 'Self-check skipped');
    assert.strictEqual(C.selfCheckLine(undefined), null, 'an older runner sends none');
    assert.strictEqual(C.selfCheckLine({ status: 'weird' }), null);
});

// ═══ The cards in the fake DOM ══════════════════════════════════════════════

const SOURCES = ['circuit-views.js', 'params-model.js', 'observable-parser.js', 'sweep-chart.js', 'compare-model.js', 'param-strip.js', 'analyze.js',
    'inspector-model.js', 'inspector.js'].map(f => fs.readFileSync(path.join(MEDIA, f), 'utf8'));

const circuit = (name, ...parameters) => ({ name, num_qubits: 1, num_gates: 1, textDraw: name + ': H', lines: [{ line: 3, callLines: [3] }],
    drawingMap: [{ index: 0, spans: [{ row: 0, colStart: 0, colEnd: 2 }] }], parameters: parameters.map(p => ({ name: p })) });

function fakeTimers() {
    const queue = [];
    return {
        setTimeout: fn => queue.push(fn), clearTimeout: id => { if (id) queue[id - 1] = null; },
        setInterval: () => 0, clearInterval: () => {}, fire() { queue.splice(0).forEach(fn => fn && fn()); },
    };
}

/** `selected`: the shared selection (the store itself picks the file's LAST circuit after an extraction). */
function load(circuits, selected) {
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
    env.send({ type: 'activeFile', uri: URI, fileName: 'a.py', isQuantum: true, framework: 'qiskit', config: { maxQubits: 25, maxGates: 100 } });
    env.send({ type: 'extractStart', requestId: 1, uri: URI, version: 1 });
    env.send({ type: 'extractResult', requestId: 1, uri: URI, version: 1, circuits, elapsedMs: 5 });
    env.$ = id => env.byId.get(id) || env.document.getElementById(id);
    if (selected !== false) env.window.circuitStore.select(selected || circuits[0].name);
    env.$('an-shots').value = '1000';
    env.$('an-noise-model').value = 'depolarizing';
    env.$('an-noise-p').value = '0.01';
    env.timers = timers;
    env.store = env.window.paramStore;
    env.of = type => env.posted.filter(m => m.type === type);
    env.analyze = env.$('analyze-content');
    env.node = id => env.analyze.find(n => n.attrs && n.attrs.id === id)[0];
    env.section = op => env.analyze.find(n => n.attrs && n.attrs['data-op'] === op)[0];
    env.byClass = (root, cls) => root.find(n => typeof n.className === 'string' && n.className.split(/\s+/).includes(cls));
    env.fire = (node, type, ev) => (node.handlers[type] || []).forEach(h => h(Object.assign({ target: node, preventDefault() {} }, ev)));
    env.runs = op => env.of('analyzeRun').filter(m => m.op === op);
    env.check = () => { env.byClass(env.section('equivalence'), 'analyze-run')[0].click(); return env.runs('equivalence').slice(-1)[0]; };
    env.reply = (req, result, ok) => env.send(ok === false
        ? { type: 'analyzeResult', requestId: req.requestId, op: req.op, ok: false, error: result.error, code: result.code }
        : { type: 'analyzeResult', requestId: req.requestId, op: req.op, ok: true, result, meta: {} });
    env.pick = (id, value) => { const s = env.node(id); s.value = value; env.fire(s, 'change'); };
    return env;
}

const EQUIVALENT = { equivalent: true, processFidelity: 1, numQubits: [1, 1], measurementsIgnored: false };
const resultText = env => env.byClass(env.section('equivalence'), 'analyze-results')[0].textContent;
const noticeOf = (env, op) => env.byClass(env.section(op), 'param-changed')[0];
const disabled = env => env.byClass(env.section('equivalence'), 'analyze-run')[0].disabled;

test('Compare is card 6: after Observable, with Check', () => {
    const env = load([circuit('a'), circuit('b')]);
    const ops = env.analyze.find(n => n.attrs && n.attrs['data-op']).map(n => n.attrs['data-op']);
    assert.deepStrictEqual(ops, ['simulate', 'statevector', 'noise', 'optimize', 'observable', 'equivalence']);
    // V2-T X-1: the title sits in the header's toggle button (which also holds the result-ready dot).
    assert.strictEqual(env.byClass(env.section('equivalence').find(n => n.tagName === 'H2')[0], 'card-title')[0].textContent, 'Compare');
    assert.strictEqual(env.byClass(env.section('equivalence'), 'analyze-run')[0].textContent, 'Check');
});

test('Compare: the dropdowns list the file\'s circuits; defaults A = selected, B = next', () => {
    const env = load([circuit('a'), circuit('b'), circuit('c')], false);
    assert.strictEqual(env.window.circuitStore.getSelectedName(), 'c', 'the store selects the last circuit by itself');
    assert.deepStrictEqual([env.node('an-cmp-a').value, env.node('an-cmp-b').value], ['c', 'a'], 'A = selected, B = next (wrapping)');
    env.window.circuitStore.select('a');
    const options = id => env.node(id).children.map(o => o.textContent);
    assert.deepStrictEqual(options('an-cmp-a'), ['a', 'b', 'c']);
    assert.deepStrictEqual(options('an-cmp-b'), ['a', 'b', 'c']);
    assert.deepStrictEqual([env.node('an-cmp-a').value, env.node('an-cmp-b').value], ['a', 'b']);
    assert.strictEqual(env.byClass(env.section('equivalence'), 'cmp-none')[0].hidden, true);
    assert.strictEqual(disabled(env), false);
    // the shared selection moves A (and B follows as the next one)
    env.window.circuitStore.select('b');
    assert.deepStrictEqual([env.node('an-cmp-a').value, env.node('an-cmp-b').value], ['b', 'c']);
    env.window.circuitStore.select('c');
    assert.deepStrictEqual([env.node('an-cmp-a').value, env.node('an-cmp-b').value], ['c', 'a']);
});

test('Compare: one circuit → "Add a second circuit to compare", dropdowns hidden, Check disabled, nothing sent', () => {
    const env = load([circuit('only')]);
    const hint = env.byClass(env.section('equivalence'), 'cmp-none')[0];
    assert.strictEqual(hint.hidden, false);
    assert.strictEqual(hint.textContent, 'Add a second circuit to compare');
    assert.strictEqual(disabled(env), true);
    assert.strictEqual(env.byClass(env.section('equivalence'), 'analyze-results')[0].hidden, true, 'no placeholder next to the hint');
    env.byClass(env.section('equivalence'), 'analyze-run')[0].click();
    assert.strictEqual(env.runs('equivalence').length, 0);
    env.byClass(env.section('equivalence'), 'control-row').forEach(row => assert.strictEqual(row.hidden, true));
});

test('Compare: Check sends circuitA and circuitB; the running state, Cancel after 2 s, then the result', () => {
    const env = load([circuit('a'), circuit('b')]);
    const req = env.check();
    assert.strictEqual(req.type, 'analyzeRun');
    assert.strictEqual(req.params.circuitA, 'a');
    assert.strictEqual(req.params.circuitB, 'b');
    assert.strictEqual('parameterValues' in req.params, false, 'no parameters, none sent');
    const btn = env.byClass(env.section('equivalence'), 'analyze-run')[0];
    assert.strictEqual(btn.textContent, 'Running…');
    assert.strictEqual(btn.disabled, true);
    const cancel = env.byClass(env.section('equivalence'), 'analyze-cancel')[0];
    assert.strictEqual(cancel.hidden, true);
    env.timers.fire();   // the 2 s timer
    assert.strictEqual(cancel.hidden, false, 'Cancel shows after 2 s');
    env.reply(req, EQUIVALENT);
    assert.strictEqual(btn.textContent, 'Check');
    assert.strictEqual(btn.disabled, false);
    assert.strictEqual(cancel.hidden, true);
    assert.ok(resultText(env).includes('Equivalent (up to global phase)'));
    const box = env.byClass(env.section('equivalence'), 'compare-result')[0];
    assert.ok(box.className.includes('is-ok'));
    assert.ok(env.byClass(box, 'codicon-pass').length, 'the pass icon');
});

test('Compare: a different result shows the fidelity; different sizes show the reason, no fidelity', () => {
    const env = load([circuit('a'), circuit('b')]);
    env.reply(env.check(), { equivalent: false, processFidelity: 0.73, numQubits: [1, 1], measurementsIgnored: false });
    assert.ok(resultText(env).includes('Different · process fidelity 0.7300'), resultText(env));
    assert.ok(resultText(env).includes('0.730000'), 'six decimals in the details');
    const box = env.byClass(env.section('equivalence'), 'compare-result')[0];
    assert.ok(box.className.includes('is-bad'));
    assert.ok(env.byClass(box, 'codicon-error').length);
    env.reply(env.check(), { equivalent: false, processFidelity: null, numQubits: [3, 2], reason: 'A has 3 qubits, B has 2 qubits', measurementsIgnored: false });
    assert.ok(resultText(env).includes('Different: A has 3 qubits, B has 2 qubits'), resultText(env));
    assert.ok(!resultText(env).includes('fidelity 0'), 'no fidelity for different sizes');
});

test('Compare: a phase difference is shown as a second line', () => {
    const env = load([circuit('a'), circuit('b')]);
    env.reply(env.check(), Object.assign({}, EQUIVALENT, { globalPhaseDiff: PI / 2 }));
    assert.ok(resultText(env).includes('Global phase differs by π/2'), resultText(env));
});

test('Compare: errors use the card\'s error box (RUNNER_BUSY wording, mid-circuit message, limit)', () => {
    const env = load([circuit('a'), circuit('b')]);
    const error = () => env.byClass(env.section('equivalence'), 'analyze-error')[0];
    env.reply(env.check(), { error: 'Runner busy, try again.', code: 'RUNNER_BUSY' }, false);
    assert.strictEqual(error().textContent, 'Runner busy, try again.');
    env.reply(env.check(), { error: 'Compare needs circuits without mid-circuit measurement (line 6).', code: 'VALIDATION_ERROR' }, false);
    assert.ok(error().textContent.includes('mid-circuit measurement (line 6)'));
    env.reply(env.check(), { error: 'Compare is limited to 10 qubits (circuit A has 11).', code: 'LIMIT_EXCEEDED' }, false);
    assert.ok(error().textContent.includes('limited to 10 qubits'));
    env.reply(env.check(), { error: 'x', code: 'RUNNER_UNAVAILABLE' }, false);
    assert.ok(env.byClass(env.section('equivalence'), 'error-hint').length, 'the docker hint');
    assert.strictEqual(env.byClass(env.section('equivalence'), 'analyze-run')[0].disabled, false, 'Check is usable again after an error');
});

test('Compare: Cancel posts analyzeCancel; the card shows Cancelled', () => {
    const env = load([circuit('a'), circuit('b')]);
    const req = env.check();
    env.timers.fire();
    env.byClass(env.section('equivalence'), 'link-btn')[0].click();
    const cancel = env.of('analyzeCancel').slice(-1)[0];
    assert.strictEqual(cancel.requestId, req.requestId);
    env.send({ type: 'analyzeCancelled', requestId: req.requestId, op: 'equivalence' });
    assert.ok(resultText(env).includes('Cancelled'));
});

test('Compare: changing a dropdown clears the result and cancels a run in flight', () => {
    const env = load([circuit('a'), circuit('b'), circuit('c')]);
    env.reply(env.check(), EQUIVALENT);
    assert.ok(resultText(env).includes('Equivalent'));
    env.pick('an-cmp-b', 'c');
    assert.ok(!resultText(env).includes('Equivalent'), 'the result belonged to the old pair');
    assert.ok(resultText(env).includes('Choose two circuits'));
    const req = env.check();
    assert.deepStrictEqual([req.params.circuitA, req.params.circuitB], ['a', 'c'], 'the new choice is what is sent');
    env.pick('an-cmp-a', 'b');
    assert.strictEqual(env.of('analyzeCancel').slice(-1)[0].requestId, req.requestId, 'the run in flight is cancelled');
    assert.strictEqual(env.byClass(env.section('equivalence'), 'analyze-run')[0].textContent, 'Check');
    assert.deepStrictEqual([env.check().params.circuitA, env.runs('equivalence').slice(-1)[0].params.circuitB], ['b', 'c']);
});

test('Compare: the same circuit may be chosen twice', () => {
    const env = load([circuit('a'), circuit('b')]);
    env.pick('an-cmp-b', 'a');
    const req = env.check();
    assert.deepStrictEqual([req.params.circuitA, req.params.circuitB], ['a', 'a']);
});

test('Compare: the user\'s choice survives a re-extraction while both circuits still exist; a vanished one resets to the defaults', () => {
    const env = load([circuit('a'), circuit('b'), circuit('c')]);
    env.pick('an-cmp-a', 'c');
    env.pick('an-cmp-b', 'b');
    env.send({ type: 'extractStart', requestId: 2, uri: URI, version: 2 });
    env.send({ type: 'extractResult', requestId: 2, uri: URI, version: 2, circuits: [circuit('a'), circuit('b'), circuit('c')], elapsedMs: 5 });
    assert.deepStrictEqual([env.node('an-cmp-a').value, env.node('an-cmp-b').value], ['c', 'b']);
    env.send({ type: 'extractStart', requestId: 3, uri: URI, version: 3 });
    env.send({ type: 'extractResult', requestId: 3, uri: URI, version: 3, circuits: [circuit('a'), circuit('b')], elapsedMs: 5 });
    assert.deepStrictEqual([env.node('an-cmp-a').value, env.node('an-cmp-b').value], ['a', 'b']);
    assert.deepStrictEqual(env.node('an-cmp-a').children.map(o => o.textContent), ['a', 'b']);
});

test('Compare: circuit names are inserted as text (a name that looks like markup stays text)', () => {
    const env = load([circuit('<b>x</b>'), circuit('b')]);
    assert.strictEqual(env.node('an-cmp-a').children[0].textContent, '<b>x</b>');
    assert.strictEqual(env.node('an-cmp-a').children[0].children.length, 0);
});

test('Compare: parameters — both circuits get the stored values, the same name one value, sent with the request', () => {
    const env = load([circuit('a', 't'), circuit('b', 't', 'u')]);
    const slider = n => env.byClass(env.analyze, 'param-number')[n];
    // the strip belongs to the selected circuit (a): t
    const [number] = env.byClass(env.analyze, 'param-number');
    number.value = '1.5';
    env.fire(number, 'keydown', { key: 'Enter' });
    const req = env.check();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(req.params.parameterValues)), { t: 1.5, u: 0 }, 'a\'s t wins; b\'s u comes from its own (default) value');
    assert.ok(slider);
});

test('Compare: a parameter slider move marks the result "Parameters changed. Run again" and never re-runs', () => {
    const env = load([circuit('a', 't'), circuit('b', 't')]);
    assert.strictEqual(noticeOf(env, 'equivalence').hidden, true, 'no notice before a check');
    env.reply(env.check(), EQUIVALENT);
    assert.strictEqual(noticeOf(env, 'equivalence').hidden, true);
    const [number] = env.byClass(env.analyze, 'param-number');
    number.value = '2';
    env.fire(number, 'keydown', { key: 'Enter' });
    assert.strictEqual(noticeOf(env, 'equivalence').hidden, false);
    assert.strictEqual(noticeOf(env, 'equivalence').textContent, 'Parameters changed. Run again');
    env.timers.fire();
    assert.strictEqual(env.runs('equivalence').length, 1, 'no automatic re-run (heavy op)');
    number.value = '0';
    env.fire(number, 'keydown', { key: 'Enter' });
    assert.strictEqual(noticeOf(env, 'equivalence').hidden, true, 'back to the values it was checked with');
    number.value = '2';
    env.fire(number, 'keydown', { key: 'Enter' });
    env.check();
    assert.strictEqual(noticeOf(env, 'equivalence').hidden, true, 'checking again clears it');
});

test('Compare: circuits without parameters never show the notice', () => {
    const env = load([circuit('a'), circuit('b')]);
    env.reply(env.check(), EQUIVALENT);
    assert.strictEqual(noticeOf(env, 'equivalence').hidden, true);
});

test('Compare: UNBOUND_PARAMETERS from the runner is shown plainly', () => {
    const env = load([circuit('a'), circuit('b')]);
    env.reply(env.check(), { error: 'This circuit has unbound parameters: u', code: 'UNBOUND_PARAMETERS' }, false);
    assert.ok(env.byClass(env.section('equivalence'), 'analyze-error')[0].textContent.includes('unbound parameters: u'));
});

test('Compare: a result is cleared when the shared circuit selection changes (like every card)', () => {
    const env = load([circuit('a'), circuit('b')]);
    env.reply(env.check(), EQUIVALENT);
    env.window.circuitStore.select('b');
    assert.ok(resultText(env).includes('Choose two circuits'));
    assert.deepStrictEqual([env.node('an-cmp-a').value, env.node('an-cmp-b').value], ['b', 'a']);
});

// ── Optimize self-check line ────────────────────────────────────────────────

const OPT = { level: 2, basisGates: ['rz', 'sx', 'x', 'cx'], before: { depth: 4, gates: 6 }, after: { depth: 2, gates: 3 } };
const optimizeText = env => env.byClass(env.section('optimize'), 'analyze-results')[0];
const runOptimize = env => { env.byClass(env.section('optimize'), 'analyze-run')[0].click(); return env.runs('optimize').slice(-1)[0]; };

test('Optimize: "Behaviour preserved" under the before/after table', () => {
    const env = load([circuit('a')]);
    env.reply(runOptimize(env), Object.assign({}, OPT, { selfCheck: { status: 'preserved' } }));
    const line = env.byClass(env.section('optimize'), 'selfcheck-line')[0];
    assert.strictEqual(line.textContent, 'Behaviour preserved');
    assert.ok(line.className.includes('is-ok'));
    assert.ok(env.byClass(line, 'codicon-pass').length);
    // it sits after the table rows (Depth, Gates) and before the caption
    const kids = optimizeText(env).children.map(c => c.className.split(' ')[0]);
    assert.deepStrictEqual(kids, ['opt-row', 'opt-row', 'selfcheck-line', 'analyze-caption']);
});

test('Optimize: "Behaviour changed (fidelity 0.9800)" is shown plainly, in the error style', () => {
    const env = load([circuit('a')]);
    env.reply(runOptimize(env), Object.assign({}, OPT, { selfCheck: { status: 'changed', processFidelity: 0.98 } }));
    const line = env.byClass(env.section('optimize'), 'selfcheck-line')[0];
    assert.strictEqual(line.textContent, 'Behaviour changed (fidelity 0.9800)');
    assert.ok(line.className.includes('is-bad'));
    assert.ok(env.byClass(line, 'codicon-error').length);
});

test('Optimize: a skipped check gives its reason; an older runner (no selfCheck) shows no line', () => {
    const env = load([circuit('a')]);
    env.reply(runOptimize(env), Object.assign({}, OPT, { selfCheck: { status: 'skipped', reason: 'more than 10 qubits' } }));
    const line = env.byClass(env.section('optimize'), 'selfcheck-line')[0];
    assert.strictEqual(line.textContent, 'Self-check skipped: more than 10 qubits');
    assert.ok(line.className.includes('is-skipped'));
    env.reply(runOptimize(env), OPT);
    assert.strictEqual(env.byClass(env.section('optimize'), 'selfcheck-line').length, 0);
    assert.ok(optimizeText(env).textContent.includes('Depth'), 'the rest of the result is unchanged');
});

test('Optimize: the self-check text is inserted as text (a reason that looks like markup stays text)', () => {
    const env = load([circuit('a')]);
    env.reply(runOptimize(env), Object.assign({}, OPT, { selfCheck: { status: 'skipped', reason: '<img src=x onerror=alert(1)>' } }));
    const line = env.byClass(env.section('optimize'), 'selfcheck-line')[0];
    assert.strictEqual(line.textContent, 'Self-check skipped: <img src=x onerror=alert(1)>');
    assert.strictEqual(line.find(n => n.tagName === 'IMG').length, 0);
});

test('Optimize: the stale notice still works with the self-check line', () => {
    const env = load([circuit('a', 't')]);
    env.reply(runOptimize(env), Object.assign({}, OPT, { selfCheck: { status: 'preserved' } }));
    const [number] = env.byClass(env.analyze, 'param-number');
    number.value = '1';
    env.fire(number, 'keydown', { key: 'Enter' });
    assert.strictEqual(noticeOf(env, 'optimize').hidden, false);
});

module.exports = tests;
