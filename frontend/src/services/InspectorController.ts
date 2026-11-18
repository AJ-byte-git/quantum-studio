import * as vscode from 'vscode';
import { AnalyzeResult, CircuitExtractorService, CircuitMetadata, InspectResult } from './CircuitExtractorService';
import { LiveCircuitController } from './LiveCircuitController';
import { parameterValuesKey, sanitizeParameterValues } from './ParameterStorage';

/** Codes the Inspector answers with itself, without a backend request. */
export const INSPECT_CODES = {
    /** The document differs from the extraction Canvas shows: the webview shows "Paused, code changed". */
    stale: 'STALE',
    /** The request names a file that is no longer the active one. */
    fileChanged: 'FILE_CHANGED',
    /** The circuit is not in the extraction Canvas shows (renamed or removed). */
    circuitNotFound: 'CIRCUIT_NOT_FOUND',
} as const;

/** Messages this controller posts to the webview. */
export type InspectorMessage =
    | {
        type: 'inspectResult'; requestId: string; uri: string; circuit: string; ok: true;
        /** Document version of the extraction that was inspected; `snapshot` is its circuit. */
        version: number; snapshot: CircuitMetadata; result: InspectResult; elapsedMs: number; cached: boolean;
    }
    | {
        type: 'inspectResult'; requestId: string; uri: string; circuit: string; ok: false;
        error: string; code?: string; parameters?: string[];
    }
    | { type: 'inspectCancelled'; requestId: string; uri: string }
    /** The document no longer is (or again is) the text that was inspected. */
    | { type: 'inspectStale'; uri: string; stale: boolean };

/** `inspectRun` from the webview. */
export interface InspectRunRequest {
    requestId: unknown;
    uri: unknown;
    circuit: unknown;
    /** Refresh: re-extract the document first, then inspect, never from the cache. */
    refresh?: unknown;
    /** V2-F4: `{ parameter name: number }` from the parameter strip; sent to the backend as is (after checks). */
    parameterValues?: unknown;
}

interface Inspected {
    text: string;
    version: number;
    stale: boolean;
}

interface CachedInspection {
    circuit: string;
    /** The parameter values the result is for (`parameterValuesKey`), so moving a slider is never answered with another point. */
    values: string;
    version: number;
    text: string;
    snapshot: CircuitMetadata;
    result: InspectResult;
    elapsedMs: number;
}

/** Files whose last inspection is kept, so that switching back costs no request. */
const MAX_CACHED_FILES = 4;

/**
 * The State Inspector on the extension side (V2 spec §4, "F1"):
 *
 * - `inspectRun`: runs `/inspect` on the text of the extraction Canvas shows
 *   (so the drawing and the steps always match) and posts the result together
 *   with that circuit (`snapshot`). While the document differs from that
 *   extraction it answers `STALE` without a request; with `refresh` it forces
 *   a new extraction first. The last result per file is reused while it still
 *   matches: same circuit, text and, since V2-F4, the same parameter values
 *   (V1 spec §14.1: nothing is re-run that need not be).
 * - `inspectStale`: posted when the document stops (or starts again) matching
 *   the inspected text; Canvas then shows "Paused, code changed".
 * - The current step's line (`inspectStep`) is a whole-line editor decoration
 *   (decision D1): never a cursor move or selection. It is shown only while
 *   the document is exactly the inspected text, and cleared when the webview
 *   sends null (leaving Step mode, switching circuits), the active file
 *   changes, the document goes stale, the webview is hidden or reloaded, or
 *   the user signs out.
 */
export class InspectorController implements vscode.Disposable {
    private readonly decoration = vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        // The debugger's "current statement" colour; HC themes get an outline instead.
        backgroundColor: new vscode.ThemeColor('editor.stackFrameHighlightBackground'),
        outlineColor: new vscode.ThemeColor('contrastActiveBorder'),
        outlineStyle: 'solid',
        outlineWidth: '1px',
        overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.rangeHighlightForeground'),
        overviewRulerLane: vscode.OverviewRulerLane.Full,
    });
    private readonly requests = new Map<string, AbortController>();
    /** The text of each file's last successful inspection, for staleness. */
    private readonly inspected = new Map<string, Inspected>();
    private readonly cache = new Map<string, CachedInspection>();
    /** The line the webview asked to mark (1-based), shown only while its file is fresh. */
    private step: { uri: string; line: number } | undefined;
    private readonly disposables: vscode.Disposable[] = [];

    constructor(
        private readonly live: LiveCircuitController,
        private readonly extractor: CircuitExtractorService,
        private readonly post: (msg: InspectorMessage) => void,
    ) {
        this.disposables.push(
            this.decoration,
            vscode.workspace.onDidChangeTextDocument(e => this.onDocumentChanged(e.document)),
            vscode.workspace.onDidCloseTextDocument(doc => this.forget(doc.uri.toString())),
            vscode.window.onDidChangeActiveTextEditor(editor => {
                if (this.step && editor?.document.uri.toString() !== this.step.uri) this.clearStep();
            }),
            vscode.window.onDidChangeVisibleTextEditors(() => this.applyStep()),
        );
    }

    // ── Requests ─────────────────────────────────────────────────────────────

    /** Handles `inspectRun`. Always answers with `inspectResult` or `inspectCancelled`. */
    async run(msg: InspectRunRequest): Promise<void> {
        const requestId = String(msg.requestId ?? '');
        const uri = String(msg.uri ?? '');
        const circuit = typeof msg.circuit === 'string' ? msg.circuit : '';
        const parameterValues = sanitizeParameterValues(msg.parameterValues);
        const values = parameterValuesKey(parameterValues);
        const fail = (error: string, code?: string, parameters?: string[]) =>
            this.post({ type: 'inspectResult', requestId, uri, circuit, ok: false, error, code, parameters });

        const doc = vscode.window.activeTextEditor?.document;
        if (!doc || doc.uri.toString() !== uri) {
            fail('The active file changed. Switch back to it to inspect.', INSPECT_CODES.fileChanged);
            return;
        }

        const controller = new AbortController();
        this.requests.get(requestId)?.abort();
        this.requests.set(requestId, controller);
        const cancelled = () => this.post({ type: 'inspectCancelled', requestId, uri });
        try {
            if (msg.refresh) {
                this.live.runNow(doc, { force: true });
                await this.extractionSettled(uri, controller.signal);
                if (controller.signal.aborted) { cancelled(); return; }
            }
            if (!this.live.isCurrent(doc)) {
                const failure = msg.refresh ? this.live.getCurrentFailure(doc) : undefined;
                fail(failure?.error || 'Paused, code changed. Refresh to re-run.', INSPECT_CODES.stale);
                return;
            }
            const shown = this.live.getShown(uri);
            const snapshot = shown?.circuits.find(c => c.name === circuit);
            if (!shown || !snapshot) {
                fail(`The circuit "${circuit}" is no longer in this file.`, INSPECT_CODES.circuitNotFound);
                return;
            }

            const hit = this.cache.get(uri);
            if (!msg.refresh && hit && hit.circuit === circuit && hit.values === values && hit.version === shown.version && hit.text === shown.text) {
                this.remember(uri, shown.text, shown.version);
                this.post({ type: 'inspectResult', requestId, uri, circuit, ok: true, version: hit.version, snapshot: hit.snapshot,
                    result: hit.result, elapsedMs: hit.elapsedMs, cached: true });
                return;
            }

            const startedAt = Date.now();
            const payload: Record<string, unknown> = { code: shown.text, circuit };
            if (parameterValues) payload.parameterValues = parameterValues;
            const res: AnalyzeResult = await this.extractor.analyze('inspect', payload, controller.signal);
            if (res.cancelled) { cancelled(); return; }
            if (!res.success || !isInspectResult(res.result)) {
                fail(res.error || 'The Inspector returned a result that could not be read.', res.code || 'INVALID_RESPONSE', res.parameters);
                return;
            }
            const elapsedMs = Date.now() - startedAt;
            this.store(uri, { circuit, values, version: shown.version, text: shown.text, snapshot, result: res.result, elapsedMs });
            this.remember(uri, shown.text, shown.version);
            this.post({ type: 'inspectResult', requestId, uri, circuit, ok: true, version: shown.version, snapshot,
                result: res.result, elapsedMs, cached: false });
        } finally {
            if (this.requests.get(requestId) === controller) this.requests.delete(requestId);
            // The document may have been edited while the request ran.
            if (doc && !doc.isClosed) this.onDocumentChanged(doc);
        }
    }

    /** Handles `inspectCancel`. The pending `run()` posts `inspectCancelled`. */
    cancel(requestId: unknown): void {
        this.requests.get(String(requestId ?? ''))?.abort();
    }

    // ── Current-step decoration (D1) ─────────────────────────────────────────

    /** Handles `inspectStep`: mark `line` (1-based) of `uri`, or clear with null. */
    showStep(uri: unknown, line: unknown): void {
        const target = typeof uri === 'string' ? uri : '';
        if (!target || !Number.isInteger(line) || (line as number) < 1) {
            this.clearStep();
            return;
        }
        const changed = this.step?.uri !== target || this.step?.line !== line;
        this.step = { uri: target, line: line as number };
        this.applyStep();
        if (changed) this.revealStep();
    }

    clearStep(): void {
        this.step = undefined;
        this.applyStep();
    }

    /** The webview (re)loaded or was hidden: its Step state is gone, so is the mark. */
    onWebviewReset(): void {
        this.clearStep();
    }

    /** Signed out: stop everything and forget every inspection. */
    reset(): void {
        this.requests.forEach(c => c.abort());
        this.inspected.clear();
        this.cache.clear();
        this.clearStep();
    }

    // ── Helpers ──────────────────────────────────────────────────────────────

    /** Exactly the text that was inspected (so the step's line is still the right line). */
    private isFresh(doc: vscode.TextDocument): boolean {
        const entry = this.inspected.get(doc.uri.toString());
        return !!entry && (entry.version === doc.version || entry.text === doc.getText());
    }

    private applyStep(): void {
        const step = this.step;
        for (const editor of vscode.window.visibleTextEditors) {
            const doc = editor.document;
            const on = !!step && doc.uri.toString() === step.uri && step.line <= doc.lineCount && this.isFresh(doc);
            editor.setDecorations(this.decoration, on ? [new vscode.Range(step!.line - 1, 0, step!.line - 1, 0)] : []);
        }
    }

    /** Scrolls the active editor to the marked line if it is outside the viewport. Never moves the cursor. */
    private revealStep(): void {
        const editor = vscode.window.activeTextEditor;
        const step = this.step;
        if (!editor || !step || editor.document.uri.toString() !== step.uri || !this.isFresh(editor.document)) return;
        if (step.line > editor.document.lineCount) return;
        const range = new vscode.Range(step.line - 1, 0, step.line - 1, 0);
        editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }

    private onDocumentChanged(doc: vscode.TextDocument): void {
        const uri = doc.uri.toString();
        const entry = this.inspected.get(uri);
        if (!entry) return;
        const stale = !this.isFresh(doc);
        if (stale !== entry.stale) {
            entry.stale = stale;
            this.post({ type: 'inspectStale', uri, stale });
        }
        if (this.step?.uri === uri) this.applyStep();
    }

    private remember(uri: string, text: string, version: number): void {
        this.inspected.set(uri, { text, version, stale: false });
    }

    private store(uri: string, entry: CachedInspection): void {
        this.cache.delete(uri);
        this.cache.set(uri, entry);
        while (this.cache.size > MAX_CACHED_FILES) {
            this.cache.delete(this.cache.keys().next().value as string);
        }
    }

    private forget(uri: string): void {
        this.inspected.delete(uri);
        this.cache.delete(uri);
        if (this.step?.uri === uri) this.clearStep();
    }

    /** Resolves once no extraction for `uri` is in flight (or `signal` aborts). */
    private extractionSettled(uri: string, signal: AbortSignal): Promise<void> {
        return new Promise(resolve => {
            if (!this.live.isInFlight(uri) || signal.aborted) {
                resolve();
                return;
            }
            const done = () => {
                sub.dispose();
                signal.removeEventListener('abort', done);
                resolve();
            };
            const sub = this.live.onDidSettle(u => {
                if (u === uri && !this.live.isInFlight(uri)) done();
            });
            signal.addEventListener('abort', done);
        });
    }

    dispose(): void {
        this.requests.forEach(c => c.abort());
        this.requests.clear();
        this.disposables.forEach(d => d.dispose());
    }
}

/** A minimal shape check of the runner's `/inspect` result before it reaches the webview. */
export function isInspectResult(value: unknown): value is InspectResult {
    const r = value as InspectResult | null;
    return !!r && typeof r === 'object' && Number.isInteger(r.numQubits) && Array.isArray(r.steps) && r.steps.length > 0
        && r.steps.every(s => !!s && Array.isArray(s.amplitudes) && Array.isArray(s.bloch));
}
