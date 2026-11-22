/* =========================================================================
   agent-view.js: the Chat tab's `Ask | Agent` toggle and the agent run card
   (V2 spec §10, "F7").

   - The toggle is a radiogroup (arrow keys switch, like Canvas Live | Step).
     Ask is the existing chat, unchanged; Agent sends the input as a goal
     for the active file (`agentStart`).
   - Agent needs an active Qiskit file: otherwise a hint shows above the
     input and nothing is sent.
   - The run card shows the run log (actions and results only), a status chip,
     the usage counter, the final explanation and Cancel / Show diff /
     Accept / Reject / Re-run. The extension polls the run and posts
     `agentState`; this file only renders it.
   - Agent output is untrusted: every string goes in with textContent or as a
     text node, never innerHTML.

   Messages: in `agentState`, `activeFile`; out `agentMode`, `agentStart`,
   `agentCancel`, `agentShowDiff`, `agentAccept`, `agentReject`, `agentRerun`.
   ========================================================================= */

(function () {
    'use strict';

    const M = window.AgentModel;
    const vscode = window.vscode;
    const $ = (id) => document.getElementById(id);

    const askBtn = $('chat-mode-ask');
    const agentBtn = $('chat-mode-agent');

    let mode = 'ask';
    let activeFile = null;
    let lastRun = null;
    let notice = null;
    /** The card of the current run, and the run's id. */
    let card = null;
    let cardId = null;

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function icon(name, extra) {
        const i = el('i', 'codicon codicon-' + name + (extra ? ' ' + extra : ''));
        i.setAttribute('aria-hidden', 'true');
        return i;
    }

    // ── mode toggle ──────────────────────────────────────────────────────────

    function setMode(next, notify) {
        if (next !== 'ask' && next !== 'agent') return;
        const changed = next !== mode;
        mode = next;
        const agent = mode === 'agent';
        if (askBtn && agentBtn) {
            askBtn.setAttribute('aria-checked', agent ? 'false' : 'true');
            agentBtn.setAttribute('aria-checked', agent ? 'true' : 'false');
            askBtn.tabIndex = agent ? -1 : 0;
            agentBtn.tabIndex = agent ? 0 : -1;
            askBtn.classList.toggle('is-on', !agent);
            agentBtn.classList.toggle('is-on', agent);
        }
        const input = $('chat-input');
        if (input) {
            input.placeholder = M.placeholderFor(mode);
            // A goal is usually a sentence: a taller box, so the placeholder is not clipped in a narrow sidebar.
            input.classList.toggle('is-agent', agent);
        }
        // Socratic and the context preview are Ask features.
        const socratic = $('socratic-label');
        if (socratic) socratic.hidden = agent;
        const context = $('context-chip');
        if (context) context.hidden = agent;
        const send = $('chat-send');
        if (send) send.textContent = agent ? 'Run' : 'Send';
        if (changed) notice = null;
        renderHint();
        if (notify && changed) vscode.postMessage({ type: 'agentMode', mode });
    }

    [askBtn, agentBtn].forEach((btn) => {
        if (!btn) return;
        const target = btn === askBtn ? 'ask' : 'agent';
        btn.addEventListener('click', () => setMode(target, true));
        btn.addEventListener('keydown', (e) => {
            if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
            if (e.preventDefault) e.preventDefault();
            const other = btn === askBtn ? agentBtn : askBtn;
            setMode(other === askBtn ? 'ask' : 'agent', true);
            if (other.focus) other.focus();
        });
    });

    // ── hint above the input ─────────────────────────────────────────────────

    function renderHint() {
        const hint = $('agent-hint');
        if (!hint) return;
        const text = mode !== 'agent' ? null : (notice || M.agentHint(activeFile));
        hint.hidden = !text;
        hint.textContent = text || '';
    }

    // ── submit (called by sendChatMessage in Agent mode) ─────────────────────

    function submit(text) {
        const goal = String(text || '').trim();
        if (!goal) return false;
        const why = M.agentHint(activeFile);
        if (why) { notice = why; renderHint(); return false; }
        if (M.isRunning(lastRun)) {
            notice = 'An agent run is already in progress. Wait for it to finish or cancel it.';
            renderHint();
            return false;
        }
        notice = null;
        renderHint();
        const sel = $('chat-key-select');
        const apiKeyId = sel && sel.value ? sel.value : undefined;
        vscode.postMessage({ type: 'agentStart', goal, apiKeyId });
        return true;
    }

    // ── run card ─────────────────────────────────────────────────────────────

    function button(label, cls, type, title, disabled) {
        const b = el('button', cls, label);
        b.setAttribute('type', 'button');
        b.dataset.action = type;
        if (title) b.title = title;
        b.disabled = !!disabled;
        b.addEventListener('click', () => vscode.postMessage({ type }));
        return b;
    }

    function freeze(node) {
        if (!node) return;
        const actionsRow = node.find ? node.find(n => n.classList && n.classList.contains('agent-actions'))[0] : null;
        if (actionsRow) actionsRow.replaceChildren();
        else if (node.querySelector) {
            const row = node.querySelector('.agent-actions');
            if (row) row.replaceChildren();
        }
        node.classList.add('agent-card-old');
    }

    function renderCard(run) {
        const container = $('chat-messages');
        if (!container) return;
        if (!run) return;
        if (!card || cardId !== run.id) {
            freeze(card);
            card = el('div', 'agent-card');
            card.setAttribute('role', 'group');
            card.setAttribute('aria-label', 'Agent run');
            cardId = run.id;
            container.appendChild(card);
        }
        const c = M.chip(run);
        const head = el('div', 'agent-card-head');
        const title = el('span', 'agent-title');
        title.append(icon('hubot'), document.createTextNode(' Agent · ' + run.fileName));
        const chipNode = el('span', 'agent-chip agent-chip-' + c.kind);
        chipNode.setAttribute('role', 'status');
        chipNode.append(icon(c.icon, c.kind === 'running' ? 'codicon-modifier-spin' : ''), document.createTextNode(' ' + c.label));
        head.append(title, chipNode);

        const goal = el('div', 'agent-goal', run.goal);

        const steps = el('ol', 'agent-steps');
        steps.setAttribute('aria-label', 'Run log');
        (run.steps || []).forEach((s) => {
            const li = el('li', 'agent-step' + (s.ok === false ? ' is-bad' : s.ok === true ? ' is-good' : ''));
            li.append(icon(M.stepIcon(s)), el('span', 'agent-step-text', s.text));
            steps.appendChild(li);
        });
        if (M.isRunning(run)) {
            const li = el('li', 'agent-step is-pending');
            li.append(icon('loading', 'codicon-modifier-spin'), el('span', 'agent-step-text', run.status === 'starting' ? 'Starting…' : 'Working…'));
            steps.appendChild(li);
        }

        const parts = [head, goal, steps];
        if (run.error) parts.push(el('div', 'agent-error', run.error));
        if (run.reason && run.status !== 'succeeded' && run.status !== 'cancelled') {
            parts.push(el('div', 'agent-reason', (run.status === 'unverified' ? 'Goal not verified: ' : '') + run.reason));
        }
        if (run.explanation) parts.push(el('div', 'agent-explanation', run.explanation));
        if (run.proposal && !run.outcome) {
            const what = run.proposal.label === 'best'
                ? 'Best attempt so far (attempt ' + run.proposal.attempt + ')'
                : 'Proposal';
            parts.push(el('div', 'agent-proposal-line', what + (run.proposal.editedLines ? ': ' + run.proposal.editedLines : '')));
        }
        if (run.proposal && run.outdated && !run.outcome) {
            const o = el('div', 'agent-outdated');
            o.append(icon('history'), document.createTextNode(' Outdated: the file changed. Accept is off; re-run on the current file.'));
            parts.push(o);
        }
        const outcome = M.outcomeText(run);
        if (outcome) parts.push(el('div', 'agent-outcome', outcome));
        const usage = M.usageText(run.usage);
        if (usage) parts.push(el('div', 'agent-usage', usage));

        const a = M.actions(run);
        const row = el('div', 'agent-actions');
        if (a.cancel) row.appendChild(button('Cancel', 'btn-secondary', 'agentCancel', 'Stop the run'));
        if (a.showDiff) row.appendChild(button('Show diff', 'btn-secondary', 'agentShowDiff', 'Open the diff editor'));
        if (a.showDiff) row.appendChild(button('Accept', 'btn-primary', 'agentAccept', a.acceptTitle, !a.accept));
        if (a.reject) row.appendChild(button('Reject', 'btn-secondary', 'agentReject', 'Discard the proposal'));
        if (a.rerun) row.appendChild(button('Re-run on the current file', 'btn-secondary', 'agentRerun', 'Run the same goal again on the file as it is now'));
        parts.push(row);

        card.replaceChildren(...parts);
        if (container.scrollHeight !== undefined) container.scrollTop = container.scrollHeight;
    }

    // ── messages ─────────────────────────────────────────────────────────────

    window.addEventListener('message', (event) => {
        const msg = event.data;
        if (!msg) return;
        if (msg.type === 'activeFile') {
            activeFile = msg;
            if (notice && !M.agentHint(activeFile) && !M.isRunning(lastRun)) notice = null;
            renderHint();
        } else if (msg.type === 'agentState') {
            setMode(msg.mode, false);
            notice = msg.notice || null;
            lastRun = msg.run || null;
            renderHint();
            renderCard(lastRun);
        }
    });

    setMode('ask', false);

    window.agentView = {
        isAgentMode: () => mode === 'agent',
        submit,
    };
})();
