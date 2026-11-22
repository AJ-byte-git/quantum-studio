/* =========================================================================
   agent-model.js: wording and decisions of the Chat tab's Agent mode
   (V2 spec §10, "F7").

   No DOM here, so it runs under plain Node for the unit tests
   (frontend/test/agent.test.js). agent-view.js turns these plain objects
   into DOM nodes with textContent only (agent output is untrusted).

     placeholderFor(mode)          → the chat input placeholder
     chip(run)                     → { label, kind, icon }      the status chip
     actions(run)                  → { cancel, showDiff, accept, reject, rerun, acceptTitle }
     usageText(usage)              → 'This run used 3 of your Gemini requests · …' | ''
     stepIcon(step)                → Codicon name for a run-log line
     outcomeText(run)              → 'Applied to ghz.py …' | 'Rejected …' | null
     agentHint(activeFile)         → null | why Agent mode cannot run on this file

   `kind` is 'running' | 'ok' | 'warn' | 'error' | 'muted'.
   ========================================================================= */

(function (root) {
    'use strict';

    const RUNNING = ['starting', 'queued', 'running'];

    function placeholderFor(mode) {
        return mode === 'agent' ? 'Describe a goal for the current file…' : 'Ask about quantum gates...';
    }

    function isRunning(run) {
        return !!run && RUNNING.includes(run.status);
    }

    function chip(run) {
        if (!run) return null;
        if (isRunning(run)) return { label: 'Running', kind: 'running', icon: 'sync' };
        if (run.proposal && run.outdated && !run.outcome) return { label: 'Outdated', kind: 'warn', icon: 'history' };
        switch (run.status) {
            case 'succeeded': return { label: 'Verified ✓', kind: 'ok', icon: 'pass' };
            case 'unverified': return { label: 'Goal not verified', kind: 'warn', icon: 'warning' };
            case 'cancelled': return { label: 'Cancelled', kind: 'muted', icon: 'circle-slash' };
            default: return { label: 'Failed', kind: 'error', icon: 'error' };
        }
    }

    function actions(run) {
        const none = { cancel: false, showDiff: false, accept: false, reject: false, rerun: false, acceptTitle: '' };
        if (!run) return none;
        if (isRunning(run)) return { ...none, cancel: true };
        const open = !!run.proposal && !run.outcome;
        return {
            cancel: false,
            showDiff: open,
            accept: open && !run.outdated,
            reject: open,
            rerun: !!run.outdated || run.status === 'failed' || run.status === 'unverified' || run.status === 'cancelled',
            acceptTitle: open && run.outdated
                ? 'The file changed after the agent started. Re-run on the current file.'
                : 'Apply the proposal to the file (one Ctrl+Z undoes it)',
        };
    }

    const n = (x) => (Number.isFinite(x) ? x : 0);
    const group = (x) => String(Math.round(n(x))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

    function usageText(usage) {
        if (!usage) return '';
        const calls = n(usage.modelCalls);
        const parts = [`This run used ${calls} of your Gemini request${calls === 1 ? '' : 's'}`];
        if (n(usage.totalTokens) > 0) parts.push(`${group(usage.totalTokens)} tokens`);
        parts.push(`${n(usage.runnerCalls)} sandbox run${n(usage.runnerCalls) === 1 ? '' : 's'}`);
        if (usage.model) parts.push(String(usage.model));
        return parts.join(' · ');
    }

    function stepIcon(step) {
        if (!step) return 'circle-small';
        if (step.ok === true) return 'pass';
        if (step.ok === false) return 'error';
        return 'circle-small';
    }

    function outcomeText(run) {
        if (!run || !run.outcome) return null;
        return run.outcome === 'applied'
            ? `Applied to ${run.fileName}. One Ctrl+Z undoes it.`
            : 'Rejected. The file was not changed.';
    }

    /** Agent mode needs an open Qiskit file (Cirq and non-quantum files are not supported). */
    function agentHint(activeFile) {
        if (!activeFile || !activeFile.uri) return 'Agent mode works on the active file. Open a Qiskit .py file.';
        if (!activeFile.isQuantum) return 'Agent mode works on Qiskit files. The active file has no Qiskit code.';
        if (activeFile.framework && activeFile.framework !== 'qiskit') return 'Agent mode supports Qiskit files only.';
        return null;
    }

    const api = { placeholderFor, isRunning, chip, actions, usageText, stepIcon, outcomeText, agentHint };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.AgentModel = api;
})(typeof window !== 'undefined' ? window : this);
