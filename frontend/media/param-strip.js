/* =========================================================================
   param-strip.js: the parameter strip (V2 spec §7, "F4"; decision F4-1).

   ONE component, mounted twice: at the top of Analyze and above the scrubber
   in Canvas Step mode (inspector.js). Both read and write the ONE store
   `window.paramStore` (params-model.js), so a slider moved in one place moves
   in the other. The store is also what the extension keeps in
   `workspaceState` (messages below).

   Per parameter: its name, a slider, a number box (Enter applies; π forms
   such as `pi/2` are read), and an editable range behind a small "range"
   toggle. More than 6 parameters: the first 6 and "Show all (N)".
   Hidden when the selected circuit has no parameters. While the file is
   stale (the code has an error and Canvas shows the last valid state) the
   strip shows the last known parameters, disabled.

   Messages
     webview → extension  parametersSave { uri, data }   data: the file's
                          { [circuit]: { [name]: { value, min, max } } } or null
     extension → webview  parametersState { files }      everything stored,
                          sent after `ready`

   Consumers (analyze.js, inspector.js) use:
     paramStore.selection()   { uri, circuit, names, values, key, disabled } or null
     paramStore.onChange / onCommit   (params-model.js)
     paramStore.isVisible(view) / onVisible(fn)   view 'canvas' | 'analyze': auto-updates (Step mode,
         the Observable value) run only for the view that is showing; a hidden one catches up when
         it is shown again, by comparing the current values with the ones its result was computed for

   Security: parameter names come from the user's code: textContent only.
   ========================================================================= */

(function () {
    'use strict';

    const vscode = window.vscode;
    const circuits = window.circuitStore;
    const M = window.ParamsModel;
    if (!circuits || !M) return;

    const params = new M.ParamStore();
    window.paramStore = params;

    // ── Persistence (D3) ───────────────────────────────────────────────────
    params.onPersist((uri, data) => vscode.postMessage({ type: 'parametersSave', uri, data }));

    window.addEventListener('message', event => {
        const msg = event.data;
        if (!msg || msg.type !== 'parametersState') return;
        params.load(msg.files);
        // Extractions that arrived before the stored values did: prune against them now.
        Object.keys(seen).forEach(uri => {
            const entry = circuits.getEntry(uri);
            if (entry && entry.lastValidAt) params.syncFile(uri, entry.circuits);
        });
        renderAll();
    });

    // ── The selected circuit's parameters ──────────────────────────────────
    function activeUri() {
        const f = circuits.getActiveFile();
        return f && f.isQuantum ? f.uri : null;
    }

    /** `{ uri, circuit, names, values, key, disabled }` for the selected circuit, or null when it has no parameters. */
    params.selection = function () {
        const uri = activeUri();
        const circuit = uri ? circuits.getSelectedName() : null;
        if (!uri || !circuit) return null;
        const entries = params.entries(uri, circuit);
        if (!entries.length) return null;
        const entry = circuits.getEntry(uri);
        return {
            uri, circuit,
            names: entries.map(e => e.name),
            values: params.values(uri, circuit),
            key: params.valuesKey(uri, circuit),
            // The code has an error and Canvas shows the last valid state (V2 spec §7: no requests, disabled).
            disabled: !!entry && entry.status === 'stale',
        };
    };

    // A fresh extraction (a new `lastValidAt`) prunes parameters that are gone (D3).
    // (Detected by the identity of the entry's `circuits` array: each extraction result brings a new one,
    // while a stale or cancelled state keeps the old one.)
    const seen = {};
    function onStore() {
        const uri = activeUri();
        const entry = uri ? circuits.getEntry(uri) : null;
        if (uri && entry && entry.lastValidAt && seen[uri] !== entry.circuits) {
            seen[uri] = entry.circuits;
            params.syncFile(uri, entry.circuits);
        }
        renderAll();
    }

    // ── Visibility (V2-F4: auto-updates only for the view that is showing) ──
    /** True while `view` ('canvas' | 'analyze') is the open tab and the sidebar itself is not hidden. */
    params.isVisible = function (view) {
        if (document.visibilityState === 'hidden') return false;
        const tabs = window.quantumTabs;
        return !tabs || tabs.active() === view;
    };
    const visibleListeners = new Set();
    /** `fn()` whenever a tab is shown or the sidebar becomes visible again (ask `isVisible` for your view). */
    params.onVisible = function (fn) { visibleListeners.add(fn); return () => visibleListeners.delete(fn); };
    document.addEventListener('tabChanged', () => visibleListeners.forEach(fn => fn()));
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'hidden') visibleListeners.forEach(fn => fn());
    });

    // ── DOM helpers ────────────────────────────────────────────────────────
    function el(tag, opts, children) {
        const node = document.createElement(tag);
        if (opts) {
            if (opts.className) node.className = opts.className;
            if (opts.text !== undefined) node.textContent = String(opts.text);
            if (opts.title) node.title = opts.title;
            if (opts.attrs) Object.keys(opts.attrs).forEach(k => node.setAttribute(k, opts.attrs[k]));
        }
        (children || []).forEach(c => { if (c) node.appendChild(c); });
        return node;
    }

    let uid = 0;

    // ── The component ──────────────────────────────────────────────────────
    function mount(slot) {
        const root = el('section', { className: 'param-strip', attrs: { 'aria-label': 'Circuit parameters' } });
        root.hidden = true;
        slot.appendChild(root);
        const instance = ++uid;
        const openRanges = new Set();   // names whose min/max are showing (kept across rebuilds)
        let showAll = false;
        let built = null;               // { key, rows: { [name]: refs }, toggle, note }

        function render() {
            const sel = params.selection();
            if (!sel) {
                root.hidden = true;
                if (built) { root.replaceChildren(); built = null; }
                return;
            }
            root.hidden = false;
            const key = sel.uri + '\n' + sel.circuit + '\n' + sel.names.join('\u0000') + '\n' + showAll;
            if (!built || built.key !== key) build(sel, key);
            update(sel);
        }

        function build(sel, key) {
            const entries = params.entries(sel.uri, sel.circuit);
            const limit = showAll ? entries.length : M.COLLAPSED_COUNT;
            const rows = {};
            const title = el('div', { className: 'param-title' }, [
                el('span', { text: 'Parameters' }),
                el('span', { className: 'param-count', text: String(entries.length) }),
            ]);
            const note = el('div', { className: 'analyze-caption param-note', text: 'The code has an error: showing the last known parameters.' });
            note.hidden = true;
            const nodes = [title, note];

            entries.slice(0, limit).forEach((entry, i) => {
                const name = entry.name;
                const id = 'param-' + instance + '-' + i;
                const number = el('input', { className: 'input param-number', attrs: { id, type: 'text', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false' } });
                const slider = el('input', { className: 'slider param-slider', attrs: { type: 'range', step: 'any', 'aria-label': name + ' value' } });
                const toggle = el('button', { className: 'link-btn param-range-toggle', text: 'range', attrs: { type: 'button', 'aria-expanded': 'false' } });
                const minInput = el('input', { className: 'input param-bound', attrs: { type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': name + ' minimum' } });
                const maxInput = el('input', { className: 'input param-bound', attrs: { type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': name + ' maximum' } });
                const reset = el('button', { className: 'link-btn', text: 'reset', attrs: { type: 'button', title: 'Back to −π…π' } });
                const error = el('div', { className: 'param-range-error', attrs: { role: 'alert' } });
                error.hidden = true;
                const rangeBox = el('div', { className: 'param-range' }, [
                    el('label', { className: 'param-bound-label' }, [el('span', { text: 'min' }), minInput]),
                    el('label', { className: 'param-bound-label' }, [el('span', { text: 'max' }), maxInput]),
                    reset,
                    error,
                ]);
                rangeBox.hidden = !openRanges.has(name);
                toggle.setAttribute('aria-expanded', String(!rangeBox.hidden));

                const row = el('div', { className: 'param-row' }, [
                    el('div', { className: 'param-head' }, [
                        el('label', { className: 'param-name', text: name, title: name, attrs: { for: id } }),
                        number,
                        toggle,
                    ]),
                    slider,
                    rangeBox,
                ]);
                nodes.push(row);
                const refs = { name, number, slider, toggle, minInput, maxInput, reset, rangeBox, error };
                rows[name] = refs;

                slider.addEventListener('input', () => {
                    const s = params.selection();
                    if (s && !s.disabled) params.setValue(s.uri, s.circuit, name, Number(slider.value));
                });
                const applyNumber = () => {
                    const s = params.selection();
                    if (!s || s.disabled) return;
                    const v = M.parseNumber(number.value);
                    if (v === null) {
                        number.setAttribute('aria-invalid', 'true');
                        number.title = 'Enter a number, e.g. 1.5 or pi/2';
                    } else {
                        number.removeAttribute('aria-invalid');
                        number.title = '';
                        params.setValue(s.uri, s.circuit, name, v);
                    }
                    updateRow(s, refs, true);   // shows the clamped value, or puts the old one back
                };
                number.addEventListener('keydown', ev => {
                    if (ev.key === 'Enter') { ev.preventDefault(); applyNumber(); }
                    else if (ev.key === 'Escape') { number.removeAttribute('aria-invalid'); const s = params.selection(); if (s) updateRow(s, refs, true); }
                });
                number.addEventListener('blur', applyNumber);

                toggle.addEventListener('click', () => {
                    const open = rangeBox.hidden;
                    rangeBox.hidden = !open;
                    toggle.setAttribute('aria-expanded', String(open));
                    if (open) openRanges.add(name); else openRanges.delete(name);
                });
                const applyRange = () => {
                    const s = params.selection();
                    if (!s || s.disabled) return;
                    const min = M.parseNumber(minInput.value);
                    const max = M.parseNumber(maxInput.value);
                    const res = min === null || max === null
                        ? { ok: false, error: 'Min and max must be numbers.' }
                        : params.setRange(s.uri, s.circuit, name, min, max);
                    error.textContent = res.ok ? '' : res.error;
                    error.hidden = res.ok;
                    if (res.ok) updateRow(s, refs, true);
                };
                [minInput, maxInput].forEach(input => {
                    input.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); applyRange(); } });
                    input.addEventListener('blur', applyRange);
                });
                reset.addEventListener('click', () => {
                    const s = params.selection();
                    if (!s || s.disabled) return;
                    params.resetRange(s.uri, s.circuit, name);
                    error.hidden = true;
                    updateRow(s, refs, true);
                });
            });

            let toggleAll = null;
            if (entries.length > M.COLLAPSED_COUNT) {
                toggleAll = el('button', { className: 'link-btn param-show-all', attrs: { type: 'button' } });
                toggleAll.textContent = showAll ? 'Show fewer' : 'Show all (' + entries.length + ')';
                toggleAll.addEventListener('click', () => { showAll = !showAll; render(); });
                nodes.push(toggleAll);
            }
            root.replaceChildren(...nodes);
            built = { key, rows, note };
        }

        function updateRow(sel, refs, force) {
            const entry = params.entries(sel.uri, sel.circuit).find(e => e.name === refs.name);
            if (!entry) return;
            refs.slider.min = String(entry.min);
            refs.slider.max = String(entry.max);
            refs.slider.value = String(entry.value);
            refs.slider.setAttribute('aria-valuetext', M.formatValue(entry.value));
            if (force || document.activeElement !== refs.number) refs.number.value = M.formatValue(entry.value);
            if (force || document.activeElement !== refs.minInput) refs.minInput.value = M.formatValue(entry.min);
            if (force || document.activeElement !== refs.maxInput) refs.maxInput.value = M.formatValue(entry.max);
            [refs.number, refs.slider, refs.minInput, refs.maxInput, refs.reset, refs.toggle].forEach(n => { n.disabled = sel.disabled; });
        }

        function update(sel) {
            built.note.hidden = !sel.disabled;
            Object.keys(built.rows).forEach(name => updateRow(sel, built.rows[name], false));
        }

        return { render };
    }

    // ── Strips ─────────────────────────────────────────────────────────────
    const strips = [];

    function renderAll() {
        strips.forEach(s => s.render());
    }

    /** Mounts a strip into `slot` (it hides itself when the circuit has no parameters). */
    function mountStrip(slot) {
        const strip = mount(slot);
        strips.push(strip);
        strip.render();
        return strip;
    }

    params.onChange(renderAll);
    circuits.subscribe(onStore);
    document.addEventListener('circuitSelectionChanged', renderAll);

    window.ParamStrip = { mount: mountStrip, renderAll };
})();
