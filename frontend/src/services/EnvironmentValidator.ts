import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

// ─── Types ────────────────────────────────────────────────────────────────────

export interface EnvironmentCheckResult {
    ok: boolean;
    pythonVersion?: string;
    qiskitVersion?: string;
    /** Human-readable error message suitable for display in a VS Code notification. */
    error?: string;
}

// ─── Functions ────────────────────────────────────────────────────────────────

/**
 * Validates that a given Python interpreter has Python ≥ 3.8 and a working
 * Qiskit installation (specifically `qiskit.qasm2`, which ships in 0.43+).
 *
 * @param pythonPath  Absolute path to the interpreter, or a bare command such
 *                    as `"python3"` if it is on the system PATH.
 */
export async function checkPythonEnvironment(
    pythonPath: string = 'python3'
): Promise<EnvironmentCheckResult> {
    // ── Step 1: confirm the interpreter runs and report its version ───────────
    let pythonVersion: string;
    try {
        const { stdout } = await execAsync(
            `"${pythonPath}" --version`,
            { timeout: 5000 }
        );
        // stdout: "Python 3.11.4\n"  (or on older Pythons, stderr)
        pythonVersion = stdout.trim().replace(/^Python\s+/, '');
    } catch (err: any) {
        const hint = (err?.message ?? '').includes('not found') || (err?.message ?? '').includes('No such file')
            ? `Interpreter not found at "${pythonPath}". Check quantumStudio.circuitViewer.pythonPath.`
            : `Could not run "${pythonPath}": ${err?.message ?? err}`;
        return { ok: false, error: hint };
    }

    // ── Step 2: enforce Python ≥ 3.8 ─────────────────────────────────────────
    const [major, minor] = pythonVersion.split('.').map(Number);
    if (major < 3 || (major === 3 && minor < 8)) {
        return {
            ok: false,
            pythonVersion,
            error: `Python ${pythonVersion} is too old. Qiskit requires Python 3.8 or newer.`,
        };
    }

    // ── Step 3: confirm qiskit (and qiskit.qasm2) is importable ─────────────
    let qiskitVersion: string;
    try {
        const { stdout } = await execAsync(
            `"${pythonPath}" -c "import qiskit; from qiskit.qasm2 import dumps; print(qiskit.__version__)"`,
            { timeout: 6000 }
        );
        qiskitVersion = stdout.trim();
    } catch (err: any) {
        const stderr = (err?.stderr ?? '') as string;

        if (stderr.includes('No module named') || (err?.message ?? '').includes('qiskit')) {
            return {
                ok: false,
                pythonVersion,
                error:
                    `Qiskit is not installed in "${pythonPath}".\n` +
                    `Run:  pip install qiskit  inside your virtual environment.`,
            };
        }
        if (stderr.includes('No module named \'qiskit.qasm2\'')) {
            return {
                ok: false,
                pythonVersion,
                error:
                    `Qiskit found but version is too old (qiskit.qasm2 missing).\n` +
                    `Run:  pip install "qiskit>=0.43.0"  in your virtual environment.`,
            };
        }

        return {
            ok: false,
            pythonVersion,
            error: `Qiskit import failed: ${err?.message ?? err}`,
        };
    }

    console.log(`QUANTUM STUDIO – Env OK: Python ${pythonVersion} | Qiskit ${qiskitVersion} at "${pythonPath}"`);
    return { ok: true, pythonVersion, qiskitVersion };
}

/**
 * @deprecated Use `PythonPathResolver.resolve()` instead.
 * Kept for backwards compatibility — always returns `"python3"`.
 */
export async function getPythonPath(): Promise<string> {
    return 'python3';
}
