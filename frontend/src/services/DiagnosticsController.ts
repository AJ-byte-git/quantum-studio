import * as vscode from 'vscode';
import { CircuitDiagnostic, CircuitMetadata } from './CircuitExtractorService';
import { LiveCircuitController } from './LiveCircuitController';

/** `source` of every diagnostic we publish; the quick fix recognises ours by it. */
export const DIAGNOSTICS_SOURCE = 'Quantum Studio';
/** Rule code of a runtime error in the user's code (D1) when the runner gave it no rule id of its own. */
export const RUNTIME_ERROR_RULE = 'runtime-error';
/** Command run by the "Ask Quantum Studio Chat about this" quick fix. */
export const ASK_CHAT_COMMAND = 'quantum-studio.askChat';

const ENABLED_SETTING = 'quantumStudio.diagnostics.enabled';
const DISABLED_RULES_SETTING = 'quantumStudio.diagnostics.disabledRules';
const SETTINGS_SECTION = 'quantumStudio.diagnostics';

/** Messages this controller posts to the webview. */
export type DiagnosticsMessage =
    /** The Monitor card hides itself when `enabled` is false and filters out `disabledRules`. */
    | { type: 'diagnosticsConfig'; enabled: boolean; disabledRules: string[] };

export interface DiagnosticsSettings {
    enabled: boolean;
    disabledRules: string[];
}

export function readDiagnosticsSettings(): DiagnosticsSettings {
    const config = vscode.workspace.getConfiguration();
    const rules = config.get<unknown>(DISABLED_RULES_SETTING, []);
    return {
        enabled: config.get<boolean>(ENABLED_SETTING, true) !== false,
        disabledRules: Array.isArray(rules) ? rules.filter((r): r is string => typeof r === 'string') : [],
    };
}

/**
 * Quantum diagnostics in the editor (V2 spec §6, "F3"):
 *
 * - Squiggles and Problems entries (source "Quantum Studio", code = rule id)
 *   for every circuit of a file, from the runner's `diagnostics`.
 * - A runtime error in the user's code of the latest run, as one Error on its
 *   line (code `runtime-error`). Syntax errors are not added: Pylance already
 *   underlines them.
 *
 * Staleness: circuit diagnostics are *replaced* by the runner's fresh ones
 * whenever the extraction Canvas shows matches the document
 * (`LiveCircuitController.isCurrent`). While it does not (edited, syntax error,
 * cancelled, busy, runner down) the last ones are *kept* and follow the edits:
 * a diagnostic moves with its line when lines are inserted or deleted above it
 * and is dropped when its own line is changed (`shiftLine`), so none ever
 * points at a line that is not the one the runner meant. Closing a file, or
 * signing out, forgets them. The runtime error of the latest run is shown
 * while the document is still what that run was made from.
 */
export class DiagnosticsController implements vscode.Disposable {
    private readonly collection = vscode.languages.createDiagnosticCollection('quantumStudio');
    private readonly disposables: vscode.Disposable[] = [];
    /** The last fresh circuit diagnostics per document URI, with lines kept in step with edits. */
    private readonly kept = new Map<string, KeptDiagnostic[]>();

    constructor(
        private readonly live: LiveCircuitController,
        private readonly post: (msg: DiagnosticsMessage) => void,
        private readonly isEligible: (doc: vscode.TextDocument) => boolean,
    ) {
        this.disposables.push(
            this.collection,
            live.onDidSettle(uri => this.refreshUri(uri)),
            vscode.workspace.onDidChangeTextDocument(e => {
                this.followEdit(e.document, e.contentChanges);
                this.refresh(e.document);
            }),
            vscode.workspace.onDidCloseTextDocument(doc => {
                this.kept.delete(doc.uri.toString());
                this.collection.delete(doc.uri);
            }),
            // Closing a file clears its entries, but reopening it starts no extraction
            // (the same text is "identical", so nothing settles): the shown extraction is
            // still current, so publish from it when a file opens or becomes visible.
            vscode.workspace.onDidOpenTextDocument(doc => this.refresh(doc)),
            vscode.workspace.onDidSaveTextDocument(doc => this.refresh(doc)),
            vscode.window.onDidChangeActiveTextEditor(editor => { if (editor) this.refresh(editor.document); }),
            vscode.window.onDidChangeVisibleTextEditors(editors => editors.forEach(e => this.refresh(e.document))),
            vscode.workspace.onDidChangeConfiguration(e => {
                if (!e.affectsConfiguration(SETTINGS_SECTION)) return;
                this.postConfig();
                this.refreshAll();
            }),
        );
    }

    /** The webview (re)loaded: it needs the settings again. */
    onWebviewReady(): void {
        this.postConfig();
    }

    private postConfig(): void {
        const { enabled, disabledRules } = readDiagnosticsSettings();
        this.post({ type: 'diagnosticsConfig', enabled, disabledRules });
    }

    private refreshAll(): void {
        for (const doc of vscode.workspace.textDocuments) this.refresh(doc);
    }

    private refreshUri(uri: string): void {
        const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri);
        if (doc) this.refresh(doc);
    }

    /** An edit: move the kept diagnostics of that document with their lines (dropping the edited ones). */
    private followEdit(doc: vscode.TextDocument, changes: readonly { range: vscode.Range; text: string }[]): void {
        const uri = doc.uri.toString();
        const list = this.kept.get(uri);
        if (!list || !changes || !changes.length) return;
        const moved: KeptDiagnostic[] = [];
        for (const item of list) {
            const line0 = shiftLine(item.line - 1, changes);
            if (line0 !== null) moved.push({ ...item, line: line0 + 1 });
        }
        this.kept.set(uri, moved);
    }

    /** Recompute the entries of one document (or clear them). */
    refresh(doc: vscode.TextDocument): void {
        if (doc.languageId !== 'python') return;
        const uri = doc.uri.toString();
        const settings = readDiagnosticsSettings();
        if (!settings.enabled || !this.isEligible(doc)) {
            this.kept.delete(uri);
            this.collection.delete(doc.uri);
            return;
        }
        const list = this.compute(doc, settings);
        if (list.length) this.collection.set(doc.uri, list); else this.collection.delete(doc.uri);
    }

    private compute(doc: vscode.TextDocument, settings: DiagnosticsSettings): vscode.Diagnostic[] {
        const muted = new Set(settings.disabledRules);
        const uri = doc.uri.toString();

        // Fresh circuit diagnostics replace the kept ones; while the extraction is
        // stale (edited, syntax error, cancelled, busy, runner down) the kept ones stay.
        if (!this.live.getCurrentFailure(doc) && this.live.isCurrent(doc)) {
            const circuits: CircuitMetadata[] = this.live.getShown(uri)?.circuits || [];
            const named = circuits.length > 1;
            const fresh: KeptDiagnostic[] = [];
            for (const circuit of circuits) {
                for (const item of circuit.diagnostics || []) {
                    if (!Number.isInteger(item.line)) continue;
                    fresh.push({
                        line: item.line as number,
                        severity: item.severity,
                        message: named ? `${circuit.name}: ${item.message}` : item.message,
                        rule: item.rule,
                    });
                }
            }
            this.kept.set(uri, fresh);
        }

        const out: vscode.Diagnostic[] = [];
        for (const item of this.kept.get(uri) || []) {
            if (muted.has(item.rule)) continue;
            const d = this.make(doc, item.line, item.severity, item.message, item.rule);
            if (d) out.push(d);
        }

        // A runtime error of the latest run gets its own line; any other failure adds nothing.
        // The runner names a few runtime errors (`compose-width`); the rest are `runtime-error`.
        const failure = this.live.getCurrentFailure(doc);
        if (failure && failure.line) {
            const rule = failure.rule || RUNTIME_ERROR_RULE;
            if (!muted.has(rule)) {
                const d = this.make(doc, failure.line, 'error', stripLineSuffix(failure.error), rule);
                if (d) out.push(d);
            }
        }
        return out;
    }

    private make(doc: vscode.TextDocument, line: number, severity: CircuitDiagnostic['severity'], message: string, rule: string): vscode.Diagnostic | undefined {
        if (!Number.isInteger(line) || line < 1 || line > doc.lineCount) return undefined;
        const text = doc.lineAt(line - 1);
        // The whole trimmed line: the runner has no column information.
        const range = new vscode.Range(line - 1, text.firstNonWhitespaceCharacterIndex, line - 1, text.range.end.character);
        const d = new vscode.Diagnostic(range, message, SEVERITY[severity] ?? vscode.DiagnosticSeverity.Information);
        d.source = DIAGNOSTICS_SOURCE;
        d.code = rule;
        return d;
    }

    dispose(): void {
        this.disposables.forEach(d => d.dispose());
    }
}

/** A circuit diagnostic kept between extractions; `line` is 1-based and follows edits. */
interface KeptDiagnostic {
    line: number;
    severity: CircuitDiagnostic['severity'];
    message: string;
    rule: string;
}

/**
 * Where line `line0` (0-based) of a document went after `changes` (one edit
 * event; all ranges refer to the text before it), or `null` if the line itself
 * was changed. Lines above every change stay; lines below move by the number
 * of lines the change added or removed. A change that replaces whole lines
 * (starts and ends at column 0, and its text is empty or ends with a newline)
 * only touches the lines it replaces: inserting or deleting lines does not
 * touch the line that follows.
 */
export function shiftLine(line0: number, changes: readonly { range: { start: { line: number; character: number }; end: { line: number; character: number } }; text: string }[]): number | null {
    let delta = 0;
    for (const { range, text } of changes) {
        const first = range.start.line;
        const last = range.end.line;
        const added = (text.match(/\n/g) || []).length;
        const wholeLines = range.start.character === 0 && range.end.character === 0 && (text === '' || text.endsWith('\n'));
        const lastTouched = wholeLines ? last - 1 : last;
        if (line0 >= first && line0 <= lastTouched) return null;
        if (line0 > lastTouched) delta += added - (last - first);
    }
    return line0 + delta;
}

const SEVERITY: Record<CircuitDiagnostic['severity'], vscode.DiagnosticSeverity> = {
    error: vscode.DiagnosticSeverity.Error,
    warning: vscode.DiagnosticSeverity.Warning,
    info: vscode.DiagnosticSeverity.Information,
};

/** `"ZeroDivisionError: division by zero (line 3)"` → without the suffix; the squiggle already sits on the line. */
export function stripLineSuffix(message: string): string {
    return message.replace(/\s*\(line \d+\)\s*$/, '');
}

/**
 * The question the quick fix pre-fills in Chat: the diagnostic and the line's
 * code. It never goes anywhere until the user presses Send.
 */
export function buildChatQuestion(doc: vscode.TextDocument, line0: number, rule: string, message: string): string {
    const code = line0 >= 0 && line0 < doc.lineCount ? doc.lineAt(line0).text.trim().slice(0, 200) : '';
    const head = `Quantum Studio flagged line ${line0 + 1} (${rule}): "${message}"`;
    return `${head}\n${code ? `Code: ${code}\n` : ''}What does this mean, and how should I fix it?`;
}

/**
 * Quick fix on our diagnostics (D7): "Ask Quantum Studio Chat about this".
 * It only runs `ASK_CHAT_COMMAND`, which opens Chat with the question typed in.
 */
export class DiagnosticsCodeActionProvider implements vscode.CodeActionProvider {
    static readonly metadata: vscode.CodeActionProviderMetadata = {
        providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
    };

    provideCodeActions(doc: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
        return context.diagnostics
            .filter(d => d.source === DIAGNOSTICS_SOURCE)
            .map(d => {
                const action = new vscode.CodeAction('Ask Quantum Studio Chat about this', vscode.CodeActionKind.QuickFix);
                action.diagnostics = [d];
                action.command = {
                    command: ASK_CHAT_COMMAND,
                    title: 'Ask Quantum Studio Chat about this',
                    arguments: [doc.uri, d.range.start.line, String(d.code ?? ''), d.message],
                };
                return action;
            });
    }
}
