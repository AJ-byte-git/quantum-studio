/**
 * What the extension keeps for the parameter strip (V2 spec §7, decision D3):
 * every slider value and edited range, per file URI + circuit + parameter
 * name, in the workspace's `workspaceState`, so it survives VS Code restarts.
 *
 * The webview owns the logic (media/params-model.js decides what to prune
 * after each extraction); this class only stores what it is sent, after
 * checking it, and hands it back when the webview (re)loads. The webview is
 * not trusted blindly: every entry is validated and the total is bounded:
 * at most MAX_CIRCUITS circuits per workspace. Each circuit remembers when
 * its values last changed, and the least recently changed go first. A circuit
 * that vanishes from its file keeps its values (the user may only have
 * commented it out) until this cap pushes it out.
 */

/** One parameter: its value and the slider's range (`min < max`, `value` inside). */
export interface StoredParameter {
    value: number;
    min: number;
    max: number;
}

/** `{ [circuit]: { [parameter name]: StoredParameter } }` for one file. */
export type StoredFile = Record<string, Record<string, StoredParameter>>;

/** The minimal `vscode.Memento` surface used here (so tests need no VS Code). */
export interface MementoLike {
    get<T>(key: string, defaultValue: T): T;
    update(key: string, value: unknown): Thenable<void>;
}

/** The `workspaceState` key. Versioned so a future format can replace it. */
export const PARAMETERS_KEY = 'quantumStudio.parameters.v1';

/** Bounds: a file's circuits and parameters (the runner takes at most 1,000 values), and circuits kept per workspace. */
export const MAX_CIRCUITS_PER_FILE = 100;
export const MAX_PARAMETERS_PER_CIRCUIT = 1000;
export const MAX_NAME_CHARS = 200;
export const MAX_CIRCUITS = 200;

/** How a circuit is kept: its parameters and when they last changed (ms since the epoch; the LRU key). */
interface StoredCircuit {
    at: number;
    params: Record<string, StoredParameter>;
}
type StoredWorkspace = Record<string, Record<string, StoredCircuit>>;

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isRecord = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/** A stored entry made safe, or null: finite numbers, `min < max`, the value clamped into the range. */
export function sanitizeParameter(raw: unknown): StoredParameter | null {
    if (!isRecord(raw)) return null;
    const { value, min, max } = raw;
    if (!isNum(value) || !isNum(min) || !isNum(max) || !(min < max)) return null;
    return { value: Math.min(max, Math.max(min, value)), min, max };
}

/** A file's data made safe (anything unusable is dropped), or null when nothing is left. */
export function sanitizeFile(raw: unknown): StoredFile | null {
    if (!isRecord(raw)) return null;
    const out: StoredFile = {};
    for (const circuit of Object.keys(raw).slice(0, MAX_CIRCUITS_PER_FILE)) {
        const params = raw[circuit];
        if (!isRecord(params) || !circuit || circuit.length > MAX_NAME_CHARS) continue;
        const clean: Record<string, StoredParameter> = {};
        for (const name of Object.keys(params).slice(0, MAX_PARAMETERS_PER_CIRCUIT)) {
            const entry = sanitizeParameter(params[name]);
            if (entry && name && name.length <= MAX_NAME_CHARS) clean[name] = entry;
        }
        if (Object.keys(clean).length) out[circuit] = clean;
    }
    return Object.keys(out).length ? out : null;
}

/**
 * `parameterValues` for a backend request: `{ name: number }` with finite
 * numbers only, at most 1,000 entries; undefined when there is nothing to send.
 */
export function sanitizeParameterValues(raw: unknown): Record<string, number> | undefined {
    if (!isRecord(raw)) return undefined;
    const out: Record<string, number> = {};
    for (const name of Object.keys(raw).slice(0, MAX_PARAMETERS_PER_CIRCUIT)) {
        const value = raw[name];
        if (name && name.length <= MAX_NAME_CHARS && isNum(value)) out[name] = value;
    }
    return Object.keys(out).length ? out : undefined;
}

/** A stable string for a set of parameter values (a cache key; order of the names does not matter). */
export function parameterValuesKey(values: Record<string, number> | undefined): string {
    if (!values) return '';
    return JSON.stringify(Object.keys(values).sort().map(name => [name, values[name]]));
}

export class ParameterStorage {
    /** `now` can be injected so tests need no real clock. */
    constructor(private readonly memento: MementoLike, private readonly now: () => number = Date.now) { }

    /** What is kept, made safe: `{ [file URI]: { [circuit]: StoredCircuit } }` (bad entries dropped). */
    private read(): StoredWorkspace {
        const raw = this.memento.get<unknown>(PARAMETERS_KEY, {});
        const out: StoredWorkspace = {};
        if (!isRecord(raw)) return out;
        for (const uri of Object.keys(raw)) {
            const file = raw[uri];
            if (!isRecord(file)) continue;
            const circuits: Record<string, StoredCircuit> = {};
            for (const circuit of Object.keys(file).slice(0, MAX_CIRCUITS_PER_FILE)) {
                const entry = file[circuit];
                if (!isRecord(entry) || !isRecord(entry.params) || !circuit || circuit.length > MAX_NAME_CHARS) continue;
                const params = sanitizeFile({ [circuit]: entry.params })?.[circuit];
                if (params) circuits[circuit] = { at: isNum(entry.at) ? entry.at : 0, params };
            }
            if (Object.keys(circuits).length) out[uri] = circuits;
        }
        return out;
    }

    /** Everything stored, in the shape the webview uses: `{ [file URI]: StoredFile }`. */
    all(): Record<string, StoredFile> {
        const out: Record<string, StoredFile> = {};
        const stored = this.read();
        for (const uri of Object.keys(stored)) {
            out[uri] = {};
            for (const circuit of Object.keys(stored[uri])) out[uri][circuit] = stored[uri][circuit].params;
        }
        return out;
    }

    /**
     * Replaces one file's data (`null` or nothing usable removes the file's circuits). A circuit whose
     * values are unchanged keeps its age; a changed or new one is the most recent. Over MAX_CIRCUITS
     * the least recently changed circuits of the whole workspace are dropped.
     */
    async save(uri: unknown, data: unknown): Promise<void> {
        if (typeof uri !== 'string' || !uri || uri.length > 2000) return;
        const all = this.read();
        const before = all[uri] ?? {};
        const clean = sanitizeFile(data);
        const next: Record<string, StoredCircuit> = {};
        const at = this.now();
        for (const circuit of Object.keys(clean ?? {})) {
            const params = clean![circuit];
            const old = before[circuit];
            next[circuit] = { params, at: old && JSON.stringify(old.params) === JSON.stringify(params) ? old.at : at };
        }
        if (Object.keys(next).length) all[uri] = next; else delete all[uri];

        const entries: { uri: string; circuit: string; at: number }[] = [];
        for (const u of Object.keys(all)) for (const c of Object.keys(all[u])) entries.push({ uri: u, circuit: c, at: all[u][c].at });
        if (entries.length > MAX_CIRCUITS) {
            entries.sort((a, b) => a.at - b.at);   // stable: equal ages keep their stored order
            for (const e of entries.slice(0, entries.length - MAX_CIRCUITS)) {
                delete all[e.uri][e.circuit];
                if (!Object.keys(all[e.uri]).length) delete all[e.uri];
            }
        }
        await this.memento.update(PARAMETERS_KEY, Object.keys(all).length ? all : undefined);
    }
}
