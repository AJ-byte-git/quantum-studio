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
exports.CircuitExtractorService = void 0;
const vscode = __importStar(require("vscode"));
const path = __importStar(require("path"));
const AuthService_1 = require("./AuthService");
// ─── Auto-Render Thresholds ───────────────────────────────────────────────────
const DEFAULT_MAX_QUBITS = 25;
const DEFAULT_MAX_GATES = 100;
// ─── Service ──────────────────────────────────────────────────────────────────
/**
 * Wraps the backend circuit extraction API so TypeScript code can:
 *   1. Execute user Python code in an isolated subprocess on the backend Docker container.
 *   2. Receive a structured JSON result describing each QuantumCircuit found.
 *   3. Decide which circuits auto-render vs. require a manual button.
 */
class CircuitExtractorService {
    context;
    pythonPath;
    /** Absolute path to the bundled Python helper script. */
    pythonScriptPath;
    /**
     * @param context     Extension context (used to locate `circuit_extractor.py`).
     * @param pythonPath  Resolved interpreter path from `PythonPathResolver`.
     *                    Defaults to `"python3"` so existing call-sites compile,
                     *                    but in practice always injected from workspaceState.
     */
    constructor(context, pythonPath = 'python3') {
        this.context = context;
        this.pythonPath = pythonPath;
        this.pythonScriptPath = path.join(context.extensionPath, 'python', 'circuit_extractor.py');
    }
    // ── Public API ────────────────────────────────────────────────────────────
    /**
     * Sends the Python source code to the backend's `/api/circuit/extract` endpoint
     * to extract circuits using the backend Qiskit runner container.
     *
     * @param code  Full text of the Python file currently open in the editor.
     */
    async extractCircuits(code) {
        const auth = AuthService_1.AuthService.getInstance();
        const token = auth._token;
        if (!token) {
            return {
                success: false,
                circuits: [],
                error: 'Not authenticated. Please log in first.',
            };
        }
        const headers = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'Authorization': `Bearer ${token}`,
        };
        const bodyObj = { code };
        const body = JSON.stringify(bodyObj);
        return new Promise((resolve) => {
            const http = require('http');
            const req = http.request({
                hostname: 'localhost',
                port: 3000,
                path: '/api/circuit/extract',
                method: 'POST',
                headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
                timeout: 8000, // 8 seconds timeout
            }, (res) => {
                let data = '';
                res.on('data', (c) => data += c);
                res.on('end', () => {
                    if (res.statusCode >= 200 && res.statusCode < 300) {
                        try {
                            const parsed = JSON.parse(data);
                            resolve(parsed);
                        }
                        catch (err) {
                            resolve({
                                success: false,
                                circuits: [],
                                error: `Failed to parse circuit extraction response: ${err.message}`,
                            });
                        }
                    }
                    else {
                        let serverMsg = '';
                        try {
                            const parsed = JSON.parse(data);
                            serverMsg = parsed.error || parsed.message || '';
                        }
                        catch { /* ignore */ }
                        resolve({
                            success: false,
                            circuits: [],
                            error: serverMsg || `Circuit extraction failed (HTTP ${res.statusCode})`,
                        });
                    }
                });
            });
            req.on('error', (err) => {
                resolve({
                    success: false,
                    circuits: [],
                    error: `Network error connecting to Quantum Studio backend: ${err.message || 'Unknown error'}`,
                });
            });
            req.on('timeout', () => {
                req.destroy();
                resolve({
                    success: false,
                    circuits: [],
                    error: 'Circuit extraction timed out (Quantum Studio backend was slow to respond).',
                });
            });
            req.write(body);
            req.end();
        });
    }
    /**
     * Returns the Python interpreter path currently in use.
     * Shown in the UI status badge so the user knows which venv is active.
     */
    get resolvedPythonPath() {
        return this.pythonPath;
    }
    /**
     * Lightweight framework detection via regex — does NOT spawn a subprocess.
     * Used by the UI to show targeted install guidance.
     */
    detectFramework(code) {
        if (/from qiskit\b|import qiskit\b/.test(code))
            return 'qiskit';
        if (/from cirq\b|import cirq\b/.test(code))
            return 'cirq';
        return 'unknown';
    }
    // ── Auto-Render Helpers ───────────────────────────────────────────────────
    /**
     * Returns `true` when the circuit is small enough to auto-render without
     * impacting sidebar performance. Thresholds read from VS Code settings.
     */
    shouldAutoRender(circuit) {
        const config = vscode.workspace.getConfiguration('quantumStudio.circuitViewer');
        const maxQubits = config.get('maxQubits') ?? DEFAULT_MAX_QUBITS;
        const maxGates = config.get('maxGates') ?? DEFAULT_MAX_GATES;
        return circuit.num_qubits <= maxQubits && circuit.num_gates <= maxGates;
    }
    /** Returns only the circuits that should auto-render. */
    getAutoRenderableCircuits(circuits) {
        return circuits.filter(c => this.shouldAutoRender(c));
    }
    /** Returns only the circuits that require the manual "Render" button. */
    getManualRenderCircuits(circuits) {
        return circuits.filter(c => !this.shouldAutoRender(c));
    }
}
exports.CircuitExtractorService = CircuitExtractorService;
//# sourceMappingURL=CircuitExtractorService.js.map