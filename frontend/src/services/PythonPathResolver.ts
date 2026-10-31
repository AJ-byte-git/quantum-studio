import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

// ─── Types ────────────────────────────────────────────────────────────────────

/** Where the resolved Python path came from — used for diagnostics and UI labels. */
export type PythonSource =
    | 'setting'         // user wrote an explicit path in quantumStudio.circuitViewer.pythonPath
    | 'vscode-python'   // ms-python.python extension API returned an active interpreter
    | 'virtual-env'     // VIRTUAL_ENV shell environment variable was set
    | 'auto-discovery'  // found .venv / venv / env / .env folder in workspace
    | 'system';         // last-resort: system python3 / python

/** A validated Python interpreter that successfully imports qiskit. */
export interface ResolvedPython {
    /** Absolute path to the interpreter (or bare "python3" for system fallback). */
    path: string;
    /** How this interpreter was found. */
    source: PythonSource;
    /** Python version string, e.g. "3.11.4". */
    pythonVersion: string;
    /** Qiskit version string, e.g. "1.0.2". */
    qiskitVersion: string;
}

/** A discovered candidate (may or may not have qiskit — not yet validated). */
export interface PythonCandidate {
    path: string;
    source: PythonSource;
    /** Human-readable label shown in QuickPick. */
    label: string;
    /** Optional detail line shown in QuickPick. */
    detail?: string;
}

// ─── Constants ────────────────────────────────────────────────────────────────

import * as os from 'os';

/** Venv folder names to scan, in priority order. */
const VENV_FOLDERS = ['.venv', 'venv', 'env', '.env', 'qenv'];

/** One-liner that prints JSON with Python + Qiskit versions, used for validation. */
const VALIDATE_CMD =
    `import sys, json, qiskit; from qiskit.qasm2 import dumps; ` +
    `print(json.dumps({"python": sys.version.split()[0], "qiskit": qiskit.__version__}))`;

// ─── PythonPathResolver ───────────────────────────────────────────────────────

/**
 * Resolves the best Python interpreter available for running `circuit_extractor.py`.
 *
 * Priority chain (stops at the first interpreter that successfully imports qiskit):
 *   1. Explicit user setting  (`quantumStudio.circuitViewer.pythonPath` ≠ "auto")
 *   2. VS Code Python extension's active interpreter  (ms-python.python API)
 *   3. `VIRTUAL_ENV` environment variable  (activated venv in shell)
 *   4. Workspace auto-discovery  (.venv, venv, env, .env)
 *   5. System `python3` / `python` fallback
 *
 * All Python execution remains **local** — nothing is sent to the backend server.
 */
export class PythonPathResolver {

    // ── Public API ────────────────────────────────────────────────────────────

    /**
     * Run the full priority chain and return the first interpreter with qiskit,
     * or `null` if nothing works.
     *
     * @param workspaceRoot  `vscode.workspace.workspaceFolders?.[0].uri.fsPath`
     */
    static async resolve(
        workspaceRoot: string | undefined
    ): Promise<ResolvedPython | null> {

        const candidates = await PythonPathResolver._buildCandidates(workspaceRoot);

        for (const { path: candidatePath, source } of candidates) {
            const validated = await PythonPathResolver.validateInterpreter(candidatePath);
            if (validated) {
                console.log(
                    `QUANTUM STUDIO – Python resolved via [${source}]: ` +
                    `${candidatePath} | Python ${validated.pythonVersion} | Qiskit ${validated.qiskitVersion}`
                );
                return { path: candidatePath, source, ...validated };
            }
        }

        return null;
    }

    /**
     * Validates a single interpreter path: runs it, checks Python ≥ 3.8,
     * and verifies that `qiskit` and `qiskit.qasm2` are importable.
     *
     * @returns `{ pythonVersion, qiskitVersion }` on success, `null` on any failure.
     */
    static async validateInterpreter(
        pythonPath: string
    ): Promise<{ pythonVersion: string; qiskitVersion: string } | null> {
        try {
            const { stdout } = await execAsync(
                `"${pythonPath}" -c "${VALIDATE_CMD}"`,
                { timeout: 6000 }
            );
            const data = JSON.parse(stdout.trim()) as { python: string; qiskit: string };

            // Gate on minimum Python version
            const [major, minor] = data.python.split('.').map(Number);
            if (major < 3 || (major === 3 && minor < 8)) {
                console.warn(`QUANTUM STUDIO – Skipping ${pythonPath}: Python ${data.python} < 3.8`);
                return null;
            }

            return { pythonVersion: data.python, qiskitVersion: data.qiskit };
        } catch {
            return null;
        }
    }

    /**
     * Discover all candidate interpreters **without** validating whether qiskit
     * is present. Used by `quantumStudio.selectPythonInterpreter` QuickPick.
     */
    static async discoverCandidates(
        workspaceRoot: string | undefined
    ): Promise<PythonCandidate[]> {
        return PythonPathResolver._buildCandidates(workspaceRoot);
    }

    /**
     * Human-readable label for where an interpreter came from.
     */
    static sourceLabel(source: PythonSource): string {
        switch (source) {
            case 'setting':       return 'user-configured path';
            case 'vscode-python': return 'VS Code Python extension';
            case 'virtual-env':   return 'active venv (VIRTUAL_ENV)';
            case 'auto-discovery': return 'auto-discovered venv';
            case 'system':        return 'system Python';
        }
    }

    // ── Private helpers ───────────────────────────────────────────────────────

    /**
     * Build the ordered candidate list for the priority chain.
     * Each entry is a `PythonCandidate`; the list is iterated in order.
     */
    private static async _buildCandidates(
        workspaceRoot: string | undefined
    ): Promise<PythonCandidate[]> {
        const isWindows = process.platform === 'win32';
        const binDir   = isWindows ? 'Scripts' : 'bin';
        const pyExe    = isWindows ? 'python.exe' : 'python3';
        const pyExeAlt = isWindows ? null : 'python'; // Linux/Mac alias

        const candidates: PythonCandidate[] = [];

        // ── 1. Explicit user setting ──────────────────────────────────────────
        const config   = vscode.workspace.getConfiguration('quantumStudio.circuitViewer');
        let userPath = (config.get<string>('pythonPath') ?? 'auto').trim();

        if (userPath && userPath !== 'auto') {
            // Expand ~ to home directory
            if (userPath.startsWith('~/') || userPath === '~') {
                userPath = userPath.replace(/^~/, os.homedir());
            }
            // Resolve relative paths against workspace root
            if (!path.isAbsolute(userPath) && workspaceRoot) {
                userPath = path.resolve(workspaceRoot, userPath);
            }

            // When the user pins a path, only try that — skip all discovery.
            candidates.push({
                path: userPath,
                source: 'setting',
                label: `$(settings-gear) User setting: ${userPath}`,
                detail: 'From quantumStudio.circuitViewer.pythonPath',
            });
            return candidates; // early return — honour the user's explicit choice
        }

        // ── 2. VS Code Python extension (ms-python.python) ────────────────────
        const vsPythonCandidate = await PythonPathResolver._getVsCodePythonPath();
        if (vsPythonCandidate) {
            candidates.push(vsPythonCandidate);
        }

        // ── 3. VIRTUAL_ENV environment variable ───────────────────────────────
        const venvEnvRoot = process.env['VIRTUAL_ENV'];
        if (venvEnvRoot) {
            const p = path.join(venvEnvRoot, binDir, pyExe);
            if (fs.existsSync(p)) {
                candidates.push({
                    path: p,
                    source: 'virtual-env',
                    label: `$(terminal) Active venv: ${p}`,
                    detail: `From VIRTUAL_ENV=${venvEnvRoot}`,
                });
            }
        }

        // ── 4. Workspace auto-discovery ───────────────────────────────────────
        if (workspaceRoot) {
            // Search in workspace root + one level up (parent folder)
            const searchRoots = [
                workspaceRoot,
                path.dirname(workspaceRoot),
            ];

            for (const root of searchRoots) {
                for (const venvName of VENV_FOLDERS) {
                    const venvDir = path.join(root, venvName);

                    const p = path.join(venvDir, binDir, pyExe);
                    if (fs.existsSync(p)) {
                        candidates.push({
                            path: p,
                            source: 'auto-discovery',
                            label: `$(folder) ${venvName} → ${p}`,
                            detail: `Found in ${root}`,
                        });
                    }

                    // Also try bare 'python' on Linux/Mac
                    if (pyExeAlt) {
                        const pAlt = path.join(venvDir, 'bin', pyExeAlt);
                        if (fs.existsSync(pAlt) && pAlt !== p) {
                            candidates.push({
                                path: pAlt,
                                source: 'auto-discovery',
                                label: `$(folder) ${venvName}/python → ${pAlt}`,
                                detail: `Found in ${root}`,
                            });
                        }
                    }
                }
            }
        }

        // ── 5. System fallback ────────────────────────────────────────────────
        candidates.push({
            path: 'python3',
            source: 'system',
            label: '$(terminal) System python3',
            detail: 'Global python3 on PATH',
        });

        if (isWindows) {
            candidates.push({
                path: 'python',
                source: 'system',
                label: '$(terminal) System python',
                detail: 'Global python on PATH (Windows)',
            });
        }

        return candidates;
    }

    /**
     * Attempt to read the active interpreter from the VS Code Python extension API.
     * Returns `null` if the extension isn't installed or the API is unavailable.
     */
    private static async _getVsCodePythonPath(): Promise<PythonCandidate | null> {
        try {
            const ext = vscode.extensions.getExtension('ms-python.python');
            if (!ext) return null;

            const api = await ext.activate();
            if (!api?.environments) return null;

            const activePath = api.environments.getActiveEnvironmentPath?.();
            if (!activePath) return null;

            const resolved = await api.environments.resolveEnvironment?.(activePath);
            const fsPath   = resolved?.executable?.uri?.fsPath;

            if (fsPath && fs.existsSync(fsPath)) {
                return {
                    path: fsPath,
                    source: 'vscode-python',
                    label: `$(python) VS Code Python: ${fsPath}`,
                    detail: 'From the ms-python.python extension',
                };
            }
        } catch {
            // Extension not installed, API changed, or not yet initialised — skip
        }
        return null;
    }
}
