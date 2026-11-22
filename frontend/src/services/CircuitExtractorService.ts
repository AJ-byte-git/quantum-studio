import { authFetch, BackendUnavailableError, NotAuthenticatedError } from './AuthService';
import { analyzeTimeoutMs, backendUrl, extractTimeoutMs } from './ExtensionConfig';

// ─── Public Interfaces ────────────────────────────────────────────────────────

/** One circuit from `POST /api/circuit/extract` (spec §12.3). */
export interface CircuitMetadata {
    /** Name of the Python variable holding the QuantumCircuit object. */
    name: string;
    /** OpenQASM 2.0 representation of the circuit. Null for circuits with control-flow ops. */
    qasm: string | null;
    /** Qiskit text draw output — always accurate, handles every circuit type. */
    textDraw: string | null;
    /** Total number of qubits in the circuit. */
    num_qubits: number;
    /** Operations excluding measure, barrier, reset and delay. */
    num_gates: number;
    /** Source framework — Qiskit for MVP; Cirq is architecturally reserved. */
    framework: 'qiskit' | 'cirq';
    /** `qc.depth()`. */
    depth: number;
    /** Count of `t` + `tdg`. */
    tCount: number;
    /** Operations on exactly 2 qubits, excluding barriers. */
    twoQubitGates: number;
    /** `qc.num_clbits`. */
    numClbits: number;
    /** Indices of qubits touched by no operation (barriers ignored). */
    unusedQubits: number[];
    /** Any `measure` present. */
    hasMeasurements: boolean;
    /** `qc.count_ops()` as `{ name: count }`. */
    ops: Record<string, number>;
    /**
     * V2 (GB): the source line of each instruction, parallel to `qc.data`; null
     * where unknown. Optional: absent from runners older than V2-GB.
     */
    lines?: (SourceLine | null)[] | null;
    /**
     * V2 (F2): which characters of `textDraw` each instruction occupies; null
     * when the runner could not map the drawing reliably.
     */
    drawingMap?: DrawingMapEntry[] | null;
    /**
     * V2 (F3): the line of `qc = QuantumCircuit(...)` (1-based), or null when
     * unknown. Circuit-wide diagnostics are anchored here.
     */
    creationLine?: number | null;
    /** V2 (F3): the runner's quantum lint results for this circuit. Absent from older runners. */
    diagnostics?: CircuitDiagnostic[];
    /**
     * V2 (F4): the circuit's free parameters in Qiskit's order (`ParameterVector` elements are
     * named `θ[0]`, `θ[1]`, …); empty when there are none. Absent from older runners.
     */
    parameters?: { name: string }[];
}

/** One rule result from the runner (`diagnostics.py`; ids are stable contract values). */
export interface CircuitDiagnostic {
    /** Rule id, e.g. `gate-after-measure`. */
    rule: string;
    severity: 'error' | 'warning' | 'info';
    /** Plain English, no circuit name. */
    message: string;
    /** 1-based source line, or null for the Monitor card only. */
    line: number | null;
    /** Qubit indices involved. */
    qubits: number[];
}

/** Where an instruction came from in the user's code (1-based lines). */
export interface SourceLine {
    /** The innermost `<user_code>` line (the gate call). */
    line: number;
    /** Every `<user_code>` frame, innermost first (`callLines[0] === line`). */
    callLines: number[];
    /**
     * V2 (F3), control-flow instructions only: one list per block of the
     * operation (`if` / `else`, loop body, switch cases), each parallel to
     * that block's instructions and shaped like `lines` (blocks nest).
     */
    bodyLines?: (SourceLine | null)[][];
}

/** Every source line an instruction is attributed to: its call chain and, recursively, its body. */
export function collectSourceLines(origin: SourceLine | null | undefined, into: Set<number>): void {
    if (!origin) return;
    for (const n of origin.callLines || [origin.line]) {
        if (Number.isInteger(n)) into.add(n);
    }
    if (Number.isInteger(origin.line)) into.add(origin.line);
    for (const block of origin.bodyLines || []) {
        for (const inner of block || []) collectSourceLines(inner, into);
    }
}

/** One instruction's characters in `textDraw`. */
export interface DrawingMapEntry {
    /** Index in `qc.data` (and in `lines`). */
    index: number;
    /** `row`: 0-based line of `textDraw`; columns are 0-based code-point offsets, end exclusive. */
    spans: { row: number; colStart: number; colEnd: number }[];
}

export interface ExtractionResult {
    success: boolean;
    circuits: CircuitMetadata[];
    error: string | null;
    /** Machine-readable error code (spec §12.2, or a client-side code below). */
    code?: string;
    /** V2 (F3): 1-based line of a runtime error in the user's code (never for syntax errors). */
    line?: number;
    /** V2 (F3): diagnostics rule id of the error, e.g. `compose-width`; absent for other runtime errors. */
    rule?: string;
    /** True when the caller's AbortSignal fired (user cancel or superseded request). */
    cancelled?: boolean;
}

export type AnalyzeOp = 'simulate' | 'statevector' | 'noise' | 'optimize' | 'observable' | 'sweep' | 'equivalence';
export const ANALYZE_OPS: readonly AnalyzeOp[] = ['simulate', 'statevector', 'noise', 'optimize', 'observable', 'sweep', 'equivalence'];
/**
 * Every `/api/circuit/<op>` analysis endpoint: the Analyze cards' ops (V2-F4 added `observable` and
 * `sweep`, V2-F6 `equivalence`: its payload names `circuitA` and `circuitB`) plus the State Inspector (V2-F1). Every one accepts `parameterValues: { name: number }`.
 */
export type CircuitOp = AnalyzeOp | 'inspect';

/** One step of `POST /api/circuit/inspect` (V2 spec §4.3). */
export interface InspectStep {
    /** Index in `qc.data` of the instruction just applied; null for step 0 (the initial state). */
    index: number | null;
    op: { name: string; qubits: number[]; line: number | null } | null;
    /** Top 16 basis states by probability (> 1e-6); `basis` is little-endian (qubit 0 rightmost). */
    amplitudes: { basis: string; re: number; im: number; probability: number }[];
    /** Basis states above the threshold, including those not listed. */
    totalNonZero: number;
    /** One per qubit, from its reduced density matrix: x = ⟨X⟩, y = ⟨Y⟩, z = ⟨Z⟩. */
    bloch: { x: number; y: number; z: number; purity: number }[];
}

/** The `result` of `POST /api/circuit/inspect`. */
export interface InspectResult {
    numQubits: number;
    /** Qubit names as the text drawing shows them (`q_0`, `anc`, …). */
    qubitLabels: string[];
    /** `len(qc.data)`, including instructions after a stop or past the step cap. */
    numInstructions: number;
    /** Step 0 (initial state) plus one step per instruction evaluated. */
    steps: InspectStep[];
    /** More than 200 instructions: only the first 200 were evaluated. */
    truncated: boolean;
    /** The instruction the Inspector stopped before (measure, reset, control flow, non-unitary), or null. */
    stoppedAt: { index: number; name: string; line: number | null; reason: string } | null;
}

/** One entry of `GET /api/circuit/devices` (V2 spec §8): a fake IBM device, a local snapshot of a real chip. */
export interface DeviceInfo {
    name: string;
    numQubits: number;
    nativeGates?: string[];
    twoQubitGate?: string | null;
    snapshotDate?: string | null;
    family?: string | null;
}

export interface DevicesResult {
    success: boolean;
    devices?: DeviceInfo[];
    error?: string;
    code?: string;
    cancelled?: boolean;
}

export interface AnalyzeMeta {
    elapsedMs: number;
    qiskit: string;
    aer: string;
}

export interface AnalyzeResult {
    success: boolean;
    circuit?: string;
    result?: unknown;
    meta?: AnalyzeMeta;
    error?: string;
    code?: string;
    /** V2 (F1, every op since F4): the unbound parameter names of a `UNBOUND_PARAMETERS` error. */
    parameters?: string[];
    cancelled?: boolean;
}

/**
 * Error codes produced by the extension itself, in addition to the backend
 * codes of spec §12.2.
 */
export const CLIENT_ERROR_CODES = {
    notAuthenticated: 'NOT_AUTHENTICATED',
    backendUnavailable: 'BACKEND_UNAVAILABLE',
    clientTimeout: 'CLIENT_TIMEOUT',
    invalidResponse: 'INVALID_RESPONSE',
    httpError: 'HTTP_ERROR',
} as const;

// ─── Constants ────────────────────────────────────────────────────────────────

// Extension → backend timeouts (spec §12.8) and the backend URL are settings since V2-T (ExtensionConfig.ts):
// quantumStudio.timeouts.extractMs (default 10 s), quantumStudio.timeouts.analyzeMs (default 30 s),
// quantumStudio.backendUrl (default http://localhost:3000). Read per request, so a change applies at once.

export type PostOutcome<T> =
    | { kind: 'ok'; data: T }
    | { kind: 'cancelled' }
    | { kind: 'error'; error: string; code: string; status?: number; line?: number; rule?: string; parameters?: string[] };

/** Unbound parameter names accepted from an error body (the backend sends at most this many). */
const MAX_PARAMETER_NAMES = 1000;

// ─── Service ──────────────────────────────────────────────────────────────────

/**
 * Client for the backend circuit endpoints (`/api/circuit/*`, spec §12).
 * The backend runs the user's Python code in the qiskit-runner sandbox.
 */
export class CircuitExtractorService {

    /** `POST /api/circuit/extract`: every QuantumCircuit in `code`, with metrics. */
    async extractCircuits(code: string, signal?: AbortSignal): Promise<ExtractionResult> {
        const out = await this.postJson<ExtractionResult>('/api/circuit/extract', { code }, { signal, timeoutMs: extractTimeoutMs() });
        if (out.kind === 'cancelled') {
            return { success: false, circuits: [], error: null, cancelled: true };
        }
        if (out.kind === 'error') {
            return { success: false, circuits: [], error: out.error, code: out.code, line: out.line, rule: out.rule };
        }
        const data = out.data;
        if (!data || !Array.isArray(data.circuits)) {
            return { success: false, circuits: [], error: 'Unexpected response from the circuit extractor.', code: CLIENT_ERROR_CODES.invalidResponse };
        }
        if (data.success === false) {
            return { success: false, circuits: [], error: data.error || 'Circuit extraction failed.', code: data.code };
        }
        return { success: true, circuits: data.circuits, error: null };
    }

    /**
     * `POST /api/circuit/<op>` (spec §12.4–§12.7, `/inspect`, V2 spec §4.3, and `/observable`,
     * `/sweep`, V2 spec §7, and `/equivalence`, V2 spec §9).
     * `payload` holds code, circuit and the op's params.
     */
    async analyze(op: CircuitOp, payload: Record<string, unknown>, signal?: AbortSignal): Promise<AnalyzeResult> {
        const out = await this.postJson<AnalyzeResult>(`/api/circuit/${op}`, payload, { signal, timeoutMs: analyzeTimeoutMs() });
        if (out.kind === 'cancelled') {
            return { success: false, cancelled: true };
        }
        if (out.kind === 'error') {
            return { success: false, error: out.error, code: out.code, parameters: out.parameters };
        }
        const data = out.data;
        if (!data || data.success !== true) {
            return {
                success: false,
                error: data?.error || 'Unexpected response from the analysis endpoint.',
                code: data?.code || CLIENT_ERROR_CODES.invalidResponse,
            };
        }
        return { success: true, circuit: data.circuit, result: data.result, meta: data.meta };
    }

    /** `GET /api/circuit/devices` (V2 spec §8): the curated fake IBM devices. The first call starts the runner's device lane (~2 s). */
    async devices(signal?: AbortSignal): Promise<DevicesResult> {
        const out = await this.postJson<{ success?: boolean; devices?: unknown }>('/api/circuit/devices', undefined, { signal, timeoutMs: analyzeTimeoutMs(), method: 'GET' });
        if (out.kind === 'cancelled') {
            return { success: false, cancelled: true };
        }
        if (out.kind === 'error') {
            return { success: false, error: out.error, code: out.code };
        }
        const list = out.data && Array.isArray(out.data.devices) ? out.data.devices : undefined;
        if (!list) {
            return { success: false, error: 'Unexpected response from the devices endpoint.', code: CLIENT_ERROR_CODES.invalidResponse };
        }
        return { success: true, devices: list as DeviceInfo[] };
    }

    // ── Transport ─────────────────────────────────────────────────────────────

    private postJson<T>(
        urlPath: string,
        body: unknown,
        opts: { signal?: AbortSignal; timeoutMs: number; method?: 'POST' | 'GET' }
    ): Promise<PostOutcome<T>> {
        return backendJson<T>(urlPath, body, opts);
    }
}

/**
 * Sends JSON to the backend (with `method: 'GET'` / `'DELETE'` and no body, just the request). Never throws:
 * returns `ok`, `cancelled` (the caller's signal fired) or `error` (HTTP error envelope, timeout, network).
 * Shared by the circuit endpoints and, since V2-F7, the agent and model-list calls.
 */
export async function backendJson<T>(
urlPath: string,
body: unknown,
{ signal, timeoutMs, method = 'POST' }: { signal?: AbortSignal; timeoutMs: number; method?: 'POST' | 'GET' | 'DELETE' | 'PATCH' }
): Promise<PostOutcome<T>> {
    if (signal?.aborted) {
        return { kind: 'cancelled' };
    }

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    try {
        // authFetch refreshes an expiring token and retries once after a 401/403.
        const res = await authFetch(urlPath, body === undefined
            ? { method, headers: { 'Accept': 'application/json' }, signal: combined }
            : {
                method,
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'application/json',
                },
                body: JSON.stringify(body),
                signal: combined,
            });

        const text = await res.text();
        let parsed: any;
        try {
            parsed = text ? JSON.parse(text) : undefined;
        } catch {
            parsed = undefined;
        }

        // Still rejected after authFetch's refresh and retry (spec §12.2): keycloak-connect
        // answers 403 with a plain-text "Access denied"; treat 401 and 403 as signed out.
        if (res.status === 401 || res.status === 403) {
            return {
                kind: 'error',
                error: 'Your session has expired. Please sign in again.',
                code: CLIENT_ERROR_CODES.notAuthenticated,
                status: res.status,
            };
        }
        if (!res.ok) {
            const code = (parsed && typeof parsed.code === 'string' && parsed.code) || CLIENT_ERROR_CODES.httpError;
            const error = (parsed && (parsed.error || parsed.message)) || `Request failed (HTTP ${res.status}).`;
            const line = parsed && Number.isInteger(parsed.line) && parsed.line > 0 ? parsed.line : undefined;
            const rule = parsed && typeof parsed.rule === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(parsed.rule) ? parsed.rule : undefined;
            const parameters = parsed && Array.isArray(parsed.parameters)
                ? parsed.parameters.filter((p: unknown): p is string => typeof p === 'string').slice(0, MAX_PARAMETER_NAMES)
                : undefined;
            return { kind: 'error', error: String(error), code, status: res.status, line, rule, parameters };
        }
        if (parsed === undefined) {
            return { kind: 'error', error: 'The backend returned an invalid response.', code: CLIENT_ERROR_CODES.invalidResponse, status: res.status };
        }
        return { kind: 'ok', data: parsed as T };
    } catch (err: any) {
        // The caller's signal takes precedence: a user cancel is not an error.
        if (signal?.aborted) {
            return { kind: 'cancelled' };
        }
        // Signed out (also: the session really expired during this call; the user was told once).
        if (err instanceof NotAuthenticatedError) {
            return { kind: 'error', error: 'Not authenticated. Please sign in first.', code: CLIENT_ERROR_CODES.notAuthenticated };
        }
        // A token refresh couldn't reach the backend: the user is still signed in.
        if (err instanceof BackendUnavailableError) {
            return { kind: 'error', error: err.message, code: CLIENT_ERROR_CODES.backendUnavailable };
        }
        if (timeoutSignal.aborted) {
            return {
                kind: 'error',
                error: `The Quantum Studio backend did not respond within ${Math.round(timeoutMs / 1000)}s.`,
                code: CLIENT_ERROR_CODES.clientTimeout,
            };
        }
        const cause = err?.cause?.code || err?.cause?.message || err?.message || 'unknown error';
        return {
            kind: 'error',
            error: `Cannot reach the Quantum Studio backend at ${backendUrl()} (${cause}).`,
            code: CLIENT_ERROR_CODES.backendUnavailable,
        };
    }
}
