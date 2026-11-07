import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { DomainRegistry, DomainData } from './services/DomainRegistry';
import { ErrorLogger } from './services/ErrorLogger';
import { join } from 'path';
import { AuthService } from './services/AuthService';
import { ApiKeyService } from './services/ApiKeyService';

import { PracticeService } from './services/PracticeService';
import { AIService } from './services/AIService';
import { ProgressService } from './services/ProgressService';
import { ChallengeService } from './services/ChallengeService';
import { renderMarkdown } from './services/MarkdownRenderer';
import { CircuitExtractorService, ANALYZE_OPS, AnalyzeOp } from './services/CircuitExtractorService';
import { LiveCircuitController } from './services/LiveCircuitController';

export class QuantumSidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'quantum-studio-sidebar';
  private _view?: vscode.WebviewView;
  private _debounceTimer?: NodeJS.Timeout;

  /** Backend client for /api/circuit/* (spec §12). */
  private readonly _extractor = new CircuitExtractorService();
  /** Live extract pipeline for Monitor + Canvas (spec §4). */
  private readonly _live: LiveCircuitController;
  /** In-flight Analyze requests, keyed by the webview's requestId. */
  private readonly _analyzeRequests = new Map<string, AbortController>();
  /** Last `activeFile` payload posted, to skip identical re-posts. */
  private _lastActiveFileKey: string | undefined;
  /** showSettings() arrived while the webview was hidden/unloaded; deliver once it is ready. */
  private _pendingShowSettings = false;

  constructor(
    private readonly _extensionUri: vscode.Uri,
    private readonly registry: DomainRegistry,
    private readonly _context: vscode.ExtensionContext
  ) {
    this.logger = ErrorLogger.getInstance();
    this._live = new LiveCircuitController(
      this._extractor,
      msg => { this._view?.webview.postMessage(msg); },
      doc => this._isLiveEligible(doc),
    );
  }
  private logger: ErrorLogger;

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ) {
    this._view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        this._extensionUri,
      ],
    };

    webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);

    webviewView.webview.onDidReceiveMessage(async (data) => {
      switch (data.type) {
        case 'ready': {
          this.updateDetection();
          // Push current auth status to freshly loaded webview
          this._sendAuthStatus();
          // A (re)loaded webview has an empty circuit store: re-send the active
          // file and force one extraction so it is not skipped as identical.
          this._lastActiveFileKey = undefined;
          this._postActiveFile();
          this._runLiveNow({ force: true });
          this._flushPendingShowSettings();
          break;
        }
        case 'openLesson': {
          await this.handleOpenDetail(data.id, 'lesson', data.domainId);
          break;
        }
        case 'openGate': {
          await this.handleOpenDetail(data.id, 'gate', data.domainId);
          break;
        }
        case 'completeLesson': {
          let domain = data.domainId ? this.registry.getAllDomains().find(d => d.domain_id === data.domainId) : undefined;
          if (!domain) {
            // Fall back to active editor detection, then to first registered domain
            const editor = vscode.window.activeTextEditor;
            const text = editor ? editor.document.getText() : '';
            domain = this.detectDomain(text) || this.registry.getAllDomains()[0];
          }
          if (domain) {
            // Pass userId so local cache is keyed per user (offline fallback)
            const userId = AuthService.getInstance().currentUser?.sub;
            this.registry.completeLesson(domain.domain_id, data.id, userId);

            // Optimistically notify the webview immediately so the UI
            // reflects the completion without waiting for a server round-trip.
            this._view?.webview.postMessage({
              type: 'lessonCompleted',
              lessonId: data.id,
              domainId: domain.domain_id,
            });

            // Persist to backend then do a full authoritative refresh.
            ProgressService.getInstance()
              .recordLessonComplete(domain.domain_id, data.id)
              .then(() => this._refreshBackendData())
              .catch(() => { });

            this.updateDetection();
            vscode.window.showInformationMessage(`Lesson ${data.id} completed! 🎉`);
          }
          break;
        }
        case 'validateExercise': {
          const editor = vscode.window.activeTextEditor;
          const text = editor ? editor.document.getText() : '';
          let domain = data.domainId ? this.registry.getAllDomains().find(d => d.domain_id === data.domainId) : undefined;
          if (!domain) {
            domain = this.detectDomain(text);
          }
          if (domain) {
            const result = this.registry.validateExercise(data.id, domain.domain_id, text);
            this._view?.webview.postMessage({
              type: 'exerciseResult',
              exerciseId: data.id,
              success: result.success,
              feedback: result.feedback
            });
            // Persist attempt to backend (non-blocking), include editor code as context
            PracticeService.getInstance()
              .recordAttempt(data.id, domain.domain_id, result.success, text)
              .catch(() => { });
          }
          break;
        }
        case 'login': {
          await this.logger.wrap(async () => {
            const auth = AuthService.getInstance();
            await auth.login();
            this._sendAuthStatus();
          }, 'webview login');
          break;
        }
        case 'logout': {
          await this.logger.wrap(async () => {
            const auth = AuthService.getInstance();
            await auth.logout();
            this._sendAuthStatus();
          }, 'webview logout');
          break;
        }
        case 'getAuthStatus': {
          await this._sendAuthStatus(true);
          break;
        }
        case 'addApiKey': {
          await this.logger.wrap(async () => {
            await ApiKeyService.getInstance().addKey(data.provider, data.secretKey, data.label, data.model);
            await this._refreshBackendData();
          }, 'addApiKey');
          break;
        }
        case 'deleteApiKey': {
          await this.logger.wrap(async () => {
            await ApiKeyService.getInstance().deleteKey(data.id);
            await this._refreshBackendData();
          }, 'deleteApiKey');
          break;
        }
        case 'applyTemplate': {
          const editor = vscode.window.activeTextEditor;
          if (editor) {
            const edit = new vscode.WorkspaceEdit();
            edit.replace(editor.document.uri, new vscode.Range(0, 0, editor.document.lineCount, 0), data.code);
            await vscode.workspace.applyEdit(edit);
          }
          break;
        }
        case 'chatMessage': {
          await this.logger.wrap(async () => {
            const editor = vscode.window.activeTextEditor;
            const code = editor ? editor.document.getText() : '';
            try {
              const result = await AIService.getInstance().chat(
                data.text,
                code,
                !!data.isSocratic,
                data.apiKeyId || undefined
              );
              const html = renderMarkdown(result.reply);
              this._view?.webview.postMessage({
                type: 'aiResponse',
                text: result.reply,
                html,
                switchedToKey: result.switchedToKey,
              });
            } catch (err: any) {
              this._view?.webview.postMessage({
                type: 'aiResponse',
                text: `⚠️ ${err?.message || 'AI request failed'}`,
                isError: true,
              });
            }
          }, 'chatMessage');
          break;
        }
        case 'extractRefresh': {
          this._runLiveNow({ force: true });
          break;
        }
        case 'extractCancel': {
          this._live.cancel(Number(data.requestId));
          break;
        }
        case 'analyzeRun': {
          this._runAnalyze(data).catch(err => this.logger.log('analyzeRun failed', err));
          break;
        }
        case 'analyzeCancel': {
          // The pending _runAnalyze call posts analyzeCancelled once the fetch aborts.
          this._analyzeRequests.get(String(data.requestId))?.abort();
          break;
        }
      }
    });

    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) {
        this.updateDetection();
        this._runLiveNow();
        this._flushPendingShowSettings();
      }
    });

    this.updateDetection();
    this._sendAuthStatus();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Live circuit pipeline (Monitor + Canvas) and Analyze requests
  // ═══════════════════════════════════════════════════════════════════════════

  /** Python file + quantum domain detected + signed in (handoff §6.3). */
  private _isLiveEligible(doc: vscode.TextDocument): boolean {
    return doc.languageId === 'python'
      && !!this.detectDomain(doc.getText())
      && !!AuthService.getInstance().currentUser;
  }

  private _runLiveNow(opts: { force?: boolean } = {}): void {
    const doc = vscode.window.activeTextEditor?.document;
    if (doc) this._live.runNow(doc, opts);
  }

  /** Called from extension.ts for edits to the active document. */
  public onDocumentChanged(doc: vscode.TextDocument): void {
    this._postActiveFile();
    this._live.schedule(doc);
  }

  /** Called from extension.ts when the active editor changes. */
  public onActiveEditorChanged(editor: vscode.TextEditor | undefined): void {
    this._postActiveFile(editor);
    if (editor) this._live.runNow(editor.document);
  }

  /** Called from extension.ts on sign-in / sign-out. */
  public onAuthChanged(signedIn: boolean): void {
    if (signedIn) {
      this._runLiveNow({ force: true });
    } else {
      this._live.reset();
    }
  }

  /** Opens the Settings panel (title-bar gear, spec §2.4). */
  public showSettings(): void {
    if (this._view?.visible) {
      this._view.webview.postMessage({ type: 'showSettings' });
      return;
    }
    // A hidden webview view is unloaded; a message posted now would be lost.
    this._pendingShowSettings = true;
    if (this._view) {
      this._view.show?.(true);
    } else {
      vscode.commands.executeCommand(`${QuantumSidebarProvider.viewType}.focus`);
    }
  }

  private _flushPendingShowSettings(): void {
    if (!this._pendingShowSettings || !this._view) return;
    this._pendingShowSettings = false;
    this._view.webview.postMessage({ type: 'showSettings' });
  }

  /** Posts `activeFile` for the given (default: active) editor, if it changed. */
  private _postActiveFile(editor: vscode.TextEditor | undefined = vscode.window.activeTextEditor): void {
    if (!this._view) return;
    const doc = editor?.document;
    const text = doc ? doc.getText() : '';
    const isQuantum = !!doc && doc.languageId === 'python' && !!this.detectDomain(text);
    const framework = !isQuantum ? null
      : /\b(from|import)\s+cirq\b/.test(text) && !/\b(from|import)\s+qiskit\b/.test(text) ? 'cirq' : 'qiskit';
    const config = vscode.workspace.getConfiguration('quantumStudio.circuitViewer');
    const payload = {
      type: 'activeFile',
      uri: doc ? doc.uri.toString() : null,
      fileName: doc ? path.basename(doc.fileName) : null,
      isQuantum,
      framework,
      config: {
        maxQubits: config.get<number>('maxQubits') ?? 25,
        maxGates: config.get<number>('maxGates') ?? 100,
      },
    };
    const key = JSON.stringify(payload);
    if (key === this._lastActiveFileKey) return;
    this._lastActiveFileKey = key;
    this._view.webview.postMessage(payload);
  }

  /** Handles `analyzeRun` (handoff §6.4): runs on the active editor's current text. */
  private async _runAnalyze(data: any): Promise<void> {
    const requestId = String(data?.requestId ?? '');
    const op = data?.op as AnalyzeOp;
    const reply = (msg: Record<string, unknown>) => this._view?.webview.postMessage({ type: 'analyzeResult', requestId, op, ...msg });

    if (!ANALYZE_OPS.includes(op)) {
      reply({ ok: false, error: `Unknown analysis operation "${String(op)}".`, code: 'VALIDATION_ERROR' });
      return;
    }
    const doc = vscode.window.activeTextEditor?.document;
    if (!doc || doc.uri.toString() !== data.uri) {
      reply({ ok: false, error: 'The active file changed. Run the analysis again.', code: 'FILE_CHANGED' });
      return;
    }

    const controller = new AbortController();
    this._analyzeRequests.get(requestId)?.abort();
    this._analyzeRequests.set(requestId, controller);
    try {
      const params = (data.params && typeof data.params === 'object') ? data.params : {};
      const res = await this._extractor.analyze(op, { ...params, code: doc.getText(), circuit: data.circuit }, controller.signal);
      if (res.cancelled) {
        this._view?.webview.postMessage({ type: 'analyzeCancelled', requestId, op });
      } else if (res.success) {
        reply({ ok: true, result: res.result, meta: res.meta });
      } else {
        reply({ ok: false, error: res.error || 'Analysis failed.', code: res.code });
      }
    } finally {
      if (this._analyzeRequests.get(requestId) === controller) {
        this._analyzeRequests.delete(requestId);
      }
    }
  }

  /** Sends current auth status to the webview. */
  private async _sendAuthStatus(forceRefresh = false): Promise<void> {
    if (!this._view) return;
    const auth = AuthService.getInstance();

    // During startup, show a checking state immediately
    if (!auth.currentUser && forceRefresh === false) {
      this._view.webview.postMessage({ type: 'authChecking' });
    }

    // Use cached user if available, only hit the network if forced or cache is empty
    const user = forceRefresh ? await auth.getStatus() : (auth.currentUser ?? await auth.getStatus());

    this._view.webview.postMessage({
      type: 'authStatus',
      loggedIn: !!user,
      name: user?.name ?? '',
      email: user?.email ?? '',
      preferredUsername: user?.preferredUsername ?? '',
    });

    // If we just got a user or lost a user, refresh the whole UI
    this.updateDetection();
    await this._refreshBackendData();
  }

  /** Fetches data from all backend services and pushes to the webview. */
  private async _refreshBackendData(): Promise<void> {
    if (!this._view) return;
    const auth = AuthService.getInstance();
    if (!auth.currentUser) return;

    // Detect which domain is active so we can fetch its lesson progress
    const editor = vscode.window.activeTextEditor;
    const text = editor ? editor.document.getText() : '';
    const domain = this.detectDomain(text);
    const learnDomainId = domain?.domain_id || this.registry.getAllDomains()[0]?.domain_id;

    const [apiKeys, attempts, struggle, challenge, streak, lessonProgress] = await Promise.allSettled([
      ApiKeyService.getInstance().getKeys(),
      PracticeService.getInstance().getAttempts(),
      ProgressService.getInstance().getStruggleMetrics(),
      ChallengeService.getInstance().getDailyChallenge(),
      ChallengeService.getInstance().getStreak(),
      learnDomainId
        ? ProgressService.getInstance().getLessonProgress(learnDomainId)
        : Promise.resolve([] as string[]),
    ]);

    this._view.webview.postMessage({
      type: 'backendData',
      apiKeys: apiKeys.status === 'fulfilled' ? apiKeys.value : [],
      practiceAttempts: attempts.status === 'fulfilled' ? attempts.value : [],
      struggleMetrics: struggle.status === 'fulfilled' ? struggle.value : [],
      dailyChallenge: challenge.status === 'fulfilled' ? challenge.value : null,
      streak: streak.status === 'fulfilled' ? streak.value : 0,
      lessonProgress: lessonProgress.status === 'fulfilled' ? lessonProgress.value : [],
      lessonProgressDomain: learnDomainId ?? null,
    });
  }

  private async handleOpenDetail(id: string, type: 'lesson' | 'gate', domainId?: string) {
    let domain = domainId ? this.registry.getAllDomains().find(d => d.domain_id === domainId) : undefined;
    if (!domain) {
      // Fall back to active editor detection, then to first registered domain
      const editor = vscode.window.activeTextEditor;
      const text = editor ? editor.document.getText() : '';
      domain = this.detectDomain(text) || this.registry.getAllDomains()[0];
    }
    if (!domain || !this._view) return;

    let content = '';
    let title = '';

    if (type === 'lesson') {
      const curriculum = this.registry.getCurriculum(domain.domain_id);
      let lesson;
      if (curriculum?.sections) {
        for (const section of curriculum.sections) {
          lesson = section.lessons.find(l => l.id === id);
          if (lesson) break;
        }
      }
      if (lesson) {
        title = lesson.title;
        const fullPath = path.join(this._extensionUri.fsPath, 'frontend', 'data', 'domains', domain.domain_id, lesson.content_path);
        if (fs.existsSync(fullPath)) {
          if (fullPath.endsWith('.json')) {
            const raw = fs.readFileSync(fullPath, 'utf8');
            const data = JSON.parse(raw);
            if (data.content) {
              content = data.content;
            } else {
              content = `### ${data.name} (${data.symbol})\n\n${data.effects?.summary || ''}\n\n**Common Uses:**\n${(data.common_uses || []).map((u: string) => `- ${u}`).join('\n')}`;
            }
          } else {
            content = fs.readFileSync(fullPath, 'utf8');
          }
        } else {
          content = `### ${lesson.title}\n\nContent is coming soon!`;
        }
      }
    } else {
      const gate = this.registry.getGate(domain.domain_id, id);
      if (gate) {
        title = gate.name;
        const gateAny = gate as any;
        if (gateAny.content) {
          // Use the rich pre-authored content field from the JSON
          content = gateAny.content;
        } else {
          // Auto-build rich markdown from all available structured fields
          const parts: string[] = [];
          parts.push(`### ${gate.name}${gate.symbol ? ` (${gate.symbol})` : ''}`);
          if (gateAny.description) parts.push(`\n${gateAny.description}`);
          if (gateAny.matrix) parts.push(`\n**Matrix:** \`${gateAny.matrix}\``);
          if (gate.effects) {
            parts.push(`\n**Effects:**`);
            if (gate.effects.summary) parts.push(`- Summary: ${gate.effects.summary}`);
            if (gate.effects.logic) parts.push(`- Logic: ${gate.effects.logic}`);
            if (gateAny.effects?.bloch) parts.push(`- Bloch Sphere: ${gateAny.effects.bloch}`);
          }
          if (gate.arity !== undefined) parts.push(`\n**Arity:** ${gate.arity} qubit(s)`);
          if (gate.properties && Object.keys(gate.properties).length) {
            parts.push(`\n**Properties:**`);
            for (const [k, v] of Object.entries(gate.properties)) {
              parts.push(`- ${k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, ' ')}: ${v}`);
            }
          }
          if (gateAny.key_identities?.length) {
            parts.push(`\n**Key Identities:**`);
            (gateAny.key_identities as string[]).forEach((ki: string) => parts.push(`- \`${ki}\``));
          }
          if (gate.common_uses?.length) {
            parts.push(`\n**Common Uses:**`);
            gate.common_uses.forEach(u => parts.push(`- ${u}`));
          }
          if (gateAny.examples?.length) {
            parts.push(`\n**Examples:**`);
            (gateAny.examples as { input: string; output: string }[]).forEach(ex => parts.push(`- Input: \`${ex.input}\` → Output: \`${ex.output}\``));
          }
          if (gate.warnings?.length) {
            parts.push(`\n> ⚠️ **Warning:** ${gate.warnings.join(' ')}`);
          }
          if (gate.references?.length) {
            parts.push(`\n**References:**`);
            gate.references.forEach(r => parts.push(`- [${r.title}](${r.url})`));
          }
          content = parts.join('\n');
        }
      }
    }

    this._view.webview.postMessage({
      type: 'detail',
      id,
      itemType: type,
      title,
      domainId: domain.domain_id,
      html: renderMarkdown(content),
    });
  }

  /** Called from extension.ts when auth state changes externally. */
  public refreshAuthStatus(): void {
    this._sendAuthStatus(true);
  }

  public updateDetection() {
    if (this._debounceTimer) {
      clearTimeout(this._debounceTimer);
    }
    this._debounceTimer = setTimeout(() => this._doUpdate(), 150);
  }

  private _doUpdate() {
    if (!this._view) return;

    try {
      const editor = vscode.window.activeTextEditor;
      const text = editor ? editor.document.getText() : '';
      const domain = this.detectDomain(text);

      const payload: any = { type: 'update', isQuantum: !!domain };

      if (domain) {
        this._view.title = `${domain.display_name} Monitor`;
        payload.domainName = domain.display_name;
        payload.domainId = domain.domain_id;
      } else {
        this._view.title = 'Quantum Studio';
      }

      // Always send curriculum, gates, and exercises — even when no Python file
      // is open — so the Learn tab is always accessible.  Use the detected
      // domain or fall back to the first available domain (usually 'quantum').
      const learnDomainId = domain?.domain_id
        || this.registry.getAllDomains()[0]?.domain_id;

      if (learnDomainId) {
        payload.domainId = payload.domainId || learnDomainId;

        const curriculum = this.registry.getCurriculum(learnDomainId);
        if (curriculum) {
          const auth = AuthService.getInstance();
          const isLoggedIn = !!auth.currentUser;
          const userId = auth.currentUser?.sub;

          // When logged in: server is the sole source of truth for display.
          // Send empty localProgress so the webview never uses stale device-local data.
          // When offline/not logged in: serve user-keyed local cache as fallback.
          const localProgress = isLoggedIn
            ? []
            : this.registry.getProgress(learnDomainId, userId);

          payload.isLoggedIn = isLoggedIn;
          payload.localProgress = localProgress;
          payload.curriculum = {
            ...curriculum,
            sections: curriculum.sections?.map((s: any) => ({
              ...s,
              lessons: s.lessons.map((l: any) => ({
                ...l,
                // Completed/locked will be re-evaluated in the webview using the
                // authoritative allCompleted set (server-only when logged in).
                completed: localProgress.includes(l.id),
                locked: l.prerequisites.some((p: string) => !localProgress.includes(p))
              }))
            })) || []
          };
        }
        payload.gates = this.registry.getGates(learnDomainId);
        payload.exercises = this.registry.getExercises(learnDomainId);
      }

      // ─── Backend Data Integration ───
      // Refresh backend data is done separately via _refreshBackendData()
      // to avoid blocking the main update loop.

      this._view.webview.postMessage(payload).then(undefined, err => {
        this.logger.log('Webview postMessage failed', err);
      });

      // Keeps the webview's active file in sync (e.g. quantum detection flips
      // while typing, or a domain is toggled). Extraction is owned by _live.
      this._postActiveFile();
    } catch (err) {
      this.logger.log('Sidebar update error', err);
      this._view.webview.html = this._getErrorHtml(err);
    }
  }

  private _getErrorHtml(err: any): string {
    return `<html><body><h3>Something went wrong</h3><p>${err.message || 'Unknown error'}</p></body></html>`;
  }

  private detectDomain(text: string): DomainData | undefined {
    if (!text) return undefined;
    const domains = this.registry.getAllDomains();
    for (const dom of domains) {
      if (dom.entry_points.some(ep => text.includes(ep))) {
        // Only return if enabled
        if (this.registry.isDomainEnabled(dom.domain_id)) {
          return dom;
        }
      }
    }
    return undefined;
  }

  public showDocumentation(id: string, type: 'gate' | 'lesson') {
    if (this._view) {
      this._view.show?.(true);
      this._view.webview.postMessage({ type: 'focus', id, itemType: type });
    }
  }

  private _getHtmlForWebview(webview: vscode.Webview) {
    const katexCssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this._extensionUri, 'node_modules', 'katex', 'dist', 'katex.min.css')
    );

    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <link rel="stylesheet" href="${katexCssUri}">
    <style>
        :root {
            --bg: var(--vscode-sideBar-background);
            --fg: var(--vscode-foreground);
            --border: var(--vscode-widget-border);
            --accent: var(--vscode-button-background);
            --card-bg: var(--vscode-editor-background);
            --desc: var(--vscode-descriptionForeground);
        }
        * { box-sizing: border-box; }
        body { padding: 0 12px; margin: 0; color: var(--fg); font-family: var(--vscode-font-family); background: var(--bg); font-size: 13px; width: 100%; height: 100vh; overflow: hidden; display: flex; flex-direction: column; box-sizing: border-box; }
        .tabs { display: flex; border-bottom: 1px solid var(--border); background: var(--bg); z-index: 200; width: calc(100% + 24px); margin-left: -12px; padding: 0 12px; flex-shrink: 0; }
        .tab { padding: 10px 12px; cursor: pointer; opacity: 0.6; font-weight: 600; font-size: 0.85em; transition: opacity 0.2s; white-space: nowrap; }
        .tab:hover { opacity: 1; }
        .tab.active { opacity: 1; color: var(--fg); border-bottom: 2px solid var(--accent); }
        .tab.hidden { display: none; }
        #account-view { padding-top: 12px; }
        .dev-contact { margin-top: 20px; padding: 12px; background: rgba(255,255,255,0.03); border-radius: 8px; border: 1px solid var(--border); }
        .dev-contact-title { font-size: 0.65em; text-transform: uppercase; letter-spacing: 0.8px; opacity: 0.5; margin-bottom: 8px; }
        .dev-info { font-size: 0.85em; opacity: 0.8; line-height: 1.6; }
        .dev-info b { color: var(--accent); }

        /* AI Message Styles */
        .msg-ai pre { background: rgba(0,0,0,0.3); padding: 10px; border-radius: 6px; overflow-x: auto; margin: 8px 0; }
        .msg-ai code { font-family: var(--vscode-editor-font-family, monospace); background: rgba(255,255,255,0.1); padding: 2px 4px; border-radius: 4px; font-size: 0.9em; }
        .msg-ai p { margin: 8px 0; }
        .msg-ai ul, .msg-ai ol { padding-left: 20px; margin: 8px 0; }

        /* Lock state */
        .locked-overlay { position: absolute; top: 38px; left: 0; width: 100%; height: calc(100% - 38px); background: var(--bg); z-index: 1000; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 20px; text-align: center; }
        .locked-icon { font-size: 3em; margin-bottom: 16px; opacity: 0.5; }
        .locked-title { font-size: 1.2em; font-weight: 700; margin-bottom: 8px; }
        .locked-desc { font-size: 0.9em; opacity: 0.6; margin-bottom: 24px; }

        /* Account tab */
        .account-card { display: flex; flex-direction: column; align-items: center; gap: 14px; padding: 24px 16px; }
        .account-avatar { width: 56px; height: 56px; border-radius: 50%; background: var(--accent); display: flex; align-items: center; justify-content: center; font-size: 1.6em; font-weight: 700; color: #fff; }
        .account-name { font-weight: 700; font-size: 1em; }
        .account-email { font-size: 0.78em; opacity: 0.6; margin-top: -8px; }
        .auth-btn { width: 100%; border: none; padding: 10px; border-radius: 6px; cursor: pointer; font-weight: 700; font-size: 0.9em; transition: opacity 0.15s; }
        .auth-btn:hover { opacity: 0.85; }
        .btn-login { background: var(--accent); color: #fff; }
        .btn-logout { background: rgba(255,80,80,0.15); color: #ff5f5f; border: 1px solid rgba(255,80,80,0.3); }
        .auth-status-dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; margin-right: 6px; }
        .dot-on { background: #4caf50; box-shadow: 0 0 6px #4caf50; }
        .dot-off { background: var(--desc); }
        .auth-loading { font-size: 0.8em; opacity: 0.5; }
        .content { padding: 12px 4px; width: 100%; flex: 1; min-height: 0; position: relative; }
        .view { display: none; width: 100%; height: 100%; overflow-y: auto; overflow-x: hidden; padding-bottom: 24px; }
        .view.active { display: block; }
        #chat-view { display: none; flex-direction: column; height: 100%; overflow: hidden; }
        #chat-view.active { display: flex; }

        .card { background: var(--card-bg); border: 1px solid var(--border); padding: 14px; border-radius: 8px; margin-bottom: 16px; box-shadow: 0 1px 3px rgba(0,0,0,0.2); width: 100%; overflow: hidden; }
        .card h2 { margin: 0 0 12px 0; font-size: 0.85em; text-transform: uppercase; color: var(--desc); font-weight: 700; }

        .dashboard { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 4px; width: 100%; }
        .metric { text-align: center; background: rgba(0,0,0,0.1); padding: 10px 2px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.02); overflow: hidden; }
        .metric-val { display: block; font-size: 1.4em; font-weight: 700; color: var(--accent); }
        .metric-lbl { font-size: 0.55em; text-transform: uppercase; opacity: 0.6; }

        .info-msg { font-size: 0.85em; margin-bottom: 12px; opacity: 0.8; padding: 0 4px; word-wrap: break-word; }
        .warning-item { border-left: 3px solid #ffa500; background: rgba(255,165,0,0.06); padding: 8px; margin-top: 6px; font-size: 0.82em; word-wrap: break-word; }

        .roadmap-item { position: relative; padding: 10px 10px 10px 28px; margin-bottom: 6px; cursor: pointer; border-radius: 6px; background: rgba(255,255,255,0.01); border: 1px solid transparent; width: 100%; }
        .roadmap-item:hover { background: rgba(255,255,255,0.04); border-color: var(--border); }
        .roadmap-item::before { content: ''; position: absolute; left: 10px; top: 14px; width: 8px; height: 8px; border-radius: 50%; background: var(--desc); }
        .roadmap-item.completed::before { background: #4caf50; box-shadow: 0 0 6px #4caf50; }
        .roadmap-item.locked { opacity: 0.4; cursor: not-allowed; }
        .roadmap-item.locked::before { content: '🔒'; background: none; left: 8px; top: 12px; font-size: 0.85em; }
        .roadmap-title { font-weight: 600; display: block; font-size: 0.9em; word-wrap: break-word; }
        .roadmap-meta { font-size: 0.7em; opacity: 0.5; }

        .gate-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; width: 100%; }
        .gate-card { border: 1px solid var(--border); padding: 8px 1px; text-align: center; cursor: pointer; border-radius: 4px; background: rgba(255,255,255,0.01); overflow: hidden; }
        .gate-card:hover { border-color: var(--accent); background: rgba(255,255,255,0.04); }
        .gate-sym { font-size: 1.2em; font-weight: 800; color: var(--accent); display: block; margin-bottom: 2px; }
        .gate-name { font-size: 0.55em; opacity: 0.8; display: block; word-wrap: break-word; }

        #detail-view { display: none; position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: var(--bg); z-index: 500; padding: 16px; overflow-y: auto; overflow-x: hidden; }
        .back-btn { margin-bottom: 16px; cursor: pointer; color: var(--accent); font-weight: 700; font-size: 0.95em; }
        .detail-content { line-height: 1.5; font-size: 0.95em; width: 100%; word-wrap: break-word; }
        .detail-content h1, .detail-content h2, .detail-content h3, .detail-content h4 { border-bottom: 1px solid var(--border); padding-bottom: 6px; margin-top: 18px; margin-bottom: 8px; max-width: 100%; word-wrap: break-word; line-height: 1.3; }
        .detail-content h1 { font-size: 1.4em; }
        .detail-content h2 { font-size: 1.2em; }
        .detail-content h3 { font-size: 1.05em; }
        .detail-content h4 { font-size: 0.95em; border-bottom: none; }
        .detail-content h1:first-child, .detail-content h2:first-child, .detail-content h3:first-child { margin-top: 0; }
        .detail-content p { margin: 0 0 10px 0; }
        .detail-content ul, .detail-content ol { margin: 6px 0 12px 0; padding-left: 22px; }
        .detail-content li { margin-bottom: 4px; }
        .detail-content strong { font-weight: 700; }
        .detail-content a { color: var(--accent); text-decoration: none; }
        .detail-content a:hover { text-decoration: underline; }
        .detail-content code { background: rgba(255,255,255,0.1); padding: 2px 4px; border-radius: 4px; font-family: monospace; font-size: 0.85em; }
        .detail-content pre { background: rgba(0,0,0,0.25); padding: 10px; border-radius: 6px; overflow-x: auto; margin: 8px 0; }
        .detail-content pre code { background: none; padding: 0; font-size: 0.85em; }
        .complete-btn { margin-top: 20px; width: 100%; border: none; background: #4caf50; color: white; padding: 10px; border-radius: 4px; cursor: pointer; font-weight: 700; }

        .exercise { margin-bottom: 12px; width: 100%; }
        .exercise h3 { font-size: 0.95em; margin: 0 0 4px 0; word-wrap: break-word; }
        .exercise p { font-size: 0.8em; opacity: 0.7; margin: 0 0 10px 0; word-wrap: break-word; }
        .exercise button { width: 100%; border: none; background: var(--accent); color: white; padding: 8px; border-radius: 4px; cursor: pointer; font-weight: 600; font-size: 0.85em; }
        .feedback { margin-top: 8px; padding: 8px; border-radius: 4px; font-size: 0.85em; word-wrap: break-word; }
        
        .roadmap-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
        .level-select { background: var(--bg); color: var(--fg); border: 1px solid var(--border); border-radius: 4px; padding: 4px; font-size: 0.85em; outline: none; }
        .section-desc { font-size: 0.8em; opacity: 0.7; margin-bottom: 12px; line-height: 1.4; padding: 0 4px; }
        @keyframes pulse {
            0% { opacity: 1; } 50% { opacity: 0.3; } 100% { opacity: 1; }
        }
        .struggle-warn { color: #ffa500; margin-left: 6px; font-size: 0.9em; cursor: help; }
        .adaptive-label { font-size: 0.75em; opacity: 0.7; display: flex; align-items: center; gap: 4px; cursor: pointer; }
        .adaptive-label input { margin: 0; }
        .provider-badge { display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px; background: rgba(255,255,255,0.05); border: 1px solid var(--border); border-radius: 6px; font-size: 0.85em; margin-bottom: 7px; }
        .chat-bubble-error { border-left: 3px solid #ff6b6b; background: rgba(255,107,107,0.08); }
        .chat-bubble-thinking { opacity: 0.6; font-style: italic; }
        .mini-btn { background: rgba(255,255,255,0.05); border: 1px solid var(--border); color: var(--fg); padding: 2px 8px; border-radius: 4px; font-size: 0.7em; cursor: pointer; }
        .mini-btn:hover { background: rgba(255,255,255,0.1); }
        
        /* Code Block Copy Button */
        .code-container { position: relative; margin: 8px 0; border-radius: 6px; overflow: hidden; }
        .copy-btn { 
            position: absolute; top: 6px; right: 6px; 
            background: rgba(255,255,255,0.1); border: 1px solid var(--border); 
            color: var(--fg); padding: 3px 8px; border-radius: 4px; 
            font-size: 0.7em; cursor: pointer; opacity: 0; transition: opacity 0.2s, background 0.2s; 
            z-index: 10; backdrop-filter: blur(4px);
        }
        .code-container:hover .copy-btn { opacity: 1; }
        .copy-btn:hover { background: rgba(255,255,255,0.2); opacity: 1; }
        .copy-btn.copied { background: #4caf50 !important; color: white !important; border-color: #4caf50 !important; opacity: 1 !important; }
        
        
        .chat-msg { padding: 10px 12px; border-radius: 12px; max-width: 85%; font-size: 0.9em; line-height: 1.4; }
        .msg-user { align-self: flex-end; background: var(--accent); color: #fff; border-bottom-right-radius: 2px; }
        .msg-ai { align-self: flex-start; background: rgba(255,255,255,0.05); border: 1px solid var(--border); border-bottom-left-radius: 2px; }
        
        #context-preview-modal { display: none; position: fixed; top: 50px; left: 10px; right: 10px; bottom: 80px; background: var(--card-bg); border: 1px solid var(--accent); border-radius: 12px; z-index: 1000; padding: 15px; box-shadow: 0 10px 30px rgba(0,0,0,0.5); flex-direction: column; }
        .modal-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; border-bottom: 1px solid var(--border); padding-bottom: 8px; }
        .challenge-card { background: linear-gradient(135deg, rgba(var(--accent-rgb), 0.1), rgba(var(--accent-rgb), 0.05)); border: 1px solid var(--accent); border-radius: 10px; padding: 12px; margin-bottom: 12px; position: relative; overflow: hidden; }
        .challenge-card::after { content: 'DAILY'; position: absolute; top: -5px; right: -15px; background: var(--accent); color: #fff; font-size: 0.6em; padding: 10px 20px; transform: rotate(45-deg); font-weight: bold; }
    </style>
</head>
<body>
    <div id="auth-lock" class="locked-overlay" style="display:none">
        <div class="locked-icon">🔒</div>
        <div class="locked-title">Sign-in Required</div>
        <div class="locked-desc">Unlock quantum monitoring, progress syncing, and AI features by signing in to your account.</div>
        <button class="auth-btn btn-login" onclick="switchTab('account')">Go to Settings</button>
    </div>

    <div class="tabs" id="nav-tabs">
        <div class="tab active" data-view="monitor">Monitor</div>
        <div class="tab" data-view="learn">Learn</div>
        <div class="tab" data-view="chat">Chat</div>
        <div class="tab" data-view="account">⚙️ Settings</div>
    </div>

    <div id="detail-view">
        <div class="back-btn" onclick="closeDetail()">&larr; Back</div>
        <div id="detail-body" class="detail-content"></div>
        <button id="complete-btn" class="complete-btn" style="display:none">Mark as Completed</button>
    </div>

    <div class="content">
        <div id="monitor-view" class="view active">
            <div id="detection-msg" class="info-msg">Scanning for quantum code...</div>
        </div>

        <div id="learn-view" class="view">
            <div class="card">
                <div class="roadmap-header">
                    <h2>Roadmap</h2>
                    <div style="display:flex;gap:6px;align-items:center">
                        <label class="adaptive-label">
                            <input type="checkbox" id="adaptive-toggle" onchange="updateCurriculum(window.lastMsg)"> Adaptive
                        </label>
                        <select id="level-select" class="level-select" onchange="updateCurriculum(window.lastMsg)">
                            <option value="Beginner">Beginner</option>
                            <option value="Intermediate">Intermediate</option>
                            <option value="Advanced">Advanced</option>
                        </select>
                    </div>
                </div>
                <div id="section-info" class="section-desc"></div>
                <div id="roadmap-list"></div>
            </div>
            <div class="card">
                <h2>Gate Library</h2>
                <div id="gate-grid" class="gate-grid"></div>
            </div>
            <div class="card">
                <h2>Challenges</h2>
                <div id="exercise-list"></div>
            </div>
            <div class="card" id="attempts-card" style="display:none">
                <h2>My Attempt History</h2>
                <div id="attempts-list"></div>
            </div>
        </div>

        <div id="chat-view" class="view">
            <div style="padding:10px;border-bottom:1px solid var(--border);background:rgba(0,0,0,0.1)">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
                    <span id="streak-counter" style="font-size:0.85em;font-weight:700">🔥 0-day streak</span>
                    <div style="display:flex;gap:6px;align-items:center">
                        <label class="adaptive-label" title="AI will only ask guiding questions">
                            <input type="checkbox" id="socratic-toggle"> Socratic
                        </label>
                        <button onclick="toggleContextPreview()" class="mini-btn" id="context-chip">Context: ON</button>
                    </div>
                </div>
                <div style="display:flex;align-items:center;gap:6px">
                    <span style="font-size:0.72em;opacity:0.55;white-space:nowrap">API Key:</span>
                    <select id="chat-key-select" style="flex:1;background:rgba(255,255,255,0.05);color:var(--fg);border:1px solid var(--border);border-radius:5px;padding:3px 6px;font-size:0.78em;outline:none;cursor:pointer" title="Select which API key to use for this chat">
                        <option value="">⚙️ Default (most recent)</option>
                    </select>
                </div>
            </div>

            <div id="chat-messages" style="flex:1;overflow-y:auto;padding:10px;display:flex;flex-direction:column;gap:12px">
                <div style="background:rgba(255,255,255,0.03);padding:12px;border-radius:10px;font-size:0.9em;border:1px solid var(--border)">
                    👋 <b>Quantum Assistant</b> here! I'm aware of your current circuit and struggle history. How can I help you today?
                </div>
            </div>
            
            <!-- Context Preview Modal -->
            <div id="context-preview-modal">
                <div class="modal-header">
                    <h3 style="margin:0;font-size:0.9em">Current AI Context</h3>
                    <button onclick="toggleContextPreview()" style="background:none;border:none;color:var(--fg);cursor:pointer;font-size:1.2em">✕</button>
                </div>
                <div style="flex:1;overflow-y:auto;font-size:0.75em;opacity:0.8">
                    <div style="font-weight:bold;margin-bottom:4px;color:var(--accent)">Active Code:</div>
                    <pre id="ctx-code" style="background:rgba(0,0,0,0.3);padding:8px;border-radius:4px;margin-bottom:12px;white-space:pre-wrap"></pre>
                    <div style="font-weight:bold;margin-bottom:4px;color:var(--accent)">Struggle History:</div>
                    <div id="ctx-struggle"></div>
                </div>
            </div>

            <div style="display:flex;gap:6px;padding:10px;background:rgba(0,0,0,0.1);border-top:1px solid var(--border)">
                <textarea id="chat-input" placeholder="Ask about quantum gates..." style="flex:1;background:rgba(255,255,255,0.05);border:1px solid var(--border);color:var(--fg);padding:10px;border-radius:8px;outline:none;resize:none;min-height:40px;max-height:150px;font-family:inherit;line-height:1.4;transition:border-color 0.2s;"></textarea>
                <button onclick="sendChatMessage()" style="background:var(--accent);color:#fff;border:none;padding:0 16px;border-radius:8px;cursor:pointer;font-weight:600;align-self:flex-end;height:40px">Send</button>
            </div>
        </div>

        <div id="account-view" class="view">

            <!-- ── ACCOUNT SECTION ── -->
            <div class="card">
                <div style="font-size:0.65em;text-transform:uppercase;letter-spacing:0.8px;opacity:0.5;margin-bottom:10px">Account</div>

                <!-- Checking auth -->
                <div id="auth-checking-state" style="display:flex;align-items:center;gap:10px;padding:4px 0">
                    <div style="width:32px;height:32px;border-radius:50%;background:rgba(255,255,255,0.08);animation:pulse 1.5s infinite;flex-shrink:0"></div>
                    <span style="opacity:0.5;font-size:0.85em">Checking authentication…</span>
                </div>

                <!-- Signed OUT -->
                <div id="auth-logged-out" style="display:none">
                    <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px">
                        <div style="width:32px;height:32px;border-radius:50%;background:rgba(255,255,255,0.08);display:flex;align-items:center;justify-content:center;font-size:1em">?</div>
                        <div>
                            <div style="font-weight:700;font-size:0.9em">Not signed in</div>
                            <div style="font-size:0.75em;opacity:0.5">Sign in to unlock all features</div>
                        </div>
                    </div>
                    <button onclick="doLogin()" style="width:100%;background:var(--accent);color:#fff;border:none;padding:9px;border-radius:6px;cursor:pointer;font-weight:700;font-size:0.9em">🔑 Sign in with Keycloak</button>
                </div>

                <!-- Signed IN -->
                <div id="auth-logged-in" style="display:none">
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
                        <div style="display:flex;align-items:center;gap:10px">
                            <div id="auth-avatar" style="width:32px;height:32px;border-radius:50%;background:var(--accent);display:flex;align-items:center;justify-content:center;font-weight:700;color:#fff;font-size:0.9em;flex-shrink:0">U</div>
                            <div>
                                <div id="auth-name" style="font-weight:700;font-size:0.9em"></div>
                                <div id="auth-email" style="font-size:0.75em;opacity:0.5"></div>
                            </div>
                        </div>
                        <div style="display:flex;align-items:center;gap:4px;font-size:0.72em;color:#4caf50">
                            <div style="width:6px;height:6px;border-radius:50%;background:#4caf50;box-shadow:0 0 5px #4caf50"></div> Online
                        </div>
                    </div>
                    <button onclick="doLogout()" style="width:100%;background:rgba(255,80,80,0.1);color:#ff5f5f;border:1px solid rgba(255,80,80,0.3);padding:8px;border-radius:6px;cursor:pointer;font-weight:700;font-size:0.85em">Sign out</button>
                </div>
            </div>

            <!-- ── AI API KEYS SECTION ── -->
            <div id="apikeys-section" class="card" style="display:none">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
                    <div>
                        <div style="font-size:0.65em;text-transform:uppercase;letter-spacing:0.8px;opacity:0.5;margin-bottom:2px">AI API Keys</div>
                        <div style="font-size:0.78em;opacity:0.6">Keys are stored securely (hashed)</div>
                    </div>
                    <button id="btn-add-key" onclick="toggleAddKeyForm()" style="background:var(--accent);color:#fff;border:none;border-radius:6px;padding:5px 12px;cursor:pointer;font-weight:700;font-size:0.8em">+ Add Key</button>
                </div>

                <!-- Add Key Form -->
                <div id="add-key-form" style="display:none;background:rgba(255,255,255,0.03);border:1px solid var(--border);border-radius:8px;padding:12px;margin-bottom:12px">
                    <div style="font-size:0.75em;font-weight:700;margin-bottom:8px;opacity:0.8">New AI API Key</div>
                    <div class="provider-badge">💎 Google Gemini</div>
                    <input id="key-label" placeholder="Label (e.g. My GPT Key — optional)" style="width:100%;background:var(--card-bg);color:var(--fg);border:1px solid var(--border);border-radius:5px;padding:7px;margin-bottom:7px;font-size:0.85em;box-sizing:border-box;outline:none">
                    <input id="key-secret" placeholder="Paste API key" type="password" style="width:100%;background:var(--card-bg);color:var(--fg);border:1px solid var(--border);border-radius:5px;padding:7px;margin-bottom:10px;font-size:0.85em;box-sizing:border-box;outline:none">
                    <input type="text" id="key-model" placeholder="Model Name (Required, e.g. gemini-2.0-flash)" style="width:100%;background:var(--card-bg);color:var(--fg);border:1px solid var(--border);border-radius:5px;padding:7px;margin-bottom:7px;font-size:0.85em;outline:none" />
                    <div style="display:flex;gap:6px">
                        <button onclick="submitAddKey()" style="flex:1;background:var(--accent);color:#fff;border:none;border-radius:5px;padding:8px;cursor:pointer;font-weight:700">Save</button>
                        <button onclick="toggleAddKeyForm()" style="flex:1;background:transparent;color:var(--desc);border:1px solid var(--border);border-radius:5px;padding:8px;cursor:pointer">Cancel</button>
                    </div>
                </div>

                <!-- Keys List -->
                <div id="api-keys-list">
                    <div style="opacity:0.4;font-style:italic;font-size:0.85em;text-align:center;padding:8px">No API keys yet. Click + Add Key to get started.</div>
                </div>
            </div>

            <!-- ── DEVELOPER CONTACT ── -->
            <div class="dev-contact">
                <div class="dev-contact-title">Developer & Support</div>
                <div class="dev-info">
                    👤 <b>Anirudha Bhagwat</b><br>
                    📧 <span style="opacity:0.7">support@quantumstudio.dev</span><br>
                    <div style="font-size:0.8em;opacity:0.5;margin-top:8px">Quantum Studio v1.0 • Built with ❤️</div>
                </div>
            </div>
        </div>
    </div>

    <script>
        const vscode = acquireVsCodeApi();
        window.vscode = vscode;

        document.querySelectorAll('.tab').forEach(t => {
            t.addEventListener('click', () => {
                switchTab(t.dataset.view);
            });
        });

        function switchTab(viewId) {
            document.querySelectorAll('.tab').forEach(t2 => {
                t2.classList.remove('active');
                if (t2.dataset.view === viewId) t2.classList.add('active');
            });
            document.querySelectorAll('.view').forEach(v => {
                v.classList.remove('active');
                if (v.id === viewId + '-view') v.classList.add('active');
            });

            // Hide the lock overlay if we are going to the Settings (account) tab
            const lock = document.getElementById('auth-lock');
            if (viewId === 'account') {
                lock.style.display = 'none';
            } else if (window.isLoggedOut) {
                // If logged out and going to a restricted tab, show lock
                lock.style.display = 'flex';
            }
        }

        const levelSelect = document.getElementById('level-select');
        levelSelect.addEventListener('change', () => {
            if (window.lastMsg) updateCurriculum(window.lastMsg);
        });

        function closeDetail() {
            document.getElementById('detail-view').style.display = 'none';
        }

        window.addEventListener('message', event => {
            const msg = event.data;
            switch(msg.type) {
                case 'update':
                    updateUI(msg);
                    break;
                case 'detail':
                    showDetail(msg);
                    break;
                case 'exerciseResult':
                    handleExerciseResult(msg);
                    break;
                case 'authChecking':
                    handleAuthChecking();
                    break;
                case 'authStatus':
                    handleAuthStatus(msg);
                    break;
                case 'aiResponse':
                    handleAiResponse(msg);
                    break;
                case 'backendData':
                    handleBackendData(msg);
                    break;
                case 'lessonCompleted':
                    handleLessonCompleted(msg);
                    break;
            }
        });

        function handleLessonCompleted(msg) {
            // Optimistically add the completed lesson to our local copy of server
            // progress so the roadmap re-renders immediately (both the green dot
            // and any prerequisite-unlocked lessons) without waiting for the
            // full _refreshBackendData() round-trip from the backend.
            if (!window.serverLessonProgress) window.serverLessonProgress = {};
            const domain = msg.domainId;
            if (!window.serverLessonProgress[domain]) {
                window.serverLessonProgress[domain] = [];
            }
            if (!window.serverLessonProgress[domain].includes(msg.lessonId)) {
                window.serverLessonProgress[domain].push(msg.lessonId);
            }
            // Also update localProgress for offline / logged-out users
            if (!window.localProgress) window.localProgress = [];
            if (!window.localProgress.includes(msg.lessonId)) {
                window.localProgress.push(msg.lessonId);
            }
            // Re-render roadmap with the updated progress
            if (window.lastMsg) updateCurriculum(window.lastMsg);
        }

        function doLogin() {
            // Show the checking state while the browser is open
            document.getElementById('auth-checking-state').style.display = 'flex';
            document.getElementById('auth-logged-out').style.display = 'none';
            vscode.postMessage({ type: 'login' });
        }

        function doLogout() {
            vscode.postMessage({ type: 'logout' });
        }

        function handleAuthChecking() {
            document.getElementById('auth-checking-state').style.display = 'flex';
            document.getElementById('auth-logged-out').style.display = 'none';
            document.getElementById('auth-logged-in').style.display = 'none';
            document.getElementById('apikeys-section').style.display = 'none';
        }

        function handleAuthStatus(msg) {
            const checkingEl = document.getElementById('auth-checking-state');
            const out = document.getElementById('auth-logged-out');
            const inn = document.getElementById('auth-logged-in');
            const apiSec = document.getElementById('apikeys-section');
            const lock = document.getElementById('auth-lock');
            checkingEl.style.display = 'none';

            // Only clear per-user state when the actual user identity changes
            // (login→logout or logout→login or different user).
            // Prevents a re-check of the SAME logged-in user from wiping
            // serverLessonProgress that was already fetched.
            const prevLoggedOut = window.isLoggedOut;
            const prevEmail = window.authEmail || '';
            const newEmail = msg.email || '';
            const userChanged = (!!prevLoggedOut !== !msg.loggedIn) || (prevEmail !== newEmail);
            if (userChanged) {
                window.serverLessonProgress = {};
                window.localProgress = [];
                window.lastMsg = null;
                window.struggleMetrics = null;
            }
            window.authEmail = newEmail;

            if (msg.loggedIn) {
                window.isLoggedOut = false;
                lock.style.display = 'none';
                document.querySelectorAll('.tab:not([data-view="account"])').forEach(t => t.classList.remove('hidden'));

                out.style.display = 'none';
                inn.style.display = 'block';
                apiSec.style.display = 'block';

                const initials = (msg.name || msg.preferredUsername || '?')
                    .split(' ').map(w => w[0]).slice(0,2).join('').toUpperCase();
                document.getElementById('auth-avatar').textContent = initials;
                document.getElementById('auth-name').textContent = msg.name || msg.preferredUsername;
                document.getElementById('auth-email').textContent = msg.email;
            } else {
                window.isLoggedOut = true;
                // Only show lock if NOT on settings tab
                const activeTab = document.querySelector('.tab.active');
                if (activeTab && activeTab.dataset.view !== 'account') {
                    lock.style.display = 'flex';
                }
                
                document.querySelectorAll('.tab:not([data-view="account"])').forEach(t => t.classList.add('hidden'));

                out.style.display = 'block';
                inn.style.display = 'none';
                apiSec.style.display = 'none';
            }
        }

        function handleBackendData(msg) {
            // API Keys — update settings list and chat key selector
            window.apiKeys = msg.apiKeys || [];
            const kList = document.getElementById('api-keys-list');
            if (msg.apiKeys && msg.apiKeys.length > 0) {
                kList.innerHTML = msg.apiKeys.map((k, i) => {
                    const date = k.created_at
                        ? new Date(k.created_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
                        : '—';
                    const usage = k.usage_count != null ? k.usage_count : 0;
                    const isDefault = i === 0;
                    return \`<div style="margin-bottom:8px;padding:9px 10px;background:rgba(255,255,255,0.03);border-radius:6px;border:1px solid \${isDefault ? 'var(--accent)' : 'var(--border)'}">
                        <div style="display:flex;justify-content:space-between;align-items:flex-start">
                            <div style="flex:1;min-width:0">
                                <div style="font-weight:700;font-size:0.9em;display:flex;align-items:center;gap:5px">
                                    \${k.label}
                                    \${isDefault ? '<span style="font-size:0.65em;background:var(--accent);color:#fff;border-radius:3px;padding:1px 5px">DEFAULT</span>' : ''}
                                </div>
                                <div style="font-size:0.72em;opacity:0.55;margin-top:2px">
                                    \${k.provider}\${k.model ? ' · ' + k.model : ''}
                                </div>
                                <div style="font-size:0.7em;opacity:0.45;margin-top:3px;display:flex;gap:10px">
                                    <span>📅 Added: \${date}</span>
                                    <span>⚡ Used: \${usage} time\${usage !== 1 ? 's' : ''}</span>
                                </div>
                            </div>
                            <button onclick="deleteApiKey('\${k.id}')" title="Remove key" style="background:rgba(255,80,80,0.1);border:1px solid rgba(255,80,80,0.3);color:#ff5f5f;border-radius:4px;padding:2px 8px;cursor:pointer;font-size:0.8em;flex-shrink:0;margin-left:8px">✕</button>
                        </div>
                    </div>\`;
                }).join('');

                // Populate chat key selector dropdown
                const sel = document.getElementById('chat-key-select');
                if (sel) {
                    const prevVal = sel.value;
                    sel.innerHTML = '<option value="">⚙️ Default (most recent)</option>' +
                        msg.apiKeys.map(k => \`<option value="\${k.id}">\${k.label}\${k.model ? ' · ' + k.model : ''}</option>\`).join('');
                    if (prevVal) sel.value = prevVal; // preserve selection across refreshes
                }
            } else {
                kList.innerHTML = '<div style="opacity:0.5;font-style:italic">No keys found.</div>';
                const sel = document.getElementById('chat-key-select');
                if (sel) sel.innerHTML = '<option value="">⚙️ Default (most recent)</option>';
            }


            // Practice Attempts
            const attCard = document.getElementById('attempts-card');
            const attList = document.getElementById('attempts-list');
            if (msg.practiceAttempts && msg.practiceAttempts.length > 0 && window.isQuantum) {
                attCard.style.display = 'block';
                window.attemptMap = {};
                msg.practiceAttempts.forEach(a => { window.attemptMap[a.exercise_id] = a; });
                attList.innerHTML = msg.practiceAttempts.map(a => \`
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;padding:6px 8px;background:rgba(255,255,255,0.02);border-radius:4px">
                        <div>
                            <span style="font-size:0.85em;font-weight:600">\${a.exercise_id}</span>
                            <span style="font-size:0.7em;opacity:0.5;margin-left:6px">\${a.total_attempts} attempt\${a.total_attempts > 1 ? 's' : ''} · \${a.pass_count} passed</span>
                        </div>
                        <span style="font-size:0.75em;padding:2px 8px;border-radius:10px;background:\${a.pass_count > 0 ? 'rgba(76,175,80,0.15)' : 'rgba(255,80,80,0.12)'};color:\${a.pass_count > 0 ? '#4caf50' : '#ff5f5f'}">
                            \${a.pass_count > 0 ? '✓ Passed' : '✗ Attempted'}
                        </span>
                    </div>
                \`).join('');
            } else {
                attCard.style.display = 'none';
            }

            // Struggle Metrics (Adaptive Path)
            if (msg.struggleMetrics) {
                window.struggleMetrics = msg.struggleMetrics;
                if (window.lastMsg) updateCurriculum(window.lastMsg);
            }

            // Per-user lesson progress from server — merge into the curriculum
            if (msg.lessonProgress && msg.lessonProgressDomain) {
                if (!window.serverLessonProgress) window.serverLessonProgress = {};
                // Store server-completed IDs keyed by domain
                window.serverLessonProgress[msg.lessonProgressDomain] = msg.lessonProgress;
                // Re-render roadmap with merged progress
                if (window.lastMsg) updateCurriculum(window.lastMsg);
            }

            // Daily Challenge & Streak
            if (msg.streak !== undefined) {
                document.getElementById('streak-counter').innerText = \`🔥 \${msg.streak}-day streak\`;
            }
        }

        function toggleAddKeyForm() {
            const form = document.getElementById('add-key-form');
            const isOpen = form.style.display !== 'none';
            if (isOpen) {
                // Closing (Cancel) — clear all fields so next open starts fresh
                document.getElementById('key-label').value = '';
                document.getElementById('key-secret').value = '';
                document.getElementById('key-model').value = '';
            }
            form.style.display = isOpen ? 'none' : 'block';
        }

        function submitAddKey() {
            const provider = 'Google Gemini';
            const modelInput = document.getElementById('key-model').value.trim();
            const model = modelInput || null;
            const secretKey = document.getElementById('key-secret').value.trim();
            const label = document.getElementById('key-label').value.trim();

            if (!secretKey) { alert('Please paste your API key.'); return; }
            if (!modelInput) { alert('Please enter a model name (e.g., gemini-2.0-flash).'); return; }

            vscode.postMessage({ type: 'addApiKey', provider, secretKey, label: label || provider, model });
            // Reset form
            document.getElementById('key-secret').value = '';
            document.getElementById('key-model').value = '';
            document.getElementById('key-label').value = '';
            toggleAddKeyForm();
        }

        function deleteApiKey(id) {
            vscode.postMessage({ type: 'deleteApiKey', id });
        }

        function updateUI(msg) {
            try {
                _updateUI_impl(msg);
            } catch (e) {
                document.getElementById('detection-msg').innerText = 'JS Error in updateUI: ' + e.message + ' ' + e.stack;
            }
        }
        function _updateUI_impl(msg) {
            window.isQuantum = msg.isQuantum;
            const detMsg = document.getElementById('detection-msg');
            detMsg.innerText = msg.isQuantum
                ? msg.domainName + ' detected.'
                : 'Open a Python file with quantum code to enable monitoring.';

            // Always populate Learn tab content, even without a Python file open
            if (msg.curriculum) {
                window.lastMsg = msg;
                window.localProgress = msg.localProgress || [];
                updateCurriculum(msg);
            }

            if (msg.gates) {
                const grid = document.getElementById('gate-grid');
                // Filter out aggregator entries that lack id or symbol, then render
                const validGates = msg.gates.filter(g => g.id && g.name);
                grid.innerHTML = validGates.map(g => \`
                    <div class="gate-card" onclick="vscode.postMessage({type:'openGate',id:'\${g.id}', domainId:'\${msg.domainId || 'default'}'})">
                        <span class="gate-sym">\${g.symbol || g.name.slice(0, 3).toUpperCase()}</span>
                        <span class="gate-name">\${g.name}</span>
                    </div>\`).join('');
            }

            if (msg.exercises) {
                const exList = document.getElementById('exercise-list');
                if (!msg.isQuantum) {
                    exList.innerHTML = '<div style="opacity:0.6;font-style:italic;padding:10px;text-align:center;">Open a Python file with quantum code to attempt exercises.</div>';
                } else {
                    exList.innerHTML = msg.exercises.map(ex => \`
                        <div class="exercise">
                            <h3>\${ex.title}</h3>
                            <p>\${ex.description}</p>
                            <button onclick="vscode.postMessage({type:'validateExercise',id:'\${ex.id}', domainId:'\${msg.domainId || 'default'}'})">Validate Solution</button>
                            <div id="fb-\${ex.id}"></div>
                        </div>\`).join('');
                }
            }
        }

function updateCurriculum(msg) {
  if (!msg || !msg.curriculum) return;
  const level = document.getElementById('level-select').value;
  const roadmap = document.getElementById('roadmap-list');
  const info = document.getElementById('section-info');
  const adaptive = document.getElementById('adaptive-toggle').checked;

  const section = msg.curriculum.sections.find(s => s.level === level);
  if (!section) {
    roadmap.innerHTML = '<div class="info-msg">No lessons found for this level.</div>';
    info.innerText = '';
    return;
  }

  info.innerText = section.description || '';
  
  let lessons = [...section.lessons];
  if (adaptive && window.struggleMetrics) {
    lessons.sort((a, b) => {
      const metricA = window.struggleMetrics.find(m => m.concept_id === a.id);
      const metricB = window.struggleMetrics.find(m => m.concept_id === b.id);
      const scoreA = metricA ? metricA.score : 0;
      const scoreB = metricB ? metricB.score : 0;
      return scoreB - scoreA;
    });
  }

  // Determine completed lessons.
  // When logged in: server is the sole source of truth (Option A).
  // When offline/logged out: fall back to local user-keyed cache.
  const currDomain = msg.curriculum?.domain;
  const serverCompleted = (currDomain && window.serverLessonProgress?.[currDomain]) || [];
  const allCompleted = !window.isLoggedOut
    ? serverCompleted                    // logged in → server only, no local bleed-through
    : (window.localProgress || []);      // logged out → user-keyed local cache only

  roadmap.innerHTML = lessons.map(l => {
    const isCompleted = allCompleted.includes(l.id);
    const isLocked = !isCompleted && l.prerequisites && l.prerequisites.some(p => !allCompleted.includes(p));
    const status = isCompleted ? 'completed' : (isLocked ? 'locked' : 'available');
    const action = isLocked ? '' : \`onclick="vscode.postMessage({type:'openLesson',id:'\${l.id}', domainId:'\${msg.domainId || 'default'}'})" \`;

    const metric = window.struggleMetrics?.find(m => m.concept_id === l.id);
    const hasStruggle = metric && metric.score > 0.4;
    const struggleHtml = hasStruggle ? \`<span class="struggle-warn" title="You've had trouble here (\${Math.round(metric.score*100)}% failure rate) \u2014 let's revisit this first.">\u26a0\ufe0f</span>\` : '';

    return \`<div class="roadmap-item \${status}" \${action}>
                    <span class="roadmap-title">\${l.title}\${struggleHtml}</span>
                    <span class="roadmap-meta">\${isCompleted ? '\u2714 Completed' : (isLocked ? 'Locked' : 'Available')}</span>
                </div>\`;
  }).join('');
}

function showDetail(msg) {
  const dv = document.getElementById('detail-view');
  const db = document.getElementById('detail-body');
  const cb = document.getElementById('complete-btn');

  dv.style.display = 'block';
  db.innerHTML = msg.html || '';

  if (msg.itemType === 'lesson') {
    cb.style.display = 'block';
    
    // Check if this lesson is already completed
    const serverCompleted = (msg.domainId && window.serverLessonProgress?.[msg.domainId]) || [];
    const allCompleted = !window.isLoggedOut
      ? serverCompleted
      : (window.localProgress || []);
    const isCompleted = allCompleted.includes(msg.id);
    
    if (isCompleted) {
      cb.innerText = 'Already Completed ✓';
      cb.disabled = true;
      cb.style.opacity = '0.6';
      cb.style.cursor = 'default';
      cb.onclick = null;
    } else {
      cb.innerText = 'Mark as Completed';
      cb.disabled = false;
      cb.style.opacity = '1';
      cb.style.cursor = 'pointer';
      cb.onclick = () => {
        vscode.postMessage({ type: 'completeLesson', id: msg.id, domainId: msg.domainId });
        closeDetail();
      };
    }
  } else {
    cb.style.display = 'none';
  }
}

        function handleExerciseResult(msg) {
            const fb = document.getElementById('fb-' + msg.exerciseId);
            if (!fb) return;
            fb.className = 'feedback ' + (msg.success ? 'pass' : 'fail');
            fb.innerHTML = msg.success ? '<b>🎉 Success!</b>' : '<b>Try again:</b><br>' + msg.feedback.join('<br>');
        }

        function sendChatMessage() {
            const input = document.getElementById('chat-input');
            const text = input.value.trim();
            if (!text) return;

            const isSocratic = document.getElementById('socratic-toggle').checked;
            const keySelEl = document.getElementById('chat-key-select');
            const apiKeyId = keySelEl ? (keySelEl.value || undefined) : undefined;

            // Show selected key badge
            if (keySelEl && keySelEl.value) {
                const selText = keySelEl.options[keySelEl.selectedIndex]?.text || '';
                appendMessage('system', '🔑 Using key: ' + selText);
            }

            appendMessage('user', text);
            input.value = '';
            input.style.height = 'auto';
            const placeholder = appendMessage('assistant', 'Thinking…');
            if (placeholder && placeholder.classList) placeholder.classList.add('chat-bubble-thinking');
            window._pendingThinkingBubble = placeholder;
            vscode.postMessage({ type: 'chatMessage', text, isSocratic, apiKeyId });
        }

        function toggleContextPreview() {
            const modal = document.getElementById('context-preview-modal');
            const isVisible = modal.style.display === 'flex';
            modal.style.display = isVisible ? 'none' : 'flex';
            
            if (!isVisible) {
                // Populate preview data
                const editor = window.lastMsg?.isQuantum ? 'Quantum Code detected.' : 'No quantum code detected.';
                document.getElementById('ctx-code').innerText = "Editor content will be captured on send.";
                document.getElementById('ctx-struggle').innerHTML = (window.struggleMetrics || [])
                    .map(s => \`<div>\${s.concept_id}: \${Math.round(s.score*100)}% failure</div>\`).join('');
            }
        }

        function applyChallengeTemplate() {
            if (window.dailyChallenge) {
                vscode.postMessage({ type: 'applyTemplate', code: window.dailyChallenge.starter_code });
            }
        }

        function appendMessage(role, text, html) {
            const container = document.getElementById('chat-messages');
            const msg = document.createElement('div');
            if (role === 'system') {
                msg.style.cssText = 'font-size:0.72em;opacity:0.45;align-self:center;padding:2px 8px;';
                msg.textContent = text;
            } else {
                msg.className = 'chat-msg ' + (role === 'user' ? 'msg-user' : 'msg-ai');
                if (html) {
                    msg.innerHTML = html;
                } else {
                    msg.innerText = text;
                }
            }
            container.appendChild(msg);
            container.scrollTop = container.scrollHeight;
            return msg;
        }

        function handleAiResponse(msg) {
            const pending = window._pendingThinkingBubble;
            if (pending) {
                pending.classList.remove('chat-bubble-thinking');
                if (msg.isError) pending.classList.add('chat-bubble-error');
                if (msg.html) {
                    pending.innerHTML = msg.html;
                } else {
                    pending.textContent = msg.text;
                }
                window._pendingThinkingBubble = null;
            } else {
                appendMessage('assistant', msg.text, msg.html);
            }

            // Show auto-switch notification if backend switched keys
            if (msg.switchedToKey) {
                const notice = document.createElement('div');
                notice.style.cssText = 'font-size:0.75em;padding:6px 10px;margin:4px 0;border-radius:6px;background:rgba(255,165,0,0.12);border-left:3px solid #ffa500;color:#ffa500;';
                notice.innerHTML = '⚡ Auto-switched to key: <b>' + msg.switchedToKey + '</b> (previous key hit rate limit)';
    const container = document.getElementById('chat-messages');
    container.appendChild(notice);
    container.scrollTop = container.scrollHeight;
  }
}

function copyCode(btn) {
    const container = btn.closest('.code-container');
    const code = container.querySelector('code');
    if (!code) return;

    const text = code.innerText;
    navigator.clipboard.writeText(text).then(() => {
        const oldText = btn.innerText;
        btn.innerText = 'Copied!';
        btn.classList.add('copied');
        setTimeout(() => {
            btn.innerText = oldText;
            btn.classList.remove('copied');
        }, 2000);
    }).catch(err => {
        console.error('Failed to copy: ', err);
    });
}

// Auto-expand textarea and handle Shift+Enter
const chatInput = document.getElementById('chat-input');
if (chatInput) {
    chatInput.addEventListener('input', function() {
        this.style.height = 'auto';
        this.style.height = (this.scrollHeight) + 'px';
    });

    chatInput.addEventListener('keydown', function(e) {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            sendChatMessage();
        }
    });
}

vscode.postMessage({ type: 'ready' });
</script>
  </body>
  </html>`;
  }

  public dispose(): void {
    this._live.dispose();
    this._analyzeRequests.forEach(c => c.abort());
    this._analyzeRequests.clear();
  }
}
