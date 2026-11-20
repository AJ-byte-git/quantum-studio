/* =========================================================================
   target-model.js: the Target switch of Analyze (V2 spec §8, "F5").

   No DOM and no `vscode` here, so it runs under plain Node for the unit tests
   (frontend/test/target.test.js). analyze.js turns these plain objects into DOM
   nodes with textContent only; device-map.js draws the map.

   The Target is `{ type: 'ideal' }` (the default: today's behaviour) or
   `{ type: 'device', name }`: a fake IBM device, a local snapshot of a real chip
   (its connections, native gates and measured errors; no account, no network).
   It applies to Simulation, Noise (its "Device noise" model) and Optimize. The
   other cards stay ideal and say so.

   TargetStore (window.targetStore, created here; analyze.js, inspector.js and the
   extension host all go through it):
     setDevices(list) / setDevicesError(message)   what GET /devices returned
     load(saved)        the target the extension remembered for this workspace
     select(target)     the user's choice (an unknown device is refused)
     selected()         { type: 'ideal' } | { type: 'device', name }   (what is in force)
     deviceInfo()       the selected device's catalog entry, or null
     onChange(fn)       fn(selected) after every change
     onPersist(fn)      fn(selected) after a choice by the user (the extension stores it)

   Wording (explain first, details on demand):
     summarize(device)                  the plain-language line: SWAPs, why, how much deeper
     outcomeLines(ideal, device, f)     what noise did to the counts, in words
     detailsModel(details)              the Details expander's sections
   Map: neighbourhood(map, hops), projectMap(view, map, opts)
   ========================================================================= */

(function (root) {
    'use strict';

    const IDEAL = Object.freeze({ type: 'ideal' });
    const APPLIES_TO = Object.freeze(['simulate', 'noise', 'optimize']);
    const DEVICE_NOISE_MODEL = 'device';
    const MAX_DEVICE_SHOTS = 2000;            // the runner's cap with a device target (V2 spec §8.1)
    const IDEAL_NOTE = 'Ideal simulation; the target applies to Simulation, Noise and Optimize';
    const MAX_PAIRS_SHOWN = 2;
    const DEEPER_FROM = 1.1;                  // below this ratio the circuit is "about as deep"

    /** The Learn lessons the explanation links to (hardware/nisq.md, hardware/noise.md). */
    const LESSONS = Object.freeze([
        Object.freeze({ id: 'q-026', domainId: 'quantum', title: 'NISQ devices' }),
        Object.freeze({ id: 'q-024', domainId: 'quantum', title: 'Noise & decoherence' }),
    ]);

    const isNum = x => typeof x === 'number' && Number.isFinite(x);
    const isDeviceName = s => typeof s === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(s);

    function appliesTo(op) {
        return APPLIES_TO.includes(op);
    }

    // ── The device list ────────────────────────────────────────────────────

    /** The `GET /devices` list made safe: entries without a name and a qubit count are dropped. */
    function normalizeDevices(raw) {
        if (!Array.isArray(raw)) return [];
        const out = [];
        raw.forEach(d => {
            if (!d || !isDeviceName(d.name) || !Number.isInteger(d.numQubits) || d.numQubits < 1) return;
            out.push({
                name: d.name,
                numQubits: d.numQubits,
                nativeGates: Array.isArray(d.nativeGates) ? d.nativeGates.filter(g => typeof g === 'string').slice(0, 20) : [],
                twoQubitGate: typeof d.twoQubitGate === 'string' ? d.twoQubitGate : null,
                snapshotDate: typeof d.snapshotDate === 'string' ? d.snapshotDate : null,
                family: typeof d.family === 'string' ? d.family : null,
            });
        });
        return out;
    }

    /** "fake_brisbane · 127 qubits": what the selector lists. */
    function deviceLabel(device) {
        return device.name + ' · ' + device.numQubits + (device.numQubits === 1 ? ' qubit' : ' qubits');
    }

    /** The `<option value>` of a target: 'ideal' or 'device:<name>'. */
    function valueOf(target) {
        return target && target.type === 'device' ? 'device:' + target.name : 'ideal';
    }

    function fromValue(value) {
        if (typeof value === 'string' && value.startsWith('device:') && isDeviceName(value.slice(7))) {
            return { type: 'device', name: value.slice(7) };
        }
        return IDEAL;
    }

    /** A remembered or received target made safe: the ideal one unless it is a well-formed device. */
    function sanitizeTarget(raw) {
        return raw && raw.type === 'device' && isDeviceName(raw.name) ? { type: 'device', name: raw.name } : IDEAL;
    }

    // ── What a card sends, and what a result is "for" ──────────────────────

    /**
     * The `target` a request carries, or undefined: only Simulation, Optimize and Noise with its Device
     * noise model use a device (the other noise models ignore it, as the backend does).
     */
    function requestTarget(op, target, model) {
        if (!appliesTo(op) || !target || target.type !== 'device') return undefined;
        if (op === 'noise' && model !== DEVICE_NOISE_MODEL) return undefined;
        return { type: 'device', name: target.name };
    }

    /** What a result is for ('' = ideal), compared with the current choice to show "Target changed. Run again". */
    function targetKey(op, target, model) {
        const t = requestTarget(op, target, model);
        return t ? 'device:' + t.name : '';
    }

    /** An inline error for shots above the device cap, or null (the backend checks too). */
    function checkShots(shots, target) {
        if (target && target.type === 'device' && shots > MAX_DEVICE_SHOTS) {
            return 'Device runs are limited to 2,000 shots.';
        }
        return null;
    }

    // ── The store ──────────────────────────────────────────────────────────

    class TargetStore {
        constructor() {
            this._devices = null;      // null until GET /devices answered; then the normalised list
            this._error = null;        // why it could not be loaded
            this._target = IDEAL;      // in force
            this._wanted = null;       // a remembered device that the list has not confirmed yet
            this._change = [];
            this._persist = [];
        }

        devices() { return this._devices; }
        error() { return this._error; }
        selected() { return this._target; }
        isDevice() { return this._target.type === 'device'; }
        deviceInfo() {
            const name = this._target.type === 'device' ? this._target.name : null;
            return name && this._devices ? this._devices.find(d => d.name === name) || null : null;
        }
        onChange(fn) { this._change.push(fn); }
        onPersist(fn) { this._persist.push(fn); }

        _emit() { this._change.forEach(fn => fn(this._target)); }

        setDevices(raw) {
            this._devices = normalizeDevices(raw);
            this._error = null;
            // A remembered device comes back once the list confirms it; a vanished one falls back to ideal.
            if (this._wanted) {
                const wanted = this._wanted;
                this._wanted = null;
                if (this._devices.some(d => d.name === wanted)) this._target = { type: 'device', name: wanted };
            } else if (this._target.type === 'device' && !this._devices.some(d => d.name === this._target.name)) {
                this._target = IDEAL;
            }
            this._emit();
        }

        setDevicesError(message) {
            this._devices = null;
            this._error = String(message || 'The devices could not be loaded.');
            this._target = IDEAL;
            this._emit();
        }

        /** The workspace's remembered target (from the extension). A device waits for the list. */
        load(saved) {
            const t = sanitizeTarget(saved);
            if (t.type === 'ideal') { this._wanted = null; return; }
            if (this._devices) {
                if (this._devices.some(d => d.name === t.name)) { this._target = t; this._emit(); }
            } else {
                this._wanted = t.name;
            }
        }

        /** The user's choice. Returns false (and changes nothing) for a device the list does not have. */
        select(target) {
            const t = sanitizeTarget(target);
            if (t.type === 'device' && !(this._devices && this._devices.some(d => d.name === t.name))) return false;
            this._wanted = null;
            if (valueOf(t) === valueOf(this._target)) return true;
            this._target = t;
            this._persist.forEach(fn => fn(t));
            this._emit();
            return true;
        }
    }

    // ── Wording ────────────────────────────────────────────────────────────

    const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

    /** "3×", "2.5×", "12×". */
    function formatTimes(x) {
        if (!isNum(x)) return '—';
        const r = x >= 10 ? Math.round(x) : Math.round(x * 10) / 10;
        return (Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)) + '×';
    }

    /** "qubits 0 and 3", "qubits 0 and 3, and 1 and 2", "qubits 0 and 3, 1 and 2 and 4 more pairs". */
    function describePairs(pairs) {
        const list = Array.isArray(pairs) ? pairs.filter(p => Array.isArray(p) && p.length === 2) : [];
        if (!list.length) return '';
        const shown = list.slice(0, MAX_PAIRS_SHOWN).map(p => p[0] + ' and ' + p[1]);
        const more = list.length - shown.length;
        if (shown.length === 1 && more === 0) return 'qubits ' + shown[0];
        return 'qubits ' + shown.join(', ') + (more > 0 ? ' and ' + plural(more, 'more pair', 'more pairs') : '');
    }

    /**
     * The plain-language line for a routed circuit (`result.device`):
     *   "Needed 6 SWAPs because qubits 0 and 3 aren't connected → 3× deeper → noisier"
     * `{ headline, kind }`; `kind` is 'swaps' | 'native' | 'fits' for the styling.
     */
    function summarize(device) {
        const s = device && device.summary;
        if (!s || !isNum(s.deviceDepth) || !isNum(s.idealDepth)) return null;
        const swaps = Number(s.swaps) || 0;
        const ratio = s.idealDepth > 0 ? s.deviceDepth / s.idealDepth : 1;
        const deeper = ratio >= DEEPER_FROM;
        const times = formatTimes(ratio);
        if (swaps > 0) {
            const why = describePairs(s.nonAdjacentPairs);
            const because = why ? ' because ' + why + " aren't connected" : '';
            return {
                kind: 'swaps',
                headline: 'Needed ' + plural(swaps, 'SWAP', 'SWAPs') + because + ' → ' + (deeper ? times + ' deeper' : 'about as deep') + ' → noisier',
            };
        }
        if (deeper) {
            return {
                kind: 'native',
                headline: 'No SWAPs needed: every pair of qubits that interact is connected on ' + device.name
                    + '. Its native gates still make the circuit ' + times + ' deeper → noisier',
            };
        }
        return { kind: 'fits', headline: 'No SWAPs needed and about the same depth: this circuit fits ' + device.name + ' well' };
    }

    /** The share of shots on outcomes the ideal run never gives (0…1), or null without counts. */
    function wrongShare(ideal, device) {
        if (!ideal || !device) return null;
        const total = Object.values(device).reduce((a, b) => a + b, 0);
        if (!total) return null;
        let wrong = 0;
        Object.keys(device).forEach(k => { if (!(ideal[k] > 0)) wrong += device[k]; });
        return wrong / total;
    }

    /** "6% of shots gave answers the ideal circuit never gives": what noise did, in words (null when nothing). */
    function outcomeLine(ideal, device) {
        const share = wrongShare(ideal, device);
        if (share === null || share <= 0) return null;
        const pct = share * 100;
        const text = pct < 0.1 ? '<0.1' : String(pct < 10 ? Math.round(pct * 10) / 10 : Math.round(pct));
        return text + '% of shots gave answers the ideal circuit never gives';
    }

    // ── Details ────────────────────────────────────────────────────────────

    /** "0.74%", "2.8%", "—" for an error rate in 0…1. */
    function formatError(x) {
        if (!isNum(x)) return '—';
        const pct = x * 100;
        return (pct >= 10 ? pct.toFixed(0) : pct >= 1 ? pct.toFixed(1) : pct.toFixed(2)) + '%';
    }

    /** "237 µs", "—". */
    function formatMicroseconds(x) {
        return isNum(x) ? (x >= 100 ? Math.round(x) : Math.round(x * 10) / 10) + ' µs' : '—';
    }

    /**
     * What the Details expander lists: `[{ title, rows: [text] }]`, plain strings. Layout (your qubit → the
     * chip's, with the measured readout error and T1/T2), the qubits only SWAPs use, the native gates, the
     * connections used (an unusable one is named), and the snapshot.
     */
    function detailsModel(details) {
        if (!details || typeof details !== 'object') return [];
        const out = [];
        const dev = details.device || {};
        const snapshot = [dev.family, dev.snapshotDate ? 'snapshot ' + dev.snapshotDate : null].filter(Boolean);
        out.push({
            title: 'Device',
            rows: [
                [dev.name, snapshot.join(' · ')].filter(Boolean).join(' · '),
                'A saved copy of a real chip’s calibration. No account, no network, no live hardware.',
            ],
        });
        const layout = Array.isArray(details.layout) ? details.layout : [];
        out.push({
            title: 'Layout (your qubit → chip qubit)',
            rows: layout.map(r => 'q' + r.virtual + ' → ' + r.physical + ' · readout ' + formatError(r.readoutError)
                + ' · T1 ' + formatMicroseconds(r.t1Us) + ' · T2 ' + formatMicroseconds(r.t2Us)),
        });
        const placed = new Set(layout.map(r => r.physical));
        const helpers = (Array.isArray(details.activeQubits) ? details.activeQubits : []).filter(q => !placed.has(q.physical));
        if (helpers.length) {
            out.push({
                title: 'Also used (SWAPs pass through)',
                rows: helpers.map(q => 'chip qubit ' + q.physical + ' · readout ' + formatError(q.readoutError)),
            });
        }
        out.push({ title: 'Native gates', rows: [(Array.isArray(details.nativeGates) ? details.nativeGates : []).join(', ') || '—'] });
        const edges = Array.isArray(details.edges) ? details.edges : [];
        out.push({
            title: 'Connections used',
            rows: edges.length
                ? edges.map(e => e.a + '–' + e.b + ' · two-qubit error ' + (e.unusable ? 'unusable (the snapshot marks it failed)' : formatError(e.error)))
                : ['No two-qubit gates'],
        });
        return out;
    }

    // ── The map ────────────────────────────────────────────────────────────

    /**
     * The part of the chip to draw: `{ ids, edges, shown, total }`. `hops` = 0 draws the whole chip, else the
     * used qubits plus everything within `hops` links of them (F5-1: the neighbourhood by default). Edges are
     * `[a, b, unusable]` with both ends drawn.
     */
    function neighbourhood(map, hops) {
        const qubits = map && Array.isArray(map.qubits) ? map.qubits : [];
        const edges = map && Array.isArray(map.edges) ? map.edges : [];
        const all = qubits.map(q => q.id);
        let keep = new Set(all);
        if (hops > 0 && map && map.used && Array.isArray(map.used.qubits) && map.used.qubits.length) {
            keep = new Set(map.used.qubits);
            for (let i = 0; i < hops; i++) {
                const next = new Set(keep);
                edges.forEach(e => { if (keep.has(e[0])) next.add(e[1]); if (keep.has(e[1])) next.add(e[0]); });
                keep = next;
            }
        }
        const ids = all.filter(id => keep.has(id));
        return {
            ids,
            edges: edges.filter(e => keep.has(e[0]) && keep.has(e[1])).map(e => [e[0], e[1], e[2] ? 1 : 0]),
            shown: ids.length,
            total: all.length,
        };
    }

    /**
     * Pixel positions for a view: coordinates scaled to fit `opts.width` (never below `minUnit` pixels per grid
     * step, so a big chip is drawn larger than the sidebar and scrolls instead of shrinking to dots).
     * `{ width, height, radius, nodes: [{ id, x, y, used }], links: [{ a, b, x1, y1, x2, y2, used, unusable }] }`.
     */
    function projectMap(view, map, opts) {
        const o = Object.assign({ width: 190, pad: 12, labelRoom: 11, minUnit: 14, maxUnit: 30 }, opts || {});
        const byId = new Map(map.qubits.map(q => [q.id, q]));
        const usedQubits = new Set(map.used && map.used.qubits || []);
        const usedEdges = new Set((map.used && map.used.edges || []).map(e => Math.min(e[0], e[1]) + '-' + Math.max(e[0], e[1])));
        const pts = view.ids.map(id => byId.get(id)).filter(Boolean);
        if (!pts.length) return { width: o.width, height: 2 * o.pad, radius: 4, nodes: [], links: [] };
        const top = o.pad + o.labelRoom;     // the used qubits' numbers are drawn above their dots
        const xs = pts.map(p => p.x);
        const ys = pts.map(p => p.y);
        const x0 = Math.min(...xs), y0 = Math.min(...ys);
        const spanX = Math.max(...xs) - x0, spanY = Math.max(...ys) - y0;
        const fit = spanX > 0 ? (o.width - 2 * o.pad) / spanX : o.maxUnit;
        const unit = Math.min(o.maxUnit, Math.max(o.minUnit, fit));
        const width = Math.max(o.width, Math.round(spanX * unit + 2 * o.pad));
        const height = Math.round(spanY * unit + top + o.pad);
        const offX = (width - spanX * unit) / 2;     // centre what is narrower than the box
        const place = p => ({ x: Math.round((offX + (p.x - x0) * unit) * 10) / 10, y: Math.round((top + (p.y - y0) * unit) * 10) / 10 });
        const nodes = pts.map(p => Object.assign({ id: p.id, used: usedQubits.has(p.id) }, place(p)));
        const pos = new Map(nodes.map(n => [n.id, n]));
        const links = view.edges.map(e => {
            const a = pos.get(e[0]), b = pos.get(e[1]);
            return {
                a: e[0], b: e[1], x1: a.x, y1: a.y, x2: b.x, y2: b.y,
                used: usedEdges.has(Math.min(e[0], e[1]) + '-' + Math.max(e[0], e[1])), unusable: !!e[2],
            };
        });
        return { width, height: Math.max(height, top + o.pad), radius: Math.max(3, Math.min(7, Math.round(unit * 0.27))), nodes, links };
    }

    const api = {
        IDEAL, APPLIES_TO, DEVICE_NOISE_MODEL, MAX_DEVICE_SHOTS, IDEAL_NOTE, LESSONS,
        appliesTo, normalizeDevices, deviceLabel, valueOf, fromValue, sanitizeTarget,
        requestTarget, targetKey, checkShots, TargetStore,
        formatTimes, describePairs, summarize, wrongShare, outcomeLine,
        formatError, formatMicroseconds, detailsModel, neighbourhood, projectMap,
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else {
        root.TargetModel = api;
        root.targetStore = new TargetStore();
    }
})(typeof window !== 'undefined' ? window : this);
