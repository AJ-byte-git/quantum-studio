import * as vscode from 'vscode';
import { QuantumSidebarProvider } from './QuantumSidebarProvider';
import { QuantumHoverProvider } from './QuantumHoverProvider';
import { DomainRegistry } from './services/DomainRegistry';
import { StateManager } from './state/StateManager';
import { TelemetryService } from './services/TelemetryService';
import { ErrorLogger } from './services/ErrorLogger';
import { AuthService } from './services/AuthService';
import { ProjectService } from './services/ProjectService';
import * as extensionConfig from './services/ExtensionConfig';
import { PythonPathResolver } from './services/PythonPathResolver';
import { ASK_CHAT_COMMAND, DiagnosticsCodeActionProvider, buildChatQuestion } from './services/DiagnosticsController';
import { AGENT_SCHEME, AGENT_ACCEPT_COMMAND, AGENT_REJECT_COMMAND } from './services/AgentController';

let statusBarItem: vscode.StatusBarItem;
let statusBarDebounce: NodeJS.Timeout | undefined;

export async function activate(context: vscode.ExtensionContext) {
	const registry = DomainRegistry.getInstance(context.extensionUri);
	const stateManager = StateManager.getInstance();
	stateManager.setContext(context);
	registry.setExtensionContext(context);

	const telemetry = TelemetryService.getInstance();
	const logger = ErrorLogger.getInstance();
	const authService = AuthService.getInstance();

	telemetry.logActivation();

	// ── Activation Flow ──────────────────────────────────────────────────────
	const activationUser = await authService.initialize(context).catch((err) => { logger.log('Sign-in check at start-up failed', err); return null; });
	if (activationUser) {
		vscode.window.setStatusBarMessage(`$(check) Signed in as ${activationUser.name}`, 5000);
		// Auto-sync current workspace folder(s) to backend
		ProjectService.getInstance().syncWorkspace().catch((err) => logger.log('Workspace sync failed', err));
	}

	await logger.wrap(async () => {
		await registry.initialize();
	}, 'Loading the lessons and gates');

	const provider = new QuantumSidebarProvider(context.extensionUri, registry, context);
	const hoverProvider = new QuantumHoverProvider(registry);

	// Register Webview Provider (check toggle)
	if (stateManager.isFeatureEnabled('sidebar')) {
		context.subscriptions.push(
			vscode.window.registerWebviewViewProvider(QuantumSidebarProvider.viewType, provider)
		);
	}

	// Register Hover Provider (check toggle)
	if (stateManager.isFeatureEnabled('hover')) {
		context.subscriptions.push(
			vscode.languages.registerHoverProvider('python', hoverProvider)
		);
	}

	// Quick fix on Quantum Studio diagnostics (V2-F3): opens Chat with a pre-filled
	// question. Nothing is sent until the user presses Send.
	context.subscriptions.push(
		vscode.languages.registerCodeActionsProvider('python', new DiagnosticsCodeActionProvider(), DiagnosticsCodeActionProvider.metadata),
		vscode.commands.registerCommand(ASK_CHAT_COMMAND, (uri: vscode.Uri, line0: number, rule: string, message: string) => {
			const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === String(uri));
			if (!doc) { return; }
			provider.prefillChat(buildChatQuestion(doc, line0, rule, message));
		})
	);

	// Chat Agent mode (V2-F7): the proposal's read-only diff sides, and Accept / Reject in the diff editor's title bar.
	context.subscriptions.push(
		vscode.workspace.registerTextDocumentContentProvider(AGENT_SCHEME, provider.agent),
		vscode.commands.registerCommand(AGENT_ACCEPT_COMMAND, () => provider.agent.accept()),
		vscode.commands.registerCommand(AGENT_REJECT_COMMAND, () => provider.agent.reject()),
		// Any edit to the file a proposal was made from can make it Outdated, even when the diff editor has focus.
		vscode.workspace.onDidChangeTextDocument(e => provider.agent.onDocumentChanged(e.document)),
	);

	// ── Status Bar ────────────────────────────────────────────────────────────
	statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
	statusBarItem.command = 'quantum-studio-sidebar.focus';
	context.subscriptions.push(statusBarItem);


	const updateStatusBar = () => {
		if (statusBarDebounce) clearTimeout(statusBarDebounce);
		statusBarDebounce = setTimeout(() => {
			try {
				const editor = vscode.window.activeTextEditor;
				if (editor) {
					const text = editor.document.getText();
					const activeDomain = registry.getAllDomains().find(dom =>
						registry.isDomainEnabled(dom.domain_id) &&
						dom.entry_points.some(ep => text.includes(ep))
					);
					if (activeDomain) {
						if (statusBarItem.text !== `$(beaker) ${activeDomain.display_name}`) {
							telemetry.logDomainSwitch(activeDomain.domain_id);
						}
						statusBarItem.text = `$(beaker) ${activeDomain.display_name}`;
						statusBarItem.tooltip = `${activeDomain.display_name} domain active — click to open sidebar`;
						statusBarItem.show();
						return;
					}
				}
				statusBarItem.hide();
			} catch { statusBarItem.hide(); }
		}, 100);
	};

	// ── Event Listeners (debounced via provider + status bar) ──
	vscode.window.onDidChangeActiveTextEditor(editor => {
		// The agent's diff editor is not a file the user works on: Monitor, Canvas and Analyze keep theirs.
		if (editor?.document.uri.scheme === AGENT_SCHEME) return;
		updateStatusBar();
		provider.updateDetection();
		provider.onActiveEditorChanged(editor);
	}, null, context.subscriptions);

	vscode.workspace.onDidChangeTextDocument(e => {
		if (e.document === vscode.window.activeTextEditor?.document) {
			updateStatusBar();
			provider.updateDetection();
			provider.onDocumentChanged(e.document);
		}
	}, null, context.subscriptions);

	// ── Commands ──
	context.subscriptions.push(
		vscode.commands.registerCommand('quantum-studio.helloWorld', () => {
			logger.wrap(async () => {
				vscode.window.showInformationMessage('Hello World from Quantum Studio!');
			}, 'Hello World');
		}),

		vscode.commands.registerCommand('quantum-studio.healthCheck', () => {
			logger.wrap(async () => {
				const domains = registry.getAllDomains().map(d => d.display_name).join(', ');
				const disabled = registry.getDisabledDomains();
				const disabledStr = disabled.length ? ` | Disabled: ${disabled.join(', ')}` : '';
				vscode.window.showInformationMessage(`Quantum Studio ✓ — Domains: ${domains || 'None'}${disabledStr}`);
			}, 'Health check');
		}),

		vscode.commands.registerCommand('quantum-studio.showDocumentation', (id: string, type: 'gate' | 'lesson') => {
			logger.wrap(async () => {
				vscode.commands.executeCommand('quantum-studio-sidebar.focus');
				provider.showDocumentation(id, type);
			}, 'Opening the documentation');
		}),

		// Phase 9: Domain enable / disable toggle
		vscode.commands.registerCommand('quantum-studio.toggleDomain', async () => {
			await logger.wrap(async () => {
				const domains = registry.getAllDomains();
				const disabled = registry.getDisabledDomains();
				const items = domains.map(d => ({
					label: d.display_name,
					description: disabled.includes(d.domain_id) ? '$(circle-slash) Disabled' : '$(check) Enabled',
					domainId: d.domain_id
				}));
				const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Toggle domain on / off' });
				if (pick) {
					await registry.toggleDomain(pick.domainId);
					updateStatusBar();
					provider.updateDetection();
					vscode.window.showInformationMessage(`${pick.label} toggled.`);
				}
			}, 'Toggling a domain');
		}),

		vscode.commands.registerCommand('quantum-studio.resetProgress', async () => {
			await logger.wrap(async () => {
				const domains = registry.getAllDomains();
				const items = domains.map(d => ({
					label: d.display_name,
					domainId: d.domain_id
				}));
				const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Reset progress for domain' });
				if (pick) {
					const confirm = await vscode.window.showWarningMessage(`Are you sure you want to reset progress for ${pick.label}?`, 'Yes', 'No');
					if (confirm === 'Yes') {
						await stateManager.updateGlobal(`progress_${pick.domainId}`, []);
						provider.updateDetection();
						vscode.window.showInformationMessage(`Progress reset for ${pick.label}.`);
					}
				}
			}, 'Resetting progress');
		}),

		// Auth commands
		vscode.commands.registerCommand('quantum-studio.login', async () => {
			await logger.wrap(async () => {
				await authService.login();
			}, 'Sign-in');
		}),

		vscode.commands.registerCommand('quantum-studio.logout', async () => {
			await logger.wrap(async () => {
				await authService.logout();
			}, 'Sign-out');
		}),

		// Title-bar gear + Command Palette "Quantum Studio: Open Settings" (spec §2.4)
		vscode.commands.registerCommand('quantum-studio.openSettings', () => {
			provider.showSettings();
		}),

		provider,

	);

	// Propagate auth changes to sidebar in real-time
	context.subscriptions.push(
		authService.onAuthChanged((user) => {
			provider.refreshAuthStatus();
			provider.onAuthChanged(!!user);
			// On sign-in, sync workspace; on sign-out do nothing
			if (user) {
				ProjectService.getInstance().syncWorkspace().catch((err) => logger.log('Workspace sync failed', err));
			}
		})
	);

	// Backend unreachable while tokens are kept (or back again): show/hide "backend unavailable"
	context.subscriptions.push(
		authService.onAvailabilityChanged(() => provider.refreshAuthStatus())
	);

	// Settings (V2-T): quantumStudio.backendUrl and quantumStudio.timeouts.* apply without a reload. Requests read
	// them each time; a new backend URL keeps the stored tokens and checks the sign-in again (the UI follows
	// through onAuthChanged). Either change re-runs the timeout layering check.
	context.subscriptions.push(
		extensionConfig.onDidChange((change) => {
			if (change.backendUrl) {
				authService.recheckAfterBackendChange().catch((err) => logger.log('Backend URL change: sign-in re-check failed', err));
			}
			void extensionConfig.checkLayering();
		})
	);
	// Extension timeout > backend timeout: warn once if not (reads the backend's unauthenticated /health).
	void extensionConfig.checkLayering();

	// Re-sync when workspace folders change (folder opened/closed)
	context.subscriptions.push(
		vscode.workspace.onDidChangeWorkspaceFolders(() => {
			ProjectService.getInstance().syncWorkspace().catch((err) => logger.log('Workspace sync failed', err));
		})
	);

	updateStatusBar();
	vscode.commands.executeCommand('quantum-studio-sidebar.focus');
}

export function deactivate() {
	// Dispose is handled by context.subscriptions; nothing extra needed here.
}
