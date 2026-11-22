/* =========================================================================
   card-collapse.js: which Analyze cards are open (V2 spec §12 X-1, V2-T).

   Every Analyze card (Simulation, Statevector, Noise, Optimize, Observable,
   Compare) has a collapsible header. Simulation starts expanded, the others
   collapsed. The user's choice per card is remembered across restarts: the
   extension keeps it in workspaceState (CardStateStorage.ts) and sends it back
   with `analyzeCardsState`; a toggle sends `analyzeCardsSave`.

   A collapsed card's body is hidden, so its action cannot be run. A result
   that arrives while a card is collapsed sets a "result ready" dot on its
   header; expanding the card clears it.

   No DOM here, so it runs under plain Node for the unit tests
   (frontend/test/collapse.test.js); analyze.js renders the headers.

     OPS                       the six card ops, in order
     DEFAULTS                  { simulate: true, statevector: false, … }   (true = expanded)
     sanitize(raw)             → { op: boolean } for the known ops only (DEFAULTS where missing)
     create()                  → store:
       isExpanded(op), hasDot(op), snapshot()
       toggle(op) / setExpanded(op, bool)   → changed?   (persists; clears the dot when opened)
       load(raw)                 applies remembered states (does not persist)
       resultArrived(op)         → true when the dot was set (the card is collapsed)
       onChange(fn(op)), onPersist(fn(snapshot))
   ========================================================================= */

(function (root) {
    'use strict';

    const OPS = ['simulate', 'statevector', 'noise', 'optimize', 'observable', 'equivalence'];
    const DEFAULTS = Object.freeze({
        simulate: true, statevector: false, noise: false, optimize: false, observable: false, equivalence: false,
    });

    function sanitize(raw) {
        const out = {};
        const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
        OPS.forEach(op => { out[op] = typeof src[op] === 'boolean' ? src[op] : DEFAULTS[op]; });
        return out;
    }

    function create() {
        let expanded = sanitize(null);
        const dots = {};
        const changeFns = [];
        const persistFns = [];
        const changed = op => changeFns.forEach(fn => fn(op));
        const persist = () => { const s = snapshot(); persistFns.forEach(fn => fn(s)); };

        function snapshot() { return Object.assign({}, expanded); }

        function setExpanded(op, value) {
            if (!OPS.includes(op)) return false;
            const v = !!value;
            if (expanded[op] === v) return false;
            expanded[op] = v;
            if (v) dots[op] = false;
            changed(op);
            persist();
            return true;
        }

        return {
            isExpanded: op => !!expanded[op],
            hasDot: op => !!dots[op],
            snapshot,
            setExpanded,
            toggle: op => setExpanded(op, !expanded[op]),
            load(raw) {
                const next = sanitize(raw);
                OPS.forEach(op => {
                    if (next[op] === expanded[op]) return;
                    expanded[op] = next[op];
                    if (next[op]) dots[op] = false;
                    changed(op);
                });
            },
            resultArrived(op) {
                if (!OPS.includes(op) || expanded[op]) return false;
                if (!dots[op]) { dots[op] = true; changed(op); }
                return true;
            },
            onChange(fn) { changeFns.push(fn); },
            onPersist(fn) { persistFns.push(fn); },
        };
    }

    const api = { OPS, DEFAULTS, sanitize, create };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.CardCollapse = api;
})(typeof window !== 'undefined' ? window : this);
