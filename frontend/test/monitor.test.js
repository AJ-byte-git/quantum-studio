'use strict';
/** The Monitor diagnostics card and the Canvas highlight of media/circuit-views.js (V2-F3). */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createEnvironment } = require('./fake-dom');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'media', 'circuit-views.js'), 'utf8');
const URI = 'file:///a.py';

function load() {
    const env = createEnvironment();
    const context = vm.createContext({
        window: env.window, document: env.document, console, setTimeout, clearTimeout, setInterval, clearInterval,
        CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
        navigator: {},
    });
    vm.runInContext(SOURCE, context);
    env.send({ type: 'activeFile', uri: URI, fileName: 'a.py', isQuantum: true, framework: 'qiskit', config: { maxQubits: 25, maxGates: 100 } });
    return env;
}

function result(env, circuits) {
    env.send({ type: 'extractStart', requestId: 1, uri: URI, version: 1 });
    env.send({ type: 'extractResult', requestId: 1, uri: URI, version: 1, circuits, elapsedMs: 5 });
}

const D = (rule, severity, message, line) => ({ rule, severity, message, line, qubits: [] });
const items = env => env.byId.get('monitor-diagnostics-list').children;
const visible = env => !env.byId.get('monitor-diagnostics').hidden;

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('card lists the selected circuit\'s diagnostics with a severity icon each', () => {
    const env = load();
    result(env, [
        { name: 'bell', num_qubits: 2, diagnostics: [D('depth', 'info', 'Depth 64 — may be slow to simulate', null)] },
        { name: 'ghz', num_qubits: 3, diagnostics: [
            D('gate-after-measure', 'warning', 'q0 is used after measurement', 5),
            D('compose-width', 'error', 'Cannot compose', 7),
            D('unused-qubit', 'info', 'Qubit 2 unused', 2),
        ] },
    ]);
    // the last circuit (ghz) is selected by default
    assert.ok(visible(env));
    const li = items(env);
    assert.strictEqual(li.length, 3);
    assert.deepStrictEqual(li.map(n => n.className), ['diagnostic is-warning', 'diagnostic is-error', 'diagnostic is-info']);
    const iconClass = n => n.find(c => c.tagName === 'I')[0].className;
    assert.deepStrictEqual(li.map(iconClass), ['codicon codicon-warning', 'codicon codicon-error', 'codicon codicon-info']);
    assert.ok(li[0].textContent.includes('q0 is used after measurement'));
});

test('hidden when empty (and V1 text no longer computed on the client)', () => {
    const env = load();
    result(env, [{ name: 'qc', num_qubits: 3, unusedQubits: [2], depth: 99, diagnostics: [] }]);
    assert.ok(!visible(env), 'unusedQubits/depth alone must not produce an entry any more');
    assert.strictEqual(items(env).length, 0);
});

test('an entry with a line is a button that posts revealLine; one without is plain text', () => {
    const env = load();
    result(env, [{ name: 'qc', num_qubits: 2, diagnostics: [D('a', 'warning', 'with line', 5), D('b', 'info', 'no line', null)] }]);
    const [withLine, withoutLine] = items(env);
    const button = withLine.find(c => c.tagName === 'BUTTON')[0];
    assert.ok(button, 'button for an entry with a line');
    button.click();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(env.posted.filter(m => m.type === 'revealLine'))), [{ type: 'revealLine', uri: URI, line: 5 }]);
    assert.strictEqual(withoutLine.find(c => c.tagName === 'BUTTON').length, 0);
});

test('diagnosticsConfig: disabled hides the card; muted rules are filtered; re-enabling restores', () => {
    const env = load();
    result(env, [{ name: 'qc', num_qubits: 2, diagnostics: [D('depth', 'info', 'Depth 64', null), D('unused-qubit', 'info', 'Qubit 1 unused', 2)] }]);
    assert.strictEqual(items(env).length, 2);
    env.send({ type: 'diagnosticsConfig', enabled: true, disabledRules: ['depth'] });
    assert.strictEqual(items(env).length, 1);
    assert.ok(items(env)[0].textContent.includes('Qubit 1 unused'));
    env.send({ type: 'diagnosticsConfig', enabled: false, disabledRules: [] });
    assert.ok(!visible(env));
    env.send({ type: 'diagnosticsConfig', enabled: true, disabledRules: [] });
    assert.strictEqual(items(env).length, 2);
});

test('messages are inserted as text, never as markup', () => {
    const env = load();
    result(env, [{ name: 'qc', num_qubits: 1, diagnostics: [D('x', 'info', '<img src=x onerror=alert(1)>', 3)] }]);
    const node = items(env)[0];
    assert.ok(node.textContent.includes('<img src=x onerror=alert(1)>'));
    assert.strictEqual(node.find(c => c.tagName === 'IMG').length, 0);
});

// ── Canvas: a cursor line inside a control-flow block highlights the block ───
const FLOW_LINES = [
    { line: 3, callLines: [3] },
    { line: 5, callLines: [5], bodyLines: [[{ line: 6, callLines: [6] }, { line: 7, callLines: [7], bodyLines: [[{ line: 8, callLines: [8] }]] }], [{ line: 10, callLines: [10] }]] },
    { line: 11, callLines: [11], bodyLines: [[{ line: 12, callLines: [12] }]] },
];
// three instructions on three rows; columns are arbitrary but distinct
const FLOW_CIRCUIT = {
    name: 'qc', num_qubits: 3, num_gates: 3, textDraw: 'AAAA\nBBBB\nCCCC',
    lines: FLOW_LINES,
    drawingMap: [0, 1, 2].map(i => ({ index: i, spans: [{ row: i, colStart: 0, colEnd: 4 }] })),
};

function highlighted(env) {
    const drawing = env.byId.get('canvas-drawing');
    return drawing.find(c => c.classList && c.classList.contains('gate-span') && c.classList.contains('is-hl')).map(c => c.dataset.gates);
}

test('Canvas: cursor on a body line (also a nested one) highlights the block; on a non-body line, nothing extra', () => {
    const env = load();
    result(env, [FLOW_CIRCUIT]);
    const cursor = line => env.send({ type: 'cursorLine', uri: URI, line });
    cursor(5);  assert.deepStrictEqual(highlighted(env), ['1']);       // the block's own line
    cursor(6);  assert.deepStrictEqual(highlighted(env), ['1']);       // a body line
    cursor(8);  assert.deepStrictEqual(highlighted(env), ['1']);       // a nested body line
    cursor(10); assert.deepStrictEqual(highlighted(env), ['1']);       // the else body
    cursor(12); assert.deepStrictEqual(highlighted(env), ['2']);       // the for_loop body
    cursor(3);  assert.deepStrictEqual(highlighted(env), ['0']);       // an ordinary gate
    cursor(9);  assert.deepStrictEqual(highlighted(env), []);          // a line nothing maps to
    cursor(null); assert.deepStrictEqual(highlighted(env), []);
});

module.exports = tests;
