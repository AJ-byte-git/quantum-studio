import * as vscode from 'vscode';
import * as path from 'path';
import { exec } from 'child_process';
import { AuthService } from './AuthService';

// ─── Public Interfaces ────────────────────────────────────────────────────────

export interface CircuitMetadata {
    /** Name of the Python variable holding the QuantumCircuit object. */
    name: string;
    /** OpenQASM 2.0 representation of the circuit. Null for circuits with control-flow ops. */
    qasm: string | null;
    /** Qiskit text draw output — always accurate, handles every circuit type. */
    textDraw: string | null;
    /** Total number of qubits in the circuit. */
    num_qubits: number;
    /** Gate count (measures and barriers excluded). */
    num_gates: number;
    /** Source framework — Qiskit for MVP; Cirq is architecturally reserved. */
    framework: 'qiskit' | 'cirq';
}

export interface ExtractionResult {
    success: boolean;
    circuits: CircuitMetadata[];
    error: string | null;
}

// ─── Auto-Render Thresholds ───────────────────────────────────────────────────

const DEFAULT_MAX_QUBITS = 25;
const DEFAULT_MAX_GATES  = 100;

// ─── Service ──────────────────────────────────────────────────────────────────

/**
 * Wraps the backend circuit extraction API so TypeScript code can:
 *   1. Execute user Python code in an isolated subprocess on the backend Docker container.
 *   2. Receive a structured JSON result describing each QuantumCircuit found.
 *   3. Decide which circuits auto-render vs. require a manual button.
 */
export class CircuitExtractorService {

    /** Absolute path to the bundled Python helper script. */
    private readonly pythonScriptPath: string;

    /**
     * @param context     Extension context (used to locate `circuit_extractor.py`).
     * @param pythonPath  Resolved interpreter path from `PythonPathResolver`.
     *                    Defaults to `"python3"` so existing call-sites compile,
                     *                    but in practice always injected from workspaceState.
     */
    constructor(
        private readonly context: vscode.ExtensionContext,
        private readonly pythonPath: string = 'python3'
    ) {
        this.pythonScriptPath = path.join(
            context.extensionPath,
            'python',
            'circuit_extractor.py'
        );
    }

    // ── Public API ────────────────────────────────────────────────────────────

    /**
     * Sends the Python source code to the backend's `/api/circuit/extract` endpoint
     * to extract circuits using the backend Qiskit runner container.
     *
     * @param code  Full text of the Python file currently open in the editor.
     */
    async extractCircuits(code: string): Promise<ExtractionResult> {
        const auth = AuthService.getInstance();
        const token = (auth as any)._token as string | null;
        if (!token) {
            return {
                success: false,
                circuits: [],
                error: 'Not authenticated. Please log in first.',
            };
        }

        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'Authorization': `Bearer ${token}`,
        };

        const bodyObj = { code };
        const body = JSON.stringify(bodyObj);

        return new Promise<ExtractionResult>((resolve) => {
            const http = require('http');
            const req = http.request(
                {
                    hostname: 'localhost',
                    port: 3000,
                    path: '/api/circuit/extract',
                    method: 'POST',
                    headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
                    timeout: 8000, // 8 seconds timeout
                },
                (res: any) => {
                    let data = '';
                    res.on('data', (c: any) => data += c);
                    res.on('end', () => {
                        if (res.statusCode >= 200 && res.statusCode < 300) {
                            try {
                                const parsed = JSON.parse(data) as ExtractionResult;
                                resolve(parsed);
                            } catch (err) {
                                resolve({
                                    success: false,
                                    circuits: [],
                                    error: `Failed to parse circuit extraction response: ${(err as Error).message}`,
                                });
                            }
                        } else {
                            let serverMsg = '';
                            try {
                                const parsed = JSON.parse(data);
                                serverMsg = parsed.error || parsed.message || '';
                            } catch { /* ignore */ }

                            resolve({
                                success: false,
                                circuits: [],
                                error: serverMsg || `Circuit extraction failed (HTTP ${res.statusCode})`,
                            });
                        }
                    });
                }
            );

            req.on('error', (err: any) => {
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
    get resolvedPythonPath(): string {
        return this.pythonPath;
    }

    /**
     * Lightweight framework detection via regex — does NOT spawn a subprocess.
     * Used by the UI to show targeted install guidance.
     */
    detectFramework(code: string): 'qiskit' | 'cirq' | 'unknown' {
        if (/from qiskit\b|import qiskit\b/.test(code)) return 'qiskit';
        if (/from cirq\b|import cirq\b/.test(code))    return 'cirq';
        return 'unknown';
    }

    // ── Auto-Render Helpers ───────────────────────────────────────────────────

    /**
     * Returns `true` when the circuit is small enough to auto-render without
     * impacting sidebar performance. Thresholds read from VS Code settings.
     */
    shouldAutoRender(circuit: CircuitMetadata): boolean {
        const config     = vscode.workspace.getConfiguration('quantumStudio.circuitViewer');
        const maxQubits  = config.get<number>('maxQubits') ?? DEFAULT_MAX_QUBITS;
        const maxGates   = config.get<number>('maxGates')  ?? DEFAULT_MAX_GATES;
        return circuit.num_qubits <= maxQubits && circuit.num_gates <= maxGates;
    }

    /** Returns only the circuits that should auto-render. */
    getAutoRenderableCircuits(circuits: CircuitMetadata[]): CircuitMetadata[] {
        return circuits.filter(c => this.shouldAutoRender(c));
    }

    /** Returns only the circuits that require the manual "Render" button. */
    getManualRenderCircuits(circuits: CircuitMetadata[]): CircuitMetadata[] {
        return circuits.filter(c => !this.shouldAutoRender(c));
    }
}
