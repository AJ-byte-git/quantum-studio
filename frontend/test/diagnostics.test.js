'use strict';
/** DiagnosticsController, the quick fix and the runtime-error plumbing of LiveCircuitController (V2-F3). */
const assert = require('assert');
const path = require('path');
const { install, makeDoc } = require('./vscode-stub');

const vscode = install();
const OUT = path.join(__dirname, '..', '..', 'out', 'services');
const { DiagnosticsController, DiagnosticsCodeActionProvider, buildChatQuestion, stripLineSuffix, DIAGNOSTICS_SOURCE } =
    require(path.join(OUT, 'DiagnosticsController.js'));
const { LiveCircuitController } = require(path.join(OUT, 'LiveCircuitController.js'));

const CODE = [
    'from qiskit import QuantumCircuit',     // 1
    'qc = QuantumCircuit(3, 3)',             // 2
    'qc.h(0)',                               // 3
    'qc.measure(0, 0)',                      // 4
    '    qc.x(0)',                           // 5 (indented on purpose)
    'x = 1 / 0',                             // 6
].join('\n');

const circuit = (name, diagnostics) => ({ name, diagnostics, num_qubits: 3 });
const D = (rule, severity, message, line, qubits = []) => ({ rule, severity, message, line, qubits });

/** A LiveCircuitController double: only what DiagnosticsController reads. */
function fakeLive() {
    const emitter = new vscode.EventEmitter();
    const live = {
        onDidSettle: emitter.event,
        settle: uri => emitter.fire(uri),
        current: true,
        shown: undefined,
        failure: undefined,
        isCurrent() { return this.current; },
        getShown() { return this.shown; },
        getCurrentFailure() { return this.failure; },
    };
    return live;
}

function setup(text = CODE) {
    vscode.__collections.length = 0;
    vscode.__settings = vscode.__settings || {};
    Object.keys(vscode.__settings).forEach(k => delete vscode.__settings[k]);
    const live = fakeLive();
    const doc = makeDoc(text);
    vscode.workspace.textDocuments.length = 0;
    vscode.workspace.textDocuments.push(doc);
    const posted = [];
    const controller = new DiagnosticsController(live, m => posted.push(m), () => true);
    const collection = vscode.__collections[vscode.__collections.length - 1];
    const entries = () => collection.entries.get(doc.uri.toString()) || [];
    return { live, doc, posted, controller, collection, entries };
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('squiggles: severity map, source, code, trimmed-line range', () => {
    const t = setup();
    t.live.shown = { circuits: [circuit('qc', [
        D('gate-after-measure', 'warning', 'q0 is used after measurement', 5, [0]),
        D('unused-qubit', 'info', 'Qubit 2 unused', 2, [2]),
        D('compose-width', 'error', 'boom', 3),
    ])] };
    t.live.settle(t.doc.uri.toString());
    const list = t.entries();
    assert.strictEqual(list.length, 3);
    const byCode = Object.fromEntries(list.map(d => [d.code, d]));
    assert.strictEqual(byCode['gate-after-measure'].severity, vscode.DiagnosticSeverity.Warning);
    assert.strictEqual(byCode['unused-qubit'].severity, vscode.DiagnosticSeverity.Information);
    assert.strictEqual(byCode['compose-width'].severity, vscode.DiagnosticSeverity.Error);
    assert.ok(list.every(d => d.source === DIAGNOSTICS_SOURCE));
    // line 5 is "    qc.x(0)": the range starts after the indentation and ends at the line end
    const r = byCode['gate-after-measure'].range;
    assert.deepStrictEqual([r.start.line, r.start.character, r.end.line, r.end.character], [4, 4, 4, 11]);
    assert.strictEqual(byCode['gate-after-measure'].message, 'q0 is used after measurement');   // one circuit: no prefix
});

test('several circuits: messages are prefixed with the circuit name; null line gets no squiggle', () => {
    const t = setup();
    t.live.shown = { circuits: [
        circuit('bell', [D('gate-after-measure', 'warning', 'q0 is used after measurement', 5, [0])]),
        circuit('ghz', [D('depth', 'info', 'Depth 64 — may be slow to simulate', null)]),
    ] };
    t.live.settle(t.doc.uri.toString());
    assert.deepStrictEqual(t.entries().map(d => d.message), ['bell: q0 is used after measurement']);
});

test('stale document: the collection is cleared for the file', () => {
    const t = setup();
    t.live.shown = { circuits: [circuit('qc', [D('depth', 'info', 'x', 2)])] };
    t.live.settle(t.doc.uri.toString());
    assert.strictEqual(t.entries().length, 1);
    t.live.current = false;                       // edited / syntax error / busy / cancelled
    vscode.workspace.onDidChangeTextDocument.fire({ document: t.doc });
    assert.strictEqual(t.entries().length, 0);
    t.live.current = true;                        // fixed again (or undo to the same text)
    vscode.workspace.onDidChangeTextDocument.fire({ document: t.doc });
    assert.strictEqual(t.entries().length, 1);
});

test('runtime error of the latest run: one Error on its line, code runtime-error, suffix stripped', () => {
    const t = setup();
    t.live.current = false;
    t.live.failure = { version: 1, text: CODE, error: 'ZeroDivisionError: division by zero (line 6)', code: 'EXECUTION_ERROR', line: 6 };
    t.live.settle(t.doc.uri.toString());
    const list = t.entries();
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].code, 'runtime-error');
    assert.strictEqual(list[0].severity, vscode.DiagnosticSeverity.Error);
    assert.strictEqual(list[0].message, 'ZeroDivisionError: division by zero');
    assert.strictEqual(list[0].range.start.line, 5);
});

test('runtime error named by the runner (compose-width): that id is the code and can be muted on its own', () => {
    const t = setup();
    t.live.current = false;
    t.live.failure = { version: 1, text: CODE, error: "Can't compose a 5-qubit circuit onto 3 qubits (line 6)", code: 'EXECUTION_ERROR', line: 6, rule: 'compose-width' };
    t.live.settle(t.doc.uri.toString());
    assert.deepStrictEqual(t.entries().map(d => [d.code, d.message]), [['compose-width', "Can't compose a 5-qubit circuit onto 3 qubits"]]);
    vscode.__settings['quantumStudio.diagnostics.disabledRules'] = ['runtime-error'];       // a different id: still shown
    vscode.workspace.onDidChangeConfiguration.fire({ affectsConfiguration: () => true });
    assert.strictEqual(t.entries().length, 1);
    vscode.__settings['quantumStudio.diagnostics.disabledRules'] = ['compose-width'];
    vscode.workspace.onDidChangeConfiguration.fire({ affectsConfiguration: () => true });
    assert.strictEqual(t.entries().length, 0);
});

test('syntax error (no line): nothing, and older circuit diagnostics are not kept', () => {
    const t = setup();
    t.live.shown = { circuits: [circuit('qc', [D('depth', 'info', 'x', 2)])] };
    t.live.settle(t.doc.uri.toString());
    assert.strictEqual(t.entries().length, 1);
    t.live.current = false;
    t.live.failure = { version: 2, text: CODE, error: "SyntaxError: '(' was never closed (line 2)", code: 'EXECUTION_ERROR', line: undefined };
    t.live.settle(t.doc.uri.toString());
    assert.strictEqual(t.entries().length, 0);
});

test('settings: enabled=false clears everything; disabledRules mutes only those rules; no reload needed', () => {
    const t = setup();
    t.live.shown = { circuits: [circuit('qc', [D('depth', 'info', 'Depth', 2), D('unused-qubit', 'info', 'Qubit 2 unused', 2)])] };
    t.live.settle(t.doc.uri.toString());
    assert.strictEqual(t.entries().length, 2);

    vscode.__settings['quantumStudio.diagnostics.disabledRules'] = ['depth'];
    vscode.workspace.onDidChangeConfiguration.fire({ affectsConfiguration: s => s === 'quantumStudio.diagnostics' });
    assert.deepStrictEqual(t.entries().map(d => d.code), ['unused-qubit']);
    assert.deepStrictEqual(t.posted.pop(), { type: 'diagnosticsConfig', enabled: true, disabledRules: ['depth'] });

    vscode.__settings['quantumStudio.diagnostics.enabled'] = false;
    vscode.workspace.onDidChangeConfiguration.fire({ affectsConfiguration: () => true });
    assert.strictEqual(t.entries().length, 0);
    assert.strictEqual(t.posted.pop().enabled, false);

    vscode.__settings['quantumStudio.diagnostics.enabled'] = true;
    vscode.__settings['quantumStudio.diagnostics.disabledRules'] = [];
    vscode.workspace.onDidChangeConfiguration.fire({ affectsConfiguration: () => true });
    assert.strictEqual(t.entries().length, 2);
});

test('unrelated settings changes do nothing; webview ready re-posts the settings', () => {
    const t = setup();
    vscode.workspace.onDidChangeConfiguration.fire({ affectsConfiguration: () => false });
    assert.strictEqual(t.posted.length, 0);
    t.controller.onWebviewReady();
    assert.deepStrictEqual(t.posted, [{ type: 'diagnosticsConfig', enabled: true, disabledRules: [] }]);
});

test('closing a file clears its entries', () => {
    const t = setup();
    t.live.shown = { circuits: [circuit('qc', [D('depth', 'info', 'x', 2)])] };
    t.live.settle(t.doc.uri.toString());
    assert.strictEqual(t.entries().length, 1);
    vscode.workspace.onDidCloseTextDocument.fire(t.doc);
    assert.strictEqual(t.entries().length, 0);
});

test('a runner without diagnostics (older version) produces nothing', () => {
    const t = setup();
    t.live.shown = { circuits: [{ name: 'qc' }] };
    t.live.settle(t.doc.uri.toString());
    assert.strictEqual(t.entries().length, 0);
});

test('quick fix: offered only on Quantum Studio diagnostics, runs the ask-chat command', () => {
    const t = setup();
    t.live.shown = { circuits: [circuit('qc', [D('gate-after-measure', 'warning', 'q0 is used after measurement', 5, [0])])] };
    t.live.settle(t.doc.uri.toString());
    const ours = t.entries()[0];
    const foreign = new vscode.Diagnostic(ours.range, 'pylance says no', 0);
    foreign.source = 'Pylance';
    const actions = new DiagnosticsCodeActionProvider().provideCodeActions(t.doc, ours.range, { diagnostics: [ours, foreign] });
    assert.strictEqual(actions.length, 1);
    assert.strictEqual(actions[0].title, 'Ask Quantum Studio Chat about this');
    assert.strictEqual(actions[0].kind, vscode.CodeActionKind.QuickFix);
    assert.strictEqual(actions[0].command.command, 'quantum-studio.askChat');
    assert.deepStrictEqual(actions[0].command.arguments.slice(1), [4, 'gate-after-measure', 'q0 is used after measurement']);
});

test('chat question includes the diagnostic and the (trimmed) line of code', () => {
    const doc = makeDoc(CODE);
    assert.strictEqual(buildChatQuestion(doc, 4, 'gate-after-measure', 'q0 is used after measurement'),
        'Quantum Studio flagged line 5 (gate-after-measure): "q0 is used after measurement"\nCode: qc.x(0)\nWhat does this mean, and how should I fix it?');
    assert.ok(buildChatQuestion(makeDoc('x'.repeat(500)), 0, 'r', 'm').includes('Code: ' + 'x'.repeat(200) + '\n'));
});

test('stripLineSuffix', () => {
    assert.strictEqual(stripLineSuffix('ValueError: bad (line 12)'), 'ValueError: bad');
    assert.strictEqual(stripLineSuffix('no suffix'), 'no suffix');
});

// ── LiveCircuitController: runtime error line + failure bookkeeping ──────────
function liveWith(results) {
    const posted = [];
    const extractor = { extractCircuits: async () => results.shift() };
    const live = new LiveCircuitController(extractor, m => posted.push(m), () => true);
    return { live, posted };
}
const tick = () => new Promise(r => setTimeout(r, 5));

test('LiveCircuitController: the error line is passed to the webview and remembered for the current document only', async () => {
    const doc = makeDoc(CODE);
    const { live, posted } = liveWith([
        { success: false, circuits: [], error: 'ZeroDivisionError: division by zero (line 6)', code: 'EXECUTION_ERROR', line: 6 },
        { success: true, circuits: [{ name: 'qc' }], error: null },
    ]);
    live.runNow(doc); await tick();
    const err = posted.find(m => m.type === 'extractError');
    assert.strictEqual(err.line, 6);
    assert.strictEqual(err.rule, undefined);
    assert.strictEqual(live.getCurrentFailure(doc).line, 6);
    doc.version = 2; doc.text += '\n# edit';                   // edited since: no longer current
    assert.strictEqual(live.getCurrentFailure(doc), undefined);
    doc.text = CODE;                                           // undo to the same text: current again
    assert.strictEqual(live.getCurrentFailure(doc).line, 6);
    live.runNow(doc, { force: true }); await tick();           // a later success clears it
    assert.strictEqual(live.getCurrentFailure(doc), undefined);
});

test('LiveCircuitController: the rule of a runtime error is passed on and remembered', async () => {
    const doc = makeDoc(CODE);
    const { live, posted } = liveWith([{ success: false, circuits: [], error: 'x (line 6)', code: 'EXECUTION_ERROR', line: 6, rule: 'compose-width' }]);
    live.runNow(doc); await tick();
    assert.strictEqual(posted.find(m => m.type === 'extractError').rule, 'compose-width');
    assert.strictEqual(live.getCurrentFailure(doc).rule, 'compose-width');
});

test('LiveCircuitController: a syntax error carries no line', async () => {
    const doc = makeDoc(CODE);
    const { live, posted } = liveWith([{ success: false, circuits: [], error: "SyntaxError: bad (line 2)", code: 'EXECUTION_ERROR' }]);
    live.runNow(doc); await tick();
    assert.strictEqual(posted.find(m => m.type === 'extractError').line, undefined);
    assert.strictEqual(live.getCurrentFailure(doc).line, undefined);
});

module.exports = tests;
