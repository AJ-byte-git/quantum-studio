import * as vscode from 'vscode';
import { CircuitExtractorService } from './CircuitExtractorService';

/** Trailing debounce for edits (spec §4, step 1). */
const DEBOUNCE_MS = 300;

/** Messages this controller posts to the webview (handoff §6.6). */
export type ExtractMessage =
    | { type: 'extractStart'; requestId: number; uri: string }
    | { type: 'extractResult'; requestId: number; uri: string; circuits: unknown[]; elapsedMs: number }
    | { type: 'extractError'; requestId: number; uri: string; error: string; code?: string }
    | { type: 'extractCancelled'; requestId: number; uri: string };

interface InFlight {
    requestId: number;
    uri: string;
    controller: AbortController;
}

/**
 * Live update pipeline for Monitor and Canvas (spec §4 "Live Update Pipeline"):
 * 300ms trailing debounce, skip-identical, latest-wins abort, user cancel.
 */
export class LiveCircuitController implements vscode.Disposable {
    private debounceTimer: NodeJS.Timeout | undefined;
    private requestSeq = 0;
    private inFlight: InFlight | undefined;
    /** Last text *requested* per document URI (skip-identical, spec §4 step 2). */
    private readonly lastRequested = new Map<string, string>();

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
        if (!opts.force && this.lastRequested.get(uri) === text) return;
        this.lastRequested.set(uri, text);

        // Latest wins: abort the in-flight request. It posts nothing; this
        // request's extractStart supersedes it. If it belonged to another file,
        // forget that file's text so returning to it re-requests instead of
        // leaving its entry stuck in "loading".
        const prev = this.inFlight;
        if (prev) {
            prev.controller.abort();
            if (prev.uri !== uri) this.lastRequested.delete(prev.uri);
        }

        const requestId = ++this.requestSeq;
        const controller = new AbortController();
        this.inFlight = { requestId, uri, controller };
        this.post({ type: 'extractStart', requestId, uri });

        const startedAt = Date.now();
        this.extractor.extractCircuits(text, controller.signal).then(result => {
            // Superseded or cancelled: drop silently (cancel already posted).
            if (this.inFlight?.requestId !== requestId) return;
            this.inFlight = undefined;
            if (result.cancelled) return;

            if (result.success) {
                this.post({ type: 'extractResult', requestId, uri, circuits: result.circuits, elapsedMs: Date.now() - startedAt });
            } else {
                this.post({ type: 'extractError', requestId, uri, error: result.error || 'Circuit extraction failed.', code: result.code });
            }
        }, err => {
            if (this.inFlight?.requestId !== requestId) return;
            this.inFlight = undefined;
            this.post({ type: 'extractError', requestId, uri, error: String(err?.message || err), code: undefined });
        });
    }

    /** User Cancel (spec §4 step 5). Ignored unless `requestId` is the in-flight request. */
    cancel(requestId: number): void {
        const cur = this.inFlight;
        if (!cur || cur.requestId !== requestId) return;
        this.inFlight = undefined;
        cur.controller.abort();
        this.post({ type: 'extractCancelled', requestId, uri: cur.uri });
    }

    /** Signed out: stop everything and forget what was requested. */
    reset(): void {
        this.clearDebounce();
        this.inFlight?.controller.abort();
        this.inFlight = undefined;
        this.lastRequested.clear();
    }

    dispose(): void {
        this.reset();
    }

    private clearDebounce(): void {
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = undefined;
        }
    }
}
