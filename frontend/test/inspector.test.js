'use strict';
/**
 * Canvas Step mode (V2-F1): the state machine and scrubber of media/inspector-model.js,
 * and media/inspector.js + media/circuit-views.js together in the fake DOM.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createEnvironment } = require('./fake-dom');
const M = require('../media/inspector-model.js');

const URI = 'file:///a.py';
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const plain = x => JSON.parse(JSON.stringify(x));

/** A Bell-like result: step 0 + h (line 3) + barrier (no line) + cx (line 5); stopped at a measure on line 6. */
function bellResult() {
    const step = (index, op, bloch) => ({ index, op, amplitudes: [{ basis: '00', re: 1, im: 0, probability: 1 }], totalNonZero: 1, bloch });
    return {
        numQubits: 2, qubitLabels: ['q_0', 'q_1'], numInstructions: 4, truncated: false,
        stoppedAt: { index: 3, name: 'measure', line: 6, reason: 'measure' },
        steps: [
            step(null, null, [{ x: 0, y: 0, z: 1, purity: 1 }, { x: 0, y: 0, z: 1, purity: 1 }]),
            step(0, { name: 'h', qubits: [0], line: 3 }, [{ x: 1, y: 0, z: 0, purity: 1 }, { x: 0, y: 0, z: 1, purity: 1 }]),
            step(1, { name: 'barrier', qubits: [0, 1], line: null }, [{ x: 1, y: 0, z: 0, purity: 1 }, { x: 0, y: 0, z: 1, purity: 1 }]),
            step(2, { name: 'cx', qubits: [0, 1], line: 5 }, [{ x: 0, y: 0, z: 0, purity: 0.5 }, { x: 0, y: 0, z: 0, purity: 0.5 }]),
        ],
    };
}

/** Runs the model through actions; returns the final state and every effect. */
function run(actions, start) {
    let s = start || M.initial();
    const effects = [];
    for (const a of actions) {
        const out = M.reduce(s, URI, a);
        s = out.state;
        effects.push(...out.effects);
    }
    return { s, effects };
}

function enterAndAnswer(extra) {
    const entered = run([{ type: 'enter', circuit: 'qc', numQubits: 2 }]);
    const rid = entered.s.requestId;
    const out = run([{ type: 'result', msg: Object.assign({ requestId: rid, uri: URI, circuit: 'qc', ok: true, version: 3, snapshot: { name: 'qc' }, result: bellResult(), elapsedMs: 9 }, extra || {}) }], entered.s);
    return { s: out.s, effects: entered.effects.concat(out.effects), rid };
}

// ── State machine ───────────────────────────────────────────────────────────

test('model: entering Step sends one inspectRun; a result makes it ready at step 0', () => {
    const { s, effects, rid } = enterAndAnswer();
    const runs = effects.filter(e => e.type === 'inspectRun');
    assert.deepStrictEqual(runs, [{ type: 'inspectRun', requestId: rid, uri: URI, circuit: 'qc', refresh: false }]);
    assert.strictEqual(s.mode, 'step');
    assert.strictEqual(s.status, 'ready');
    assert.strictEqual(s.current, 0);
    assert.strictEqual(M.stepLabel(s), 'step 0 / 3');
    assert.strictEqual(s.version, 3);
});

test('model: inspectStep follows the current step (null for step 0 and for a step without a line), no repeats', () => {
    let { s } = enterAndAnswer();
    const lines = [];
    for (const step of [1, 1, 2, 3, 0]) {
        const out = M.reduce(s, URI, { type: 'goto', step });
        s = out.state;
        out.effects.filter(e => e.type === 'inspectStep').forEach(e => lines.push(e.line));
    }
    assert.deepStrictEqual(lines, [3, null, 5, null]);
});

test('scrubber: ←/→ step by one and stop at the ends; Home/End jump; other keys are ignored', () => {
    let { s } = enterAndAnswer();
    const key = k => { s = M.reduce(s, URI, { type: 'key', key: k }).state; return s.current; };
    assert.strictEqual(key('ArrowLeft'), 0);
    assert.strictEqual(key('ArrowRight'), 1);
    assert.strictEqual(key('End'), 3);
    assert.strictEqual(key('ArrowRight'), 3, 'no step past the last (the stop point is not reachable)');
    assert.strictEqual(key('Home'), 0);
    assert.strictEqual(key('Enter'), 0);
    assert.strictEqual(M.stepForKey(s, 'Tab'), null);
});

test('scrubber: goto clamps and rounds; scrubbing is ignored unless ready', () => {
    let { s } = enterAndAnswer();
    s = M.reduce(s, URI, { type: 'goto', step: 99 }).state;
    assert.strictEqual(s.current, 3);
    s = M.reduce(s, URI, { type: 'goto', step: -4 }).state;
    assert.strictEqual(s.current, 0);
    s = M.reduce(s, URI, { type: 'goto', step: 1.6 }).state;
    assert.strictEqual(s.current, 2);
    const loading = run([{ type: 'enter', circuit: 'qc', numQubits: 2 }, { type: 'goto', step: 2 }]).s;
    assert.strictEqual(loading.current, 0);
});

test('clicking gates: jumps to the step after the lowest reachable instruction; past the stop it does nothing', () => {
    let { s } = enterAndAnswer();
    assert.strictEqual(M.stepForGates(s, [2, 0]), 1);
    assert.strictEqual(M.stepForGates(s, [3]), null, 'index 3 is the measure the Inspector stopped at');
    s = M.reduce(s, URI, { type: 'gates', indices: [2] }).state;
    assert.strictEqual(s.current, 3);
    s = M.reduce(s, URI, { type: 'gates', indices: [7] }).state;
    assert.strictEqual(s.current, 3);
    assert.deepStrictEqual(M.currentIndices(s), [2]);
});

test('staleness: inspectStale clears the line mark and keeps the steps; un-stale restores it', () => {
    let { s } = enterAndAnswer();
    s = M.reduce(s, URI, { type: 'goto', step: 1 }).state;
    let out = M.reduce(s, URI, { type: 'stale', stale: true });
    assert.deepStrictEqual(plain(out.effects), [{ type: 'inspectStep', uri: URI, line: null }]);
    assert.strictEqual(out.state.status, 'ready');
    assert.ok(out.state.stale);
    out = M.reduce(out.state, URI, { type: 'stale', stale: false });
    assert.deepStrictEqual(plain(out.effects), [{ type: 'inspectStep', uri: URI, line: 3 }]);
});

test('STALE answer: "paused" without a result; with one the steps stay (and Refresh fails with a note)', () => {
    const entered = run([{ type: 'enter', circuit: 'qc', numQubits: 2 }]);
    const paused = run([{ type: 'result', msg: { requestId: entered.s.requestId, ok: false, code: 'STALE', error: 'Paused, code changed. Refresh to re-run.' } }], entered.s).s;
    assert.strictEqual(paused.status, 'paused');
    assert.strictEqual(paused.note, null);

    let { s } = enterAndAnswer();
    s = M.reduce(s, URI, { type: 'refresh', circuit: 'qc', numQubits: 2 }).state;
    const out = M.reduce(s, URI, { type: 'result', msg: { requestId: s.requestId, ok: false, code: 'STALE', error: 'SyntaxError: invalid syntax (line 4)' } });
    assert.strictEqual(out.state.status, 'ready');
    assert.ok(out.state.stale && out.state.result);
    assert.strictEqual(out.state.note, 'SyntaxError: invalid syntax (line 4)');
});

test('Refresh: inspectRun with refresh, the step position is kept for the same circuit', () => {
    let { s } = enterAndAnswer();
    s = M.reduce(s, URI, { type: 'goto', step: 2 }).state;
    const out = M.reduce(s, URI, { type: 'refresh', circuit: 'qc', numQubits: 2 });
    const req = out.effects.find(e => e.type === 'inspectRun');
    assert.strictEqual(req.refresh, true);
    s = M.reduce(out.state, URI, { type: 'result', msg: { requestId: req.requestId, ok: true, circuit: 'qc', result: bellResult(), snapshot: {} } }).state;
    assert.strictEqual(s.current, 2);
});

test('another circuit: the panel is cleared and a new request starts at step 0', () => {
    let { s } = enterAndAnswer();
    s = M.reduce(s, URI, { type: 'goto', step: 3 }).state;
    const out = M.reduce(s, URI, { type: 'show', circuit: 'ghz', numQubits: 3 });
    assert.strictEqual(out.state.result, null);
    assert.strictEqual(out.state.current, 0);
    assert.strictEqual(out.effects.find(e => e.type === 'inspectRun').circuit, 'ghz');
    assert.ok(out.effects.filter(e => e.type === 'inspectStep').every(e => e.line === null), 'no line is marked while loading');
});

test('a newer request supersedes: the older answer is ignored, and leaving cancels the one in flight', () => {
    const a = run([{ type: 'enter', circuit: 'qc', numQubits: 2 }]);
    const b = M.reduce(a.s, URI, { type: 'refresh', circuit: 'qc', numQubits: 2 });
    assert.deepStrictEqual(plain(b.effects[0]), { type: 'inspectCancel', requestId: a.s.requestId });
    const stale = M.reduce(b.state, URI, { type: 'result', msg: { requestId: a.s.requestId, ok: true, result: bellResult() } });
    assert.strictEqual(stale.state.status, 'loading');
    const left = M.reduce(b.state, URI, { type: 'leave' });
    assert.deepStrictEqual(plain(left.effects.filter(e => e.type === 'inspectCancel')), [{ type: 'inspectCancel', requestId: b.state.requestId }]);
    assert.strictEqual(left.state.mode, 'live');
    const late = M.reduce(left.state, URI, { type: 'result', msg: { requestId: b.state.requestId, ok: true, result: bellResult() } });
    assert.strictEqual(late.state.result, null, 'an answer after leaving is dropped');
});

test('leaving Step clears the line mark; slow and cancelled follow the request', () => {
    let { s } = enterAndAnswer();
    s = M.reduce(s, URI, { type: 'goto', step: 1 }).state;
    const left = M.reduce(s, URI, { type: 'leave' });
    assert.deepStrictEqual(plain(left.effects), [{ type: 'inspectStep', uri: URI, line: null }]);

    const a = run([{ type: 'enter', circuit: 'qc', numQubits: 2 }]);
    let t = M.reduce(a.s, URI, { type: 'slow', requestId: 'other' }).state;
    assert.strictEqual(t.status, 'loading');
    t = M.reduce(t, URI, { type: 'slow', requestId: a.s.requestId }).state;
    assert.strictEqual(t.status, 'slow');
    t = M.reduce(t, URI, { type: 'cancelled', msg: { requestId: a.s.requestId } }).state;
    assert.strictEqual(t.status, 'cancelled');
});

test('errors: the code, message and parameters are kept; more than 12 qubits fails without a request', () => {
    const a = run([{ type: 'enter', circuit: 'qc', numQubits: 2 }]);
    const e = M.reduce(a.s, URI, { type: 'result', msg: { requestId: a.s.requestId, ok: false, code: 'UNBOUND_PARAMETERS', error: 'x', parameters: ['θ', 7, 'φ'] } }).state;
    assert.strictEqual(e.status, 'error');
    assert.deepStrictEqual(e.error, { message: 'x', code: 'UNBOUND_PARAMETERS', parameters: ['θ', 'φ'] });
    const wide = run([{ type: 'enter', circuit: 'big', numQubits: 13 }]);
    assert.strictEqual(wide.effects.filter(x => x.type === 'inspectRun').length, 0);
    assert.strictEqual(wide.s.error.code, 'LIMIT_EXCEEDED');
    assert.strictEqual(wide.s.error.message, 'The Inspector is limited to 12 qubits (circuit has 13).');
});

test('sphere windows: 8 per window; one window up to 8 qubits', () => {
    assert.deepStrictEqual(M.sphereWindows(8).map(w => w.label), ['0–7']);
    assert.deepStrictEqual(M.sphereWindows(10).map(w => [w.start, w.end, w.label]), [[0, 7, '0–7'], [8, 9, '8–9']]);
    assert.deepStrictEqual(M.sphereWindows(9).map(w => w.label), ['0–7', '8']);
    assert.deepStrictEqual(M.sphereWindows(0), []);
});

// ── inspector.js + circuit-views.js in the fake DOM ─────────────────────────

const MEDIA = path.join(__dirname, '..', 'media');
const SOURCES = ['circuit-views.js', 'inspector-model.js', 'inspector.js'].map(f => fs.readFileSync(path.join(MEDIA, f), 'utf8'));

const CIRCUIT = {
    name: 'qc', num_qubits: 2, num_gates: 2, textDraw: 'HHHH\nBBBB\nXXXX\nMMMM',
    lines: [{ line: 3, callLines: [3] }, null, { line: 5, callLines: [5] }, { line: 6, callLines: [6] }],
    drawingMap: [0, 1, 2, 3].map(i => ({ index: i, spans: [{ row: i, colStart: 0, colEnd: 4 }] })),
};

/** setTimeout/clearTimeout whose callbacks run only when the test calls fire(). */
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

function loadWebview(timers) {
    const env = createEnvironment();
    // What the provider HTML declares on the two toggle buttons.
    env.document.getElementById('canvas-mode-live').dataset.mode = 'live';
    env.document.getElementById('canvas-mode-step').dataset.mode = 'step';
    const context = vm.createContext({
        window: env.window, document: env.document, console,
        setTimeout: timers ? timers.setTimeout : setTimeout,
        clearTimeout: timers ? timers.clearTimeout : clearTimeout,
        setInterval: timers ? timers.setInterval : setInterval,
        clearInterval: timers ? timers.clearInterval : clearInterval,
        CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
        navigator: {},
    });
    SOURCES.forEach(src => vm.runInContext(src, context));
    env.send({ type: 'activeFile', uri: URI, fileName: 'a.py', isQuantum: true, framework: 'qiskit', config: { maxQubits: 25, maxGates: 100 } });
    env.send({ type: 'extractStart', requestId: 1, uri: URI, version: 1 });
    env.send({ type: 'extractResult', requestId: 1, uri: URI, version: 1, circuits: [CIRCUIT], elapsedMs: 5 });
    env.$ = id => env.byId.get(id) || env.document.getElementById(id);
    env.of = type => env.posted.filter(m => m.type === type);
    env.answer = (extra) => {
        const req = env.of('inspectRun').slice(-1)[0];
        env.send(Object.assign({ type: 'inspectResult', requestId: req.requestId, uri: URI, circuit: 'qc', ok: true, version: 1,
            snapshot: CIRCUIT, result: bellResult(), elapsedMs: 20, cached: false }, extra || {}));
        return req;
    };
    env.marked = () => env.$('canvas-drawing').find(c => c.classList && c.classList.contains('is-step')).map(c => c.dataset.gates);
    env.spanOf = i => env.$('canvas-drawing').find(c => c.classList && c.classList.contains('gate-span') && c.dataset.gates === String(i))[0];
    env.click = span => (env.$('canvas-drawing').handlers.click || []).forEach(h => h({ target: { closest: () => span } }));
    return env;
}

test('webview: Step sends one inspectRun for the selected circuit; the scrubber appears with "step 0 / 3"', () => {
    const env = loadWebview();
    assert.strictEqual(env.$('canvas-mode-step').disabled, false);
    env.$('canvas-mode-step').click();
    assert.deepStrictEqual(plain(env.of('inspectRun')).map(m => [m.circuit, m.refresh]), [['qc', false]]);
    assert.strictEqual(env.$('canvas-mode-step').getAttribute('aria-checked'), 'true');
    assert.strictEqual(env.$('inspector-scrubber').hidden, true, 'no scrubber while loading');
    env.answer();
    assert.strictEqual(env.$('inspector-scrubber').hidden, false);
    assert.strictEqual(env.$('inspector-step-label').textContent, 'step 0 / 3');
    assert.strictEqual(env.$('inspector-slider').max, '3');
    assert.strictEqual(env.$('canvas-status').hidden, true, 'the Live status line is hidden in Step mode');
});

test('webview: the slider marks the step\'s gate in the drawing and posts its line; the caption follows', () => {
    const env = loadWebview();
    env.$('canvas-mode-step').click();
    env.answer();
    const slider = env.$('inspector-slider');
    slider.value = '3';
    (slider.handlers.input || []).forEach(h => h({}));
    assert.deepStrictEqual(env.marked(), ['2']);
    assert.strictEqual(env.of('inspectStep').slice(-1)[0].line, 5);
    assert.strictEqual(env.$('inspector-step-label').textContent, 'step 3 / 3');
    const panel = env.$('inspector-panel');
    assert.ok(panel.textContent.includes('After cx on q_0, q_1 · line 5'));
    assert.ok(panel.textContent.includes('Stopped at line 6 (measure)'));
    assert.ok(panel.textContent.includes('purity 0.50'));
});

test('webview: in Step mode a gate click jumps to its step; in Live mode it reveals the line', () => {
    const env = loadWebview();
    env.click(env.spanOf(0));
    assert.deepStrictEqual(plain(env.of('revealLine')), [{ type: 'revealLine', uri: URI, line: 3 }]);
    env.$('canvas-mode-step').click();
    env.answer();
    env.click(env.spanOf(2));
    assert.strictEqual(env.$('inspector-step-label').textContent, 'step 3 / 3');
    assert.strictEqual(env.of('revealLine').length, 1, 'no revealLine in Step mode');
    env.click(env.spanOf(3));   // the measure the Inspector stopped at
    assert.strictEqual(env.$('inspector-step-label').textContent, 'step 3 / 3');
});

test('webview: the scrubber keys (Home/End, buttons) and leaving Step (mark cleared, Live again)', () => {
    const env = loadWebview();
    env.$('canvas-mode-step').click();
    env.answer();
    const key = k => (env.$('inspector-scrubber').handlers.keydown || []).forEach(h => h({ key: k, target: env.$('inspector-next'), preventDefault() {} }));
    key('End');
    assert.strictEqual(env.$('inspector-step-label').textContent, 'step 3 / 3');
    env.$('inspector-prev').click();
    assert.strictEqual(env.$('inspector-step-label').textContent, 'step 2 / 3');
    key('Home');
    assert.strictEqual(env.$('inspector-step-label').textContent, 'step 0 / 3');
    env.$('inspector-next').click();
    assert.strictEqual(env.of('inspectStep').slice(-1)[0].line, 3);
    env.$('canvas-mode-live').click();
    assert.strictEqual(env.of('inspectStep').slice(-1)[0].line, null);
    assert.strictEqual(env.$('inspector-panel').hidden, true);
    assert.deepStrictEqual(env.marked(), []);
});

test('webview: inspectStale shows the paused banner; its Refresh re-extracts and re-inspects', () => {
    const env = loadWebview();
    env.$('canvas-mode-step').click();
    env.answer();
    env.send({ type: 'inspectStale', uri: URI, stale: true });
    assert.strictEqual(env.$('inspector-paused').hidden, false);
    env.$('inspector-paused-refresh').click();
    assert.deepStrictEqual(plain(env.of('inspectRun')).map(m => m.refresh), [false, true]);
    env.answer();
    assert.strictEqual(env.$('inspector-paused').hidden, true);
});

test('webview: the Canvas Refresh button re-inspects in Step mode and re-extracts in Live mode', () => {
    const env = loadWebview();
    env.$('canvas-refresh').click();
    assert.strictEqual(env.of('extractRefresh').length, 1);
    env.$('canvas-mode-step').click();
    env.answer();
    env.$('canvas-refresh').click();
    assert.strictEqual(env.of('extractRefresh').length, 1);
    assert.strictEqual(env.of('inspectRun').slice(-1)[0].refresh, true);
});

test('webview: an error keeps the Live drawing and shows the message as text (unbound parameters: how to bind in code)', () => {
    const env = loadWebview();
    env.$('canvas-mode-step').click();
    env.answer({ ok: false, code: 'UNBOUND_PARAMETERS', error: 'This circuit has unbound parameters: θ', parameters: ['θ', '<img src=x onerror=alert(1)>'] });
    const panel = env.$('inspector-panel');
    assert.ok(panel.textContent.includes('This circuit has unbound parameters: θ, <img src=x onerror=alert(1)>. '
        + 'Assign values in code to step through it, for example:'), panel.textContent);
    const example = panel.find(c => c.tagName === 'CODE')[0];
    assert.strictEqual(example.textContent, 'qc.assign_parameters({"θ": 0.5})');
    assert.ok(!panel.textContent.includes('F4'), 'no internal feature ids in user-facing text');
    assert.strictEqual(panel.find(c => c.tagName === 'IMG').length, 0);
    assert.strictEqual(env.$('inspector-scrubber').hidden, true);
    // Live behaviour of the drawing: a click reveals the line.
    env.click(env.spanOf(0));
    assert.deepStrictEqual(plain(env.of('revealLine')).map(m => m.line), [3]);
});

test('webview: after 2s "Still running… [Cancel]"; Cancel posts inspectCancel; a newer request re-arms the timer', () => {
    const timers = fakeTimers();
    const env = loadWebview(timers);
    env.$('canvas-mode-step').click();
    const first = env.of('inspectRun')[0];
    timers.fire();
    const status = env.$('inspector-status');
    assert.ok(status.textContent.startsWith('Still running…'), status.textContent);
    const cancel = status.find(c => c.tagName === 'BUTTON')[0];
    cancel.click();
    assert.deepStrictEqual(plain(env.of('inspectCancel')), [{ type: 'inspectCancel', requestId: first.requestId }]);
    env.send({ type: 'inspectCancelled', requestId: first.requestId, uri: URI });
    assert.ok(status.textContent.includes('Cancelled. Press Refresh to try again.'));

    env.$('canvas-refresh').click();            // a new request
    env.$('canvas-refresh').click();            // and a newer one, within 2s
    assert.strictEqual(timers.pending(), 1, 'one slow timer, for the newest request');
    timers.fire();
    assert.ok(status.textContent.startsWith('Still running…'));
    env.answer();
    assert.strictEqual(status.textContent, 'Step mode · computed in 0.0s');
});

test('webview: the mode is remembered per file (webview state) and restored for that file', () => {
    const env = loadWebview();
    env.$('canvas-mode-step').click();
    const state = env.window.vscode.getState();
    assert.deepStrictEqual(plain(state.inspectorModes), { [URI]: 'step' });
    env.$('canvas-mode-live').click();
    assert.deepStrictEqual(plain(env.window.vscode.getState().inspectorModes), {});
});

module.exports = tests;
