/**
 * What the extension keeps for the parameter strip (V2 spec §7, decision D3):
 * every slider value and edited range, per file URI + circuit + parameter
 * name, in the workspace's `workspaceState`, so it survives VS Code restarts.
 *
 * The webview owns the logic (media/params-model.js decides what to prune
 * after each extraction); this class only stores what it is sent, after
 * checking it, and hands it back when the webview (re)loads. The webview is
 * not trusted blindly: every entry is validated and the total is bounded.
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

/** Bounds: a file's circuits and parameters (the runner takes at most 1,000 values), and files kept. */
export const MAX_CIRCUITS_PER_FILE = 100;
export const MAX_PARAMETERS_PER_CIRCUIT = 1000;
export const MAX_NAME_CHARS = 200;
export const MAX_FILES = 200;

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
    constructor(private readonly memento: MementoLike) { }

    /** Everything stored: `{ [file URI]: StoredFile }`. */
    all(): Record<string, StoredFile> {
        const raw = this.memento.get<unknown>(PARAMETERS_KEY, {});
        const out: Record<string, StoredFile> = {};
        if (!isRecord(raw)) return out;
        for (const uri of Object.keys(raw).slice(0, MAX_FILES)) {
            const file = sanitizeFile(raw[uri]);
            if (file) out[uri] = file;
        }
        return out;
    }

    /**
     * Replaces one file's data (`null` or nothing usable removes the file).
     * The most recently saved files are kept when there are more than MAX_FILES.
     */
    async save(uri: unknown, data: unknown): Promise<void> {
        if (typeof uri !== 'string' || !uri || uri.length > 2000) return;
        const all = this.all();
        delete all[uri];   // re-inserted last: the newest file is the last key
        const file = sanitizeFile(data);
        if (file) all[uri] = file;
        const keys = Object.keys(all);
        for (const old of keys.slice(0, Math.max(0, keys.length - MAX_FILES))) delete all[old];
        await this.memento.update(PARAMETERS_KEY, Object.keys(all).length ? all : undefined);
    }
}
