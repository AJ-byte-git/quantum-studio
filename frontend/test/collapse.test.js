'use strict';
/**
 * Collapsible Analyze cards (V2 spec §12 X-1, V2-T): the model (card-collapse.js), the headers in the real
 * analyze.js running in the fake DOM (default states, aria, keyboard, persistence messages, the "result ready"
 * dot, the Observable not following the sliders while collapsed), and the extension's CardStateStorage.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createEnvironment } = require('./fake-dom');
const { install } = require('./vscode-stub');
const CC = require('../media/card-collapse.js');

install();
const { CardStateStorage, sanitizeCardStates, CARDS_KEY, CARD_OPS } = require(path.join(__dirname, '..', '..', 'out', 'services', 'CardStateStorage.js'));

const MEDIA = path.join(__dirname, '..', 'media');
const URI = 'file:///a.py';
const OPS = ['simulate', 'statevector', 'noise', 'optimize', 'observable', 'equivalence'];

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ═══ Model ══════════════════════════════════════════════════════════════════

test('collapse model: Simulation expanded by default, the other five collapsed', () => {
    assert.deepStrictEqual(CC.OPS, OPS);
    const s = CC.create();
    assert.deepStrictEqual(OPS.map(op => s.isExpanded(op)), [true, false, false, false, false, false]);
    assert.deepStrictEqual(s.snapshot(), { simulate: true, statevector: false, noise: false, optimize: false, observable: false, equivalence: false });
});

test('collapse model: sanitize keeps booleans for known ops only; defaults for the rest', () => {
    assert.deepStrictEqual(CC.sanitize({ noise: true, simulate: false, bogus: true, optimize: 'yes' }),
        { simulate: false, statevector: false, noise: true, optimize: false, observable: false, equivalence: false });
    assert.deepStrictEqual(CC.sanitize(null), CC.sanitize({}));
    assert.deepStrictEqual(CC.sanitize([true]), CC.sanitize({}));
});

test('collapse model: toggle persists the whole snapshot; load() applies without persisting', () => {
    const s = CC.create();
    const persisted = [];
    const changed = [];
    s.onPersist(p => persisted.push(p));
    s.onChange(op => changed.push(op));
    assert.strictEqual(s.toggle('noise'), true);
    assert.strictEqual(s.isExpanded('noise'), true);
    assert.deepStrictEqual(persisted, [{ simulate: true, statevector: false, noise: true, optimize: false, observable: false, equivalence: false }]);
    assert.strictEqual(s.setExpanded('noise', true), false, 'no change, nothing persisted');
    assert.strictEqual(persisted.length, 1);
    assert.strictEqual(s.toggle('bogus'), false);
    s.load({ simulate: false, optimize: true });
    assert.strictEqual(persisted.length, 1, 'remembered state is not written back');
    assert.deepStrictEqual(OPS.map(op => s.isExpanded(op)), [false, false, false, true, false, false], 'missing ops take the defaults');
    assert.deepStrictEqual(changed, ['noise', 'simulate', 'noise', 'optimize']);
});

test('collapse model: a result for a collapsed card sets the dot; expanding clears it; none for an open card', () => {
    const s = CC.create();
    assert.strictEqual(s.resultArrived('simulate'), false, 'open: no dot');
    assert.strictEqual(s.hasDot('simulate'), false);
    assert.strictEqual(s.resultArrived('noise'), true);
    assert.strictEqual(s.hasDot('noise'), true);
    s.toggle('noise');
    assert.strictEqual(s.hasDot('noise'), false, 'opened: cleared');
    s.toggle('noise');
    assert.strictEqual(s.hasDot('noise'), false, 'closing again does not bring it back');
    s.resultArrived('optimize');
    s.load({ optimize: true });
    assert.strictEqual(s.hasDot('optimize'), false, 'opened by a remembered state: cleared too');
});

// ═══ The cards in the fake DOM ══════════════════════════════════════════════

const SOURCES = ['circuit-views.js', 'params-model.js', 'observable-parser.js', 'sweep-chart.js', 'compare-model.js', 'param-strip.js',
    'card-collapse.js', 'analyze.js'].map(f => fs.readFileSync(path.join(MEDIA, f), 'utf8'));

const qc = (name, ...params) => ({ name, num_qubits: 1, num_gates: 1, textDraw: name + ': RX', lines: [{ line: 3, callLines: [3] }],
    drawingMap: [{ index: 0, spans: [{ row: 0, colStart: 0, colEnd: 2 }] }], parameters: params.map(p => ({ name: p })) });

function load(circuits = [qc('qc', 'θ'), qc('b')]) {
    const env = createEnvironment();
    const queue = [];
    const timers = { setTimeout: fn => queue.push(fn), clearTimeout: id => { if (id) queue[id - 1] = null; }, setInterval: () => 0, clearInterval: () => {},
        fire() { queue.splice(0).forEach(fn => fn && fn()); } };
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
    env.window.circuitStore.select(circuits[0].name);
    env.$('an-shots').value = '1000';
    env.$('an-noise-model').value = 'depolarizing';
    env.$('an-noise-p').value = '0.01';
    env.timers = timers;
    env.of = type => env.posted.filter(m => m.type === type);
    env.analyze = env.$('analyze-content');
    env.section = op => env.analyze.find(n => n.attrs && n.attrs['data-op'] === op)[0];
    env.byClass = (root, cls) => root.find(n => typeof n.className === 'string' && n.className.split(/\s+/).includes(cls));
    env.fire = (node, type, ev) => (node.handlers[type] || []).forEach(h => h(Object.assign({ target: node, preventDefault() {} }, ev)));
    env.toggle = op => env.byClass(env.section(op), 'card-toggle')[0];
    env.body = op => env.byClass(env.section(op), 'analyze-card-body')[0];
    env.dot = op => env.byClass(env.section(op), 'result-dot')[0];
    env.run = op => { env.byClass(env.section(op), 'analyze-run')[0].click(); return env.of('analyzeRun').filter(m => m.op === op).slice(-1)[0]; };
    env.reply = (req, result) => env.send({ type: 'analyzeResult', requestId: req.requestId, op: req.op, ok: true, result, meta: {} });
    return env;
}

const BELL = { counts: { 0: 500, 1: 500 }, shots: 1000, measurementsAdded: false };

test('cards: every card has a header button; Simulation open, the others collapsed (body hidden, chevron right)', () => {
    const env = load();
    OPS.forEach((op, i) => {
        const open = i === 0;
        const t = env.toggle(op);
        assert.ok(t, op + ' has a toggle');
        assert.strictEqual(t.tagName, 'BUTTON');
        assert.strictEqual(t.attrs['aria-expanded'], String(open), op + ' aria-expanded');
        assert.strictEqual(env.body(op).hidden, !open, op + ' body');
        assert.strictEqual(env.section(op).classList.contains('is-collapsed'), !open);
        assert.ok(env.byClass(t, 'codicon-' + (open ? 'chevron-down' : 'chevron-right')).length === 1, op + ' chevron');
    });
});

test('cards: aria wiring: the button controls its body region, which is labelled by the button', () => {
    const env = load();
    OPS.forEach(op => {
        const t = env.toggle(op);
        const body = env.body(op);
        assert.strictEqual(t.attrs.id, 'an-head-' + op);
        assert.strictEqual(t.attrs['aria-controls'], 'an-body-' + op);
        assert.strictEqual(body.attrs.id, 'an-body-' + op);
        assert.strictEqual(body.attrs.role, 'region');
        assert.strictEqual(body.attrs['aria-labelledby'], 'an-head-' + op);
        assert.strictEqual(env.section(op).children[0].tagName, 'H2', 'the button sits in the card heading');
    });
});

test('cards: keyboard: the toggle is a native type=button (Enter/Space), focusable, with a focus ring in sidebar.css', () => {
    const env = load();
    OPS.forEach(op => {
        const t = env.toggle(op);
        assert.strictEqual(t.attrs.type, 'button');
        assert.notStrictEqual(t.attrs.tabindex, '-1');
    });
    const css = fs.readFileSync(path.join(MEDIA, 'sidebar.css'), 'utf8');
    assert.match(css, /\.card-toggle:focus-visible\s*\{[^}]*outline:[^}]*var\(--focus\)/);
    // Tokens only in the new rules.
    const block = css.slice(css.indexOf('/* Collapsible Analyze cards'), css.indexOf('.sr-only'));
    assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b|rgb\(/, 'no colour literals');
});

test('cards: activating the header toggles the card and persists the layout (analyzeCardsSave)', () => {
    const env = load();
    env.toggle('noise').click();
    assert.strictEqual(env.toggle('noise').attrs['aria-expanded'], 'true');
    assert.strictEqual(env.body('noise').hidden, false);
    assert.strictEqual(env.toggle('noise').title, 'Collapse Noise');
    env.toggle('simulate').click();
    assert.strictEqual(env.body('simulate').hidden, true);
    const saves = env.of('analyzeCardsSave');
    assert.strictEqual(saves.length, 2);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(saves[1].cards)),
        { simulate: false, statevector: false, noise: true, optimize: false, observable: false, equivalence: false });
});

test('cards: the remembered layout from the extension (analyzeCardsState) is applied and not written back', () => {
    const env = load();
    env.send({ type: 'analyzeCardsState', cards: { simulate: false, equivalence: true, junk: true } });
    assert.strictEqual(env.body('simulate').hidden, true);
    assert.strictEqual(env.body('equivalence').hidden, false);
    assert.strictEqual(env.body('noise').hidden, true, 'missing ops keep the defaults');
    assert.strictEqual(env.of('analyzeCardsSave').length, 0);
    env.send({ type: 'analyzeCardsState', cards: {} });
    assert.strictEqual(env.body('simulate').hidden, false, 'an empty state = the defaults');
});

test('cards: a collapsed card\'s run button is inside its hidden body (it cannot be used)', () => {
    const env = load();
    ['statevector', 'noise', 'optimize', 'observable', 'equivalence'].forEach(op => {
        const btn = env.byClass(env.section(op), 'analyze-run')[0];
        assert.ok(env.body(op).find(n => n === btn).length === 1, op + ': the button is in the body');
        assert.strictEqual(env.body(op).hidden, true);
    });
});

test('cards: a result that arrives while the card is collapsed shows the dot; opening clears it; a cancel shows none', () => {
    const env = load();
    assert.strictEqual(env.dot('simulate').hidden, true);
    const req = env.run('simulate');
    env.toggle('simulate').click();                     // collapsed while it runs
    env.reply(req, BELL);
    assert.strictEqual(env.dot('simulate').hidden, false, 'result ready');
    assert.strictEqual(env.byClass(env.dot('simulate'), 'sr-only')[0].textContent, ' (result ready)', 'screen readers hear it with the title');
    env.toggle('simulate').click();
    assert.strictEqual(env.dot('simulate').hidden, true, 'opened: cleared');

    const again = env.run('simulate');
    env.reply(again, BELL);
    assert.strictEqual(env.dot('simulate').hidden, true, 'open card: no dot');

    const third = env.run('simulate');
    env.toggle('simulate').click();
    env.send({ type: 'analyzeCancelled', requestId: third.requestId, op: 'simulate' });
    assert.strictEqual(env.dot('simulate').hidden, true, 'a cancel is not a result');

    env.toggle('noise').click();
    const noise = env.run('noise');
    env.toggle('noise').click();
    env.send({ type: 'analyzeResult', requestId: noise.requestId, op: 'noise', ok: false, error: 'Runner busy, try again.', code: 'RUNNER_BUSY' });
    assert.strictEqual(env.dot('noise').hidden, false, 'an error is an outcome too');
});

test('cards: the sweep result marks the Observable card', () => {
    const env = load([qc('qc', 'θ')]);
    env.toggle('observable').click();
    env.$('an-obs-input').value = 'Z0';
    env.byClass(env.section('observable'), 'analyze-run')[1].click();   // Run sweep
    const sweep = env.of('analyzeRun').filter(m => m.op === 'sweep').slice(-1)[0];
    assert.ok(sweep, 'the sweep request was sent');
    env.toggle('observable').click();
    env.send({ type: 'analyzeResult', requestId: sweep.requestId, op: 'sweep', ok: true, result: { points: [], parameter: 'θ' }, meta: {} });
    assert.strictEqual(env.dot('observable').hidden, false);
});

test('cards: a collapsed Observable card does not follow the sliders; opening it catches up', () => {
    const env = load([qc('qc', 'θ')]);
    env.toggle('observable').click();
    env.$('an-obs-input').value = 'Z0';
    const first = env.run('observable');
    env.reply(first, { expectation: 0.9, numQubits: 1, terms: 1 });
    env.toggle('observable').click();                    // collapse
    const store = env.window.paramStore;
    store.setValue(URI, 'qc', 'θ', 1.25);
    env.timers.fire();
    assert.strictEqual(env.of('analyzeRun').filter(m => m.op === 'observable').length, 1, 'no auto-update while collapsed');
    env.toggle('observable').click();                    // open again
    const runs = env.of('analyzeRun').filter(m => m.op === 'observable');
    assert.strictEqual(runs.length, 2, 'caught up when opened');
    assert.strictEqual(runs[1].params.parameterValues['θ'], 1.25);
});

test('cards: the Target selector and the parameter strip are not collapsible (outside every card)', () => {
    const env = load();
    const slots = env.analyze.children.filter(n => typeof n.className === 'string' && /analyze-(target|params|selector)/.test(n.className));
    assert.strictEqual(slots.length, 3);
    slots.forEach(s => assert.strictEqual(env.byClass(s, 'card-toggle').length, 0));
});

// ═══ Extension storage ══════════════════════════════════════════════════════

test('CardStateStorage: per workspace, sanitized, round trip', async () => {
    const data = new Map();
    const memento = { get: (k, d) => (data.has(k) ? data.get(k) : d), update: async (k, v) => { data.set(k, v); } };
    const storage = new CardStateStorage(memento);
    assert.deepStrictEqual(storage.get(), {}, 'nothing stored: the webview defaults apply');
    await storage.save({ noise: true, simulate: false, evil: true, optimize: 'x' });
    assert.deepStrictEqual(data.get(CARDS_KEY), { simulate: false, noise: true });
    assert.deepStrictEqual(storage.get(), { simulate: false, noise: true });
    assert.deepStrictEqual([...CARD_OPS], OPS, 'the same op list as card-collapse.js');
    assert.deepStrictEqual(sanitizeCardStates('nope'), {});
    data.set(CARDS_KEY, { simulate: 'garbage', equivalence: true });
    assert.deepStrictEqual(storage.get(), { equivalence: true });
});

module.exports = tests;
