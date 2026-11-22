import * as vscode from 'vscode';
import * as crypto from 'crypto';
import * as path from 'path';
import { AgentService, AgentRunView, AGENT_TERMINAL } from './AgentService';

/**
 * Chat Agent mode (V2 spec §10, F7), extension side.
 *
 * - Starts a run on the active Qiskit file (`POST /api/ai/agent`) with the text, its document version and
 *   (here) its SHA-256, then polls the run about once a second, but only while the Quantum Studio view is
 *   visible and the run is not finished (F7-3). Hidden → no polling; visible again → one poll right away.
 * - Shows the proposal in VS Code's diff editor: a read-only virtual document per side (scheme
 *   `quantum-studio-agent`), "what the agent started from" ↔ "the proposal". It opens by itself once when a
 *   run ends with a proposal.
 * - U1 staleness: a proposal is Outdated when the file's text no longer hashes to the text the run started
 *   from (an unchanged version short-cuts the check). Outdated disables Accept and offers Re-run.
 * - Accept re-checks the hash, then applies ONE `WorkspaceEdit` (one Ctrl+Z undoes it) that replaces only the
 *   changed middle of the file. Reject discards the proposal. Nothing is ever applied without Accept.
 *
 * All text goes to the webview as plain data; the webview renders it with textContent.
 */

export const AGENT_SCHEME = 'quantum-studio-agent';
export const AGENT_ACCEPT_COMMAND = 'quantum-studio.agentAccept';
export const AGENT_REJECT_COMMAND = 'quantum-studio.agentReject';

export type ChatMode = 'ask' | 'agent';

export const sha256 = (text: string) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

interface LocalRun {
    seq: number;
    runId: string | null;
    goal: string;
    uri: string;
    fileName: string;
    baseVersion: number;
    baseHash: string;
    originalText: string;
    apiKeyId?: string;
    view: AgentRunView | null;
    /** Start or polling error shown in the card (the run may still be going on the server). */
    error: string | null;
    /** The run never started (validation, busy, no key…) or the backend lost it. */
    localFailure: boolean;
    cancelRequested: boolean;
    outdated: boolean;
    outcome: 'applied' | 'rejected' | null;
    diffOpened: boolean;
}

export interface AgentHost {
    /** The document Agent works on, or a hint for the user when there is none. */
    targetDocument(): { doc: vscode.TextDocument } | { hint: string };
    /** The circuit selected in Canvas for this file, if any (gives the model "the selected circuit"). */
    selectedCircuit(uri: string): string | undefined;
    /** A run ended (refresh the keys' usage counters). */
    onRunFinished(): void;
}

export interface AgentTimers {
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
}

/** The smallest single replacement turning `oldText` into `newText` (offsets), or null when equal. */
export function minimalReplacement(oldText: string, newText: string): { start: number; end: number; text: string } | null {
    if (oldText === newText) return null;
    const max = Math.min(oldText.length, newText.length);
    let start = 0;
    while (start < max && oldText.charCodeAt(start) === newText.charCodeAt(start)) start++;
    let endOld = oldText.length;
    let endNew = newText.length;
    while (endOld > start && endNew > start && oldText.charCodeAt(endOld - 1) === newText.charCodeAt(endNew - 1)) { endOld--; endNew--; }
    // Never split a CRLF or a surrogate pair at either end.
    const splits = (s: string, i: number) => i > 0 && i < s.length
        && ((s[i - 1] === '\r' && s[i] === '\n') || (s.charCodeAt(i - 1) >= 0xd800 && s.charCodeAt(i - 1) <= 0xdbff));
    while (start > 0 && (splits(oldText, start) || splits(newText, start))) start--;
    while (endOld < oldText.length && (splits(oldText, endOld) || splits(newText, endNew))) { endOld++; endNew++; }
    return { start, end: endOld, text: newText.slice(start, endNew) };
}

export class AgentController implements vscode.TextDocumentContentProvider, vscode.Disposable {
    private _mode: ChatMode = 'ask';
    private _run: LocalRun | null = null;
    private _seq = 0;
    private _visible = true;
    private _timer: unknown;
    private _polling = false;
    /** One-line notice for the card area when no run could start (e.g. no Qiskit file). */
    private _notice: string | null = null;
    private readonly _contents = new Map<string, string>();
    private readonly _changes = new vscode.EventEmitter<vscode.Uri>();
    readonly onDidChange = this._changes.event;

    constructor(
        private readonly _api: AgentService,
        private readonly _post: (msg: Record<string, unknown>) => void,
        private readonly _host: AgentHost,
        private readonly _opts: { pollMs?: number; timers?: AgentTimers } = {},
    ) { }

    private get _pollMs() { return this._opts.pollMs ?? 1000; }
    private get _timers(): AgentTimers {
        return this._opts.timers ?? { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: h => clearTimeout(h as NodeJS.Timeout) };
    }

    get mode(): ChatMode { return this._mode; }

    /** True while a run is starting or running. */
    get isActive(): boolean {
        const r = this._run;
        return !!r && !r.localFailure && (!r.view || !AGENT_TERMINAL.includes(r.view.status));
    }

    // ── content provider (diff sides) ──────────────────────────────────────

    provideTextDocumentContent(uri: vscode.Uri): string {
        return this._contents.get(uri.toString()) ?? '';
    }

    // ── webview messages ───────────────────────────────────────────────────

    setMode(mode: unknown): void {
        if (mode !== 'ask' && mode !== 'agent') return;
        this._mode = mode;
        this._notice = null;
        this.postState();
    }

    onWebviewReady(): void {
        this.postState();
        this._schedule(0);
    }

    setVisible(visible: boolean): void {
        this._visible = visible;
        if (!visible) {
            this._clearTimer();
        } else {
            this._schedule(0);
        }
    }

    async start(goal: unknown, apiKeyId?: unknown): Promise<void> {
        const text = typeof goal === 'string' ? goal.trim() : '';
        if (!text) return;
        if (this.isActive) {
            this._notice = 'An agent run is already in progress. Wait for it to finish or cancel it.';
            this.postState();
            return;
        }
        const target = this._host.targetDocument();
        if ('hint' in target) {
            this._notice = target.hint;
            this.postState();
            return;
        }
        const doc = target.doc;
        const fileText = doc.getText();
        const uri = doc.uri.toString();
        const run: LocalRun = {
            seq: ++this._seq,
            runId: null,
            goal: text,
            uri,
            fileName: path.basename(doc.fileName || doc.uri.path || 'file.py'),
            baseVersion: doc.version,
            baseHash: sha256(fileText),
            originalText: fileText,
            apiKeyId: typeof apiKeyId === 'string' && apiKeyId ? apiKeyId : undefined,
            view: null,
            error: null,
            localFailure: false,
            cancelRequested: false,
            outdated: false,
            outcome: null,
            diffOpened: false,
        };
        this._clearTimer();
        this._dropContents();
        this._run = run;
        this._notice = null;
        this.postState();

        const res = await this._api.start({
            goal: text,
            fileText,
            fileName: run.fileName,
            documentVersion: run.baseVersion,
            ...(run.apiKeyId ? { apiKeyId: run.apiKeyId } : {}),
            ...(this._selected(uri) ? { selectedCircuit: this._selected(uri) } : {}),
        });
        if (this._run !== run) return;
        if (!res.ok) {
            run.localFailure = true;
            run.error = res.code === 'AGENT_BUSY'
                ? 'An agent run is already in progress (perhaps in another VS Code window). Wait for it to finish or cancel it there.'
                : res.error;
            this.postState();
            return;
        }
        run.runId = res.data.runId;
        run.view = res.data;
        this.postState();
        if (run.cancelRequested) {
            await this.cancel();
            return;
        }
        this._schedule(this._pollMs);
    }

    async cancel(): Promise<void> {
        const run = this._run;
        if (!run || !this.isActive) return;
        if (!run.runId) {
            run.cancelRequested = true;
            return;
        }
        const res = await this._api.cancel(run.runId);
        if (this._run !== run) return;
        if (res.ok) this._update(run, res.data);
        else run.error = res.error;
        this.postState();
        this._schedule(0);
    }

    async rerun(): Promise<void> {
        const run = this._run;
        if (!run || this.isActive) return;
        await this.start(run.goal, run.apiKeyId);
    }

    /** Opens the diff editor: the text the run started from ↔ the proposal. */
    async showDiff(): Promise<void> {
        const run = this._run;
        const proposal = run?.view?.proposal;
        if (!run || !proposal) return;
        run.diffOpened = true;
        const id = run.runId ?? String(run.seq);
        const left = vscode.Uri.from({ scheme: AGENT_SCHEME, path: `/${id}/original/${run.fileName}` });
        const right = vscode.Uri.from({ scheme: AGENT_SCHEME, path: `/${id}/proposal/${run.fileName}` });
        this._contents.set(left.toString(), run.originalText);
        this._contents.set(right.toString(), proposal.text);
        this._changes.fire(left);
        this._changes.fire(right);
        const title = `${run.fileName}: agent proposal${proposal.label === 'best' ? ' (goal not verified)' : ''}`;
        await vscode.commands.executeCommand('vscode.diff', left, right, title, { preview: true });
    }

    /** Accept (U1): never on changed text; one WorkspaceEdit; then back to the file. */
    async accept(): Promise<void> {
        const run = this._run;
        const proposal = run?.view?.proposal;
        if (!run || !proposal || run.outcome || this.isActive) return;
        let doc: vscode.TextDocument;
        try {
            doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(run.uri));
        } catch {
            run.error = 'The file could not be opened, so nothing was applied.';
            this.postState();
            return;
        }
        if (this._isChanged(doc, run)) {
            run.outdated = true;
            this.postState();
            void vscode.window.showWarningMessage('The file changed since the agent started, so the proposal was not applied. Re-run on the current file.');
            return;
        }
        const change = minimalReplacement(doc.getText(), proposal.text);
        if (change) {
            const edit = new vscode.WorkspaceEdit();
            edit.replace(doc.uri, new vscode.Range(doc.positionAt(change.start), doc.positionAt(change.end)), change.text);
            const applied = await vscode.workspace.applyEdit(edit);
            if (!applied) {
                run.error = 'VS Code could not apply the edit.';
                this.postState();
                return;
            }
        }
        run.outcome = 'applied';
        this.postState();
        await this._closeDiffs();
        // Back to the file: the live pipeline re-extracts it as after any edit.
        await vscode.window.showTextDocument?.(doc, { preview: false });
    }

    async reject(): Promise<void> {
        const run = this._run;
        if (!run || !run.view?.proposal || run.outcome || this.isActive) return;
        run.outcome = 'rejected';
        this.postState();
        await this._closeDiffs();
    }

    /** Any text-document change: re-check staleness of the current proposal (U1). */
    onDocumentChanged(doc: vscode.TextDocument): void {
        const run = this._run;
        if (!run || doc.uri.toString() !== run.uri || run.outcome) return;
        const outdated = this._isChanged(doc, run);
        if (outdated !== run.outdated) {
            run.outdated = outdated;
            this.postState();
        }
    }

    /** Signed out: forget the run (the next sign-in starts clean). */
    reset(): void {
        this._clearTimer();
        this._run = null;
        this._notice = null;
        this._dropContents();
        this.postState();
    }

    postState(): void {
        const run = this._run;
        const view = run?.view;
        const p = view?.proposal;
        this._post({
            type: 'agentState',
            mode: this._mode,
            notice: this._notice,
            run: run ? {
                id: run.seq,
                goal: run.goal,
                fileName: run.fileName,
                status: run.localFailure ? 'failed' : (view?.status ?? 'starting'),
                steps: view?.steps ?? [],
                usage: view?.usage ?? null,
                caps: view?.caps ?? null,
                explanation: view?.explanation ?? null,
                reason: run.localFailure ? null : (view?.reason ?? null),
                error: run.error,
                proposal: p ? { label: p.label, attempt: p.attempt, editedLines: p.editedLines } : null,
                verification: view?.verification ?? null,
                outdated: run.outdated,
                outcome: run.outcome,
            } : null,
        });
    }

    dispose(): void {
        this._clearTimer();
        this._changes.dispose();
        this._contents.clear();
    }

    // ── internals ──────────────────────────────────────────────────────────

    private _selected(uri: string): string | undefined {
        try { return this._host.selectedCircuit(uri); } catch { return undefined; }
    }

    private _isChanged(doc: vscode.TextDocument, run: LocalRun): boolean {
        if (doc.version === run.baseVersion) return false;
        return sha256(doc.getText()) !== run.baseHash;
    }

    private _update(run: LocalRun, view: AgentRunView): void {
        const wasActive = !run.view || !AGENT_TERMINAL.includes(run.view.status);
        run.view = view;
        run.error = null;
        const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === run.uri);
        if (doc) run.outdated = this._isChanged(doc, run);
        if (wasActive && AGENT_TERMINAL.includes(view.status)) {
            try { this._host.onRunFinished(); } catch { /* ignore */ }
            if (view.proposal && !run.diffOpened && !run.outdated) void this.showDiff().catch(() => { /* the card still offers Show diff */ });
        }
    }

    private _schedule(delay: number): void {
        this._clearTimer();
        const run = this._run;
        if (!this._visible || !run?.runId || !this.isActive) return;
        this._timer = this._timers.setTimeout(() => { this._timer = undefined; void this._poll(); }, delay);
    }

    private _clearTimer(): void {
        if (this._timer !== undefined) this._timers.clearTimeout(this._timer);
        this._timer = undefined;
    }

    private async _poll(): Promise<void> {
        const run = this._run;
        if (!run?.runId || this._polling || !this.isActive) return;
        this._polling = true;
        let res;
        try {
            res = await this._api.get(run.runId);
        } finally {
            this._polling = false;
        }
        if (this._run !== run) return;
        if (res.ok) {
            this._update(run, res.data);
        } else if (res.code === 'AGENT_NOT_FOUND') {
            run.localFailure = true;
            run.error = 'The backend no longer has this run (was it restarted?). Re-run it.';
        } else {
            run.error = `Waiting for the backend: ${res.error}`;
        }
        this.postState();
        this._schedule(this._pollMs);
    }

    private _dropContents(): void {
        this._contents.clear();
    }

    private async _closeDiffs(): Promise<void> {
        const groups = (vscode.window as any).tabGroups;
        if (!groups?.all) return;
        const tabs = groups.all.flatMap((g: any) => g.tabs).filter((t: any) =>
            t.input && t.input.modified && t.input.modified.scheme === AGENT_SCHEME);
        if (tabs.length) await groups.close(tabs).then(undefined, () => { /* ignore */ });
    }
}
