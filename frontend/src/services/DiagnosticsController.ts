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
 * Staleness (same rule as line mapping): circuit diagnostics apply only while
 * the extraction Canvas shows matches the document (`LiveCircuitController.isCurrent`).
 * While it does not (edited, syntax error, cancelled, busy, runner down) the
 * file's entries are cleared. The one exception is the runtime error of the
 * latest run, shown while the document is still what that run was made from.
 */
export class DiagnosticsController implements vscode.Disposable {
    private readonly collection = vscode.languages.createDiagnosticCollection('quantumStudio');
    private readonly disposables: vscode.Disposable[] = [];

    constructor(
        private readonly live: LiveCircuitController,
        private readonly post: (msg: DiagnosticsMessage) => void,
        private readonly isEligible: (doc: vscode.TextDocument) => boolean,
    ) {
        this.disposables.push(
            this.collection,
            live.onDidSettle(uri => this.refreshUri(uri)),
            vscode.workspace.onDidChangeTextDocument(e => this.refresh(e.document)),
            vscode.workspace.onDidCloseTextDocument(doc => this.collection.delete(doc.uri)),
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

    /** Recompute the entries of one document (or clear them). */
    refresh(doc: vscode.TextDocument): void {
        if (doc.languageId !== 'python') return;
        const settings = readDiagnosticsSettings();
        const list = settings.enabled && this.isEligible(doc) ? this.compute(doc, settings) : [];
        if (list.length) this.collection.set(doc.uri, list); else this.collection.delete(doc.uri);
    }

    private compute(doc: vscode.TextDocument, settings: DiagnosticsSettings): vscode.Diagnostic[] {
        const muted = new Set(settings.disabledRules);

        const failure = this.live.getCurrentFailure(doc);
        if (failure) {
            // The latest run failed. A runtime error gets its line; any other
            // failure leaves nothing to show, and the older circuits are stale.
            // The runner names a few runtime errors (`compose-width`); the rest are `runtime-error`.
            const rule = failure.rule || RUNTIME_ERROR_RULE;
            if (!failure.line || muted.has(rule)) return [];
            const d = this.make(doc, failure.line, 'error', stripLineSuffix(failure.error), rule);
            return d ? [d] : [];
        }
        if (!this.live.isCurrent(doc)) return [];

        const circuits: CircuitMetadata[] = this.live.getShown(doc.uri.toString())?.circuits || [];
        const named = circuits.length > 1;
        const out: vscode.Diagnostic[] = [];
        for (const circuit of circuits) {
            for (const item of circuit.diagnostics || []) {
                if (muted.has(item.rule) || !Number.isInteger(item.line)) continue;
                const message = named ? `${circuit.name}: ${item.message}` : item.message;
                const d = this.make(doc, item.line as number, item.severity, message, item.rule);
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
