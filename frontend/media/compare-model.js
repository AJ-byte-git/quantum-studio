/* =========================================================================
   compare-model.js: wording and choices of the Compare card and of the
   Optimize self-check line (V2 spec §9, "F6").

   No DOM here, so it runs under plain Node for the unit tests
   (frontend/test/compare.test.js). analyze.js turns these plain objects into
   DOM nodes with textContent only.

     defaultPair(names, selected)  → { a, b } | null     the two dropdowns' defaults
     validPair(names, a, b)        → { a, b } | null     keep a choice while both circuits still exist
     describe(result)              → { kind, icon, headline, extra[], details }
     selfCheckLine(selfCheck)      → { kind, icon, text } | null
     formatFidelity(f, digits)     → '0.7300' | '>0.9999' | '—'
     formatPhase(radians)          → 'π/2' | '0.3217 rad'

   `kind` is 'ok' | 'bad' | 'skipped'; `icon` a Codicon name (pass / error / info).
   ========================================================================= */

(function (root) {
    'use strict';

    const MAX_DENOMINATOR = 12;
    const PHASE_TOLERANCE = 1e-6;

    /** A, then B = the next circuit in the file (wrapping to the first). Null with fewer than two circuits. */
    function defaultPair(names, selected) {
        if (!Array.isArray(names) || names.length < 2) return null;
        const i = Math.max(0, names.indexOf(selected));
        return { a: names[i], b: names[(i + 1) % names.length] };
    }

    /** `{ a, b }` when both names are still in the file, else null (the caller then uses defaultPair). */
    function validPair(names, a, b) {
        return Array.isArray(names) && names.includes(a) && names.includes(b) ? { a, b } : null;
    }

    /**
     * A fidelity in [0, 1] with `digits` decimals. A fidelity below 1 never rounds up to "1.0000":
     * "Different · 1.0000" would contradict itself, so it reads ">0.9999".
     */
    function formatFidelity(f, digits) {
        const n = digits === undefined ? 4 : digits;
        const x = Number(f);
        if (!Number.isFinite(x)) return '—';
        const text = x.toFixed(n);
        if (x < 1 && Number(text) >= 1) return '>0.' + '9'.repeat(n);
        return text;
    }

    /** An angle as a small multiple of π ("π/2", "3π/4", "π") when it is one, else "0.3217 rad". Sign dropped. */
    function formatPhase(radians) {
        const x = Math.abs(Number(radians));
        if (!Number.isFinite(x)) return '—';
        const ratio = x / Math.PI;
        for (let d = 1; d <= MAX_DENOMINATOR; d++) {
            const n = Math.round(ratio * d);
            if (n > 0 && Math.abs(ratio * d - n) < PHASE_TOLERANCE * d) {
                const g = gcd(n, d);
                const num = n / g;
                const den = d / g;
                return (num === 1 ? '' : String(num)) + 'π' + (den === 1 ? '' : '/' + den);
            }
        }
        return x.toFixed(4) + ' rad';
    }

    function gcd(a, b) {
        return b === 0 ? a : gcd(b, a % b);
    }

    /** What the Compare card shows for an `/equivalence` result. */
    function describe(result) {
        const r = result || {};
        const ignored = r.measurementsIgnored ? ' · measurements ignored' : '';
        if (r.equivalent === true) {
            const extra = [];
            if (Number.isFinite(Number(r.globalPhaseDiff)) && Number(r.globalPhaseDiff) !== 0) {
                extra.push('Global phase differs by ' + formatPhase(r.globalPhaseDiff));
            }
            return {
                kind: 'ok', icon: 'pass', headline: 'Equivalent (up to global phase)', extra,
                details: 'Process fidelity ' + formatFidelity(r.processFidelity, 6) + ' · exact, ideal' + ignored,
            };
        }
        if (r.processFidelity === null || r.processFidelity === undefined) {
            // Different qubit counts: a result, not an error.
            return {
                kind: 'bad', icon: 'error', headline: 'Different: ' + (r.reason || 'the circuits have different sizes'), extra: [],
                details: 'Circuits on different numbers of qubits cannot be equivalent' + ignored,
            };
        }
        return {
            kind: 'bad', icon: 'error',
            headline: 'Different · process fidelity ' + formatFidelity(r.processFidelity, 4), extra: [],
            details: 'Process fidelity ' + formatFidelity(r.processFidelity, 6) + ' · exact, ideal' + ignored,
        };
    }

    /** The line under the Optimize table, or null when the backend sent no self-check (an older runner). */
    function selfCheckLine(selfCheck) {
        const s = selfCheck;
        if (!s || typeof s.status !== 'string') return null;
        if (s.status === 'preserved') return { kind: 'ok', icon: 'pass', text: 'Behaviour preserved' };
        if (s.status === 'changed') {
            const f = Number(s.processFidelity);
            return {
                kind: 'bad', icon: 'error',
                text: 'Behaviour changed' + (Number.isFinite(f) ? ' (fidelity ' + formatFidelity(f, 4) + ')' : ''),
            };
        }
        if (s.status === 'skipped') {
            return { kind: 'skipped', icon: 'info', text: 'Self-check skipped' + (s.reason ? ': ' + s.reason : '') };
        }
        return null;
    }

    const api = { defaultPair, validPair, formatFidelity, formatPhase, describe, selfCheckLine };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.CompareModel = api;
})(typeof window !== 'undefined' ? window : this);
