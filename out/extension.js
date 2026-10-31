"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
exports.deactivate = deactivate;
const vscode = __importStar(require("vscode"));
const QuantumSidebarProvider_1 = require("./QuantumSidebarProvider");
const QuantumHoverProvider_1 = require("./QuantumHoverProvider");
const DomainRegistry_1 = require("./services/DomainRegistry");
const StateManager_1 = require("./state/StateManager");
const TelemetryService_1 = require("./services/TelemetryService");
const ErrorLogger_1 = require("./services/ErrorLogger");
const AuthService_1 = require("./services/AuthService");
const ProjectService_1 = require("./services/ProjectService");
let statusBarItem;
let statusBarDebounce;
async function activate(context) {
    const registry = DomainRegistry_1.DomainRegistry.getInstance(context.extensionUri);
    const stateManager = StateManager_1.StateManager.getInstance();
    stateManager.setContext(context);
    registry.setExtensionContext(context);
    const telemetry = TelemetryService_1.TelemetryService.getInstance();
    const logger = ErrorLogger_1.ErrorLogger.getInstance();
    const authService = AuthService_1.AuthService.getInstance();
    telemetry.logActivation();
    // ── Activation Flow ──────────────────────────────────────────────────────
    const activationUser = await authService.initialize(context).catch(() => null);
    if (activationUser) {
        vscode.window.setStatusBarMessage(`$(check) Signed in as ${activationUser.name}`, 5000);
        // Auto-sync current workspace folder(s) to backend
        ProjectService_1.ProjectService.getInstance().syncWorkspace().catch(() => { });
    }
    await logger.wrap(async () => {
        await registry.initialize();
    }, 'Registry Initialization');
    const provider = new QuantumSidebarProvider_1.QuantumSidebarProvider(context.extensionUri, registry, context);
    const hoverProvider = new QuantumHoverProvider_1.QuantumHoverProvider(registry);
    // Register Webview Provider (check toggle)
    if (stateManager.isFeatureEnabled('sidebar')) {
        context.subscriptions.push(vscode.window.registerWebviewViewProvider(QuantumSidebarProvider_1.QuantumSidebarProvider.viewType, provider));
    }
    // Register Hover Provider (check toggle)
    if (stateManager.isFeatureEnabled('hover')) {
        context.subscriptions.push(vscode.languages.registerHoverProvider('python', hoverProvider));
    }
    // ── Status Bar ────────────────────────────────────────────────────────────
    statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    statusBarItem.command = 'quantum-studio-sidebar.focus';
    context.subscriptions.push(statusBarItem);
    const updateStatusBar = () => {
        if (statusBarDebounce)
            clearTimeout(statusBarDebounce);
        statusBarDebounce = setTimeout(() => {
            try {
                const editor = vscode.window.activeTextEditor;
                if (editor) {
                    const text = editor.document.getText();
                    const activeDomain = registry.getAllDomains().find(dom => registry.isDomainEnabled(dom.domain_id) &&
                        dom.entry_points.some(ep => text.includes(ep)));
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
            }
            catch {
                statusBarItem.hide();
            }
        }, 100);
    };
    // ── Event Listeners (debounced via provider + status bar) ──
    vscode.window.onDidChangeActiveTextEditor(() => {
        updateStatusBar();
        provider.updateDetection();
    }, null, context.subscriptions);
    vscode.workspace.onDidChangeTextDocument(e => {
        if (e.document === vscode.window.activeTextEditor?.document) {
            updateStatusBar();
            provider.updateDetection();
        }
    }, null, context.subscriptions);
    // ── Commands ──
    context.subscriptions.push(vscode.commands.registerCommand('quantum-studio.helloWorld', () => {
        logger.wrap(async () => {
            vscode.window.showInformationMessage('Hello World from Quantum Studio!');
        }, 'helloWorld command');
    }), vscode.commands.registerCommand('quantum-studio.healthCheck', () => {
        logger.wrap(async () => {
            const domains = registry.getAllDomains().map(d => d.display_name).join(', ');
            const disabled = registry.getDisabledDomains();
            const disabledStr = disabled.length ? ` | Disabled: ${disabled.join(', ')}` : '';
            vscode.window.showInformationMessage(`Quantum Studio ✓ — Domains: ${domains || 'None'}${disabledStr}`);
        }, 'healthCheck command');
    }), vscode.commands.registerCommand('quantum-studio.showDocumentation', (id, type) => {
        logger.wrap(async () => {
            vscode.commands.executeCommand('quantum-studio-sidebar.focus');
            provider.showDocumentation(id, type);
        }, 'showDocumentation command');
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
        }, 'toggleDomain command');
    }), vscode.commands.registerCommand('quantum-studio.resetProgress', async () => {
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
        }, 'resetProgress command');
    }), 
    // Auth commands
    vscode.commands.registerCommand('quantum-studio.login', async () => {
        await logger.wrap(async () => {
            await authService.login();
        }, 'login command');
    }), vscode.commands.registerCommand('quantum-studio.logout', async () => {
        await logger.wrap(async () => {
            await authService.logout();
        }, 'logout command');
    }));
    // Propagate auth changes to sidebar in real-time
    context.subscriptions.push(authService.onAuthChanged((user) => {
        provider.refreshAuthStatus();
        // On sign-in, sync workspace; on sign-out do nothing
        if (user) {
            ProjectService_1.ProjectService.getInstance().syncWorkspace().catch(() => { });
        }
    }));
    // Re-sync when workspace folders change (folder opened/closed)
    context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => {
        ProjectService_1.ProjectService.getInstance().syncWorkspace().catch(() => { });
    }));
    updateStatusBar();
    vscode.commands.executeCommand('quantum-studio-sidebar.focus');
}
function deactivate() {
    // Dispose is handled by context.subscriptions; nothing extra needed here.
}
//# sourceMappingURL=extension.js.map