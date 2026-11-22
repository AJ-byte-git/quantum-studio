'use strict';
/**
 * Chat Agent mode (V2-F7): the wording model (agent-model.js), the `Ask | Agent` toggle and run card running in
 * the fake DOM (agent-view.js), the Settings model dropdown (api-keys.js), and the extension-side
 * AgentController under the vscode stub (polling, staleness, diff, Accept as exactly one edit).
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createEnvironment } = require('./fake-dom');
const { install, makeDoc } = require('./vscode-stub');
const M = require('../media/agent-model.js');

const vscode = install();
const OUT = path.join(__dirname, '..', '..', 'out', 'services');
const { AgentController, AGENT_SCHEME, minimalReplacement, sha256 } = require(path.join(OUT, 'AgentController.js'));

const MEDIA = path.join(__dirname, '..', 'media');
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const ORIGINAL = 'from qiskit import QuantumCircuit\nghz = QuantumCircuit(2, 2)\nghz.h(0)\nghz.cx(0, 1)\nghz.measure([0, 1], [0, 1])\n';
const PROPOSAL = 'from qiskit import QuantumCircuit\nghz = QuantumCircuit(3, 3)\nghz.h(0)\nghz.cx(0, 1)\nghz.cx(1, 2)\nghz.measure([0, 1, 2], [0, 1, 2])\n';

const baseRun = (over = {}) => ({
    id: 1, goal: 'GHZ-3', fileName: 'ghz.py', status: 'running', steps: [], usage: null, caps: null,
    explanation: null, reason: null, error: null, proposal: null, verification: null, outdated: false, outcome: null, ...over,
});

// ═══ Wording model ══════════════════════════════════════════════════════════

test('agent-model: placeholder per mode and the hint without an active Qiskit file', () => {
    assert.strictEqual(M.placeholderFor('agent'), 'Describe a goal for the current file…');
    assert.strictEqual(M.placeholderFor('ask'), 'Ask about quantum gates...');
    assert.match(M.agentHint(null), /Open a Qiskit \.py file/);
    assert.match(M.agentHint({ uri: 'file:///a.py', isQuantum: false }), /no Qiskit code/);
    assert.match(M.agentHint({ uri: 'file:///a.py', isQuantum: true, framework: 'cirq' }), /Qiskit files only/);
    assert.strictEqual(M.agentHint({ uri: 'file:///a.py', isQuantum: true, framework: 'qiskit' }), null);
});

test('agent-model: status chips (Running · Verified ✓ · Goal not verified · Failed · Cancelled · Outdated)', () => {
    const label = (over) => M.chip(baseRun(over)).label;
    assert.strictEqual(label({ status: 'starting' }), 'Running');
    assert.strictEqual(label({ status: 'queued' }), 'Running');
    assert.strictEqual(label({ status: 'running' }), 'Running');
    assert.strictEqual(label({ status: 'succeeded' }), 'Verified ✓');
    assert.strictEqual(label({ status: 'unverified' }), 'Goal not verified');
    assert.strictEqual(label({ status: 'failed' }), 'Failed');
    assert.strictEqual(label({ status: 'cancelled' }), 'Cancelled');
    assert.strictEqual(label({ status: 'succeeded', proposal: { label: 'verified' }, outdated: true }), 'Outdated');
    assert.strictEqual(label({ status: 'succeeded', proposal: { label: 'verified' }, outdated: true, outcome: 'applied' }), 'Verified ✓');
    assert.strictEqual(M.chip(null), null);
});

test('agent-model: actions: Cancel while running; Accept off when Outdated; Re-run offered', () => {
    assert.deepStrictEqual(M.actions(baseRun()), { cancel: true, showDiff: false, accept: false, reject: false, rerun: false, acceptTitle: '' });
    const ok = M.actions(baseRun({ status: 'succeeded', proposal: { label: 'verified' } }));
    assert.deepStrictEqual([ok.cancel, ok.showDiff, ok.accept, ok.reject, ok.rerun], [false, true, true, true, false]);
    const stale = M.actions(baseRun({ status: 'succeeded', proposal: { label: 'verified' }, outdated: true }));
    assert.deepStrictEqual([stale.accept, stale.reject, stale.rerun], [false, true, true]);
    assert.match(stale.acceptTitle, /file changed/);
    const done = M.actions(baseRun({ status: 'succeeded', proposal: { label: 'verified' }, outcome: 'applied' }));
    assert.deepStrictEqual([done.showDiff, done.accept, done.reject], [false, false, false]);
    assert.strictEqual(M.actions(baseRun({ status: 'unverified', proposal: { label: 'best' } })).rerun, true);
});

test('agent-model: usage counter ("This run used N of your Gemini requests")', () => {
    assert.strictEqual(M.usageText({ modelCalls: 3, totalTokens: 12345, runnerCalls: 2, model: 'gemini-3.5-flash-lite' }),
        'This run used 3 of your Gemini requests · 12,345 tokens · 2 sandbox runs · gemini-3.5-flash-lite');
    assert.strictEqual(M.usageText({ modelCalls: 1, totalTokens: 0, runnerCalls: 1 }), 'This run used 1 of your Gemini request · 1 sandbox run');
    assert.strictEqual(M.usageText(null), '');
});

// ═══ Webview (fake DOM) ═════════════════════════════════════════════════════

function loadView() {
    const env = createEnvironment();
    const context = vm.createContext({ window: env.window, document: env.document, console, setTimeout, clearTimeout });
    for (const f of ['agent-model.js', 'agent-view.js', 'api-keys.js']) vm.runInContext(fs.readFileSync(path.join(MEDIA, f), 'utf8'), context);
    env.$ = id => env.document.getElementById(id);
    env.of = type => env.posted.filter(m => m.type === type);
    env.card = () => env.$('chat-messages').children.filter(c => c.classList.contains('agent-card')).at(-1);
    env.textOf = node => node.textContent;
    env.buttons = () => env.card().find(n => n.tagName === 'BUTTON');
    env.qiskit = () => env.send({ type: 'activeFile', uri: 'file:///ghz.py', fileName: 'ghz.py', isQuantum: true, framework: 'qiskit' });
    return env;
}

test('agent-view: the Ask | Agent toggle (click, arrow keys, aria, placeholder, Ask-only controls hidden)', () => {
    const env = loadView();
    const ask = env.$('chat-mode-ask');
    const agent = env.$('chat-mode-agent');
    assert.strictEqual(ask.getAttribute('aria-checked'), 'true');
    assert.strictEqual(env.window.agentView.isAgentMode(), false);
    agent.click();
    assert.strictEqual(env.window.agentView.isAgentMode(), true);
    assert.deepStrictEqual([ask.getAttribute('aria-checked'), agent.getAttribute('aria-checked')], ['false', 'true']);
    assert.deepStrictEqual([ask.tabIndex, agent.tabIndex], [-1, 0]);
    assert.ok(agent.classList.contains('is-on') && !ask.classList.contains('is-on'));
    assert.strictEqual(env.$('chat-input').placeholder, 'Describe a goal for the current file…');
    assert.strictEqual(env.$('socratic-label').hidden, true);
    assert.strictEqual(env.$('context-chip').hidden, true);
    assert.deepStrictEqual(env.of('agentMode').map(m => m.mode), ['agent']);
    // Keyboard: an arrow key on the focused segment switches to the other one.
    (agent.handlers.keydown || []).forEach(h => h({ key: 'ArrowLeft', preventDefault() { } }));
    assert.strictEqual(env.window.agentView.isAgentMode(), false);
    assert.strictEqual(env.$('chat-input').placeholder, 'Ask about quantum gates...');
    assert.strictEqual(env.$('socratic-label').hidden, false);
    assert.deepStrictEqual(env.of('agentMode').map(m => m.mode), ['agent', 'ask']);
});

test('agent-view: Agent needs an active Qiskit file (hint, nothing sent); with one, the goal and key are sent', () => {
    const env = loadView();
    env.$('chat-mode-agent').click();
    assert.strictEqual(env.$('agent-hint').hidden, false);
    assert.match(env.$('agent-hint').textContent, /Open a Qiskit \.py file/);
    assert.strictEqual(env.window.agentView.submit('make a GHZ'), false);
    assert.strictEqual(env.of('agentStart').length, 0);
    env.qiskit();
    assert.strictEqual(env.$('agent-hint').hidden, true);
    env.$('chat-key-select').value = '11';
    assert.strictEqual(env.window.agentView.submit('  make a GHZ  '), true);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(env.of('agentStart'))), [{ type: 'agentStart', goal: 'make a GHZ', apiKeyId: '11' }]);
});

test('agent-view: run card states: Running → Verified with Accept → Outdated (Accept off, Re-run) → Applied', () => {
    const env = loadView();
    env.qiskit();
    env.send({ type: 'agentState', mode: 'agent', notice: null, run: baseRun({ status: 'running', steps: [{ kind: 'edit', ok: true, text: 'Edited lines 2–6' }] }) });
    assert.strictEqual(env.window.agentView.isAgentMode(), true, 'the mode follows the extension');
    let card = env.card();
    assert.match(card.textContent, /Running/);
    assert.match(card.textContent, /Edited lines 2–6/);
    assert.deepStrictEqual(env.buttons().map(b => b.textContent), ['Cancel']);
    env.buttons()[0].click();
    assert.strictEqual(env.of('agentCancel').length, 1);
    // A second goal while running: a clear "already in progress" message, nothing sent.
    assert.strictEqual(env.window.agentView.submit('again'), false);
    assert.match(env.$('agent-hint').textContent, /already in progress/);

    const usage = { modelCalls: 3, totalTokens: 900, runnerCalls: 3, model: 'gemini-3.5-flash-lite' };
    const done = baseRun({
        status: 'succeeded', usage, explanation: 'Added a qubit.',
        steps: [{ kind: 'simulate', ok: true, text: 'Simulated ghz: 000 49.8 % · 111 50.2 % ✓' }],
        proposal: { label: 'verified', attempt: 1, editedLines: 'lines 2–6' },
    });
    env.send({ type: 'agentState', mode: 'agent', run: done });
    card = env.card();
    assert.strictEqual(env.$('chat-messages').children.filter(c => c.classList.contains('agent-card')).length, 1, 'same run, same card');
    assert.match(card.textContent, /Verified ✓/);
    assert.match(card.textContent, /Added a qubit\./);
    assert.match(card.textContent, /This run used 3 of your Gemini requests/);
    assert.match(card.textContent, /Proposal: lines 2–6/);
    assert.deepStrictEqual(env.buttons().map(b => [b.textContent, b.disabled]), [['Show diff', false], ['Accept', false], ['Reject', false]]);
    env.buttons()[1].click();
    assert.strictEqual(env.of('agentAccept').length, 1);

    env.send({ type: 'agentState', mode: 'agent', run: { ...done, outdated: true } });
    assert.match(env.card().textContent, /Outdated: the file changed/);
    const accept = env.buttons().find(b => b.textContent === 'Accept');
    assert.strictEqual(accept.disabled, true);
    const rerun = env.buttons().find(b => b.textContent === 'Re-run on the current file');
    rerun.click();
    assert.strictEqual(env.of('agentRerun').length, 1);

    env.send({ type: 'agentState', mode: 'agent', run: { ...done, outcome: 'applied' } });
    assert.match(env.card().textContent, /Applied to ghz\.py\. One Ctrl\+Z undoes it\./);
    assert.deepStrictEqual(env.buttons().map(b => b.textContent), []);
});

test('agent-view: Goal not verified shows the reason and the best attempt; a new run gets a new card', () => {
    const env = loadView();
    env.qiskit();
    env.send({ type: 'agentState', mode: 'agent', run: baseRun({ status: 'unverified', reason: 'The edit attempt cap (5 per run) is reached.', proposal: { label: 'best', attempt: 2, editedLines: 'line 4' } }) });
    assert.match(env.card().textContent, /Goal not verified: The edit attempt cap/);
    assert.match(env.card().textContent, /Best attempt so far \(attempt 2\): line 4/);
    env.send({ type: 'agentState', mode: 'agent', run: baseRun({ id: 2, status: 'failed', reason: 'No Gemini API key configured.' }) });
    const cards = env.$('chat-messages').children.filter(c => c.classList.contains('agent-card'));
    assert.strictEqual(cards.length, 2);
    assert.ok(cards[0].classList.contains('agent-card-old'));
    assert.strictEqual(cards[0].find(n => n.tagName === 'BUTTON').length, 0, 'the old card has no live buttons');
    assert.match(cards[1].textContent, /Failed/);
    env.send({ type: 'agentState', mode: 'agent', run: baseRun({ id: 3, status: 'cancelled', reason: 'Cancelled.' }) });
    assert.match(env.card().textContent, /Cancelled/);
});

test('agent-view: agent output is text, never markup', () => {
    const env = loadView();
    const evil = '<img src=x onerror=alert(1)>';
    env.send({ type: 'agentState', mode: 'agent', run: baseRun({ status: 'succeeded', goal: evil, explanation: evil, steps: [{ kind: 'extract', ok: false, text: 'Extraction failed: ' + evil }], proposal: { label: 'verified', attempt: 1, editedLines: evil } }) });
    const card = env.card();
    assert.ok(card.textContent.includes(evil));
    assert.strictEqual(card.find(n => Object.prototype.hasOwnProperty.call(n, 'innerHTML')).length, 0);
    assert.ok(!fs.readFileSync(path.join(MEDIA, 'agent-view.js'), 'utf8').includes('innerHTML ='));
    assert.ok(!fs.readFileSync(path.join(MEDIA, 'api-keys.js'), 'utf8').includes('innerHTML ='));
});

test('api-keys: paste → "Checking key…" → model dropdown with the Flash-Lite default; invalid key → error, no save', async () => {
    const env = loadView();
    const secret = env.$('key-secret');
    secret.value = 'test-gemini-key-not-real-0000000001';
    (secret.handlers.input || []).forEach(h => h({}));
    assert.strictEqual(env.$('key-model-status').textContent, 'Checking key…');
    assert.strictEqual(env.$('key-save').disabled, true);
    await new Promise(r => setTimeout(r, 450));
    const req = env.of('apiKeyModels')[0];
    assert.strictEqual(req.key, 'test-gemini-key-not-real-0000000001');
    env.send({
        type: 'apiKeyModelsResult', requestId: req.requestId, ok: true, source: 'live', models: [
            { id: 'gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash Lite', tier: 'free-likely', recommended: true },
            { id: 'gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', tier: 'free-likely', recommended: false },
            { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', tier: 'paid', recommended: false },
        ],
    });
    const select = env.$('key-model-select');
    assert.deepStrictEqual(select.children.map(o => o.textContent), ['Gemini 3.5 Flash Lite · free tier', 'Gemini 3.8 Flash · free tier', 'Gemini 2.5 Pro · paid']);
    assert.strictEqual(select.value, 'gemini-3.5-flash-lite');
    assert.strictEqual(env.$('key-model-row').hidden, false);
    assert.strictEqual(env.$('key-save').disabled, false);
    env.window.apiKeysView.submit();
    assert.deepStrictEqual(env.of('addApiKey').map(m => [m.model, m.secretKey]), [['gemini-3.5-flash-lite', 'test-gemini-key-not-real-0000000001']]);
    env.send({ type: 'apiKeyAddResult', ok: true });
    assert.strictEqual(env.$('key-secret').value, '');

    // An invalid key: clear error, Save stays off.
    secret.value = 'test-gemini-key-not-real-0000000002';
    (secret.handlers.input || []).forEach(h => h({}));
    await new Promise(r => setTimeout(r, 450));
    const bad = env.of('apiKeyModels').at(-1);
    env.send({ type: 'apiKeyModelsResult', requestId: bad.requestId, ok: false, error: 'Google rejected this key. Check it in Google AI Studio; it was not saved.' });
    assert.match(env.$('key-model-status').textContent, /Google rejected this key/);
    assert.strictEqual(env.$('key-save').disabled, true);
    env.window.apiKeysView.submit();
    assert.strictEqual(env.of('addApiKey').length, 1, 'nothing new was saved');
});

test('api-keys: a saved key with a retired model shows a warning and a replacement dropdown', () => {
    const env = loadView();
    env.window.apiKeysView.renderKeys([{ id: 5, label: 'Old <b>key</b>', provider: 'Google Gemini', model: 'gemini-2.0-flash', usage_count: 4 }]);
    env.send({ type: 'apiKeyModelStatus', statuses: { 5: { storedModelAvailable: false, models: [{ id: 'gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash Lite', tier: 'free-likely', recommended: true }] } } });
    const list = env.$('api-keys-list');
    assert.match(list.textContent, /gemini-2\.0-flash is no longer offered by Google/);
    assert.ok(list.textContent.includes('Old <b>key</b>'), 'labels are text');
    const button = list.find(n => n.tagName === 'BUTTON' && n.textContent === 'Use this model')[0];
    button.click();
    assert.deepStrictEqual(env.of('apiKeyUpdateModel').map(m => [m.id, m.model]), [[5, 'gemini-3.5-flash-lite']]);
    const sel = env.$('chat-key-select');
    assert.deepStrictEqual(sel.children.map(o => o.textContent), ['⚙️ Default (most recent)', 'Old <b>key</b> · gemini-2.0-flash']);
});

// ═══ AgentController (extension side) ═══════════════════════════════════════

function fakeTimers() {
    let next = 1;
    const pending = new Map();
    return {
        setTimeout(fn, ms) { const id = next++; pending.set(id, { fn, ms }); return id; },
        clearTimeout(id) { pending.delete(id); },
        pending,
        async fire() { const [id, t] = [...pending.entries()][0] || []; if (!id) return false; pending.delete(id); t.fn(); await flush(); return true; },
    };
}
const flush = () => new Promise(r => setImmediate(r));

function view(status, over = {}) {
    return { runId: 'r1', status, fileName: 'ghz.py', documentVersion: 1, baseHash: sha256(ORIGINAL), steps: [], usage: { modelCalls: 1, totalTokens: 10, runnerCalls: 1, model: 'm' }, ...over };
}

function setup({ doc = makeDoc(ORIGINAL, 1, 'file:///w/ghz.py'), target } = {}) {
    vscode.workspace.textDocuments = [doc];
    vscode.workspace.appliedEdits.length = 0;
    vscode.commands.executed.length = 0;
    vscode.window.messages.length = 0;
    const calls = { start: [], get: [], cancel: [] };
    const replies = { start: { ok: true, data: view('queued') }, get: [] };
    const api = {
        async start(input) { calls.start.push(input); return replies.start; },
        async get(id) { calls.get.push(id); return replies.get.shift() || { ok: true, data: view('running') }; },
        async cancel(id) { calls.cancel.push(id); return { ok: true, data: view('cancelled') }; },
    };
    const posted = [];
    const timers = fakeTimers();
    let finished = 0;
    const host = {
        targetDocument: () => target || { doc },
        selectedCircuit: () => 'ghz',
        onRunFinished: () => { finished++; },
    };
    const ctl = new AgentController(api, m => posted.push(m), host, { pollMs: 1000, timers });
    return { ctl, api, calls, replies, posted, timers, doc, last: () => posted.filter(m => m.type === 'agentState').at(-1), finished: () => finished };
}

test('AgentController: polls about every second while visible; stops when hidden and when finished', async () => {
    const t = setup();
    await t.ctl.start('make GHZ-3', '11');
    assert.deepStrictEqual(t.calls.start[0], { goal: 'make GHZ-3', fileText: ORIGINAL, fileName: 'ghz.py', documentVersion: 1, apiKeyId: '11', selectedCircuit: 'ghz' });
    assert.strictEqual(t.timers.pending.size, 1);
    assert.strictEqual([...t.timers.pending.values()][0].ms, 1000);
    await t.timers.fire();
    assert.strictEqual(t.calls.get.length, 1);
    assert.strictEqual(t.timers.pending.size, 1, 'next poll scheduled');

    t.ctl.setVisible(false);
    assert.strictEqual(t.timers.pending.size, 0, 'hidden: no polling');
    t.ctl.setVisible(true);
    assert.strictEqual([...t.timers.pending.values()][0].ms, 0, 'visible again: poll right away');
    await t.timers.fire();
    assert.strictEqual(t.calls.get.length, 2);

    t.replies.get.push({ ok: true, data: view('succeeded', { proposal: { text: PROPOSAL, fileName: 'ghz.py', baseVersion: 1, baseHash: sha256(ORIGINAL), attempt: 1, label: 'verified', editedLines: 'lines 2–6' } }) });
    await t.timers.fire();
    assert.strictEqual(t.timers.pending.size, 0, 'finished: polling stops');
    assert.strictEqual(t.finished(), 1);
    assert.strictEqual(t.last().run.status, 'succeeded');
    assert.deepStrictEqual(t.last().run.proposal, { label: 'verified', attempt: 1, editedLines: 'lines 2–6' });
    assert.ok(!('text' in t.last().run.proposal), 'the proposal text stays in the extension');
    // The diff opened by itself, once: original ↔ proposal on the read-only agent scheme.
    const diff = vscode.commands.executed.filter(c => c[0] === 'vscode.diff');
    assert.strictEqual(diff.length, 1);
    assert.strictEqual(diff[0][1].scheme, AGENT_SCHEME);
    assert.strictEqual(t.ctl.provideTextDocumentContent(diff[0][1]), ORIGINAL);
    assert.strictEqual(t.ctl.provideTextDocumentContent(diff[0][2]), PROPOSAL);
    t.ctl.setVisible(false); t.ctl.setVisible(true);
    assert.strictEqual(t.timers.pending.size, 0, 'a finished run is never polled again');
});

async function finishedRun(t) {
    t.replies.start = { ok: true, data: view('queued') };
    await t.ctl.start('make GHZ-3');
    t.replies.get.push({ ok: true, data: view('succeeded', { proposal: { text: PROPOSAL, fileName: 'ghz.py', baseVersion: 1, baseHash: sha256(ORIGINAL), attempt: 1, label: 'verified', editedLines: 'lines 2–6' } }) });
    await t.timers.fire();
}

test('AgentController: Accept applies exactly one WorkspaceEdit that turns the file into the proposal', async () => {
    const t = setup();
    await finishedRun(t);
    await t.ctl.accept();
    assert.strictEqual(vscode.workspace.appliedEdits.length, 1, 'one WorkspaceEdit (one Ctrl+Z)');
    assert.strictEqual(vscode.workspace.appliedEdits[0].edits.length, 1, 'one replacement inside it');
    const e = vscode.workspace.appliedEdits[0].edits[0];
    assert.deepStrictEqual([e.range.start.line, e.range.end.line], [1, 4], 'only the changed middle is replaced');
    assert.strictEqual(t.doc.getText(), PROPOSAL);
    assert.strictEqual(t.last().run.outcome, 'applied');
    await t.ctl.accept();
    assert.strictEqual(vscode.workspace.appliedEdits.length, 1, 'a second Accept does nothing');
});

test('AgentController: Outdated when the file changed (Accept refuses); back to the same text → not outdated', async () => {
    const t = setup();
    await finishedRun(t);
    t.doc.text = ORIGINAL + '# edited\n';
    t.doc.version = 2;
    t.ctl.onDocumentChanged(t.doc);
    assert.strictEqual(t.last().run.outdated, true);
    await t.ctl.accept();
    assert.strictEqual(vscode.workspace.appliedEdits.length, 0, 'never applied to changed text');
    assert.strictEqual(t.doc.getText(), ORIGINAL + '# edited\n');
    assert.strictEqual(vscode.window.messages.at(-1).level, 'warning');
    // Undo: a new version, but the same text as when the run started.
    t.doc.text = ORIGINAL;
    t.doc.version = 3;
    t.ctl.onDocumentChanged(t.doc);
    assert.strictEqual(t.last().run.outdated, false);
    await t.ctl.accept();
    assert.strictEqual(t.doc.getText(), PROPOSAL);
});

test('AgentController: a file changed DURING the run → the proposal arrives Outdated (no auto diff); Re-run uses the current text', async () => {
    const t = setup();
    await t.ctl.start('make GHZ-3');
    t.doc.text = ORIGINAL.replace('h(0)', 'x(0)');
    t.doc.version = 2;
    t.ctl.onDocumentChanged(t.doc);
    t.replies.get.push({ ok: true, data: view('succeeded', { proposal: { text: PROPOSAL, fileName: 'ghz.py', baseVersion: 1, baseHash: sha256(ORIGINAL), attempt: 1, label: 'verified', editedLines: null } }) });
    await t.timers.fire();
    assert.strictEqual(t.last().run.outdated, true);
    assert.strictEqual(vscode.commands.executed.filter(c => c[0] === 'vscode.diff').length, 0);
    await t.ctl.rerun();
    assert.strictEqual(t.calls.start.length, 2);
    assert.strictEqual(t.calls.start[1].fileText, t.doc.getText());
    assert.strictEqual(t.calls.start[1].documentVersion, 2);
    assert.strictEqual(t.calls.start[1].goal, 'make GHZ-3');
});

test('AgentController: Reject discards (no edit); Cancel; AGENT_BUSY and "no Qiskit file" become clear messages', async () => {
    let t = setup();
    await finishedRun(t);
    await t.ctl.reject();
    assert.strictEqual(t.last().run.outcome, 'rejected');
    assert.strictEqual(vscode.workspace.appliedEdits.length, 0);
    assert.strictEqual(t.doc.getText(), ORIGINAL);

    t = setup();
    await t.ctl.start('goal');
    await t.ctl.cancel();
    assert.deepStrictEqual(t.calls.cancel, ['r1']);
    assert.strictEqual(t.last().run.status, 'cancelled');
    assert.strictEqual(t.timers.pending.size, 0);

    t = setup();
    t.replies.start = { ok: false, code: 'AGENT_BUSY', error: 'An agent run is already in progress.' };
    await t.ctl.start('goal');
    assert.strictEqual(t.last().run.status, 'failed');
    assert.match(t.last().run.error, /already in progress/);

    t = setup({ target: { hint: 'Agent mode works on the active file. Open a Qiskit .py file.' } });
    await t.ctl.start('goal');
    assert.strictEqual(t.calls.start.length, 0);
    assert.match(t.last().notice, /Open a Qiskit \.py file/);

    // A second start while one is running is refused locally with a message.
    t = setup();
    await t.ctl.start('goal');
    await t.ctl.start('another');
    assert.strictEqual(t.calls.start.length, 1);
    assert.match(t.last().notice, /already in progress/);
});

test('minimalReplacement: the changed middle only, never splitting a CRLF', () => {
    assert.strictEqual(minimalReplacement('abc', 'abc'), null);
    assert.deepStrictEqual(minimalReplacement('a\nb\nc\n', 'a\nB\nc\n'), { start: 2, end: 3, text: 'B' });
    const r = minimalReplacement('a\r\nb', 'a\nb');
    assert.strictEqual('a\r\nb'.slice(0, r.start) + r.text + 'a\r\nb'.slice(r.end), 'a\nb');
    const crlf = minimalReplacement('x\r\ny\r\n', 'x\r\nz\r\ny\r\n');
    assert.strictEqual('x\r\ny\r\n'.slice(0, crlf.start) + crlf.text + 'x\r\ny\r\n'.slice(crlf.end), 'x\r\nz\r\ny\r\n');
});

module.exports = tests;
