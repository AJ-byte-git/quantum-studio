/* =========================================================================
   params-model.js: the parameter store of the parameter strip
   (V2 spec §7, "F4"; decisions F4-1, D1, D3).

   No DOM and no `vscode` here, so it runs under plain Node for the unit tests
   (frontend/test/parameters.test.js). param-strip.js creates the one store
   (`window.paramStore`) that Analyze and Canvas Step mode share.

   What it holds, per file URI and circuit name: one entry per parameter,
   `{ value, min, max }`, in the order `/extract` lists the parameters
   (Qiskit's order). Defaults: value 0, range −π…π. A value is always inside
   its range (a range edit clamps it).

   Two notifications (both `fn({ uri, circuit })`):
     onChange  immediately after every edit: the strip repaints, the heavy
               Analyze cards compare the values with the ones they ran with
     onCommit  `commitMs` (300 ms, as Canvas) after the LAST edit: Step mode
               and the Observable value re-run. A new edit restarts the timer
               ("latest wins"); several edits give one commit.
   `onPersist(fn(uri, fileData | null))` follows each commit (and each pruning)
   with what the extension keeps in `workspaceState` (D3): the file's whole
   `{ [circuit]: { [parameter]: { value, min, max } } }`.

   Pruning (D3): `syncFile(uri, circuits)` runs on every fresh extraction. A
   parameter that is no longer in its circuit, and a circuit that is no longer
   in the file, are dropped from the store and from storage. A circuit whose
   extraction carries no `parameters` list (an older runner) is left alone.
   ========================================================================= */

(function (root) {
    'use strict';

    const DEFAULT_VALUE = 0;
    const DEFAULT_MIN = -Math.PI;
    const DEFAULT_MAX = Math.PI;
    const COMMIT_MS = 300;                 // spec §7 / D1
    const COLLAPSED_COUNT = 6;             // spec §7: more than 6 parameters → "Show all (N)"
    const MAX_PARAMETERS = 1000;           // the runner's parameterValues cap
    const MAX_NAME_CHARS = 200;

    const isNum = x => typeof x === 'number' && Number.isFinite(x);

    function clamp(value, min, max) {
        return Math.min(max, Math.max(min, value));
    }

    /** Null when `min < max` and both are finite, else the message to show. */
    function validateRange(min, max) {
        if (!isNum(min) || !isNum(max)) return 'Min and max must be numbers.';
        if (!(min < max)) return 'Min must be less than max.';
        return null;
    }

    /** A stored `{ value, min, max }` made safe, or null when it cannot be used. */
    function normalizeEntry(raw) {
        if (!raw || typeof raw !== 'object') return null;
        const { value, min, max } = raw;
        if (validateRange(min, max) !== null || !isNum(value)) return null;
        return { value: clamp(value, min, max), min, max };
    }

    function defaultEntry() {
        return { value: DEFAULT_VALUE, min: DEFAULT_MIN, max: DEFAULT_MAX };
    }

    /**
     * Reads a number typed into the strip: `1.5`, `-2`, `.5`, `1e-2`, and
     * multiples of π (`pi`, `π`, `2pi`, `2*pi`, `-pi/2`, `3π/4`). Null if unreadable.
     */
    function parseNumber(text) {
        const s = String(text === undefined || text === null ? '' : text).trim().replace(/[−–]/g, '-');
        if (!s) return null;
        if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) {
            const n = Number(s);
            return Number.isFinite(n) ? n : null;
        }
        const m = /^([+-]?)\s*(\d+\.?\d*|\.\d+)?\s*\*?\s*(?:pi|π)\s*(?:\/\s*(\d+\.?\d*|\.\d+))?$/i.exec(s);
        if (!m) return null;
        const factor = m[2] === undefined ? 1 : Number(m[2]);
        const divisor = m[3] === undefined ? 1 : Number(m[3]);
        if (!(divisor > 0)) return null;
        const n = (m[1] === '-' ? -1 : 1) * factor * Math.PI / divisor;
        return Number.isFinite(n) ? n : null;
    }

    /** A value for display: at most 4 decimals, no trailing zeros, no "-0". */
    function formatValue(v) {
        if (!isNum(v)) return '—';
        const r = Math.round(v * 10000) / 10000;
        return r === 0 ? '0' : String(r);
    }

    class ParamStore {
        /**
         * @param {{ commitMs?: number, setTimeout?: Function, clearTimeout?: Function }} [options]
         *   timers can be injected so tests need no real waiting.
         */
        constructor(options) {
            const o = options || {};
            this.commitMs = o.commitMs === undefined ? COMMIT_MS : o.commitMs;
            this._set = o.setTimeout || ((fn, ms) => setTimeout(fn, ms));
            this._clear = o.clearTimeout || (id => clearTimeout(id));
            this.data = {};     // { [uri]: { [circuit]: { [name]: { value, min, max } } } }
            this.order = {};    // { [uri]: { [circuit]: [name] } }, the order /extract lists them
            this._timer = null;
            this._dirty = new Map();   // `${uri}\n${circuit}` → { uri, circuit }
            this._onChange = new Set();
            this._onCommit = new Set();
            this._onPersist = new Set();
        }

        // ── Subscriptions ──────────────────────────────────────────────────
        onChange(fn) { this._onChange.add(fn); return () => this._onChange.delete(fn); }
        onCommit(fn) { this._onCommit.add(fn); return () => this._onCommit.delete(fn); }
        onPersist(fn) { this._onPersist.add(fn); return () => this._onPersist.delete(fn); }

        // ── Loading and pruning ────────────────────────────────────────────

        /**
         * Merges in what the extension kept (`{ [uri]: { [circuit]: { [name]: entry } } }`); stored
         * entries win over defaults made meanwhile. Anything unusable is skipped.
         */
        load(persisted) {
            if (!persisted || typeof persisted !== 'object') return;
            Object.keys(persisted).forEach(uri => {
                const circuits = persisted[uri];
                if (!circuits || typeof circuits !== 'object') return;
                Object.keys(circuits).forEach(circuit => {
                    const params = circuits[circuit];
                    if (!params || typeof params !== 'object') return;
                    Object.keys(params).slice(0, MAX_PARAMETERS).forEach(name => {
                        const entry = normalizeEntry(params[name]);
                        if (!entry || !name || name.length > MAX_NAME_CHARS) return;
                        ((this.data[uri] = this.data[uri] || {})[circuit] = this.data[uri][circuit] || {})[name] = entry;
                    });
                });
            });
        }

        /**
         * A fresh extraction of `uri` arrived. Creates entries for new parameters,
         * drops parameters (and circuits) that are gone, and records the order.
         * Returns true if something stored was dropped (it is then persisted).
         */
        syncFile(uri, circuits) {
            const list = (Array.isArray(circuits) ? circuits : []).filter(c => c && typeof c.name === 'string');
            const fileData = this.data[uri] || {};
            const fileOrder = {};
            const previous = this.order[uri] || {};
            let dropped = false;
            let restructured = false;

            list.forEach(c => {
                if (!Array.isArray(c.parameters)) return;   // an older runner: leave what is stored alone
                const names = c.parameters
                    .map(p => (p && typeof p.name === 'string' ? p.name : null))
                    .filter(n => n !== null && n.length > 0 && n.length <= MAX_NAME_CHARS)
                    .slice(0, MAX_PARAMETERS);
                const keep = new Set(names);
                const stored = fileData[c.name] || {};
                if (Object.keys(stored).some(n => !keep.has(n))) dropped = true;
                if (names.length) {
                    const next = {};
                    names.forEach(n => { next[n] = stored[n] || defaultEntry(); });
                    fileData[c.name] = next;
                } else {
                    delete fileData[c.name];
                }
                fileOrder[c.name] = names;
                if (JSON.stringify(previous[c.name] || []) !== JSON.stringify(names)) restructured = true;
            });

            // A circuit that is no longer in the file.
            const inFile = new Set(list.map(c => c.name));
            Object.keys(fileData).forEach(name => {
                if (!inFile.has(name)) { delete fileData[name]; dropped = true; }
            });

            if (Object.keys(fileData).length) this.data[uri] = fileData; else delete this.data[uri];
            this.order[uri] = fileOrder;
            if (dropped) this._emitPersist(uri);
            if (restructured) this._onChange.forEach(fn => fn({ uri, circuit: null }));
            return dropped;
        }

        // ── Reading ────────────────────────────────────────────────────────
        names(uri, circuit) {
            const o = this.order[uri] && this.order[uri][circuit];
            return o ? o.slice() : [];
        }

        has(uri, circuit, name) {
            return !!(this.data[uri] && this.data[uri][circuit] && this.data[uri][circuit][name]);
        }

        /** `[{ name, value, min, max }]` in Qiskit's order. */
        entries(uri, circuit) {
            const stored = (this.data[uri] && this.data[uri][circuit]) || {};
            return this.names(uri, circuit).filter(n => stored[n]).map(n => Object.assign({ name: n }, stored[n]));
        }

        /** `{ name: value }` for every parameter of the circuit: the `parameterValues` sent with a request. */
        values(uri, circuit) {
            const out = {};
            this.entries(uri, circuit).forEach(e => { out[e.name] = e.value; });
            return out;
        }

        /** A string that changes exactly when a value does (`exclude`: a parameter left out, e.g. the swept one). */
        valuesKey(uri, circuit, exclude) {
            return JSON.stringify(this.entries(uri, circuit).filter(e => e.name !== exclude).map(e => [e.name, e.value]));
        }

        /** What `workspaceState` keeps for one file, or null when it has nothing. */
        serializeFile(uri) {
            const file = this.data[uri];
            if (!file) return null;
            const out = {};
            Object.keys(file).forEach(circuit => {
                const params = {};
                Object.keys(file[circuit]).forEach(name => { params[name] = Object.assign({}, file[circuit][name]); });
                if (Object.keys(params).length) out[circuit] = params;
            });
            return Object.keys(out).length ? out : null;
        }

        // ── Editing ────────────────────────────────────────────────────────

        /** Sets a value (clamped into its range). Returns the stored value, or null if nothing changed. */
        setValue(uri, circuit, name, value) {
            const entry = this.data[uri] && this.data[uri][circuit] && this.data[uri][circuit][name];
            if (!entry || !isNum(value)) return null;
            const next = clamp(value, entry.min, entry.max);
            if (next === entry.value) return null;
            entry.value = next;
            this._edited(uri, circuit);
            return next;
        }

        /** Sets a range (min < max, finite); the value is clamped into it. `{ ok }` or `{ ok: false, error }`. */
        setRange(uri, circuit, name, min, max) {
            const entry = this.data[uri] && this.data[uri][circuit] && this.data[uri][circuit][name];
            if (!entry) return { ok: false, error: 'Unknown parameter.' };
            const error = validateRange(min, max);
            if (error) return { ok: false, error };
            if (entry.min === min && entry.max === max) return { ok: true };
            entry.min = min;
            entry.max = max;
            entry.value = clamp(entry.value, min, max);
            this._edited(uri, circuit);
            return { ok: true };
        }

        /** Back to −π…π (the value is clamped into it). */
        resetRange(uri, circuit, name) {
            return this.setRange(uri, circuit, name, DEFAULT_MIN, DEFAULT_MAX);
        }

        // ── Notifications ──────────────────────────────────────────────────
        _edited(uri, circuit) {
            this._dirty.set(uri + '\n' + circuit, { uri, circuit });
            this._onChange.forEach(fn => fn({ uri, circuit }));
            if (this._timer !== null) this._clear(this._timer);
            this._timer = this._set(() => this.flush(), this.commitMs);
        }

        /** Runs the pending commit now (the timer is cancelled). */
        flush() {
            if (this._timer !== null) { this._clear(this._timer); this._timer = null; }
            const dirty = Array.from(this._dirty.values());
            this._dirty.clear();
            const files = new Set(dirty.map(d => d.uri));
            files.forEach(uri => this._emitPersist(uri));
            dirty.forEach(d => this._onCommit.forEach(fn => fn(d)));
        }

        _emitPersist(uri) {
            const data = this.serializeFile(uri);
            this._onPersist.forEach(fn => fn(uri, data));
        }
    }

    const api = {
        DEFAULT_VALUE, DEFAULT_MIN, DEFAULT_MAX, COMMIT_MS, COLLAPSED_COUNT, MAX_PARAMETERS,
        clamp, validateRange, normalizeEntry, defaultEntry, parseNumber, formatValue, ParamStore,
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ParamsModel = api;
})(typeof window !== 'undefined' ? window : this);
