import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { DomainRegistry, DomainData } from './services/DomainRegistry';
import { ErrorLogger } from './services/ErrorLogger';
import { join } from 'path';
import { AuthService } from './services/AuthService';
import { ApiKeyService } from './services/ApiKeyService';
import { describeError, errorText } from './services/UserErrors';

import { PracticeService } from './services/PracticeService';
import { AIService } from './services/AIService';
import { ProgressService } from './services/ProgressService';
import { ChallengeService } from './services/ChallengeService';
import { renderMarkdown } from './services/MarkdownRenderer';
import { CircuitExtractorService, ANALYZE_OPS, AnalyzeOp } from './services/CircuitExtractorService';
import { LiveCircuitController } from './services/LiveCircuitController';
import { LineMappingController } from './services/LineMappingController';
import { DiagnosticsController } from './services/DiagnosticsController';
import { InspectorController } from './services/InspectorController';
import { ParameterStorage, sanitizeParameterValues } from './services/ParameterStorage';
import { TargetStorage, sanitizeTarget } from './services/TargetStorage';
import { CardStateStorage } from './services/CardStateStorage';
import { AgentService } from './services/AgentService';
import { AgentController, AGENT_SCHEME } from './services/AgentController';

export class QuantumSidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'quantum-studio-sidebar';
  private _view?: vscode.WebviewView;
  private _debounceTimer?: NodeJS.Timeout;

  /** Backend client for /api/circuit/* (spec §12). */
  private readonly _extractor = new CircuitExtractorService();
  /** Live extract pipeline for Monitor + Canvas (spec §4). */
  private readonly _live: LiveCircuitController;
  /** Gate ↔ source-line mapping: cursor highlight, click-to-line, gutter hints (V2 spec §5). */
  private readonly _lines: LineMappingController;
  /** Quantum lint squiggles + Problems entries (V2 spec §6). */
  private readonly _diagnostics: DiagnosticsController;
  /** Canvas Step mode: /inspect requests, staleness, current-step decoration (V2 spec §4). */
  private readonly _inspector: InspectorController;
  /** Parameter strip values and ranges, kept per file + circuit + parameter in `workspaceState` (V2 spec §7). */
  private readonly _parameters: ParameterStorage;
  /** The Analyze Target switch's choice, kept per workspace in `workspaceState` (V2 spec §8). */
  private readonly _target: TargetStorage;
  /** Which Analyze cards are expanded (V2 spec §12 X-1), per workspace. */
  private readonly _cards: CardStateStorage;
  /** In-flight Analyze requests, keyed by the webview's requestId. */
  private readonly _analyzeRequests = new Map<string, AbortController>();
  /** Last `activeFile` payload posted, to skip identical re-posts. */
  private _lastActiveFileKey: string | undefined;
  /** showSettings() arrived while the webview was hidden/unloaded; deliver once it is ready. */
  private _pendingShowSettings = false;
  /** prefillChat() arrived while the webview was hidden/unloaded; deliver once it is ready. */
  private _pendingChatPrefill: string | undefined;
  /** Agent / model-list client (V2-F7). */
  private readonly _agentApi = new AgentService();
  /** Chat Agent mode: runs, polling, the proposal diff and Accept / Reject (V2 spec §10). */
  private readonly _agent: AgentController;
  /** The last editor that is not the agent's diff (a focused diff editor must not become "the active file"). */
  private _lastRealEditor: vscode.TextEditor | undefined;
  /** Canvas's selected circuit per file uri: Agent passes it as "the selected circuit". */
  private readonly _selectedCircuits = new Map<string, string>();
  /** Model lists of the saved keys (retired-model warning), cached for 10 minutes. */
  private _keyModelStatus: { at: number; ids: string; statuses: Record<string, unknown> } | undefined;

  constructor(
    private readonly _extensionUri: vscode.Uri,
    private readonly registry: DomainRegistry,
    private readonly _context: vscode.ExtensionContext
  ) {
    this.logger = ErrorLogger.getInstance();
    this._parameters = new ParameterStorage(this._context.workspaceState);
    this._target = new TargetStorage(this._context.workspaceState);
    this._cards = new CardStateStorage(this._context.workspaceState);
    this._live = new LiveCircuitController(
      this._extractor,
      msg => { this._view?.webview.postMessage(msg); },
      doc => this._isLiveEligible(doc),
    );
    this._lines = new LineMappingController(
      this._live,
      msg => { this._view?.webview.postMessage(msg); },
      doc => this._isLiveEligible(doc),
    );
    this._diagnostics = new DiagnosticsController(
      this._live,
      msg => { this._view?.webview.postMessage(msg); },
      doc => this._isLiveEligible(doc),
    );
    this._inspector = new InspectorController(
      this._live,
      this._extractor,
      msg => { this._view?.webview.postMessage(msg); },
    );
    this._agent = new AgentController(
      this._agentApi,
      msg => { this._view?.webview.postMessage(msg); },
      {
        targetDocument: () => this._agentTarget(),
        selectedCircuit: uri => this._selectedCircuits.get(uri),
        onRunFinished: () => { this._keyModelStatus = undefined; this._refreshBackendData().catch(err => this.logger.log('refresh after an agent run failed', err)); },
      },
    );
    this._lastRealEditor = vscode.window.activeTextEditor;
  }

  /** The Agent controller (extension.ts registers its diff provider and the diff title-bar commands). */
  public get agent(): AgentController { return this._agent; }

  /** The active editor, ignoring the agent's diff editor (then the last real editor). */
  private _activeEditor(): vscode.TextEditor | undefined {
    const editor = vscode.window.activeTextEditor;
    if (editor && editor.document.uri.scheme !== AGENT_SCHEME) return editor;
    return editor ? this._lastRealEditor : undefined;
  }

  /** The file Agent mode works on: the active Qiskit file. */
  private _agentTarget(): { doc: vscode.TextDocument } | { hint: string } {
    const doc = this._activeEditor()?.document;
    if (!doc || doc.isClosed) return { hint: 'Agent mode works on the active file. Open a Qiskit .py file.' };
    const text = doc.getText();
    if (doc.languageId !== 'python' || !this.detectDomain(text)) return { hint: 'Agent mode works on Qiskit files. The active file has no Qiskit code.' };
    if (/\b(from|import)\s+cirq\b/.test(text) && !/\b(from|import)\s+qiskit\b/.test(text)) return { hint: 'Agent mode supports Qiskit files only.' };
    if (!AuthService.getInstance().currentUser) return { hint: 'Sign in to use Agent mode.' };
    return { doc };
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
          this._lines.onWebviewReady();
          this._diagnostics.onWebviewReady();
          this._inspector.onWebviewReset();
          // The parameter strip's remembered values and ranges (the webview prunes what the code no longer has).
          this._view?.webview.postMessage({ type: 'parametersState', files: this._parameters.all() });
          // The Target switch's remembered choice (the webview drops a device the backend no longer lists).
          this._view?.webview.postMessage({ type: 'targetState', target: this._target.get() });
          // The remembered open/closed Analyze cards (the webview applies its defaults to the others).
          this._view?.webview.postMessage({ type: 'analyzeCardsState', cards: this._cards.get() });
          this._flushPendingShowSettings();
          this._flushPendingChatPrefill();
          this._agent.onWebviewReady();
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
            // A failure is reported (V2-T): the lesson stays completed here, but not in the account.
            ProgressService.getInstance()
              .recordLessonComplete(domain.domain_id, data.id)
              .then(() => this._refreshBackendData(), (err) => {
                this.logger.log('recordLessonComplete failed', err);
                vscode.window.showWarningMessage(`Lesson ${data.id} is completed on this computer, but it could not be saved to your account: ${errorText(err)}`);
              })
              .catch(err => this.logger.log('refresh after completeLesson failed', err));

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
            // A failure shows under the exercise's feedback (V2-T).
            PracticeService.getInstance()
              .recordAttempt(data.id, domain.domain_id, result.success, text)
              .catch((err) => {
                this.logger.log('recordAttempt failed', err);
                this._view?.webview.postMessage({ type: 'exerciseSaveFailed', exerciseId: data.id, error: `This attempt was not saved to your account: ${errorText(err)}` });
              });
          }
          break;
        }
        case 'login': {
          try {
            await this.logger.wrap(() => AuthService.getInstance().login(), 'Sign-in');
          } finally {
            this._sendAuthStatus();   // also after a failure: the webview leaves its "checking" state
          }
          break;
        }
        case 'logout': {
          try {
            await this.logger.wrap(() => AuthService.getInstance().logout(), 'Sign-out');
          } finally {
            this._sendAuthStatus();
          }
          break;
        }
        case 'getAuthStatus': {
          await this._sendAuthStatus(true);
          break;
        }
        case 'addApiKey': {
          try {
            await ApiKeyService.getInstance().addKey(data.provider, data.secretKey, data.label, data.model);
            this._view?.webview.postMessage({ type: 'apiKeyAddResult', ok: true });
            this._keyModelStatus = undefined;
            await this._refreshBackendData();
          } catch (err: any) {
            // The backend's error text and code (it never contains the key).
            const { message, code } = describeError(err);
            this._view?.webview.postMessage({ type: 'apiKeyAddResult', ok: false, error: message.slice(0, 300), code });
          }
          break;
        }
        case 'apiKeyModels': {
          // Settings add-key form (V2-F7): which models does the pasted key offer? Validates the key too.
          this._checkKeyModels(data).catch((err) => {
            this.logger.log('apiKeyModels failed', err);
            this._view?.webview.postMessage({ type: 'apiKeyModelsResult', requestId: Number(data?.requestId), ok: false, error: errorText(err) });
          });
          break;
        }
        case 'apiKeyUpdateModel': {
          this._updateKeyModel(data).catch(err => this.logger.report('Changing the key\'s model', err));
          break;
        }
        case 'agentMode': {
          this._agent.setMode(data.mode);
          break;
        }
        case 'agentStart': {
          this._agent.start(data.goal, data.apiKeyId).catch(err => this.logger.report('Starting the agent', err));
          break;
        }
        case 'agentCancel': {
          this._agent.cancel().catch(err => this.logger.report('Cancelling the agent', err));
          break;
        }
        case 'agentShowDiff': {
          this._agent.showDiff().catch(err => this.logger.report('Opening the agent\'s diff', err));
          break;
        }
        case 'agentAccept': {
          this._agent.accept().catch(err => this.logger.report('Applying the agent\'s proposal', err));
          break;
        }
        case 'agentReject': {
          this._agent.reject().catch(err => this.logger.report('Rejecting the agent\'s proposal', err));
          break;
        }
        case 'agentRerun': {
          this._agent.rerun().catch(err => this.logger.report('Re-running the agent', err));
          break;
        }
        case 'deleteApiKey': {
          // Shown inline in the Settings key list (V2-T): the backend's error text and code.
          try {
            await ApiKeyService.getInstance().deleteKey(data.id);
            this._view?.webview.postMessage({ type: 'apiKeyDeleteResult', id: data.id, ok: true });
          } catch (err) {
            this.logger.log('deleteApiKey failed', err);
            this._view?.webview.postMessage({ type: 'apiKeyDeleteResult', id: data.id, ok: false, error: `The key could not be removed: ${errorText(err)}` });
          }
          await this._refreshBackendData().catch(err => this.logger.log('refresh after deleteApiKey failed', err));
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
            const editor = this._activeEditor();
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
          }, 'Chat');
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
        case 'circuitSelected': {
          // Canvas's selected circuit (V2 spec §5): drives the gutter hints.
          this._lines.onCircuitSelected(String(data.uri ?? ''), typeof data.name === 'string' ? data.name : null);
          if (typeof data.name === 'string' && data.name) this._selectedCircuits.set(String(data.uri ?? ''), data.name);
          else this._selectedCircuits.delete(String(data.uri ?? ''));
          break;
        }
        case 'revealLine': {
          // A mapped gate was clicked in Canvas: jump to its line.
          this._lines.reveal(String(data.uri ?? ''), Number(data.line)).catch(err => this.logger.report('Jumping to the gate\'s line', err));
          break;
        }
        case 'parametersSave': {
          // The strip's values for one file (null clears it): remembered across VS Code restarts (D3).
          this._parameters.save(data.uri, data.data).catch(err => this.logger.report('Saving the parameter values', err));
          break;
        }
        case 'targetSave': {
          // The Analyze Target switch (V2 spec §8): remembered across VS Code restarts, per workspace.
          this._target.save(data.target).catch(err => this.logger.report('Saving the Target choice', err));
          break;
        }
        case 'analyzeCardsSave': {
          // X-1: a card was expanded or collapsed; remembered across VS Code restarts, per workspace.
          this._cards.save(data.cards).catch(err => this.logger.report('Saving the Analyze card layout', err));
          break;
        }
        case 'devicesFetch': {
          this._fetchDevices().catch((err) => {
            this.logger.log('devicesFetch failed', err);
            const { message, code } = describeError(err);
            this._view?.webview.postMessage({ type: 'devicesResult', ok: false, error: message, code });
          });
          break;
        }
        case 'analyzeRun': {
          // An unexpected failure still ends the card's "Running…" state with the reason (V2-T).
          this._runAnalyze(data).catch((err) => {
            this.logger.log('analyzeRun failed', err);
            const { message, code } = describeError(err);
            this._view?.webview.postMessage({ type: 'analyzeResult', requestId: String(data?.requestId ?? ''), op: data?.op, ok: false, error: message, code });
          });
          break;
        }
        case 'analyzeCancel': {
          // The pending _runAnalyze call posts analyzeCancelled once the fetch aborts.
          this._analyzeRequests.get(String(data.requestId))?.abort();
          break;
        }
        case 'inspectRun': {
          // Canvas Step mode (V2 spec §4): one /inspect request for the selected circuit.
          this._inspector.run(data).catch((err) => {
            this.logger.log('inspectRun failed', err);
            const { message, code } = describeError(err);
            this._view?.webview.postMessage({ type: 'inspectResult', requestId: data?.requestId, uri: data?.uri, circuit: data?.circuit, ok: false, error: message, code });
          });
          break;
        }
        case 'inspectCancel': {
          this._inspector.cancel(data.requestId);
          break;
        }
        case 'inspectStep': {
          // The current step's source line, or null: an editor decoration only (no cursor move).
          this._inspector.showStep(data.uri, data.line);
          break;
        }
      }
    });

    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) {
        // Backend was unreachable: look again now that someone is looking.
        if (AuthService.getInstance().backendUnavailable) this.refreshAuthStatus();
        this.updateDetection();
        this._runLiveNow();
        this._flushPendingShowSettings();
        this._flushPendingChatPrefill();
        this._agent.setVisible(true);
      } else {
        // A hidden webview view is unloaded with its Step state: drop the step mark.
        this._inspector.onWebviewReset();
        // Agent runs are polled only while the view is visible (F7-3); the run goes on in the backend.
        this._agent.setVisible(false);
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
    return doc.uri.scheme !== AGENT_SCHEME
      && doc.languageId === 'python'
      && !!this.detectDomain(doc.getText())
      && !!AuthService.getInstance().currentUser;
  }

  private _runLiveNow(opts: { force?: boolean } = {}): void {
    const doc = this._activeEditor()?.document;
    if (doc) this._live.runNow(doc, opts);
  }

  /** Called from extension.ts for edits to the active document. */
  public onDocumentChanged(doc: vscode.TextDocument): void {
    this._postActiveFile();
    this._live.schedule(doc);
  }

  /** Called from extension.ts when the active editor changes. */
  public onActiveEditorChanged(editor: vscode.TextEditor | undefined): void {
    // The agent's diff editor is not a file the user works on: keep the current one.
    if (editor?.document.uri.scheme === AGENT_SCHEME) return;
    this._lastRealEditor = editor;
    this._postActiveFile(editor);
    if (editor) this._live.runNow(editor.document);
  }

  /** Called from extension.ts on sign-in / sign-out. */
  public onAuthChanged(signedIn: boolean): void {
    if (signedIn) {
      this._runLiveNow({ force: true });
    } else {
      this._live.reset();
      this._inspector.reset();
      this._agent.reset();
      this._keyModelStatus = undefined;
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

  /**
   * Opens Chat with `text` typed into the input (V2-F3 quick fix). Nothing is
   * sent: the user reviews the text and presses Send.
   */
  public prefillChat(text: string): void {
    if (this._view?.visible) {
      this._view.webview.postMessage({ type: 'chatPrefill', text });
      return;
    }
    // A hidden webview view is unloaded; a message posted now would be lost.
    this._pendingChatPrefill = text;
    if (this._view) {
      this._view.show?.(true);
    } else {
      vscode.commands.executeCommand(`${QuantumSidebarProvider.viewType}.focus`);
    }
  }

  private _flushPendingChatPrefill(): void {
    if (this._pendingChatPrefill === undefined || !this._view) return;
    const text = this._pendingChatPrefill;
    this._pendingChatPrefill = undefined;
    this._view.webview.postMessage({ type: 'chatPrefill', text });
  }

  /** Posts `activeFile` for the given (default: active) editor, if it changed. */
  private _postActiveFile(editor: vscode.TextEditor | undefined = this._activeEditor()): void {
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
    const doc = this._activeEditor()?.document;
    if (!doc || doc.uri.toString() !== data.uri) {
      reply({ ok: false, error: 'The active file changed. Run the analysis again.', code: 'FILE_CHANGED' });
      return;
    }

    const controller = new AbortController();
    this._analyzeRequests.get(requestId)?.abort();
    this._analyzeRequests.set(requestId, controller);
    try {
      const params = (data.params && typeof data.params === 'object') ? { ...data.params } : {};
      // The strip's values (V2 spec §7): every analysis op takes them; only finite numbers go to the backend.
      const parameterValues = sanitizeParameterValues(params.parameterValues);
      delete params.parameterValues;
      if (parameterValues) params.parameterValues = parameterValues;
      // The Target (V2 spec §8): only a well-formed device goes to the backend; the ideal one is the default.
      const target = sanitizeTarget(params.target);
      delete params.target;
      if (target.type === 'device') params.target = target;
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

  /** Handles `devicesFetch` (V2 spec §8): the curated fake IBM devices for the Target switch. */
  private async _fetchDevices(): Promise<void> {
    const res = await this._extractor.devices();
    if (res.cancelled) return;
    if (res.success) {
      this._view?.webview.postMessage({ type: 'devicesResult', ok: true, devices: res.devices });
      return;
    }
    const error = res.code === 'NOT_AUTHENTICATED' ? 'sign in to choose a device.' : (res.error || 'the devices could not be loaded.');
    this._view?.webview.postMessage({ type: 'devicesResult', ok: false, error, code: res.code });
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
      // Tokens kept but the backend can't be reached: not signed out (the webview shows "backend unavailable").
      backendUnavailable: !user && auth.backendUnavailable,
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

    // V2-T (T2): nothing fails silently. The key list's failure is shown in Settings (`apiKeysError`); the Learn
    // data falls back to local progress, and its failures go to the "Quantum Studio Errors" output channel.
    const loads = { practiceAttempts: attempts, struggleMetrics: struggle, dailyChallenge: challenge, streak, lessonProgress };
    for (const [name, r] of Object.entries(loads)) {
      if (r.status === 'rejected') this.logger.log(`Loading ${name} failed`, r.reason);
    }
    if (apiKeys.status === 'rejected') this.logger.log('Loading the API keys failed', apiKeys.reason);

    this._view.webview.postMessage({
      type: 'backendData',
      apiKeys: apiKeys.status === 'fulfilled' ? apiKeys.value : [],
      apiKeysError: apiKeys.status === 'rejected' ? `Your API keys could not be loaded: ${errorText(apiKeys.reason)}` : null,
      practiceAttempts: attempts.status === 'fulfilled' ? attempts.value : [],
      struggleMetrics: struggle.status === 'fulfilled' ? struggle.value : [],
      dailyChallenge: challenge.status === 'fulfilled' ? challenge.value : null,
      streak: streak.status === 'fulfilled' ? streak.value : 0,
      lessonProgress: lessonProgress.status === 'fulfilled' ? lessonProgress.value : [],
      lessonProgressDomain: learnDomainId ?? null,
    });
    if (apiKeys.status === 'fulfilled') this._refreshKeyModelStatus(apiKeys.value).catch(err => this.logger.log('Checking the saved keys\' models failed', err));
  }

  /**
   * V2-F7: for each saved key, is its stored model still offered by Google? Posts `apiKeyModelStatus`
   * (the webview shows a warning with a replacement dropdown). Cached here for 10 minutes; the backend
   * caches models.list for an hour.
   */
  private async _refreshKeyModelStatus(keys: { id: unknown }[]): Promise<void> {
    const ids = keys.map(k => String(k.id)).join(',');
    const cached = this._keyModelStatus;
    if (!cached || cached.ids !== ids || Date.now() - cached.at > 10 * 60 * 1000) {
      const statuses: Record<string, unknown> = {};
      await Promise.all(keys.map(async k => {
        const res = await this._agentApi.modelsForSavedKey(String(k.id));
        if (res.ok) statuses[String(k.id)] = { storedModelAvailable: res.data.storedModelAvailable !== false, models: res.data.models, source: res.data.source };
        else this.logger.log(`Checking the model of key ${String(k.id)} failed: ${res.error} (${res.code})`);
      }));
      this._keyModelStatus = { at: Date.now(), ids, statuses };
    }
    this._view?.webview.postMessage({ type: 'apiKeyModelStatus', statuses: this._keyModelStatus!.statuses });
  }

  /** Settings add-key form: the pasted key's models (`apiKeyModelsResult`). The key is never logged. */
  private async _checkKeyModels(data: any): Promise<void> {
    const requestId = Number(data?.requestId);
    const key = typeof data?.key === 'string' ? data.key.trim() : '';
    const res = await this._agentApi.modelsForNewKey(key);
    if (res.ok) {
      this._view?.webview.postMessage({ type: 'apiKeyModelsResult', requestId, ok: true, models: res.data.models, source: res.data.source, reason: res.data.reason });
    } else {
      const error = res.code === 'INVALID_API_KEY' ? 'Google rejected this key. Check it in Google AI Studio; it was not saved.' : res.error;
      this._view?.webview.postMessage({ type: 'apiKeyModelsResult', requestId, ok: false, error, code: res.code });
    }
  }

  /** A saved key's retired model → the one picked in the dropdown (PATCH /api/api-keys/:id). */
  private async _updateKeyModel(data: any): Promise<void> {
    const res = await this._agentApi.updateKeyModel(String(data?.id ?? ''), String(data?.model ?? ''));
    if (!res.ok) vscode.window.showErrorMessage(`Quantum Studio: the model could not be changed (${res.error}).`);
    this._keyModelStatus = undefined;
    await this._refreshBackendData();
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
      const editor = this._activeEditor();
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
    const codiconCssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this._extensionUri, 'node_modules', '@vscode', 'codicons', 'dist', 'codicon.css')
    );
    const sidebarCssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this._extensionUri, 'frontend', 'media', 'sidebar.css')
    );
    const mediaJs = (name: string) => webview.asWebviewUri(
      vscode.Uri.joinPath(this._extensionUri, 'frontend', 'media', name)
    );
    // Canvas Step mode (V2 spec §4): Three.js (pinned in package.json, bundled from
    // node_modules, no CDN) and the 3D Bloch view are import()ed by inspector.js on the
    // first entry to Step mode. three.module.js imports ./three.core.js next to it.
    const threeUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this._extensionUri, 'node_modules', 'three', 'build', 'three.module.js')
    );

    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <link rel="stylesheet" href="${katexCssUri}">
    <link rel="stylesheet" href="${codiconCssUri}">
    <link rel="stylesheet" href="${sidebarCssUri}">
</head>
<body data-three-uri="${threeUri}" data-bloch-uri="${mediaJs('bloch-view.js')}">
    <div class="tabs" id="nav-tabs" role="tablist" aria-label="Quantum Studio">
        <button class="tab active" id="tab-monitor" role="tab" aria-selected="true" aria-controls="monitor-view" data-view="monitor" title="Monitor" aria-label="Monitor">
            <i class="codicon codicon-dashboard" aria-hidden="true"></i><span class="tab-label">Monitor</span>
        </button>
        <button class="tab" id="tab-canvas" role="tab" aria-selected="false" aria-controls="canvas-view" data-view="canvas" title="Canvas" aria-label="Canvas" tabindex="-1">
            <i class="codicon codicon-circuit-board" aria-hidden="true"></i><span class="tab-label">Canvas</span>
        </button>
        <button class="tab" id="tab-analyze" role="tab" aria-selected="false" aria-controls="analyze-view" data-view="analyze" title="Analyze" aria-label="Analyze" tabindex="-1">
            <i class="codicon codicon-graph" aria-hidden="true"></i><span class="tab-label">Analyze</span>
        </button>
        <button class="tab" id="tab-chat" role="tab" aria-selected="false" aria-controls="chat-view" data-view="chat" title="Chat" aria-label="Chat" tabindex="-1">
            <i class="codicon codicon-comment-discussion" aria-hidden="true"></i><span class="tab-label">Chat</span>
        </button>
        <button class="tab" id="tab-learn" role="tab" aria-selected="false" aria-controls="learn-view" data-view="learn" title="Learn" aria-label="Learn" tabindex="-1">
            <i class="codicon codicon-mortar-board" aria-hidden="true"></i><span class="tab-label">Learn</span>
        </button>
    </div>

    <div id="detail-view">
        <div class="back-btn" onclick="closeDetail()">&larr; Back</div>
        <div id="detail-body" class="detail-content"></div>
        <button id="complete-btn" class="complete-btn" style="display:none">Mark as Completed</button>
    </div>

    <!-- Settings panel (spec §2.4): opened from the title-bar gear, wraps the former Settings tab. -->
    <div id="settings-panel" class="settings-panel" role="dialog" aria-modal="true" aria-labelledby="settings-title" hidden>
        <div class="panel-header">
            <button type="button" class="link-btn" id="settings-back"><i class="codicon codicon-arrow-left" aria-hidden="true"></i> Back</button>
            <span class="panel-title" id="settings-title">Settings</span>
        </div>
        <div id="account-view" class="panel-body">

            <!-- ── ACCOUNT SECTION ── -->
            <div class="card">
                <div class="section-label">Account</div>

                <!-- Checking auth -->
                <div id="auth-checking-state" class="auth-row" style="display:flex">
                    <div class="avatar avatar-placeholder avatar-pulse"></div>
                    <span class="auth-checking-text">Checking authentication…</span>
                </div>

                <!-- Signed OUT -->
                <div id="auth-logged-out" style="display:none">
                    <div class="auth-row auth-row-spaced">
                        <div class="avatar avatar-placeholder">?</div>
                        <div>
                            <div class="auth-title">Not signed in</div>
                            <div class="auth-sub">Sign in to unlock all features</div>
                        </div>
                    </div>
                    <button class="btn-primary btn-block" onclick="doLogin()">🔑 Sign in with Keycloak</button>
                </div>

                <!-- Signed IN -->
                <div id="auth-logged-in" style="display:none">
                    <div class="auth-row auth-row-between">
                        <div class="auth-row">
                            <div id="auth-avatar" class="avatar">U</div>
                            <div>
                                <div id="auth-name" class="auth-title"></div>
                                <div id="auth-email" class="auth-sub"></div>
                            </div>
                        </div>
                        <div class="online-indicator">
                            <div class="online-dot"></div> Online
                        </div>
                    </div>
                    <button class="btn-danger btn-block" onclick="doLogout()">Sign out</button>
                </div>
            </div>

            <!-- ── AI API KEYS SECTION ── -->
            <div id="apikeys-section" class="card" style="display:none">
                <div class="apikeys-header">
                    <div>
                        <div class="section-label">AI API Keys</div>
                        <div class="apikeys-sub">Keys are stored encrypted (AES-256-GCM) on your backend</div>
                    </div>
                    <button id="btn-add-key" class="btn-primary" onclick="toggleAddKeyForm()">+ Add Key</button>
                </div>

                <!-- Add Key Form -->
                <div id="add-key-form" class="add-key-form" style="display:none">
                    <div class="add-key-title">New AI API Key</div>
                    <div class="provider-badge">💎 Google Gemini</div>
                    <input id="key-label" class="input" placeholder="Label (e.g. My GPT Key — optional)">
                    <input id="key-secret" class="input" placeholder="Paste API key" type="password" autocomplete="off" aria-describedby="key-model-status">
                    <!-- V2-F7: the model list comes from the key itself (api-keys.js); no free-text model field -->
                    <div id="key-model-status" class="key-model-status" role="status" aria-live="polite" hidden></div>
                    <div id="key-model-row" class="key-model-row" hidden>
                        <label for="key-model-select" class="key-model-label">Model</label>
                        <select id="key-model-select" class="select" disabled></select>
                        <div class="key-model-hint">Free-tier limits are set by Google and can change; check AI Studio.</div>
                    </div>
                    <div class="btn-row">
                        <button id="key-save" class="btn-primary" onclick="submitAddKey()" disabled>Save</button>
                        <button class="btn-secondary" onclick="toggleAddKeyForm()">Cancel</button>
                    </div>
                </div>

                <!-- Keys List -->
                <div id="api-keys-list">
                    <div class="empty-hint">No API keys yet. Click + Add Key to get started.</div>
                </div>
            </div>

            <!-- ── DEVELOPER CONTACT ── -->
            <div class="dev-contact">
                <div class="dev-contact-title">Developer & Support</div>
                <div class="dev-info">
                    👤 <b>Anirudha Bhagwat</b><br>
                    📧 <span class="dev-email">support@quantumstudio.dev</span><br>
                    <div class="dev-footer">Quantum Studio v1.0 • Built with ❤️</div>
                </div>
            </div>
        </div>
    </div>

    <div class="content">
        <div id="auth-unavailable" class="locked-overlay" style="display:none" role="status">
            <div class="locked-icon">🔌</div>
            <div class="locked-title">Backend unavailable</div>
            <div class="locked-desc">Quantum Studio can't reach its backend. You are still signed in, and it will reconnect on its own.</div>
            <button class="auth-btn btn-login" onclick="retryAuth()">Retry now</button>
        </div>

        <div id="auth-lock" class="locked-overlay" style="display:none">
            <div class="locked-icon">🔒</div>
            <div class="locked-title">Sign-in Required</div>
            <div class="locked-desc">Unlock quantum monitoring, progress syncing, and AI features by signing in to your account.</div>
            <button class="auth-btn btn-login" onclick="openSettings()">Go to Settings</button>
        </div>

        <div id="monitor-view" class="view active" role="tabpanel" aria-labelledby="tab-monitor">
            <div id="monitor-empty" class="empty-state">
                <i class="codicon codicon-dashboard" aria-hidden="true"></i>
                <div>Open a .py file with Qiskit code to see circuit metrics here</div>
            </div>
            <div id="monitor-main" hidden>
                <div class="file-header">
                    <span id="monitor-dot" class="status-dot"></span>
                    <span id="monitor-file" class="file-name"></span>
                    <span id="monitor-badge" class="badge">Qiskit</span>
                </div>
                <div id="monitor-loading" class="status-line" hidden>
                    <i class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></i><span>Analyzing circuit…</span>
                </div>
                <div id="monitor-error" class="error-box" hidden>
                    <div id="monitor-error-text"></div>
                    <code id="monitor-error-hint" class="error-hint" hidden></code>
                </div>
                <div id="monitor-stale" class="banner-warning" hidden>
                    <i class="codicon codicon-warning" aria-hidden="true"></i><span>Showing last valid state</span>
                </div>
                <div id="monitor-body" hidden>
                    <div class="card metrics-card">
                        <dl class="metric-list">
                            <div class="metric-row"><dt>Qubits</dt><dd id="m-qubits"></dd></div>
                            <div class="metric-row"><dt>Gates</dt><dd id="m-gates"></dd></div>
                            <div class="metric-row"><dt>Depth</dt><dd id="m-depth"></dd></div>
                            <div class="metric-row"><dt>T-Gates</dt><dd id="m-tcount"></dd></div>
                            <div class="metric-row"><dt>2Q Gates</dt><dd id="m-twoq"></dd></div>
                        </dl>
                    </div>
                    <div class="circuit-count">Circuits detected: <span id="monitor-count"></span></div>
                    <div data-circuit-selector hidden></div>
                    <div id="monitor-diagnostics" class="card diagnostics-card" hidden>
                        <ul id="monitor-diagnostics-list" class="diagnostic-list"></ul>
                    </div>
                </div>
            </div>
        </div>

        <div id="canvas-view" class="view" role="tabpanel" aria-labelledby="tab-canvas">
            <div id="canvas-empty" class="empty-state">
                <i class="codicon codicon-circuit-board" aria-hidden="true"></i>
                <div>Open a .py file with Qiskit code to see your circuit here</div>
            </div>
            <div id="canvas-main" hidden>
                <!-- V2 F1: Live | Step (inspector.js) -->
                <div id="canvas-mode" class="segmented" role="radiogroup" aria-label="Canvas mode">
                    <button type="button" id="canvas-mode-live" class="segment is-on" role="radio" aria-checked="true" data-mode="live">
                        <i class="codicon codicon-pulse" aria-hidden="true"></i><span>Live</span>
                    </button>
                    <button type="button" id="canvas-mode-step" class="segment" role="radio" aria-checked="false" data-mode="step" tabindex="-1">
                        <i class="codicon codicon-debug-step-over" aria-hidden="true"></i><span>Step</span>
                    </button>
                </div>
                <div data-circuit-selector hidden></div>
                <div id="canvas-error" class="error-box" hidden>
                    <div id="canvas-error-text"></div>
                    <code id="canvas-error-hint" class="error-hint" hidden></code>
                </div>
                <div id="canvas-large" class="card large-circuit" hidden>
                    <span id="canvas-large-text"></span>
                    <button type="button" id="canvas-show-drawing" class="btn-secondary">
                        <i class="codicon codicon-play" aria-hidden="true"></i><span>Show drawing</span>
                    </button>
                </div>
                <div id="canvas-drawing-wrap" class="drawing" hidden>
                    <pre id="canvas-drawing"></pre>
                </div>
                <!-- V2 F4: the parameter strip, mounted by param-strip.js (hidden when the circuit has no parameters) -->
                <div id="inspector-params" class="param-slot" hidden></div>
                <div id="inspector-scrubber" class="scrubber" role="group" aria-label="Step through the circuit" hidden>
                    <button type="button" id="inspector-prev" class="btn-secondary icon-btn" aria-label="Previous step" title="Previous step (←)">
                        <i class="codicon codicon-chevron-left" aria-hidden="true"></i>
                    </button>
                    <input type="range" id="inspector-slider" class="slider" min="0" max="0" step="1" value="0" aria-label="Step">
                    <button type="button" id="inspector-next" class="btn-secondary icon-btn" aria-label="Next step" title="Next step (→)">
                        <i class="codicon codicon-chevron-right" aria-hidden="true"></i>
                    </button>
                    <span id="inspector-step-label" class="scrubber-label">step 0 / 0</span>
                </div>
                <div id="canvas-status" class="status-line" role="status" aria-live="polite"></div>
                <div id="canvas-stale" class="banner-warning" hidden>
                    <i class="codicon codicon-warning" aria-hidden="true"></i><span>Showing last valid state</span>
                </div>
                <div id="inspector-status" class="status-line" role="status" aria-live="polite" hidden></div>
                <!-- V2 F5: Step mode is always ideal; shown while a device is the Analyze target (inspector.js) -->
                <div id="inspector-target-note" class="analyze-caption" hidden>Ideal simulation; the target applies to Simulation, Noise and Optimize</div>
                <div id="inspector-paused" class="banner-warning inspector-paused" role="status" hidden>
                    <i class="codicon codicon-warning" aria-hidden="true"></i>
                    <span class="inspector-paused-text">Paused, code changed. Refresh to re-run</span>
                    <button type="button" id="inspector-paused-refresh" class="link-btn">Refresh</button>
                    <span id="inspector-paused-note" class="inspector-paused-note" hidden></span>
                </div>
                <div class="btn-row canvas-actions">
                    <button type="button" id="canvas-copy" class="btn-secondary" disabled>
                        <i class="codicon codicon-copy" aria-hidden="true"></i><span id="canvas-copy-label">Copy</span>
                    </button>
                    <button type="button" id="canvas-refresh" class="btn-secondary">
                        <i class="codicon codicon-refresh" aria-hidden="true"></i><span>Refresh</span>
                    </button>
                </div>
                <!-- V2 F1: Step mode state panel (amplitudes, Bloch spheres); built by inspector.js -->
                <div id="inspector-panel" class="card inspector-panel" hidden></div>
            </div>
        </div>

        <!-- Analyze (spec §5). Session C fills #analyze-content; circuit-views.js toggles it with the empty state. -->
        <div id="analyze-view" class="view" role="tabpanel" aria-labelledby="tab-analyze">
            <div id="analyze-empty" class="empty-state">
                <i class="codicon codicon-graph" aria-hidden="true"></i>
                <div>Open a .py file with Qiskit code to use analysis tools</div>
            </div>
            <div id="analyze-content" hidden></div>
        </div>

        <div id="chat-view" class="view" role="tabpanel" aria-labelledby="tab-chat">
            <div class="chat-header">
                <!-- V2-F7: Ask is the single-turn chat; Agent edits the active file and verifies (agent-view.js) -->
                <div id="chat-mode" class="segmented chat-mode" role="radiogroup" aria-label="Chat mode">
                    <button type="button" id="chat-mode-ask" class="segment is-on" role="radio" aria-checked="true" data-mode="ask" title="Ask a question about Qiskit or your code">
                        <i class="codicon codicon-comment" aria-hidden="true"></i><span>Ask</span>
                    </button>
                    <button type="button" id="chat-mode-agent" class="segment" role="radio" aria-checked="false" data-mode="agent" tabindex="-1" title="Give a goal: the agent edits the active file, checks it with the simulator, and shows a diff to accept or reject">
                        <i class="codicon codicon-hubot" aria-hidden="true"></i><span>Agent</span>
                    </button>
                </div>
                <div class="chat-header-row">
                    <span id="streak-counter" class="streak">🔥 0-day streak</span>
                    <div class="chat-toggles">
                        <label id="socratic-label" class="adaptive-label" title="AI will only ask guiding questions">
                            <input type="checkbox" id="socratic-toggle"> Socratic
                        </label>
                        <button onclick="toggleContextPreview()" class="mini-btn" id="context-chip">Context: ON</button>
                    </div>
                </div>
                <div class="chat-key-row">
                    <span class="chat-key-label">API Key:</span>
                    <select id="chat-key-select" class="select" title="Select which API key to use for this chat">
                        <option value="">⚙️ Default (most recent)</option>
                    </select>
                </div>
            </div>

            <div id="chat-messages" class="chat-messages">
                <div class="chat-welcome">
                    👋 <b>Quantum Assistant</b> here! I'm aware of your current circuit and struggle history. How can I help you today?
                </div>
            </div>

            <!-- Context Preview Modal -->
            <div id="context-preview-modal">
                <div class="modal-header">
                    <h3>Current AI Context</h3>
                    <button onclick="toggleContextPreview()" class="modal-close">✕</button>
                </div>
                <div class="modal-body">
                    <div class="modal-label">Active Code:</div>
                    <pre id="ctx-code" class="modal-code"></pre>
                    <div class="modal-label">Struggle History:</div>
                    <div id="ctx-struggle"></div>
                </div>
            </div>

            <div id="agent-hint" class="agent-hint" role="status" aria-live="polite" hidden></div>
            <div class="chat-input-row">
                <textarea id="chat-input" class="chat-textarea" placeholder="Ask about quantum gates..." aria-label="Chat input"></textarea>
                <button id="chat-send" onclick="sendChatMessage()" class="btn-primary chat-send">Send</button>
            </div>
        </div>

        <div id="learn-view" class="view" role="tabpanel" aria-labelledby="tab-learn">
            <div class="card">
                <div class="roadmap-header">
                    <h2>Roadmap</h2>
                    <div class="roadmap-controls">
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
    </div>

    <script>
        const vscode = acquireVsCodeApi();
        window.vscode = vscode;

        // Tab switching, the Settings panel and compact mode live in media/tabs.js.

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
                case 'exerciseSaveFailed':
                    handleExerciseSaveFailed(msg);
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
                case 'chatPrefill':
                    handleChatPrefill(msg);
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

        function retryAuth() {
            vscode.postMessage({ type: 'getAuthStatus' });
        }

        function handleAuthStatus(msg) {
            const checkingEl = document.getElementById('auth-checking-state');
            const out = document.getElementById('auth-logged-out');
            const inn = document.getElementById('auth-logged-in');
            const apiSec = document.getElementById('apikeys-section');
            const lock = document.getElementById('auth-lock');
            const unavailable = document.getElementById('auth-unavailable');
            checkingEl.style.display = 'none';

            // Tokens are kept but the backend can't be reached: NOT signed out. Show a
            // "backend unavailable" state instead of the sign-in lock; the extension
            // re-checks by itself and sends a normal authStatus when the backend is back.
            if (msg.backendUnavailable) {
                lock.style.display = 'none';
                unavailable.style.display = 'flex';
                out.style.display = 'none';
                inn.style.display = 'none';
                apiSec.style.display = 'none';
                checkingEl.style.display = 'flex';
                checkingEl.querySelector('.auth-checking-text').textContent = 'Backend unavailable. Reconnecting…';
                return;
            }
            unavailable.style.display = 'none';
            checkingEl.querySelector('.auth-checking-text').textContent = 'Checking authentication…';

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
                // The lock covers every tab; the Settings panel stacks above it.
                lock.style.display = 'flex';

                out.style.display = 'block';
                inn.style.display = 'none';
                apiSec.style.display = 'none';
            }
        }

        function handleBackendData(msg) {
            // API Keys: Settings list and the Chat key selector (api-keys.js, DOM nodes only).
            window.apiKeys = msg.apiKeys || [];
            if (window.apiKeysView) window.apiKeysView.renderKeys(window.apiKeys, msg.apiKeysError || null);

            // Practice Attempts
            const attCard = document.getElementById('attempts-card');
            const attList = document.getElementById('attempts-list');
            if (msg.practiceAttempts && msg.practiceAttempts.length > 0 && window.isQuantum) {
                attCard.style.display = 'block';
                window.attemptMap = {};
                msg.practiceAttempts.forEach(a => { window.attemptMap[a.exercise_id] = a; });
                attList.innerHTML = msg.practiceAttempts.map(a => \`
                    <div class="attempt-row">
                        <div>
                            <span class="attempt-id">\${a.exercise_id}</span>
                            <span class="attempt-meta">\${a.total_attempts} attempt\${a.total_attempts > 1 ? 's' : ''} · \${a.pass_count} passed</span>
                        </div>
                        <span class="attempt-badge \${a.pass_count > 0 ? 'passed' : 'failed'}">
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
            if (window.apiKeysView) window.apiKeysView.toggleForm();
        }

        function submitAddKey() {
            if (window.apiKeysView) window.apiKeysView.submit();
        }

        function deleteApiKey(id) {
            vscode.postMessage({ type: 'deleteApiKey', id });
        }

        function updateUI(msg) {
            try {
                _updateUI_impl(msg);
            } catch (e) {
                console.error('JS Error in updateUI', e);
            }
        }
        function _updateUI_impl(msg) {
            window.isQuantum = msg.isQuantum;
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

        // V2-T: the attempt was checked here but not saved to the account; shown under its feedback (text only).
        function handleExerciseSaveFailed(msg) {
            const fb = document.getElementById('fb-' + msg.exerciseId);
            if (!fb) return;
            const note = document.createElement('div');
            note.className = 'feedback-note';
            note.setAttribute('role', 'alert');
            note.textContent = String(msg.error || 'This attempt was not saved to your account.');
            fb.appendChild(note);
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

            // Agent mode (V2-F7): the text is a goal for the active file (agent-view.js).
            if (window.agentView && window.agentView.isAgentMode()) {
                if (window.agentView.submit(text)) {
                    input.value = '';
                    input.style.height = 'auto';
                }
                return;
            }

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

        // Quick fix "Ask Quantum Studio Chat about this" (V2-F3): show Chat and type the
        // question into the input. Set through .value (never innerHTML) and never sent.
        function handleChatPrefill(msg) {
            if (typeof msg.text !== 'string') return;
            if (window.switchTab) window.switchTab('chat');
            const input = document.getElementById('chat-input');
            if (!input) return;
            input.value = msg.text;
            input.style.height = 'auto';
            input.style.height = Math.min(input.scrollHeight, 160) + 'px';
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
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
                notice.className = 'chat-notice';
                notice.textContent = '⚡ Auto-switched to key: ' + msg.switchedToKey + ' (previous key hit rate limit)';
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

// Post 'ready' only after tabs.js / circuit-views.js / analyze.js have run,
// so their message listeners exist before the host starts sending.
window.addEventListener('DOMContentLoaded', () => vscode.postMessage({ type: 'ready' }));
</script>
  <script src="${mediaJs('tabs.js')}"></script>
  <script src="${mediaJs('circuit-views.js')}"></script>
  <script src="${mediaJs('params-model.js')}"></script>
  <script src="${mediaJs('observable-parser.js')}"></script>
  <script src="${mediaJs('sweep-chart.js')}"></script>
  <script src="${mediaJs('compare-model.js')}"></script>
  <script src="${mediaJs('target-model.js')}"></script>
  <script src="${mediaJs('device-map.js')}"></script>
  <script src="${mediaJs('param-strip.js')}"></script>
  <script src="${mediaJs('card-collapse.js')}"></script>
  <script src="${mediaJs('analyze.js')}"></script>
  <script src="${mediaJs('inspector-model.js')}"></script>
  <script src="${mediaJs('inspector.js')}"></script>
  <script src="${mediaJs('api-keys.js')}"></script>
  <script src="${mediaJs('agent-model.js')}"></script>
  <script src="${mediaJs('agent-view.js')}"></script>
  </body>
  </html>`;
  }

  public dispose(): void {
    this._agent.dispose();
    this._inspector.dispose();
    this._diagnostics.dispose();
    this._lines.dispose();
    this._live.dispose();
    this._analyzeRequests.forEach(c => c.abort());
    this._analyzeRequests.clear();
  }
}
