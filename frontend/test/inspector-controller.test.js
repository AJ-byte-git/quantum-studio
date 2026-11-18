'use strict';
/** InspectorController (V2-F1): /inspect requests, the cache, Refresh, staleness and the step decoration. */
const assert = require('assert');
const path = require('path');
const { install, makeDoc, makeEditor } = require('./vscode-stub');

const vscode = install();
const OUT = path.join(__dirname, '..', '..', 'out', 'services');
const { InspectorController, INSPECT_CODES, isInspectResult } = require(path.join(OUT, 'InspectorController.js'));

const URI = 'file:///a.py';
const CODE = ['from qiskit import QuantumCircuit', 'qc = QuantumCircuit(2)', 'qc.h(0)', 'qc.cx(0, 1)'].join('\n');
const CIRCUIT = { name: 'qc', num_qubits: 2, textDraw: 'x', lines: [] };
const RESULT = { numQubits: 2, qubitLabels: ['q_0', 'q_1'], numInstructions: 2, truncated: false, stoppedAt: null,
    steps: [{ index: null, op: null, amplitudes: [], totalNonZero: 1, bloch: [] }, { index: 0, op: { name: 'h', qubits: [0], line: 3 }, amplitudes: [], totalNonZero: 2, bloch: [] }] };

/** A LiveCircuitController double: only what InspectorController reads. */
function fakeLive(doc) {
    const emitter = new vscode.EventEmitter();
    const live = {
        onDidSettle: emitter.event,
        shown: { requestId: 1, version: doc.version, text: doc.getText(), circuits: [CIRCUIT] },
        inFlight: false,
        failure: undefined,
        runs: [],
        isCurrent(d) { return !!this.shown && (this.shown.version === d.version || this.shown.text === d.getText()); },
        getShown() { return this.shown; },
        getCurrentFailure() { return this.failure; },
        isInFlight() { return this.inFlight; },
        runNow(d, opts) { this.runs.push(opts); this.inFlight = true; emitter.fire(URI); },
        /** The forced extraction finished: new shown text (or a failure), then settle. */
        finish(shown) { if (shown) this.shown = shown; this.inFlight = false; emitter.fire(URI); },
    };
    return live;
}

function fakeExtractor(answer) {
    const calls = [];
    return {
        calls,
        answer,
        analyze(op, payload, signal) {
            calls.push({ op, payload });
            const out = typeof this.answer === 'function' ? this.answer(signal) : this.answer;
            return Promise.resolve(out);
        },
    };
}

function setup(answer = { success: true, result: RESULT }) {
    const doc = makeDoc(CODE, 4, URI);
    const editor = makeEditor(doc);
    vscode.window.activeTextEditor = editor;
    vscode.window.visibleTextEditors.length = 0;
    vscode.window.visibleTextEditors.push(editor);
    const live = fakeLive(doc);
    const extractor = fakeExtractor(answer);
    const posted = [];
    const controller = new InspectorController(live, extractor, m => posted.push(m));
    const decoration = vscode.__decorationTypes[vscode.__decorationTypes.length - 1];
    const marked = () => (editor.decorations.get(decoration) || []).map(r => r.start.line + 1);
    const edit = text => { doc.text = text; doc.version++; vscode.workspace.onDidChangeTextDocument.fire({ document: doc, contentChanges: [] }); };
    return { doc, editor, live, extractor, posted, controller, decoration, marked, edit };
}

const results = posted => posted.filter(m => m.type === 'inspectResult');
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('run: inspects the text of the shown extraction and posts the result with its circuit and version', async () => {
    const t = setup();
    await t.controller.run({ requestId: 'r1', uri: URI, circuit: 'qc' });
    assert.deepStrictEqual(t.extractor.calls, [{ op: 'inspect', payload: { code: CODE, circuit: 'qc' } }]);
    const [res] = results(t.posted);
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.requestId, 'r1');
    assert.strictEqual(res.version, 4);
    assert.strictEqual(res.snapshot, CIRCUIT);
    assert.strictEqual(res.cached, false);
});

test('run: the same circuit and extraction again comes from the cache (no request); Refresh never does', async () => {
    const t = setup();
    await t.controller.run({ requestId: 'r1', uri: URI, circuit: 'qc' });
    await t.controller.run({ requestId: 'r2', uri: URI, circuit: 'qc' });
    assert.strictEqual(t.extractor.calls.length, 1);
    assert.strictEqual(results(t.posted)[1].cached, true);
    const refreshing = t.controller.run({ requestId: 'r3', uri: URI, circuit: 'qc', refresh: true });
    assert.deepStrictEqual(t.live.runs, [{ force: true }], 'Refresh forces a new extraction first');
    t.live.finish();
    await refreshing;
    assert.strictEqual(t.extractor.calls.length, 2);
    assert.strictEqual(results(t.posted)[2].cached, false);
});

test('run: a document that no longer matches the extraction answers STALE without a request', async () => {
    const t = setup();
    t.doc.text = CODE + '\nqc.x(1)';
    t.doc.version = 5;
    await t.controller.run({ requestId: 'r1', uri: URI, circuit: 'qc' });
    assert.strictEqual(t.extractor.calls.length, 0);
    const [res] = results(t.posted);
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.code, INSPECT_CODES.stale);
});

test('Refresh: waits for the forced extraction, then inspects its text; a failed extraction answers STALE with its error', async () => {
    const t = setup();
    const newer = CODE + '\nqc.x(1)';
    t.doc.text = newer;
    t.doc.version = 6;
    const p = t.controller.run({ requestId: 'r1', uri: URI, circuit: 'qc', refresh: true });
    assert.strictEqual(t.extractor.calls.length, 0, 'nothing is inspected while the extraction runs');
    t.live.finish({ requestId: 2, version: 6, text: newer, circuits: [CIRCUIT] });
    await p;
    assert.strictEqual(t.extractor.calls[0].payload.code, newer);

    const u = setup();
    u.doc.text = 'qc = (';
    u.doc.version = 9;
    u.live.failure = { error: 'SyntaxError: invalid syntax (line 1)' };
    const q = u.controller.run({ requestId: 'r1', uri: URI, circuit: 'qc', refresh: true });
    u.live.finish();
    await q;
    const [res] = results(u.posted);
    assert.strictEqual(res.code, INSPECT_CODES.stale);
    assert.strictEqual(res.error, 'SyntaxError: invalid syntax (line 1)');
});

test('run: another active file, or a circuit not in the extraction, fail without a request', async () => {
    const t = setup();
    await t.controller.run({ requestId: 'r1', uri: 'file:///other.py', circuit: 'qc' });
    await t.controller.run({ requestId: 'r2', uri: URI, circuit: 'gone' });
    assert.strictEqual(t.extractor.calls.length, 0);
    assert.deepStrictEqual(results(t.posted).map(r => r.code), [INSPECT_CODES.fileChanged, INSPECT_CODES.circuitNotFound]);
});

test('errors pass through with code and parameters; a malformed result is INVALID_RESPONSE', async () => {
    const t = setup({ success: false, error: 'This circuit has unbound parameters: θ', code: 'UNBOUND_PARAMETERS', parameters: ['θ'] });
    await t.controller.run({ requestId: 'r1', uri: URI, circuit: 'qc' });
    const [res] = results(t.posted);
    assert.deepStrictEqual([res.ok, res.code, res.error, res.parameters], [false, 'UNBOUND_PARAMETERS', 'This circuit has unbound parameters: θ', ['θ']]);
    const u = setup({ success: true, result: { steps: 'nope' } });
    await u.controller.run({ requestId: 'r1', uri: URI, circuit: 'qc' });
    assert.strictEqual(results(u.posted)[0].code, 'INVALID_RESPONSE');
    assert.strictEqual(isInspectResult(RESULT), true);
});

test('cancel: aborts the request and posts inspectCancelled', async () => {
    const t = setup(signal => new Promise(resolve => signal.addEventListener('abort', () => resolve({ success: false, cancelled: true }))));
    const p = t.controller.run({ requestId: 'r1', uri: URI, circuit: 'qc' });
    t.controller.cancel('r1');
    await p;
    assert.deepStrictEqual(t.posted.filter(m => m.type !== 'inspectStale'), [{ type: 'inspectCancelled', requestId: 'r1', uri: URI }]);
});

test('staleness: an edit posts inspectStale once; undoing it posts stale false', async () => {
    const t = setup();
    await t.controller.run({ requestId: 'r1', uri: URI, circuit: 'qc' });
    t.edit(CODE + '\n# a');
    t.edit(CODE + '\n# ab');
    t.edit(CODE);
    assert.deepStrictEqual(t.posted.filter(m => m.type === 'inspectStale').map(m => m.stale), [true, false]);
});

test('decoration (D1): the step line is marked as a whole line; no selection change; revealed only if outside the viewport', async () => {
    const t = setup();
    await t.controller.run({ requestId: 'r1', uri: URI, circuit: 'qc' });
    const before = JSON.stringify(t.editor.selection);
    t.controller.showStep(URI, 3);
    assert.deepStrictEqual(t.marked(), [3]);
    assert.strictEqual(t.decoration.options.isWholeLine, true);
    assert.strictEqual(t.decoration.options.backgroundColor.id, 'editor.stackFrameHighlightBackground');
    assert.strictEqual(JSON.stringify(t.editor.selection), before);
    assert.deepStrictEqual(t.editor.reveals.map(r => [r.range.start.line, r.how]), [[2, vscode.TextEditorRevealType.InCenterIfOutsideViewport]]);
    t.controller.showStep(URI, 3);
    assert.strictEqual(t.editor.reveals.length, 1, 'the same line is not revealed again');
});

test('decoration: cleared by null, by going stale (restored when the text is back), and by another active file', async () => {
    const t = setup();
    await t.controller.run({ requestId: 'r1', uri: URI, circuit: 'qc' });
    t.controller.showStep(URI, 4);
    t.controller.showStep(URI, null);
    assert.deepStrictEqual(t.marked(), []);
    t.controller.showStep(URI, 4);
    t.edit(CODE + '\nqc.x(0)');
    assert.deepStrictEqual(t.marked(), [], 'stale: no mark on a line that may have moved');
    t.edit(CODE);
    assert.deepStrictEqual(t.marked(), [4]);
    const other = makeEditor(makeDoc('x = 1', 1, 'file:///b.py'));
    vscode.window.activeTextEditor = other;
    vscode.window.onDidChangeActiveTextEditor.fire(other);
    assert.deepStrictEqual(t.marked(), []);
});

test('decoration: never before an inspection of that text; cleared on webview reset and on sign-out', async () => {
    const t = setup();
    t.controller.showStep(URI, 3);
    assert.deepStrictEqual(t.marked(), [], 'nothing inspected yet');
    await t.controller.run({ requestId: 'r1', uri: URI, circuit: 'qc' });
    t.controller.showStep(URI, 3);
    t.controller.onWebviewReset();
    assert.deepStrictEqual(t.marked(), []);
    t.controller.showStep(URI, 3);
    t.controller.reset();
    assert.deepStrictEqual(t.marked(), []);
    t.controller.showStep(URI, 3);
    assert.deepStrictEqual(t.marked(), [], 'sign-out forgets the inspected text');
    t.controller.dispose();
    assert.strictEqual(t.decoration.disposed, true);
});

test('parameter values (V2-F4): sent to /inspect after checks; the cache is keyed by them, so a slider move is never answered with another point', async () => {
    const t = setup();
    await t.controller.run({ requestId: 'a', uri: URI, circuit: 'qc', parameterValues: { 'θ': 0.5, bad: NaN, text: 'x', big: Infinity } });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(t.extractor.calls[0].payload.parameterValues)), { 'θ': 0.5 }, 'only finite numbers go to the backend');
    await t.controller.run({ requestId: 'b', uri: URI, circuit: 'qc', parameterValues: { 'θ': 0.5 } });
    assert.strictEqual(t.extractor.calls.length, 1, 'the same values come from the cache');
    assert.strictEqual(results(t.posted)[1].cached, true);
    await t.controller.run({ requestId: 'c', uri: URI, circuit: 'qc', parameterValues: { 'θ': 0.75 } });
    assert.strictEqual(t.extractor.calls.length, 2, 'other values are a new request');
    assert.strictEqual(t.extractor.calls[1].payload.parameterValues['θ'], 0.75);
    assert.strictEqual(results(t.posted)[2].cached, false);
    await t.controller.run({ requestId: 'd', uri: URI, circuit: 'qc' });
    assert.strictEqual(t.extractor.calls.length, 3, 'no values is yet another key');
    assert.ok(!('parameterValues' in t.extractor.calls[2].payload), 'and none are sent');
    t.controller.dispose();
});

module.exports = tests;
