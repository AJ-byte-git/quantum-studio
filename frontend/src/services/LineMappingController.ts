import * as vscode from 'vscode';
import { CircuitMetadata } from './CircuitExtractorService';
import { LiveCircuitController } from './LiveCircuitController';

/** Debounce for cursor moves before Canvas highlights follow (V2 spec §5). */
const CURSOR_DEBOUNCE_MS = 100;
const LINE_HINTS_SETTING = 'quantumStudio.canvas.lineHints';

/** Messages this controller posts to the webview. */
export type LineMappingMessage =
    /** The cursor line (1-based) in `uri`, or null when Canvas must highlight nothing. */
    | { type: 'cursorLine'; uri: string; line: number | null };

/**
 * Gate ↔ source-line mapping on the extension side (V2 spec §5, "F2"):
 *
 * - Editor → Canvas: posts the cursor line of the active Qiskit file
 *   (debounced) as `cursorLine`; Canvas highlights the instructions from it.
 * - Canvas → Editor: `reveal()` selects and reveals a line clicked in Canvas.
 * - Gutter hints: a decoration on every line that produced an instruction of
 *   the circuit selected in Canvas (setting `quantumStudio.canvas.lineHints`).
 *
 * Staleness: all three apply only while the extraction Canvas shows matches
 * the document (`LiveCircuitController.isCurrent`). Otherwise the hints are
 * cleared and `cursorLine` is null, so nothing points at a wrong line.
 */
export class LineMappingController implements vscode.Disposable {
    private readonly decoration = vscode.window.createTextEditorDecorationType({
        // A thin theme-coloured bar at the start of the line plus an overview
        // ruler mark: subtle, and no gutter icons.
        isWholeLine: true,
        borderWidth: '0 0 0 2px',
        borderStyle: 'solid',
        borderColor: new vscode.ThemeColor('charts.blue'),
        overviewRulerColor: new vscode.ThemeColor('charts.blue'),
        overviewRulerLane: vscode.OverviewRulerLane.Left,
    });
    /** Circuit selected in Canvas, per document URI (from the webview). */
    private readonly selected = new Map<string, string>();
    private readonly disposables: vscode.Disposable[] = [];
    private cursorTimer: NodeJS.Timeout | undefined;
    private lastCursorKey: string | undefined;

    constructor(
        private readonly live: LiveCircuitController,
        private readonly post: (msg: LineMappingMessage) => void,
        private readonly isEligible: (doc: vscode.TextDocument) => boolean,
    ) {
        this.disposables.push(
            this.decoration,
            live.onDidSettle(() => this.refresh()),
            vscode.workspace.onDidChangeConfiguration(e => {
                if (e.affectsConfiguration(LINE_HINTS_SETTING)) this.refreshHints();
            }),
            vscode.window.onDidChangeVisibleTextEditors(() => this.refreshHints()),
            vscode.window.onDidChangeActiveTextEditor(() => this.refresh()),
            vscode.window.onDidChangeTextEditorSelection(e => this.onSelectionChanged(e.textEditor)),
            vscode.workspace.onDidChangeTextDocument(e => this.onDocumentChanged(e.document)),
        );
    }

    // ── Events ───────────────────────────────────────────────────────────────

    /** Cursor or selection moved: follow it in Canvas after a short debounce. */
    private onSelectionChanged(editor: vscode.TextEditor): void {
        if (editor !== vscode.window.activeTextEditor) return;
        if (this.cursorTimer) clearTimeout(this.cursorTimer);
        this.cursorTimer = setTimeout(() => {
            this.cursorTimer = undefined;
            this.postCursor();
        }, CURSOR_DEBOUNCE_MS);
    }

    /** A document was edited: what Canvas shows for it is stale until the next result. */
    private onDocumentChanged(doc: vscode.TextDocument): void {
        if (!vscode.window.visibleTextEditors.some(e => e.document === doc)) return;
        this.refreshHints(doc);
        if (vscode.window.activeTextEditor?.document === doc) this.postCursor();
    }

    /** The webview reports the circuit selected in Canvas (`circuitSelected`). */
    onCircuitSelected(uri: string, name: string | null): void {
        if (name) this.selected.set(uri, name); else this.selected.delete(uri);
        this.refresh();
    }

    /** The webview (re)loaded: its store is empty, so the next cursor post must not be skipped. */
    onWebviewReady(): void {
        this.lastCursorKey = undefined;
        this.postCursor();
    }

    /**
     * Canvas → Editor (`revealLine`): select line `line` (1-based) of `uri` and
     * reveal it. Ignored when the extraction Canvas shows is stale, so a click
     * never lands on a line that has moved since.
     */
    async reveal(uri: string, line: number): Promise<void> {
        const editor = this.editorFor(uri);
        if (!editor || !this.isCurrent(editor.document)) return;
        const doc = editor.document;
        if (!Number.isInteger(line) || line < 1 || line > doc.lineCount) return;

        const shown = await vscode.window.showTextDocument(doc, { viewColumn: editor.viewColumn, preserveFocus: false });
        const text = doc.lineAt(line - 1);
        const range = new vscode.Range(line - 1, text.firstNonWhitespaceCharacterIndex, line - 1, text.range.end.character);
        shown.selection = new vscode.Selection(range.start, range.end);
        shown.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }

    // ── Rendering ────────────────────────────────────────────────────────────

    private refresh(): void {
        this.refreshHints();
        this.postCursor();
    }

    /** Gutter hints for every visible editor (or only those showing `only`). */
    private refreshHints(only?: vscode.TextDocument): void {
        const enabled = vscode.workspace.getConfiguration().get<boolean>(LINE_HINTS_SETTING, true);
        for (const editor of vscode.window.visibleTextEditors) {
            if (only && editor.document !== only) continue;
            const circuit = enabled ? this.currentCircuit(editor.document) : undefined;
            editor.setDecorations(this.decoration, circuit ? this.hintRanges(circuit, editor.document) : []);
        }
    }

    /** Lines a cursor can be on to highlight something: every `callLines` entry. */
    private hintRanges(circuit: CircuitMetadata, doc: vscode.TextDocument): vscode.Range[] {
        const lines = new Set<number>();
        for (const origin of circuit.lines || []) {
            if (!origin) continue;
            for (const n of origin.callLines || [origin.line]) {
                if (Number.isInteger(n) && n >= 1 && n <= doc.lineCount) lines.add(n);
            }
        }
        return [...lines].sort((a, b) => a - b).map(n => new vscode.Range(n - 1, 0, n - 1, 0));
    }

    private postCursor(): void {
        const editor = vscode.window.activeTextEditor;
        if (!editor) return;
        const doc = editor.document;
        const uri = doc.uri.toString();
        const line = this.currentCircuit(doc) ? editor.selection.active.line + 1 : null;
        const key = `${uri}\n${line}`;
        if (key === this.lastCursorKey) return;
        this.lastCursorKey = key;
        this.post({ type: 'cursorLine', uri, line });
    }

    // ── Helpers ──────────────────────────────────────────────────────────────

    private isCurrent(doc: vscode.TextDocument): boolean {
        return this.isEligible(doc) && this.live.isCurrent(doc);
    }

    /**
     * The circuit Canvas shows for `doc`, if its extraction is current: the
     * selected one, or the last one (Canvas's default selection, spec §3).
     */
    private currentCircuit(doc: vscode.TextDocument): CircuitMetadata | undefined {
        if (!this.isCurrent(doc)) return undefined;
        const shown = this.live.getShown(doc.uri.toString());
        const circuits = shown?.circuits || [];
        if (!circuits.length) return undefined;
        const name = this.selected.get(doc.uri.toString());
        return circuits.find(c => c.name === name) || circuits[circuits.length - 1];
    }

    private editorFor(uri: string): vscode.TextEditor | undefined {
        const active = vscode.window.activeTextEditor;
        if (active && active.document.uri.toString() === uri) return active;
        return vscode.window.visibleTextEditors.find(e => e.document.uri.toString() === uri);
    }

    dispose(): void {
        if (this.cursorTimer) clearTimeout(this.cursorTimer);
        this.disposables.forEach(d => d.dispose());
    }
}
