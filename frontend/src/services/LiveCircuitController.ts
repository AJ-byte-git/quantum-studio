import * as vscode from 'vscode';
import { CircuitExtractorService, CircuitMetadata } from './CircuitExtractorService';

/** Trailing debounce for edits (spec §4, step 1). */
const DEBOUNCE_MS = 300;

/**
 * Messages this controller posts to the webview (handoff §6.6). `version` is
 * the document version the request was made for (V2-F2).
 */
export type ExtractMessage =
    | { type: 'extractStart'; requestId: number; uri: string; version: number }
    | { type: 'extractResult'; requestId: number; uri: string; version: number; circuits: unknown[]; elapsedMs: number }
    | { type: 'extractError'; requestId: number; uri: string; error: string; code?: string; line?: number; rule?: string }
    | { type: 'extractCancelled'; requestId: number; uri: string };

/** The extraction Canvas shows for a file: its last successful one. */
export interface ShownExtraction {
    requestId: number;
    /** Document version and text the extraction was made from. */
    version: number;
    text: string;
    circuits: CircuitMetadata[];
}

/** The latest run's failure for a file, with the document it was made from. */
export interface ExtractionFailure {
    version: number;
    text: string;
    error: string;
    code?: string;
    /** Runtime error line (V2-F3); undefined for syntax errors and everything else. */
    line?: number;
    /** Diagnostics rule id of the runtime error (e.g. `compose-width`), if the runner named one. */
    rule?: string;
}

interface InFlight {
    requestId: number;
    uri: string;
    version: number;
    controller: AbortController;
}

/**
 * Live update pipeline for Monitor and Canvas (spec §4 "Live Update Pipeline"):
 * 300ms trailing debounce, skip-identical, latest-wins abort, user cancel.
 *
 * It also remembers, per file, which document version produced the
 * extraction Canvas shows, so that line mapping (V2 spec §5) is only applied
 * while that extraction still matches the document (`isCurrent`).
 */
export class LiveCircuitController implements vscode.Disposable {
    private debounceTimer: NodeJS.Timeout | undefined;
    private requestSeq = 0;
    private inFlight: InFlight | undefined;
    /** Last text *requested* per document URI (skip-identical, spec §4 step 2). */
    private readonly lastRequested = new Map<string, string>();
    /** Last successful extraction per document URI (what Canvas shows). */
    private readonly shown = new Map<string, ShownExtraction>();
    /** Latest failure per document URI; cleared by the next success (V2-F3 runtime-error squiggle). */
    private readonly failures = new Map<string, ExtractionFailure>();
    private readonly settledEmitter = new vscode.EventEmitter<string>();
    /** Fires with the URI whenever a request for that file starts or ends (any outcome). */
    readonly onDidSettle = this.settledEmitter.event;

    constructor(
        private readonly extractor: CircuitExtractorService,
        private readonly post: (msg: ExtractMessage) => void,
        private readonly isEligible: (doc: vscode.TextDocument) => boolean,
    ) { }

    /** Edits: 300ms trailing debounce; each call restarts the timer. */
    schedule(doc: vscode.TextDocument): void {
        this.clearDebounce();
        this.debounceTimer = setTimeout(() => {
            this.debounceTimer = undefined;
            this.runNow(doc);
        }, DEBOUNCE_MS);
    }

    /** Editor switch, visibility, sign-in, Refresh: run immediately. */
    runNow(doc: vscode.TextDocument, opts: { force?: boolean } = {}): void {
        this.clearDebounce();
        if (doc.isClosed || !this.isEligible(doc)) return;

        const uri = doc.uri.toString();
        const text = doc.getText();
        const version = doc.version;
        if (!opts.force && this.lastRequested.get(uri) === text) return;
        this.lastRequested.set(uri, text);

        // Latest wins: abort the in-flight request. It posts nothing; this
        // request's extractStart supersedes it. If it belonged to another file,
        // forget that file's text so returning to it re-requests instead of
        // leaving its entry stuck in "loading".
        const prev = this.inFlight;
        if (prev) {
            prev.controller.abort();
            if (prev.uri !== uri) {
                this.lastRequested.delete(prev.uri);
                this.settledEmitter.fire(prev.uri);
            }
        }

        const requestId = ++this.requestSeq;
        const controller = new AbortController();
        this.inFlight = { requestId, uri, version, controller };
        this.post({ type: 'extractStart', requestId, uri, version });
        this.settledEmitter.fire(uri);

        const startedAt = Date.now();
        this.extractor.extractCircuits(text, controller.signal).then(result => {
            // Superseded or cancelled: drop silently (cancel already posted).
            if (this.inFlight?.requestId !== requestId) return;
            this.inFlight = undefined;
            if (result.cancelled) return;

            if (result.success) {
                this.shown.set(uri, { requestId, version, text, circuits: result.circuits });
                this.failures.delete(uri);
                this.post({ type: 'extractResult', requestId, uri, version, circuits: result.circuits, elapsedMs: Date.now() - startedAt });
            } else {
                const error = result.error || 'Circuit extraction failed.';
                this.failures.set(uri, { version, text, error, code: result.code, line: result.line, rule: result.rule });
                this.post({ type: 'extractError', requestId, uri, error, code: result.code, line: result.line, rule: result.rule });
            }
            this.settledEmitter.fire(uri);
        }, err => {
            if (this.inFlight?.requestId !== requestId) return;
            this.inFlight = undefined;
            this.failures.delete(uri);
            this.post({ type: 'extractError', requestId, uri, error: String(err?.message || err), code: undefined });
            this.settledEmitter.fire(uri);
        });
    }

    /** User Cancel (spec §4 step 5). Ignored unless `requestId` is the in-flight request. */
    cancel(requestId: number): void {
        const cur = this.inFlight;
        if (!cur || cur.requestId !== requestId) return;
        this.inFlight = undefined;
        cur.controller.abort();
        this.post({ type: 'extractCancelled', requestId, uri: cur.uri });
        this.settledEmitter.fire(cur.uri);
    }

    /** The extraction Canvas shows for `uri` (its last successful one), if any. */
    getShown(uri: string): ShownExtraction | undefined {
        return this.shown.get(uri);
    }

    /** True while a request for `uri` is in flight (V2-F1: Step-mode Refresh waits for it). */
    isInFlight(uri: string): boolean {
        return this.inFlight?.uri === uri;
    }

    /**
     * The latest run's failure for `doc`, but only while the document is still
     * exactly what that run was made from (same version, or same text after an
     * undo); undefined otherwise or after a later success.
     */
    getCurrentFailure(doc: vscode.TextDocument): ExtractionFailure | undefined {
        const failure = this.failures.get(doc.uri.toString());
        if (!failure) return undefined;
        return failure.version === doc.version || failure.text === doc.getText() ? failure : undefined;
    }

    /**
     * True while the extraction Canvas shows for `doc` was made from exactly its
     * current content: same document version, or (after an undo back to the
     * same text, which skip-identical does not re-request) the same text.
     * False while Canvas is stale: edited since (including while the request
     * for the edit is in flight), syntax error, cancelled, runner busy. A
     * forced re-run of unchanged text keeps it current.
     */
    isCurrent(doc: vscode.TextDocument): boolean {
        const shown = this.shown.get(doc.uri.toString());
        if (!shown) return false;
        return shown.version === doc.version || shown.text === doc.getText();
    }

    /** Signed out: stop everything and forget what was requested. */
    reset(): void {
        this.clearDebounce();
        this.inFlight?.controller.abort();
        this.inFlight = undefined;
        this.lastRequested.clear();
        this.failures.clear();
        const uris = [...this.shown.keys()];
        this.shown.clear();
        uris.forEach(uri => this.settledEmitter.fire(uri));
    }

    dispose(): void {
        this.reset();
        this.settledEmitter.dispose();
    }

    private clearDebounce(): void {
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = undefined;
        }
    }
}
