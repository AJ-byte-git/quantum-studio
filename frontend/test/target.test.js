'use strict';
/**
 * The Analyze Target switch (V2-F5): the wording and map model (target-model.js), the SVG map (device-map.js),
 * TargetStorage, CircuitExtractorService.devices(), and the cards running in the fake DOM with the real
 * media/*.js scripts: the selector, what each card sends and shows, the "stays ideal" notes, the stale notice.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createEnvironment } = require('./fake-dom');
const T = require('../media/target-model.js');
const DMap = require('../media/device-map.js');

const MEDIA = path.join(__dirname, '..', 'media');
const OUT = path.join(__dirname, '..', '..', 'out', 'services');
const URI = 'file:///a.py';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const plain = x => JSON.parse(JSON.stringify(x));   // objects made inside the vm realm differ in prototype

// ── fixtures ────────────────────────────────────────────────────────────────

const DEVICES = [
    { name: 'fake_manila', numQubits: 5, nativeGates: ['cx', 'id', 'rz', 'sx', 'x'], twoQubitGate: 'cx', snapshotDate: '2024-05-27', family: 'Falcon r5.11' },
    { name: 'fake_perth', numQubits: 7, nativeGates: ['cx', 'id', 'rz', 'sx', 'x'], twoQubitGate: 'cx', snapshotDate: '2024-05-27', family: 'Falcon r5.11' },
    { name: 'fake_hanoi', numQubits: 27, nativeGates: ['cx', 'id', 'rz', 'sx', 'x'], twoQubitGate: 'cx', snapshotDate: '2025-02-26', family: 'Falcon r5.11' },
    { name: 'fake_brisbane', numQubits: 127, nativeGates: ['ecr', 'id', 'rz', 'sx', 'x'], twoQubitGate: 'ecr', snapshotDate: '2025-02-26', family: 'Eagle r3' },
    { name: 'fake_fez', numQubits: 156, nativeGates: ['cz', 'id', 'rz', 'sx', 'x'], twoQubitGate: 'cz', snapshotDate: '2025-02-26', family: 'Heron r2' },
];

/** A chip that is one long line of `n` qubits, with qubits `used` in use and one unusable link. */
function lineMap(n, used) {
    const edges = [];
    for (let i = 0; i + 1 < n; i++) edges.push([i, i + 1, i === 20 ? 1 : 0]);
    return {
        qubits: Array.from({ length: n }, (_, i) => ({ id: i, x: i, y: 0 })),
        edges,
        used: { qubits: used, edges: used.slice(1).map((q, i) => [used[i], q]) },
    };
}

function deviceBlock(over) {
    return Object.assign({
        name: 'fake_brisbane', numQubits: 127, layout: [10, 11], swaps: 0, depth: 11, idealDepth: 8,
        nativeOps: { ecr: 1, rz: 5, sx: 4, measure: 2, barrier: 1 },
        summary: { swaps: 0, idealDepth: 8, deviceDepth: 11, idealTwoQubitGates: 1, deviceTwoQubitGates: 1, idealGates: 4, deviceGates: 12, nonAdjacentPairs: [] },
    }, over || {});
}

function detailsBlock() {
    return {
        device: { name: 'fake_brisbane', numQubits: 127, family: 'Eagle r3', snapshotDate: '2025-02-26', twoQubitGate: 'ecr' },
        nativeGates: ['ecr', 'id', 'rz', 'sx', 'x'],
        layout: [{ virtual: 0, physical: 10, readoutError: 0.028, t1Us: 237.4, t2Us: 49.4 }, { virtual: 1, physical: 11, readoutError: 0.0071, t1Us: 120, t2Us: 80.5 }],
        activeQubits: [{ physical: 10, readoutError: 0.028 }, { physical: 11, readoutError: 0.0071 }, { physical: 12, readoutError: 0.011 }],
        edges: [{ a: 10, b: 11, error: 0.0074, unusable: false }, { a: 20, b: 21, error: 1, unusable: true }],
    };
}

const SIM_DEVICE = {
    shots: 1000, numClbits: 2, counts: { '00': 500, '11': 500 }, measurementsAdded: true,
    deviceCounts: { '00': 470, '11': 460, '01': 40, '10': 30 }, hellingerFidelity: 0.93,
    device: deviceBlock(), map: lineMap(40, [10, 11]), details: detailsBlock(),
};
const NOISE_DEVICE = {
    model: 'device', shots: 1000, ideal: { '00': 500, '11': 500 }, noisy: { '00': 470, '11': 460, '01': 40, '10': 30 },
    hellingerFidelity: 0.93, measurementsAdded: false, basisGates: ['ecr', 'id', 'rz', 'sx', 'x'],
    device: deviceBlock(), map: lineMap(40, [10, 11]), details: detailsBlock(),
};
const OPT_DEVICE = {
    level: 2, basisGates: ['ecr', 'id', 'rz', 'sx', 'x'],
    before: { depth: 4, gates: 9, twoQubitGates: 3, ops: {} }, after: { depth: 12, gates: 31, twoQubitGates: 9, ops: {} },
    selfCheck: { status: 'preserved' },
    device: deviceBlock({ layout: [10, 11, 12, 13], swaps: 6, depth: 12, idealDepth: 4,
        summary: { swaps: 6, idealDepth: 4, deviceDepth: 12, idealTwoQubitGates: 3, deviceTwoQubitGates: 9, idealGates: 9, deviceGates: 31, nonAdjacentPairs: [[0, 3]] } }),
    map: lineMap(40, [10, 11, 12, 13]), details: detailsBlock(),
};

// ═══ target-model.js ════════════════════════════════════════════════════════

test('normalizeDevices keeps well-formed entries only; deviceLabel and the option value', () => {
    const list = T.normalizeDevices([...DEVICES, { name: '../x', numQubits: 5 }, { name: 'ok', numQubits: 0 }, null, { numQubits: 3 }, { name: 'fake_a', numQubits: 2.5 }]);
    assert.deepStrictEqual(list.map(d => d.name), DEVICES.map(d => d.name));
    assert.deepStrictEqual(T.normalizeDevices('nope'), []);
    assert.strictEqual(T.deviceLabel(DEVICES[3]), 'fake_brisbane · 127 qubits');
    assert.strictEqual(T.deviceLabel({ name: 'fake_x', numQubits: 1 }), 'fake_x · 1 qubit');
    assert.strictEqual(T.valueOf(T.IDEAL), 'ideal');
    assert.strictEqual(T.valueOf({ type: 'device', name: 'fake_fez' }), 'device:fake_fez');
    assert.deepStrictEqual(plain(T.fromValue('device:fake_fez')), { type: 'device', name: 'fake_fez' });
    assert.deepStrictEqual(plain(T.fromValue('device:../etc')), { type: 'ideal' });
    assert.deepStrictEqual(plain(T.fromValue('anything')), { type: 'ideal' });
    assert.deepStrictEqual(plain(T.sanitizeTarget({ type: 'device', name: 'a b' })), { type: 'ideal' });
    assert.deepStrictEqual(plain(T.sanitizeTarget(null)), { type: 'ideal' });
});

test('requestTarget / targetKey: Simulation, Optimize and Noise\'s Device model use the device; nothing else does', () => {
    const dev = { type: 'device', name: 'fake_manila' };
    assert.deepStrictEqual(T.requestTarget('simulate', dev), dev);
    assert.deepStrictEqual(T.requestTarget('optimize', dev), dev);
    assert.deepStrictEqual(T.requestTarget('noise', dev, 'device'), dev);
    assert.strictEqual(T.requestTarget('noise', dev, 'depolarizing'), undefined, 'the other noise models ignore the target');
    ['statevector', 'observable', 'sweep', 'equivalence'].forEach(op => assert.strictEqual(T.requestTarget(op, dev), undefined, op));
    assert.strictEqual(T.requestTarget('simulate', T.IDEAL), undefined);
    assert.strictEqual(T.targetKey('simulate', dev), 'device:fake_manila');
    assert.strictEqual(T.targetKey('noise', dev, 'readout'), '');
    assert.strictEqual(T.targetKey('simulate', T.IDEAL), '');
    assert.deepStrictEqual(T.APPLIES_TO.slice(), ['simulate', 'noise', 'optimize']);
});

test('checkShots: 2,000 with a device, no extra rule for the ideal simulator', () => {
    assert.strictEqual(T.checkShots(2000, { type: 'device', name: 'x' }), null);
    assert.strictEqual(T.checkShots(2001, { type: 'device', name: 'x' }), 'Device runs are limited to 2,000 shots.');
    assert.strictEqual(T.checkShots(100000, T.IDEAL), null);
});

test('TargetStore: devices arrive, a remembered device comes back once listed, an unknown one is refused', () => {
    const s = new T.TargetStore();
    const changes = [], saved = [];
    s.onChange(t => changes.push(T.valueOf(t)));
    s.onPersist(t => saved.push(T.valueOf(t)));
    assert.strictEqual(s.devices(), null);
    s.load({ type: 'device', name: 'fake_hanoi' });                   // before the list: it waits
    assert.strictEqual(s.isDevice(), false);
    s.setDevices(DEVICES);
    assert.strictEqual(T.valueOf(s.selected()), 'device:fake_hanoi', 'the remembered device is back');
    assert.strictEqual(s.deviceInfo().numQubits, 27);
    assert.deepStrictEqual(saved, [], 'restoring is not a user choice: nothing is saved');
    assert.strictEqual(s.select({ type: 'device', name: 'fake_nope' }), false);
    assert.strictEqual(T.valueOf(s.selected()), 'device:fake_hanoi');
    assert.strictEqual(s.select({ type: 'device', name: 'fake_fez' }), true);
    assert.strictEqual(s.select({ type: 'device', name: 'fake_fez' }), true);
    assert.strictEqual(s.select(T.IDEAL), true);
    assert.deepStrictEqual(saved, ['device:fake_fez', 'ideal'], 'only real changes are saved');
    assert.deepStrictEqual(changes.slice(-2), ['device:fake_fez', 'ideal']);
});

test('TargetStore: a device the list no longer has falls back to ideal; an error does too; load after the list works', () => {
    const s = new T.TargetStore();
    s.setDevices(DEVICES);
    s.select({ type: 'device', name: 'fake_fez' });
    s.setDevices(DEVICES.slice(0, 2));
    assert.strictEqual(s.isDevice(), false, 'fez vanished');
    s.load({ type: 'device', name: 'fake_perth' });
    assert.strictEqual(T.valueOf(s.selected()), 'device:fake_perth', 'a list that is already here confirms at once');
    s.load({ type: 'device', name: 'fake_gone' });
    assert.strictEqual(T.valueOf(s.selected()), 'device:fake_perth', 'an unknown remembered device changes nothing');
    s.setDevicesError('backend down');
    assert.strictEqual(s.error(), 'backend down');
    assert.strictEqual(s.isDevice(), false);
    assert.strictEqual(s.devices(), null);
    assert.strictEqual(s.select({ type: 'device', name: 'fake_perth' }), false, 'no list, no device');
});

test('describePairs / formatTimes', () => {
    assert.strictEqual(T.describePairs([[0, 3]]), 'qubits 0 and 3');
    assert.strictEqual(T.describePairs([[0, 3], [1, 2]]), 'qubits 0 and 3, 1 and 2');
    assert.strictEqual(T.describePairs([[0, 3], [1, 2], [2, 4], [0, 5]]), 'qubits 0 and 3, 1 and 2 and 2 more pairs');
    assert.strictEqual(T.describePairs([[0, 3], [1, 2], [2, 4]]), 'qubits 0 and 3, 1 and 2 and 1 more pair');
    assert.strictEqual(T.describePairs([]), '');
    assert.strictEqual(T.formatTimes(3), '3×');
    assert.strictEqual(T.formatTimes(2.54), '2.5×');
    assert.strictEqual(T.formatTimes(12.4), '12×');
    assert.strictEqual(T.formatTimes(NaN), '—');
});

test('summarize: SWAPs and why, how much deeper, noisier; none needed; fits', () => {
    const s = T.summarize(OPT_DEVICE.device);
    assert.strictEqual(s.kind, 'swaps');
    assert.strictEqual(s.headline, "Needed 6 SWAPs because qubits 0 and 3 aren't connected → 3× deeper → noisier");
    const one = T.summarize(deviceBlock({ swaps: 1, summary: { swaps: 1, idealDepth: 5, deviceDepth: 9, nonAdjacentPairs: [[1, 2]] } }));
    assert.strictEqual(one.headline, "Needed 1 SWAP because qubits 1 and 2 aren't connected → 1.8× deeper → noisier");
    const same = T.summarize(deviceBlock({ swaps: 2, summary: { swaps: 2, idealDepth: 10, deviceDepth: 10, nonAdjacentPairs: [] } }));
    assert.strictEqual(same.headline, 'Needed 2 SWAPs → about as deep → noisier');
    const native = T.summarize(SIM_DEVICE.device);
    assert.strictEqual(native.kind, 'native');
    assert.strictEqual(native.headline, 'No SWAPs needed: every pair of qubits that interact is connected on fake_brisbane. Its native gates still make the circuit 1.4× deeper → noisier');
    const fits = T.summarize(deviceBlock({ summary: { swaps: 0, idealDepth: 8, deviceDepth: 8, nonAdjacentPairs: [] } }));
    assert.deepStrictEqual([fits.kind, fits.headline], ['fits', 'No SWAPs needed and about the same depth: this circuit fits fake_brisbane well']);
    assert.strictEqual(T.summarize({}), null);
    assert.strictEqual(T.summarize(null), null);
});

test('outcomeLine: the share of shots on answers the ideal run never gives', () => {
    assert.strictEqual(T.outcomeLine({ '00': 500, '11': 500 }, { '00': 470, '11': 460, '01': 40, '10': 30 }), '7% of shots gave answers the ideal circuit never gives');
    assert.strictEqual(T.outcomeLine({ '00': 500, '11': 500 }, { '00': 998, '01': 2 }), '0.2% of shots gave answers the ideal circuit never gives');
    assert.strictEqual(T.outcomeLine({ '00': 500, '11': 500 }, { '00': 499, '11': 501 }), null, 'nothing wrong: no line');
    assert.strictEqual(T.outcomeLine({ '0': 5, '1': 5 }, { '0': 4, '1': 6 }), null, 'an outcome the ideal run also gives is not wrong');
    assert.strictEqual(T.outcomeLine(null, {}), null);
});

test('detailsModel: device, layout with errors and T1/T2, SWAP helpers, gates, connections (unusable named), snapshot', () => {
    const sections = T.detailsModel(detailsBlock());
    assert.deepStrictEqual(sections.map(s => s.title), ['Device', 'Layout (your qubit → chip qubit)', 'Also used (SWAPs pass through)', 'Native gates', 'Connections used']);
    assert.strictEqual(sections[0].rows[0], 'fake_brisbane · Eagle r3 · snapshot 2025-02-26');
    assert.ok(/No account, no network/.test(sections[0].rows[1]));
    assert.deepStrictEqual(sections[1].rows, ['q0 → 10 · readout 2.8% · T1 237 µs · T2 49.4 µs', 'q1 → 11 · readout 0.71% · T1 120 µs · T2 80.5 µs']);
    assert.deepStrictEqual(sections[2].rows, ['chip qubit 12 · readout 1.1%']);
    assert.deepStrictEqual(sections[3].rows, ['ecr, id, rz, sx, x']);
    assert.deepStrictEqual(sections[4].rows, ['10–11 · two-qubit error 0.74%', '20–21 · two-qubit error unusable (the snapshot marks it failed)']);
    assert.deepStrictEqual(T.detailsModel(null), []);
    assert.strictEqual(T.formatError(0.1234), '12%');
    assert.strictEqual(T.formatError(null), '—');
    assert.strictEqual(T.formatMicroseconds(null), '—');
});

test('neighbourhood: the used qubits and one link around them; the full map; edges need both ends', () => {
    const map = lineMap(40, [10, 11, 12]);
    const small = T.neighbourhood(map, 1);
    assert.deepStrictEqual(small.ids, [9, 10, 11, 12, 13]);
    assert.deepStrictEqual([small.shown, small.total], [5, 40]);
    assert.deepStrictEqual(small.edges.map(e => e.slice(0, 2)), [[9, 10], [10, 11], [11, 12], [12, 13]]);
    const two = T.neighbourhood(map, 2);
    assert.strictEqual(two.shown, 7, 'two links out from 10-12: qubits 8 to 14');
    const full = T.neighbourhood(map, 0);
    assert.deepStrictEqual([full.shown, full.total, full.edges.length], [40, 40, 39]);
    assert.strictEqual(full.edges.find(e => e[0] === 20)[2], 1, 'the unusable link keeps its flag');
    assert.strictEqual(T.neighbourhood({ qubits: map.qubits, edges: map.edges, used: { qubits: [], edges: [] } }, 1).shown, 40, 'nothing used: the whole chip');
    assert.strictEqual(T.neighbourhood(null, 1).shown, 0);
});

test('projectMap: fits the sidebar, never shrinks a big chip below readable, marks used qubits and links', () => {
    const map = lineMap(40, [10, 11]);
    const small = T.projectMap(T.neighbourhood(map, 1), map, { width: 190 });
    assert.strictEqual(small.width, 190);
    assert.ok(small.nodes.every(n => n.x >= 0 && n.x <= small.width && n.y >= 0 && n.y <= small.height));
    assert.deepStrictEqual(small.nodes.filter(n => n.used).map(n => n.id), [10, 11]);
    assert.deepStrictEqual(small.links.filter(l => l.used).map(l => [l.a, l.b]), [[10, 11]]);
    const full = T.projectMap(T.neighbourhood(map, 0), map, { width: 190, minUnit: 12 });
    assert.ok(full.width > 190, 'a 40-qubit line is drawn wider than the sidebar (it scrolls)');
    assert.strictEqual(full.links.filter(l => l.unusable).length, 1);
    const one = T.projectMap({ ids: [3], edges: [] }, { qubits: [{ id: 3, x: 5, y: 5 }], edges: [], used: { qubits: [3], edges: [] } }, {});
    assert.strictEqual(one.nodes.length, 1);
    assert.ok(Number.isFinite(one.nodes[0].x) && Number.isFinite(one.height));
    assert.strictEqual(T.projectMap({ ids: [], edges: [] }, { qubits: [] }, {}).nodes.length, 0);
});

// ═══ device-map.js (SVG, in the fake DOM) ═══════════════════════════════════

function mapEnv() {
    const env = createEnvironment();
    env.document.createElementNS = (ns, tag) => { const n = env.document.createElement(tag); n.ns = ns; return n; };
    return env;
}
const withClass = (root, tag, cls) => root.find(n => n.tagName === tag.toUpperCase() && ((n.attrs && n.attrs.class) || n.className || '').split(/\s+/).includes(cls));
const all = (root, tag) => root.find(n => n.tagName === tag.toUpperCase());

test('device map: the neighbourhood by default, "Show full map" draws the whole chip and back', () => {
    const env = mapEnv();
    const m = DMap.create(env.document, { map: lineMap(40, [10, 11]), name: 'fake_brisbane' });
    assert.strictEqual(m.isFull(), false);
    assert.strictEqual(all(m.root, 'circle').length, 4, 'used 10, 11 and the neighbours 9, 12');
    assert.strictEqual(all(m.root, 'line').length, 3);
    const toggle = withClass(m.root, 'button', 'dmap-toggle')[0];
    assert.strictEqual(toggle.hidden, false);
    assert.strictEqual(toggle.textContent, 'Show full map');
    assert.ok(/Showing 4 of 40 qubits/.test(withClass(m.root, 'div', 'dmap-caption')[0].textContent));
    toggle.click();
    assert.strictEqual(m.isFull(), true);
    assert.strictEqual(all(m.root, 'circle').length, 40);
    assert.strictEqual(all(m.root, 'line').length, 39);
    assert.strictEqual(toggle.textContent, 'Show only the nearby qubits');
    assert.strictEqual(toggle.attrs['aria-pressed'], 'true');
    assert.ok(/The whole chip: 40 qubits/.test(withClass(m.root, 'div', 'dmap-caption')[0].textContent));
    toggle.click();
    assert.strictEqual(all(m.root, 'circle').length, 4);
});

test('device map: used qubits and links highlighted and labelled; an unusable link is dashed and named', () => {
    const env = mapEnv();
    const m = DMap.create(env.document, { map: lineMap(40, [19, 20, 21]), name: 'fake_x' });
    const circles = all(m.root, 'circle');
    assert.strictEqual(circles.filter(c => c.attrs.class.split(' ').includes('is-used')).length, 3);
    assert.deepStrictEqual(withClass(m.root, 'text', 'dmap-label').map(t => t.textContent), ['19', '20', '21'], 'only used qubits are labelled');
    const lines = all(m.root, 'line');
    assert.strictEqual(lines.filter(l => l.attrs.class.includes('is-used')).length, 2);
    const unusable = lines.filter(l => l.attrs.class.includes('is-unusable'));
    assert.strictEqual(unusable.length, 1);
    assert.ok(unusable[0].children.some(t => t.textContent === 'Link 20–21 (used) (unusable)'), 'the tooltip names it');
    assert.ok(all(m.root, 'svg')[0].attrs['aria-label'].includes('fake_x'));
    assert.ok(withClass(m.root, 'div', 'dmap-key')[0].textContent.includes('unusable link'));
});

test('device map: a chip whose neighbourhood is the whole chip has no toggle', () => {
    const env = mapEnv();
    const m = DMap.create(env.document, { map: lineMap(5, [1, 2, 3]), name: 'fake_manila' });
    assert.strictEqual(withClass(m.root, 'button', 'dmap-toggle')[0].hidden, true);
    assert.strictEqual(all(m.root, 'circle').length, 5);
    assert.ok(/The whole chip: 5 qubits/.test(withClass(m.root, 'div', 'dmap-caption')[0].textContent));
    m.setFull(false);
    assert.strictEqual(m.isFull(), true, 'nothing to toggle');
});

test('no innerHTML in the new scripts; user and server strings go in as text', () => {
    ['target-model.js', 'device-map.js', 'analyze.js'].forEach(f => {
        const src = fs.readFileSync(path.join(MEDIA, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');   // code, not comments
        assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML|document\.write/.test(src), f + ' must not build HTML from strings');
    });
    const env = mapEnv();
    const evil = '<img src=x onerror=alert(1)>';
    const m = DMap.create(env.document, { map: lineMap(10, [3, 4]), name: evil });
    assert.ok(all(m.root, 'svg')[0].attrs['aria-label'].includes(evil), 'kept as a plain attribute value');
    assert.ok(all(m.root, 'title').some(t => t.textContent.includes(evil)), 'and as text');
});

// ═══ TargetStorage and the service ══════════════════════════════════════════

test('TargetStorage: a device is remembered, the ideal target clears it, anything odd is the ideal target', async () => {
    const { TargetStorage, sanitizeTarget, TARGET_KEY } = require(path.join(OUT, 'TargetStorage.js'));
    const data = new Map();
    const memento = { get: (k, d) => (data.has(k) ? data.get(k) : d), update: (k, v) => { if (v === undefined) data.delete(k); else data.set(k, v); return Promise.resolve(); } };
    const store = new TargetStorage(memento);
    assert.deepStrictEqual(store.get(), { type: 'ideal' });
    await store.save({ type: 'device', name: 'fake_brisbane', extra: 'dropped' });
    assert.deepStrictEqual(data.get(TARGET_KEY), { type: 'device', name: 'fake_brisbane' });
    assert.deepStrictEqual(store.get(), { type: 'device', name: 'fake_brisbane' });
    await store.save({ type: 'ideal' });
    assert.strictEqual(data.has(TARGET_KEY), false, 'the ideal target is the default: nothing stored');
    for (const bad of [null, 'fake_x', [], {}, { type: 'device' }, { type: 'device', name: 7 }, { type: 'device', name: '../x' },
        { type: 'device', name: 'a b' }, { type: 'device', name: 'x'.repeat(65) }, { type: 'real', name: 'fake_x' }]) {
        assert.deepStrictEqual(sanitizeTarget(bad), { type: 'ideal' }, JSON.stringify(bad));
    }
    data.set(TARGET_KEY, { type: 'device', name: '<script>' });
    assert.deepStrictEqual(store.get(), { type: 'ideal' }, 'a tampered memento is not trusted');
});

test('CircuitExtractorService.devices: the list, and the error cases', async () => {
    const { install } = require('./vscode-stub');
    install();
    const TM = require(path.join(OUT, 'AuthService.js'));   // where authFetch lives
    const { CircuitExtractorService } = require(path.join(OUT, 'CircuitExtractorService.js'));
    const original = TM.authFetch;
    const reply = (status, body, text) => { TM.authFetch = async (url, init) => { reply.last = { url, init }; return { status, ok: status >= 200 && status < 300, text: async () => text ?? JSON.stringify(body) }; }; };
    try {
        const svc = new CircuitExtractorService();
        reply(200, { success: true, devices: DEVICES, meta: {} });
        let res = await svc.devices();
        assert.strictEqual(res.success, true);
        assert.strictEqual(res.devices.length, 5);
        assert.strictEqual(reply.last.url, '/api/circuit/devices');
        assert.strictEqual(reply.last.init.method, 'GET');
        assert.strictEqual('body' in reply.last.init, false, 'a GET has no body');
        reply(200, { success: true });
        res = await svc.devices();
        assert.deepStrictEqual([res.success, res.code], [false, 'INVALID_RESPONSE']);
        reply(401, null, 'Access denied');
        res = await svc.devices();
        assert.deepStrictEqual([res.success, res.code], [false, 'NOT_AUTHENTICATED']);
        reply(503, { code: 'RUNNER_BUSY', error: 'Runner busy, try again.' });
        res = await svc.devices();
        assert.deepStrictEqual([res.success, res.code, res.error], [false, 'RUNNER_BUSY', 'Runner busy, try again.']);
        const aborted = new AbortController();
        aborted.abort();
        assert.strictEqual((await svc.devices(aborted.signal)).cancelled, true);
    } finally {
        TM.authFetch = original;
    }
});

// ═══ The cards in the fake DOM ══════════════════════════════════════════════

const SOURCES = ['circuit-views.js', 'params-model.js', 'observable-parser.js', 'sweep-chart.js', 'compare-model.js', 'target-model.js', 'device-map.js',
    'param-strip.js', 'analyze.js', 'inspector-model.js', 'inspector.js'].map(f => fs.readFileSync(path.join(MEDIA, f), 'utf8'));

const circuit = (name, ...parameters) => ({ name, num_qubits: 2, num_gates: 2, textDraw: name + ': H', lines: [{ line: 3, callLines: [3] }],
    drawingMap: [{ index: 0, spans: [{ row: 0, colStart: 0, colEnd: 2 }] }], parameters: parameters.map(p => ({ name: p })) });

function fakeTimers() {
    const queue = [];
    return {
        setTimeout: fn => queue.push(fn), clearTimeout: id => { if (id) queue[id - 1] = null; },
        setInterval: () => 0, clearInterval: () => {}, fire() { queue.splice(0).forEach(fn => fn && fn()); },
    };
}

/** The Analyze + Canvas webview with the real scripts. `devices`: answer GET /devices at once (false: leave it pending). */
function load(opts) {
    const o = Object.assign({ circuits: [circuit('a')], devices: DEVICES, remembered: undefined }, opts || {});
    const env = createEnvironment();
    const timers = fakeTimers();
    env.document.getElementById('canvas-mode-live').dataset.mode = 'live';
    env.document.getElementById('canvas-mode-step').dataset.mode = 'step';
    env.document.createElementNS = (ns, tag) => { const n = env.document.createElement(tag); n.ns = ns; return n; };
    const switched = [];
    env.window.switchTab = id => switched.push(id);
    const context = vm.createContext({
        window: env.window, document: env.document, console,
        setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, setInterval: timers.setInterval, clearInterval: timers.clearInterval,
        CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
        navigator: {},
    });
    SOURCES.forEach(src => vm.runInContext(src, context));
    env.send({ type: 'activeFile', uri: URI, fileName: 'a.py', isQuantum: true, framework: 'qiskit', config: { maxQubits: 25, maxGates: 100 } });
    env.send({ type: 'extractStart', requestId: 1, uri: URI, version: 1 });
    env.send({ type: 'extractResult', requestId: 1, uri: URI, version: 1, circuits: o.circuits, elapsedMs: 5 });
    env.$ = id => env.byId.get(id) || env.document.getElementById(id);
    env.window.circuitStore.select(o.circuits[0].name);
    env.$('an-shots').value = '1000';
    env.$('an-noise-model').value = 'depolarizing';
    env.$('an-noise-p').value = '0.01';
    env.switched = switched;
    env.store = env.window.targetStore;
    env.of = type => env.posted.filter(m => m.type === type);
    env.analyze = env.$('analyze-content');
    env.node = id => env.analyze.find(n => n.attrs && n.attrs.id === id)[0];
    env.section = op => env.analyze.find(n => n.attrs && n.attrs['data-op'] === op)[0];
    env.byClass = (root, cls) => root.find(n => typeof n.className === 'string' && n.className.split(/\s+/).includes(cls));
    env.fire = (node, type, ev) => (node.handlers[type] || []).forEach(h => h(Object.assign({ target: node, preventDefault() {} }, ev)));
    env.runs = op => env.of('analyzeRun').filter(m => m.op === op);
    env.run = op => { env.byClass(env.section(op), 'analyze-run')[0].click(); return env.runs(op).slice(-1)[0]; };
    env.reply = (req, result) => env.send({ type: 'analyzeResult', requestId: req.requestId, op: req.op, ok: true, result, meta: {} });
    env.results = op => env.byClass(env.section(op), 'analyze-results')[0];
    env.pickTarget = value => { const s = env.node('an-target'); s.value = value; env.fire(s, 'change'); };
    env.text = node => node.textContent;
    if (o.remembered !== undefined) env.send({ type: 'targetState', target: o.remembered });
    if (o.devices) env.send({ type: 'devicesResult', ok: true, devices: o.devices });
    return env;
}

const options = env => env.node('an-target').children.map(o => [o.attrs.value, o.textContent]);

test('the Target selector sits at the very top of Analyze, asks for the devices, and lists them', () => {
    const env = load({ devices: false });
    assert.strictEqual(env.analyze.children[0].className, 'analyze-target', 'above the circuit selector and the parameter strip');
    assert.strictEqual(env.of('devicesFetch').length, 1, 'the devices are requested at load');
    assert.deepStrictEqual(options(env), [['ideal', 'Ideal simulator']]);
    assert.strictEqual(env.node('an-target').value, 'ideal', 'Ideal is the default');
    assert.strictEqual(env.text(env.node('an-target-caption')), 'Loading devices…');
    env.send({ type: 'devicesResult', ok: true, devices: DEVICES });
    assert.deepStrictEqual(options(env), [['ideal', 'Ideal simulator'], ...DEVICES.map(d => ['device:' + d.name, d.name + ' · ' + d.numQubits + ' qubits'])]);
    assert.strictEqual(env.node('an-target').value, 'ideal');
    assert.strictEqual(env.node('an-target-caption').hidden, true);
    assert.strictEqual(env.node('an-target').attrs['aria-label'], 'Target');
});

test('devices that cannot be loaded: the reason and a Retry that asks again; Analyze being shown asks again too', () => {
    const env = load({ devices: false });
    env.send({ type: 'devicesResult', ok: false, error: 'sign in to choose a device.' });
    assert.strictEqual(env.text(env.node('an-target-caption')), 'Devices unavailable: sign in to choose a device.');
    const retry = env.byClass(env.analyze, 'target-retry')[0];
    assert.strictEqual(retry.hidden, false);
    assert.deepStrictEqual(options(env), [['ideal', 'Ideal simulator']]);
    retry.click();
    assert.strictEqual(env.of('devicesFetch').length, 2);
    assert.strictEqual(retry.hidden, true);
    assert.strictEqual(env.text(env.node('an-target-caption')), 'Loading devices…');
    env.send({ type: 'devicesResult', ok: false, error: 'again' });
    env.document.dispatchEvent({ type: 'tabChanged', detail: { viewId: 'analyze' } });
    assert.strictEqual(env.of('devicesFetch').length, 3, 'showing Analyze looks again');
    env.send({ type: 'devicesResult', ok: true, devices: DEVICES });
    env.document.dispatchEvent({ type: 'tabChanged', detail: { viewId: 'analyze' } });
    assert.strictEqual(env.of('devicesFetch').length, 3, 'a working list is not fetched again');
});

test('choosing a device is saved for the workspace; the remembered one comes back (before or after the list)', () => {
    const env = load();
    env.pickTarget('device:fake_perth');
    assert.deepStrictEqual(plain(env.of('targetSave')), [{ type: 'targetSave', target: { type: 'device', name: 'fake_perth' } }]);
    assert.ok(/snapshot 2024-05-27/.test(env.text(env.node('an-target-caption'))), 'what the chip is: a saved copy, not live');
    assert.ok(/Not live hardware/.test(env.text(env.node('an-target-caption'))));
    env.pickTarget('ideal');
    assert.deepStrictEqual(plain(env.of('targetSave').slice(-1)[0].target), { type: 'ideal' });

    const before = load({ devices: false, remembered: { type: 'device', name: 'fake_hanoi' } });
    assert.strictEqual(before.node('an-target').value, 'ideal', 'waits for the list');
    before.send({ type: 'devicesResult', ok: true, devices: DEVICES });
    assert.strictEqual(before.node('an-target').value, 'device:fake_hanoi');
    assert.strictEqual(before.of('targetSave').length, 0, 'restoring saves nothing');

    const after = load({ remembered: { type: 'device', name: 'fake_fez' } });
    assert.strictEqual(after.node('an-target').value, 'device:fake_fez');
    const gone = load({ remembered: { type: 'device', name: 'fake_retired' } });
    assert.strictEqual(gone.node('an-target').value, 'ideal', 'a device the backend no longer has: ideal');
});

test('Simulation sends the device target (and only with one); the shot limit with a device is checked before sending', () => {
    const env = load();
    let req = env.run('simulate');
    assert.strictEqual('target' in req.params, false, 'ideal: exactly today\'s request');
    env.pickTarget('device:fake_brisbane');
    env.reply(req, { shots: 1000, counts: { '00': 1000 }, numClbits: 2 });
    req = env.run('simulate');
    assert.deepStrictEqual(plain(req.params.target), { type: 'device', name: 'fake_brisbane' });
    assert.strictEqual(req.params.shots, 1000);
    env.send({ type: 'analyzeCancelled', requestId: req.requestId, op: 'simulate' });
    env.$('an-shots').value = '2001';
    const before = env.runs('simulate').length;
    env.byClass(env.section('simulate'), 'analyze-run')[0].click();
    assert.strictEqual(env.runs('simulate').length, before, 'no request');
    assert.ok(env.text(env.byClass(env.section('simulate'), 'analyze-validation')[0]).includes('Device runs are limited to 2,000 shots.'));
    env.$('an-shots').value = '2000';
    assert.ok(env.run('simulate').params.shots === 2000);
    env.pickTarget('ideal');
    env.$('an-shots').value = '5000';
    env.send({ type: 'analyzeCancelled', requestId: env.runs('simulate').slice(-1)[0].requestId, op: 'simulate' });
    assert.strictEqual(env.run('simulate').params.shots, 5000, 'the ideal simulator keeps its 100,000 cap');
});

test('Noise: "Device noise" appears with a device, is chosen for you, drops p, and sends the target; other models ignore it', () => {
    const env = load();
    const option = () => env.node('an-noise-model').children.find(o => o.attrs.value === 'device');
    assert.strictEqual(option().textContent, 'Device noise');
    assert.strictEqual(option().disabled, true, 'not offered without a device');
    assert.strictEqual(env.$('an-noise-hint').hidden, true);
    env.pickTarget('device:fake_hanoi');
    assert.strictEqual(option().disabled, false);
    assert.strictEqual(env.$('an-noise-model').value, 'device', 'the measured errors are the natural choice with a device');
    assert.strictEqual(env.$('an-noise-p-row').hidden, true, 'no guessed p');
    assert.ok(/measured errors of fake_hanoi/.test(env.text(env.$('an-noise-hint'))));
    let req = env.run('noise');
    assert.deepStrictEqual(plain(req.params), { model: 'device', shots: 1000, target: { type: 'device', name: 'fake_hanoi' } });
    env.send({ type: 'analyzeCancelled', requestId: req.requestId, op: 'noise' });

    env.$('an-noise-model').value = 'bit_flip';
    env.fire(env.$('an-noise-model'), 'change');
    assert.strictEqual(env.$('an-noise-p-row').hidden, false, 'p is back for the guessed models');
    assert.ok(/ignores the target/.test(env.text(env.$('an-noise-hint'))));
    req = env.run('noise');
    assert.deepStrictEqual(plain(req.params), { model: 'bit_flip', p: 0.01, shots: 1000 }, 'no target: exactly today\'s request');
    env.send({ type: 'analyzeCancelled', requestId: req.requestId, op: 'noise' });

    env.$('an-noise-model').value = 'device';
    env.pickTarget('ideal');
    assert.strictEqual(env.$('an-noise-model').value, 'depolarizing', 'back to a model that exists without a device');
    assert.strictEqual(option().disabled, true);
    assert.strictEqual(env.$('an-noise-p-row').hidden, false);
    assert.strictEqual(env.$('an-noise-hint').hidden, true);
});

test('Optimize sends the device target and the level', () => {
    const env = load();
    env.pickTarget('device:fake_fez');
    const req = env.run('optimize');
    assert.deepStrictEqual(plain(req.params), { level: 2, target: { type: 'device', name: 'fake_fez' } });
});

test('Statevector, Observable (and its sweep) and Compare stay ideal and say so; the three device cards do not', () => {
    const env = load({ circuits: [circuit('a', 'theta'), circuit('b')] });
    const note = op => env.byClass(env.section(op), 'target-ideal-note')[0];
    ['statevector', 'observable', 'equivalence'].forEach(op => assert.strictEqual(note(op).hidden, true, op + ': nothing to say while ideal'));
    env.pickTarget('device:fake_brisbane');
    ['statevector', 'observable', 'equivalence'].forEach(op => {
        assert.strictEqual(note(op).hidden, false, op);
        assert.strictEqual(env.text(note(op)), 'Ideal simulation; the target applies to Simulation, Noise and Optimize');
    });
    ['simulate', 'noise', 'optimize'].forEach(op => assert.strictEqual(note(op), undefined, op + ' uses the target: no such note'));
    // V2-T X-1: the card is header + body; the note opens the body.
    assert.strictEqual(env.byClass(env.section('statevector'), 'target-ideal-note')[0], env.section('statevector').children[1].children[0], 'right under the title');
    env.$('an-obs-input').value = 'ZZ';
    ['statevector', 'observable', 'equivalence'].forEach(op => {
        const req = env.run(op);
        assert.ok(req, op + ' runs');
        assert.strictEqual('target' in req.params, false, op + ' sends no target');
    });
    env.pickTarget('ideal');
    ['statevector', 'observable', 'equivalence'].forEach(op => assert.strictEqual(note(op).hidden, true));
});

test('Step mode says it is ideal while a device is the target', () => {
    const env = load();
    const note = env.$('inspector-target-note');
    assert.strictEqual(note.hidden, true, 'Live mode, ideal target');
    env.pickTarget('device:fake_perth');
    assert.strictEqual(note.hidden, true, 'Live mode: nothing to say');
    env.$('canvas-mode-step').click();
    assert.strictEqual(note.hidden, false, 'Step mode with a device');
    env.pickTarget('ideal');
    assert.strictEqual(note.hidden, true);
});

test('a Simulation result on a device: summary first, device bars beside the ideal ones, fidelity, map, Details, Learn links', () => {
    const env = load();
    env.pickTarget('device:fake_brisbane');
    env.reply(env.run('simulate'), SIM_DEVICE);
    const results = env.results('simulate');
    const kids = results.children.map(c => c.className.split(' ')[0]);
    assert.strictEqual(kids[0], 'device-summary', 'the plain-language line is on top');
    assert.ok(env.text(results.children[0]).startsWith('No SWAPs needed: every pair of qubits that interact is connected on fake_brisbane.'));
    assert.strictEqual(kids[1], 'analyze-caption', 'then the Learn links');
    assert.strictEqual(results.children[1].textContent, 'Learn: NISQ devices · Noise & decoherence');
    const legend = env.byClass(results, 'bar-legend')[0];
    assert.ok(env.text(legend).includes('Ideal') && env.text(legend).includes('fake_brisbane'));
    const rows = env.byClass(results, 'bar-row');
    assert.deepStrictEqual(rows.map(r => r.find(n => n.className === 'bar-label')[0].textContent), ['|00⟩', '|11⟩', '|01⟩', '|10⟩']);
    rows.forEach(r => assert.strictEqual(env.byClass(r, 'bar-track').length, 2, 'two series per outcome'));
    const fills = env.byClass(rows[0], 'bar-fill');
    assert.ok(fills[0].classList.contains('muted') && !fills[1].classList.contains('muted'), 'ideal muted, device solid');
    assert.strictEqual(env.text(env.byClass(rows[0], 'bar-values')[0]), '50%47%');
    assert.ok(env.text(results).includes('Hellinger fidelity 0.930'));
    assert.ok(env.text(results).includes('7% of shots gave answers the ideal circuit never gives'));
    assert.ok(env.text(results).includes('No measurements in circuit'));
    assert.strictEqual(env.byClass(results, 'dmap').length, 1, 'the map');
    const details = results.find(n => n.tagName === 'DETAILS')[0];
    assert.ok(details, 'the Details expander is inside the result');
    assert.strictEqual(details.children[0].tagName, 'SUMMARY');
    assert.strictEqual(details.children[0].textContent, 'Details');
    assert.ok(env.text(details).includes('q0 → 10 · readout 2.8% · T1 237 µs · T2 49.4 µs'));
    assert.ok(env.text(details).includes('snapshot 2025-02-26'));
    const order = results.children.map(c => (c.tagName === 'DETAILS' ? 'details' : (c.className.split(' ')[0])));
    assert.ok(order.indexOf('dmap') < order.indexOf('details'), 'map, then Details');
});

test('Learn links open the lessons hardware/nisq.md (q-026) and hardware/noise.md (q-024)', () => {
    const env = load();
    env.pickTarget('device:fake_brisbane');
    env.reply(env.run('simulate'), SIM_DEVICE);
    const links = env.byClass(env.byClass(env.results('simulate'), 'device-links')[0], 'link-btn');
    assert.deepStrictEqual(links.map(l => l.textContent), ['NISQ devices', 'Noise & decoherence']);
    links[0].click();
    links[1].click();
    assert.deepStrictEqual(plain(env.of('openLesson')), [
        { type: 'openLesson', id: 'q-026', domainId: 'quantum' }, { type: 'openLesson', id: 'q-024', domainId: 'quantum' }]);
    assert.deepStrictEqual(env.switched, ['learn', 'learn'], 'the Learn tab is brought forward');
    const lessons = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'domains', 'quantum', 'curriculum.json'), 'utf8'));
    const found = {};
    lessons.sections.forEach(s => s.lessons.forEach(l => { found[l.id] = l.content_path; }));
    assert.strictEqual(found['q-026'], 'hardware/nisq.md');
    assert.strictEqual(found['q-024'], 'hardware/noise.md');
});

test('a Noise result with Device noise: ideal vs the chip, fidelity, what went wrong, then the same device block', () => {
    const env = load();
    env.pickTarget('device:fake_brisbane');
    env.reply(env.run('noise'), NOISE_DEVICE);
    const results = env.results('noise');
    assert.strictEqual(results.children[0].className.split(' ')[0], 'device-summary');
    assert.ok(env.text(env.byClass(results, 'bar-legend')[0]).includes('fake_brisbane'), 'the chip, not "Noisy"');
    assert.ok(!env.text(env.byClass(results, 'bar-legend')[0]).includes('Noisy'));
    assert.ok(env.text(results).includes('Hellinger fidelity 0.930'));
    assert.ok(env.text(results).includes('7% of shots'));
    assert.strictEqual(env.byClass(results, 'dmap').length, 1);
    assert.strictEqual(results.find(n => n.tagName === 'DETAILS').length, 1);
});

test('an Optimize result on a device: SWAPs added, depth and gates, layout, native gate counts, self-check, map, Details', () => {
    const env = load();
    env.pickTarget('device:fake_brisbane');
    env.reply(env.run('optimize'), OPT_DEVICE);
    const results = env.results('optimize');
    assert.strictEqual(env.text(results.children[0]), "Needed 6 SWAPs because qubits 0 and 3 aren't connected → 3× deeper → noisier");
    const rows = env.byClass(results, 'opt-row').map(r => env.text(r));
    assert.deepStrictEqual(rows, ['Depth4 → 12(+200%)', 'Gates9 → 31(+244%)', 'SWAPs added6']);
    assert.ok(env.text(env.byClass(results, 'selfcheck-line')[0]).includes('Behaviour preserved'));
    const captions = env.byClass(results, 'analyze-caption').map(c => env.text(c));
    assert.ok(captions.includes('Layout: q0→10 · q1→11 · q2→12 · q3→13'));
    assert.ok(captions.includes('Gates on the chip: rz 5 · sx 4 · measure 2 · ecr 1'), captions.join('|'));
    assert.ok(captions.some(c => c.startsWith('Basis rz, sx, x, ecr, id') && c.endsWith('all qubits connected → fake_brisbane')));
    assert.strictEqual(env.byClass(results, 'dmap').length, 1);
    assert.strictEqual(results.find(n => n.tagName === 'DETAILS').length, 1);
    const map = env.byClass(results, 'dmap')[0];
    assert.strictEqual(map.find(n => n.tagName === 'CIRCLE').length, 6, 'qubits 10-13 and their neighbours 9 and 14');
    withClass(map, 'button', 'dmap-toggle')[0].click();
    assert.strictEqual(map.find(n => n.tagName === 'CIRCLE').length, 40, 'Show full map');
});

test('an ideal result is rendered exactly as before: no device block, no map', () => {
    const env = load();
    env.reply(env.run('simulate'), { shots: 1000, numClbits: 2, counts: { '00': 500, '11': 500 }, measurementsAdded: false });
    let results = env.results('simulate');
    assert.strictEqual(env.byClass(results, 'device-summary').length, 0);
    assert.strictEqual(env.byClass(results, 'dmap').length, 0);
    assert.strictEqual(results.find(n => n.tagName === 'DETAILS').length, 0);
    assert.deepStrictEqual(env.byClass(results, 'bar-row').map(r => env.byClass(r, 'bar-track').length), [1, 1, 1, 1], 'one series per outcome');
    env.reply(env.run('optimize'), { level: 2, basisGates: ['rz', 'sx', 'x', 'cx'], before: { depth: 4, gates: 9 }, after: { depth: 3, gates: 7 }, selfCheck: { status: 'preserved' } });
    results = env.results('optimize');
    assert.deepStrictEqual(env.byClass(results, 'opt-row').map(r => env.text(r)), ['Depth4 → 3(−25%)', 'Gates9 → 7(−22%)']);
    assert.ok(env.text(results).includes('Basis rz, sx, x, cx · compared with level 0'));
    env.reply(env.run('noise'), { model: 'depolarizing', p: 0.01, shots: 1000, ideal: { '00': 500, '11': 500 }, noisy: { '00': 480, '11': 480, '01': 40 }, hellingerFidelity: 0.97, measurementsAdded: false });
    assert.ok(env.text(env.byClass(env.results('noise'), 'bar-legend')[0]).includes('Noisy'));
    assert.strictEqual(env.byClass(env.results('noise'), 'device-summary').length, 0);
});

test('a result computed for another target says "Target changed. Run again" and never re-runs by itself', () => {
    const env = load();
    const notice = op => env.byClass(env.section(op), 'param-changed')[0];
    env.pickTarget('device:fake_brisbane');
    env.reply(env.run('simulate'), SIM_DEVICE);
    env.reply(env.run('optimize'), OPT_DEVICE);
    assert.strictEqual(notice('simulate').hidden, true);
    const runs = env.of('analyzeRun').length;
    env.pickTarget('device:fake_fez');
    assert.strictEqual(notice('simulate').hidden, false);
    assert.strictEqual(env.text(notice('simulate')), 'Target changed. Run again');
    assert.strictEqual(env.text(notice('optimize')), 'Target changed. Run again');
    assert.strictEqual(env.of('analyzeRun').length, runs, 'no request');
    assert.ok(env.results('simulate').children.length > 1, 'the old result stays on screen under the notice');
    env.pickTarget('device:fake_brisbane');
    assert.strictEqual(notice('simulate').hidden, true, 'back to the target the result is for');
    env.pickTarget('ideal');
    assert.strictEqual(env.text(notice('simulate')), 'Target changed. Run again');
    // a statevector result is never "for" a target
    env.reply(env.run('statevector'), { numQubits: 1, amplitudes: [{ basis: '0', re: 1, im: 0, probability: 1 }], totalNonZero: 1, truncated: false, measurementsRemoved: false });
    env.pickTarget('device:fake_fez');
    assert.strictEqual(notice('statevector').hidden, true);
});

test('Noise with a model that ignores the target is not stale when the target changes', () => {
    const env = load();
    env.reply(env.run('noise'), { model: 'depolarizing', p: 0.01, shots: 1000, ideal: { '00': 1000 }, noisy: { '00': 990, '01': 10 }, hellingerFidelity: 0.99, measurementsAdded: false });
    env.pickTarget('device:fake_brisbane');
    env.$('an-noise-model').value = 'depolarizing';
    env.fire(env.$('an-noise-model'), 'change');
    assert.strictEqual(env.byClass(env.section('noise'), 'param-changed')[0].hidden, true, 'the result used the ideal model; the device did not change it');
});

test('parameters changing still says "Parameters changed. Run again"', () => {
    const env = load({ circuits: [circuit('a', 'theta')] });
    env.pickTarget('device:fake_brisbane');
    env.reply(env.run('simulate'), SIM_DEVICE);
    const sel = env.window.paramStore.selection();
    env.window.paramStore.setValue(sel.uri, sel.circuit, 'theta', 0.5);
    const notice = env.byClass(env.section('simulate'), 'param-changed')[0];
    assert.strictEqual(notice.hidden, false);
    assert.strictEqual(env.text(notice), 'Parameters changed. Run again');
});

test('parameter values travel with a device run', () => {
    const env = load({ circuits: [circuit('a', 'theta')] });
    const sel = env.window.paramStore.selection();
    env.window.paramStore.setValue(sel.uri, sel.circuit, 'theta', 0.75);
    env.pickTarget('device:fake_manila');
    const req = env.run('optimize');
    assert.deepStrictEqual(plain(req.params), { level: 2, parameterValues: { theta: 0.75 }, target: { type: 'device', name: 'fake_manila' } });
});

test('changing the circuit clears every card but keeps the target', () => {
    const env = load({ circuits: [circuit('a'), circuit('b')] });
    env.pickTarget('device:fake_brisbane');
    env.reply(env.run('simulate'), SIM_DEVICE);
    env.window.circuitStore.select('b');
    assert.strictEqual(env.byClass(env.results('simulate'), 'device-summary').length, 0);
    assert.strictEqual(env.node('an-target').value, 'device:fake_brisbane');
});

test('server text never becomes markup: device names, layout and error text arrive as text', () => {
    const evil = '<b onclick=alert(1)>x</b>';
    const env = load({ devices: [{ name: 'fake_ok', numQubits: 5 }] });
    env.pickTarget('device:fake_ok');
    const result = JSON.parse(JSON.stringify(SIM_DEVICE));
    result.device.name = evil;
    result.details.device.name = evil;
    env.reply(env.run('simulate'), result);
    const text = env.text(env.results('simulate'));
    assert.ok(text.includes(evil), 'shown literally');
    assert.strictEqual(env.results('simulate').find(n => n.tagName === 'B').length, 0, 'no element was created from it');
});

module.exports = tests;
