/* =========================================================================
   inspector.js: Canvas Step mode, the step-through State Inspector
   (V2 spec §4, "F1"; research §3.1/§3.2).

   - A `Live | Step` toggle at the top of Canvas. Entering Step sends one
     `inspectRun`; the extension answers `inspectResult` (all steps at once,
     so scrubbing never waits) or `inspectCancelled`, and `inspectStale` when
     the code changes (banner "Paused, code changed. Refresh to re-run").
   - Scrubber (◀ slider ▶, "step k / N", ←/→ Home/End), the current gate
     marked in the drawing (circuit-views.js hooks), the state panel
     (amplitudes, Bloch readouts and the 3D spheres of bloch-view.js).
   - `inspectStep { uri, line }` asks the extension to mark the step's line.
   - The mode is remembered per file (webview state) for the session.

   Parameters (V2 spec §7, "F4"): the parameter strip (param-strip.js, the same
   store as Analyze) sits above the scrubber. Each request carries the current
   `parameterValues`; a slider move re-runs /inspect 300 ms after the last
   change (latest wins) while the steps already shown stay on screen.

   The state machine is inspector-model.js. Three.js and bloch-view.js are
   loaded with import() on the first entry to Step mode, from the URIs the
   extension puts on <body> (data-three-uri, data-bloch-uri).

   Security: every value from the user's code or the server (circuit and
   qubit names, error messages, numbers) goes in through textContent.
   ========================================================================= */

(function () {
    'use strict';

    const vscode = window.vscode;
    const store = window.circuitStore;
    const M = window.InspectorModel;
    if (!store || !M || !document.getElementById('canvas-mode')) return;

    const SLOW_AFTER_MS = 2000;   // spec §4 (same as the Live pipeline)
    const RUNNER_HINT = 'docker compose --profile qiskit up -d qiskit-runner';
    const MINUS = '−';
    const NAMES_SHOWN = 10;
    const PURE = 0.9995;          // purity below this shows the "purity 0.50" caption

    // ── DOM helpers ────────────────────────────────────────────────────────
    const $ = id => document.getElementById(id);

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

    function icon(name, extra) {
        return el('i', { className: 'codicon codicon-' + name + (extra ? ' ' + extra : ''), attrs: { 'aria-hidden': 'true' } });
    }

    function show(node, on) {
        if (node) node.hidden = !on;
    }

    // ── Static elements (provider HTML) ────────────────────────────────────
    const liveBtn = $('canvas-mode-live');
    const stepBtn = $('canvas-mode-step');
    const paramsSlot = $('inspector-params');
    const paramStore = window.paramStore;
    const scrubber = $('inspector-scrubber');
    const prevBtn = $('inspector-prev');
    const nextBtn = $('inspector-next');
    const slider = $('inspector-slider');
    const stepLabel = $('inspector-step-label');
    const statusLine = $('inspector-status');
    const paused = $('inspector-paused');
    const pausedNote = $('inspector-paused-note');
    const pausedRefresh = $('inspector-paused-refresh');
    const panel = $('inspector-panel');

    // Panel sections, built once; their content is replaced on render.
    const errorBox = el('div', { className: 'inspector-error', attrs: { role: 'alert' } });
    const caption = el('div', { className: 'inspector-caption', attrs: { 'aria-live': 'polite' } });
    const notices = el('div', { className: 'inspector-notices' });
    const ampTitle = el('h3', { className: 'inspector-heading', text: 'Amplitudes' });
    const ampList = el('div', { className: 'amp-list' });
    const ampMore = el('div', { className: 'analyze-caption' });
    const ampOrder = el('div', { className: 'analyze-caption', text: 'Bit order: qₙ₋₁…q₀ (Qiskit, qubit 0 rightmost)' });
    const ampSection = el('section', { className: 'inspector-section' }, [ampTitle, ampList, ampMore, ampOrder]);
    const blochTitle = el('h3', { className: 'inspector-heading', text: 'Bloch spheres' });
    const pickerSelect = el('select', { className: 'select', attrs: { id: 'inspector-qubits', 'aria-label': 'Show qubits' } });
    const picker = el('label', { className: 'bloch-picker', attrs: { for: 'inspector-qubits' } }, [el('span', { text: 'Show qubits' }), pickerSelect]);
    const blochNotice = el('div', { className: 'analyze-note' });
    const blochGrid = el('div', { className: 'bloch-grid' });
    // The 3D view's single canvas lies over the grid inside this wrapper (bloch-view.js).
    const blochStage = el('div', { className: 'bloch-stage' }, [blochGrid]);
    const blochHint = el('div', { className: 'analyze-caption', text: 'Drag to rotate all spheres · double-click to reset' });
    const blochSection = el('section', { className: 'inspector-section' }, [blochTitle, picker, blochNotice, blochStage, blochHint]);
    if (panel) panel.append(errorBox, caption, notices, ampSection, blochSection);

    // ── Per-file state ─────────────────────────────────────────────────────
    const files = {};
    const persisted = readModes();
    let startedAt = { requestId: null, at: 0 };
    let slowTimer = null;
    let tickTimer = null;
    let slowFor = null;   // the request the slow timer belongs to
    let shownUri = null;

    function readModes() {
        try {
            const st = vscode.getState && vscode.getState();
            return (st && st.inspectorModes) || {};
        } catch { return {}; }
    }

    function saveModes() {
        try {
            const st = (vscode.getState && vscode.getState()) || {};
            const modes = {};
            Object.keys(files).forEach(uri => { if (files[uri].mode === 'step') modes[uri] = 'step'; });
            Object.keys(persisted).forEach(uri => { if (!files[uri]) modes[uri] = 'step'; });
            if (vscode.setState) vscode.setState(Object.assign({}, st, { inspectorModes: modes }));
        } catch { /* ignore */ }
    }

    function stateFor(uri) {
        if (!files[uri]) {
            files[uri] = M.initial();
            if (persisted[uri] === 'step') files[uri].mode = 'step';
        }
        return files[uri];
    }

    function activeUri() {
        const f = store.getActiveFile();
        return f && f.isQuantum ? f.uri : null;
    }

    function selectionAction(type) {
        const c = store.getSelectedCircuit();
        const sel = paramStore ? paramStore.selection() : null;
        const action = { type, circuit: c ? c.name : null, numQubits: c ? c.num_qubits : undefined };
        if (sel && c && sel.circuit === c.name) action.parameterValues = sel.values;
        return action;
    }

    function dispatch(uri, action) {
        if (!uri) return;
        const before = stateFor(uri);
        const { state, effects } = M.reduce(before, uri, action);
        files[uri] = state;
        effects.forEach(msg => vscode.postMessage(msg));
        if (state.requestId && state.requestId !== startedAt.requestId) startedAt = { requestId: state.requestId, at: Date.now() };
        if (before.mode !== state.mode) saveModes();
        if (uri === activeUri()) {
            armTimers(state);
            if (action.type === 'goto' || action.type === 'key' || action.type === 'gates') renderStep(state);
            else render();
        }
    }

    // ── Timers: "Still running… Ns [Cancel]" after 2s ──────────────────────
    function clearTimers() {
        clearTimeout(slowTimer);
        clearInterval(tickTimer);
        slowTimer = null;
        tickTimer = null;
        slowFor = null;
    }

    /** Arms the 2s timer for the request in flight (a newer request re-arms it); ticks while slow. */
    function armTimers(s) {
        if (s.status !== 'loading' && s.status !== 'slow') { clearTimers(); return; }
        if (s.status === 'slow') {
            clearTimeout(slowTimer);
            slowTimer = null;
            if (!tickTimer) tickTimer = setInterval(renderStatus, 1000);
            return;
        }
        if (slowFor === s.requestId) return;
        clearTimers();
        const id = slowFor = s.requestId;
        const wait = Math.max(0, SLOW_AFTER_MS - (Date.now() - startedAt.at));
        slowTimer = setTimeout(() => {
            slowTimer = null;
            dispatch(activeUri(), { type: 'slow', requestId: id });
        }, wait);
    }

    // ── Messages from the extension ────────────────────────────────────────
    window.addEventListener('message', event => {
        const msg = event.data;
        if (!msg || typeof msg.type !== 'string' || typeof msg.uri !== 'string') return;
        switch (msg.type) {
            case 'inspectResult': dispatch(msg.uri, { type: 'result', msg }); break;
            case 'inspectCancelled': dispatch(msg.uri, { type: 'cancelled', msg }); break;
            case 'inspectStale': dispatch(msg.uri, { type: 'stale', stale: !!msg.stale }); break;
        }
    });

    // Selection or active file changed (circuit-views.js).
    document.addEventListener('circuitSelectionChanged', ev => {
        const detail = ev.detail || {};
        if (detail.reason === 'file') {
            if (shownUri && shownUri !== detail.uri && files[shownUri]) {
                // The extension clears the mark on a file switch; post it again on return.
                files[shownUri] = M.reduce(files[shownUri], shownUri, { type: 'hidden' }).state;
            }
            clearTimers();
        }
        shownUri = detail.uri || null;
        const uri = activeUri();
        if (!uri || uri !== detail.uri) { render(); return; }
        const s = stateFor(uri);
        if (s.mode === 'step') {
            ensureBlochView();
            dispatch(uri, selectionAction('show'));
        } else {
            render();
        }
    });

    // The toggle's availability follows the extraction (no Canvas re-render from here).
    store.subscribe(() => renderToggle(activeUri() ? stateFor(activeUri()) : null));

    // ── Parameter strip (V2-F4) ────────────────────────────────────────────
    if (paramsSlot && window.ParamStrip) window.ParamStrip.mount(paramsSlot);
    if (paramStore) {
        // 300 ms after the last slider change (the store debounces): inspect again with the new values.
        // Only while Canvas is showing: a hidden Step view catches up when it is shown again.
        const rerunIfChanged = () => {
            const uri = activeUri();
            if (!uri || !store.hasCircuits() || !paramStore.isVisible('canvas')) return;
            const s = stateFor(uri);
            const sel = paramStore.selection();
            if (s.mode !== 'step' || !sel || sel.disabled || sel.circuit !== store.getSelectedName()) return;
            if (s.circuit !== sel.circuit || s.valuesKey === JSON.stringify(sel.values)) return;   // already for these values
            dispatch(uri, selectionAction('params'));
        };
        paramStore.onCommit(rerunIfChanged);
        paramStore.onVisible(rerunIfChanged);
    }

    // ── Toggle (radiogroup, ←/→ moves between the two) ─────────────────────
    function setMode(mode) {
        const uri = activeUri();
        if (!uri) return;
        const s = stateFor(uri);
        if (s.mode === mode) return;
        if (mode === 'step') {
            if (!store.hasCircuits()) return;
            ensureBlochView();
            dispatch(uri, selectionAction('enter'));
        } else {
            dispatch(uri, { type: 'leave' });
        }
    }

    [liveBtn, stepBtn].forEach(btn => {
        if (!btn) return;
        btn.addEventListener('click', () => setMode(btn.dataset.mode));
        btn.addEventListener('keydown', e => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
            e.preventDefault();
            const other = btn === liveBtn ? stepBtn : liveBtn;
            if (other.disabled) return;
            setMode(other.dataset.mode);
            other.focus();
        });
    });

    function renderToggle(s) {
        if (!liveBtn || !stepBtn) return;
        const step = !!s && s.mode === 'step';
        liveBtn.setAttribute('aria-checked', step ? 'false' : 'true');
        stepBtn.setAttribute('aria-checked', step ? 'true' : 'false');
        liveBtn.tabIndex = step ? -1 : 0;
        stepBtn.tabIndex = step ? 0 : -1;
        liveBtn.classList.toggle('is-on', !step);
        stepBtn.classList.toggle('is-on', step);
        stepBtn.disabled = !step && !store.hasCircuits();
        stepBtn.title = stepBtn.disabled ? 'Step mode needs an extracted circuit' : 'Step through the circuit one instruction at a time';
        renderTargetNote(step);
    }

    /** V2-F5: Step mode is always an ideal simulation; say so while a device is the Analyze target. */
    function renderTargetNote(step) {
        const note = $('inspector-target-note');
        if (note) note.hidden = !(step && window.targetStore && window.targetStore.isDevice());
    }
    if (window.targetStore) window.targetStore.onChange(() => renderToggle(activeUri() ? stateFor(activeUri()) : null));

    // ── Scrubber ───────────────────────────────────────────────────────────
    if (prevBtn) prevBtn.addEventListener('click', () => go(stateFor(activeUri()).current - 1));
    if (nextBtn) nextBtn.addEventListener('click', () => go(stateFor(activeUri()).current + 1));
    if (slider) slider.addEventListener('input', () => go(Number(slider.value)));
    if (scrubber) scrubber.addEventListener('keydown', e => {
        // The slider handles ←/→ itself (an input event follows); the buttons and Home/End come here.
        if (e.target === slider && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')) return;
        const uri = activeUri();
        if (!uri || M.stepForKey(stateFor(uri), e.key) === null) return;
        e.preventDefault();
        dispatch(uri, { type: 'key', key: e.key });
    });
    if (pausedRefresh) pausedRefresh.addEventListener('click', () => refresh(activeUri()));
    pickerSelect.addEventListener('change', () => dispatch(activeUri(), { type: 'window', start: Number(pickerSelect.value) }));

    function go(step) {
        const uri = activeUri();
        if (uri) dispatch(uri, { type: 'goto', step });
    }

    function refresh(uri) {
        if (!uri) return;
        ensureBlochView();
        dispatch(uri, selectionAction('refresh'));
    }

    // ── circuit-views.js hooks ─────────────────────────────────────────────
    store.registerStepMode({
        stepping: uri => !!files[uri] && files[uri].mode === 'step' || (!files[uri] && persisted[uri] === 'step'),
        drawing: uri => {
            const s = files[uri];
            return s && s.mode === 'step' && s.result && s.snapshot ? s.snapshot : null;
        },
        current: uri => (files[uri] ? M.currentIndices(files[uri]) : []),
        jump: (uri, indices) => dispatch(uri, { type: 'gates', indices }),
        refresh,
    });

    // ── Render ─────────────────────────────────────────────────────────────
    function render() {
        const uri = activeUri();
        const s = uri ? stateFor(uri) : null;
        renderToggle(s);
        const stepping = !!s && s.mode === 'step';
        show(panel, stepping);
        show(paramsSlot, stepping);   // the strip hides itself when the circuit has no parameters
        renderStatus();
        if (!stepping) {
            show(scrubber, false);
            show(paused, false);
            store.renderCanvas();
            return;
        }
        renderPanel(s);
        renderStep(s);
        store.renderCanvas();
    }

    function renderStatus() {
        const uri = activeUri();
        const s = uri ? stateFor(uri) : null;
        if (!statusLine) return;
        const stepping = !!s && s.mode === 'step';
        const isPaused = stepping && (s.status === 'paused' || (s.status === 'ready' && s.stale));
        show(paused, isPaused);
        if (pausedNote) {
            pausedNote.textContent = isPaused && s.note ? s.note : '';
            show(pausedNote, isPaused && !!s.note);
        }
        // Ticking "Still running… Ns": update the number in place so Cancel keeps focus.
        if (stepping && s.status === 'slow' && statusLine.dataset.state === 'slow') {
            const secs = statusLine.querySelector && statusLine.querySelector('.slow-secs');
            if (secs) { secs.textContent = slowText(); return; }
        }
        statusLine.replaceChildren();
        statusLine.dataset.state = stepping ? s.status : '';
        show(statusLine, stepping && s.status !== 'error' && s.status !== 'paused' && s.status !== 'idle');
        if (!stepping) return;
        switch (s.status) {
            case 'loading':
                statusLine.append(icon('loading', 'codicon-modifier-spin'), el('span', { text: 'Inspecting…' }));
                break;
            case 'slow': {
                const cancel = el('button', { className: 'link-btn', text: 'Cancel', attrs: { type: 'button' } });
                cancel.addEventListener('click', () => {
                    if (s.requestId) vscode.postMessage({ type: 'inspectCancel', requestId: s.requestId });
                });
                statusLine.append(icon('loading', 'codicon-modifier-spin'), el('span', { className: 'slow-secs', text: slowText() }), cancel);
                break;
            }
            case 'cancelled':
                statusLine.append(icon('debug-stop'), el('span', { text: 'Cancelled. Press Refresh to try again.' }));
                break;
            case 'ready': {
                const secs = s.elapsedMs !== null ? ' · computed in ' + (s.elapsedMs / 1000).toFixed(1) + 's' : '';
                statusLine.append(icon('debug-step-over'), el('span', { text: 'Step mode' + secs }));
                if (s.updating) statusLine.append(el('span', { text: '· Updating…' }));
                if (s.note && !s.stale) statusLine.append(el('span', { text: '· ' + s.note }));
                break;
            }
        }
    }

    function slowText() {
        return 'Still running… ' + Math.floor((Date.now() - startedAt.at) / 1000) + 's';
    }

    /** Everything that depends on the result (not on the current step). */
    function renderPanel(s) {
        const ready = !!s.result && (s.status === 'ready' || s.status === 'loading' || s.status === 'slow');
        renderError(s);
        show(caption, ready);
        show(ampSection, ready);
        show(blochSection, ready);
        notices.replaceChildren();
        show(notices, false);
        if (!ready) return;

        const r = s.result;
        const items = [];
        if (r.stoppedAt) {
            const where = Number.isInteger(r.stoppedAt.line) ? 'line ' + r.stoppedAt.line : 'instruction ' + (r.stoppedAt.index + 1);
            items.push('Inspector supports unitary prefixes only. Stopped at ' + where + ' (' + r.stoppedAt.name + ').');
        }
        if (r.truncated) {
            items.push('Truncated: showing the first ' + M.lastStep(s) + ' of ' + r.numInstructions + ' instructions.');
        }
        items.forEach(text => notices.appendChild(el('div', { className: 'inspector-notice' }, [icon('info'), el('span', { text })])));
        show(notices, items.length > 0);

        // Sphere picker: windows of 8 qubits.
        const n = r.numQubits || 0;
        const windows = M.sphereWindows(n);
        show(picker, windows.length > 1);
        if (windows.length > 1) {
            const key = windows.map(w => w.start).join(',');
            if (pickerSelect.dataset.key !== key) {
                pickerSelect.replaceChildren(...windows.map(w => el('option', { text: w.label, attrs: { value: String(w.start) } })));
                pickerSelect.dataset.key = key;
            }
            pickerSelect.value = String(s.window);
        }
        show(blochSection, ready && n > 0);
        buildBlochCells(s);
    }

    function renderError(s) {
        const on = s.status === 'error' && !!s.error;
        show(errorBox, on);
        errorBox.replaceChildren();
        if (!on) return;
        const err = s.error;
        let text = err.message;
        let hint = err.code === 'RUNNER_UNAVAILABLE' ? RUNNER_HINT : null;
        if (err.code === 'RUNNER_BUSY') text = 'Runner busy, try again.';
        const strip = paramStore ? paramStore.selection() : null;
        const namesOf = Array.isArray(err.parameters) && err.parameters.length ? err.parameters : null;
        if (err.code === 'UNBOUND_PARAMETERS' && namesOf && strip && namesOf.every(n => strip.names.includes(n))) {
            // Every one of them has a slider (V2-F4), so this can only be a race: say it plainly.
            hint = null;
        } else if (err.code === 'UNBOUND_PARAMETERS') {
            const names = namesOf;
            const list = names
                ? names.slice(0, NAMES_SHOWN).join(', ') + (names.length > NAMES_SHOWN ? ' and ' + (names.length - NAMES_SHOWN) + ' more' : '')
                : null;
            // A parameter without a slider (the extraction did not list it): say how to bind it in code.
            // The key is the parameter's name as a string, which assign_parameters accepts
            // whatever the user's Python variable is called.
            text = (list ? 'This circuit has unbound parameters: ' + list + '.' : text.replace(/\.?$/, '.'))
                + ' Assign values in code to step through it, for example:';
            hint = (s.circuit || 'qc') + '.assign_parameters({' + (names ? JSON.stringify(names[0]) + ': 0.5' : '…') + '})';
        }
        const retry = el('button', { className: 'link-btn', text: 'Try again', attrs: { type: 'button' } });
        retry.addEventListener('click', () => refresh(activeUri()));
        errorBox.append(el('div', { className: 'analyze-error' }, [icon('warning'), el('span', { text })]));
        if (hint) errorBox.appendChild(el('code', { className: 'error-hint', text: hint }));
        const sliderCovers = err.code === 'UNBOUND_PARAMETERS' && !!namesOf && !!strip && namesOf.every(n => strip.names.includes(n));
        if (err.code !== 'LIMIT_EXCEEDED' && (err.code !== 'UNBOUND_PARAMETERS' || sliderCovers)) errorBox.appendChild(retry);
    }

    /** Everything that changes with the current step: cheap, so scrubbing is instant. */
    function renderStep(s) {
        const ready = s.mode === 'step' && s.status === 'ready' && !!s.result;
        const last = M.lastStep(s);
        show(scrubber, ready);
        if (ready) {
            slider.max = String(last);
            slider.value = String(s.current);
            slider.setAttribute('aria-valuetext', M.stepLabel(s));
            prevBtn.disabled = s.current <= 0;
            nextBtn.disabled = s.current >= last;
            stepLabel.textContent = M.stepLabel(s);
        }
        store.highlightStep();
        if (!s.result || !(s.status === 'ready' || s.status === 'loading' || s.status === 'slow')) return;
        const step = s.result.steps[Math.min(s.current, last)];
        renderCaption(s, step);
        renderAmplitudes(step, s.result.numQubits || 0);
        renderBlochValues(s, step);
    }

    function renderCaption(s, step) {
        const labels = s.result.qubitLabels || [];
        if (!step.op) {
            caption.textContent = 'Initial state |' + '0'.repeat(s.result.numQubits || 0) + '⟩';
            return;
        }
        const qubits = (step.op.qubits || []).map(q => labels[q] || 'q_' + q).join(', ');
        const where = Number.isInteger(step.op.line) ? ' · line ' + step.op.line : '';
        caption.textContent = 'After ' + step.op.name + (qubits ? ' on ' + qubits : '') + where;
    }

    // ── Amplitudes ─────────────────────────────────────────────────────────
    function round3(x) {
        const r = Math.round(Number(x) * 1000) / 1000;
        return r === 0 ? 0 : r;
    }

    /** `re+im·i` with 3 decimals, e.g. 0.707, −0.5i, 0.354−0.354i. */
    function formatComplex(re, im) {
        const r = round3(re);
        const i = round3(im);
        const abs = x => Math.abs(x).toFixed(3);
        if (i === 0) return (r < 0 ? MINUS : '') + abs(r);
        if (r === 0) return (i < 0 ? MINUS : '') + abs(i) + 'i';
        return (r < 0 ? MINUS : '') + abs(r) + (i < 0 ? MINUS : '+') + abs(i) + 'i';
    }

    function formatPercent(p) {
        const pct = Number(p) * 100;
        if (!(pct > 0)) return '0%';
        if (pct < 0.1) return '<0.1%';
        const r = Math.round(pct * 10) / 10;
        return (Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)) + '%';
    }

    function renderAmplitudes(step, n) {
        const amps = Array.isArray(step.amplitudes) ? step.amplitudes : [];
        ampList.replaceChildren(...amps.map(a => {
            const fill = el('span', { className: 'bar-fill' });
            fill.style.width = (Math.max(0, Math.min(1, Number(a.probability) || 0)) * 100).toFixed(2) + '%';
            return el('div', { className: 'amp-row' }, [
                el('span', { className: 'amp-basis', text: '|' + a.basis + '⟩' }),
                el('span', { className: 'bar-track' }, [fill]),
                el('span', { className: 'amp-value', text: formatComplex(a.re, a.im) }),
                el('span', { className: 'amp-pct', text: formatPercent(a.probability) }),
            ]);
        }));
        const more = Math.max(0, (Number(step.totalNonZero) || 0) - amps.length);
        ampMore.textContent = more ? '+' + more + ' more basis ' + (more === 1 ? 'state' : 'states') + ' (top ' + amps.length + ' shown)' : '';
        show(ampMore, more > 0);
        show(ampOrder, n > 1);
    }

    // ── Bloch section ──────────────────────────────────────────────────────
    const bloch = { key: null, cells: [], view: null, loading: false, failed: null };

    function shownQubits(s) {
        const n = s.result ? s.result.numQubits || 0 : 0;
        const start = Math.min(s.window, Math.max(0, n - 1));
        const out = [];
        for (let q = start; q < Math.min(n, start + M.SPHERE_WINDOW); q++) out.push(q);
        return out;
    }

    function buildBlochCells(s) {
        const qubits = shownQubits(s);
        const labels = s.result.qubitLabels || [];
        const key = qubits.map(q => q + ':' + (labels[q] || '')).join('|');
        if (key === bloch.key) return;
        bloch.key = key;
        bloch.cells = qubits.map(q => {
            const slot = el('div', { className: 'bloch-slot', attrs: { 'aria-hidden': 'true' } });
            const name = el('div', { className: 'bloch-name', text: labels[q] || 'q_' + q });
            const values = {};
            const readout = el('dl', { className: 'bloch-readout' }, ['x', 'y', 'z', 'θ', 'φ'].map(k => {
                values[k] = el('dd', { text: '—' });
                return el('div', { className: 'bloch-value' }, [el('dt', { text: k }), values[k]]);
            }));
            const purity = el('div', { className: 'bloch-purity' });
            const cell = el('div', { className: 'bloch-cell', attrs: { role: 'group' } }, [slot, name, readout, purity]);
            return { q, cell, slot, values, purity, label: labels[q] || 'q_' + q };
        });
        blochGrid.replaceChildren(...bloch.cells.map(c => c.cell));
        if (bloch.view) bloch.view.setSlots(bloch.cells.map(c => c.slot));
    }

    function fmtCoord(v) {
        const r = round3(v);
        return (r < 0 ? MINUS : '') + Math.abs(r).toFixed(3);
    }

    function fmtAngle(rad) {
        const deg = Math.round(rad * 1800 / Math.PI) / 10;
        return (Number.isInteger(deg) ? deg.toFixed(0) : deg.toFixed(1)) + '°';
    }

    /** θ (from +z) and φ (from +x towards +y) of a Bloch vector, or null where undefined. */
    function angles(b) {
        const len = Math.sqrt(b.x * b.x + b.y * b.y + b.z * b.z);
        if (len < 1e-6) return { theta: null, phi: null };
        const theta = Math.acos(Math.max(-1, Math.min(1, b.z / len)));
        const rho = Math.sqrt(b.x * b.x + b.y * b.y);
        let phi = rho < 1e-6 ? null : Math.atan2(b.y, b.x);
        if (phi !== null && phi < 0) phi += 2 * Math.PI;
        return { theta, phi };
    }

    function renderBlochValues(s, step) {
        const vectors = [];
        bloch.cells.forEach(c => {
            const b = (step.bloch || [])[c.q] || { x: 0, y: 0, z: 0, purity: 1 };
            const a = angles(b);
            c.values.x.textContent = fmtCoord(b.x);
            c.values.y.textContent = fmtCoord(b.y);
            c.values.z.textContent = fmtCoord(b.z);
            c.values['θ'].textContent = a.theta === null ? '—' : fmtAngle(a.theta);
            c.values['φ'].textContent = a.phi === null ? '—' : fmtAngle(a.phi);
            const mixed = Number(b.purity) < PURE;
            c.purity.textContent = mixed ? 'purity ' + Number(b.purity).toFixed(2) : '';
            c.purity.classList.toggle('is-empty', !mixed);
            c.cell.setAttribute('aria-label', 'Qubit ' + c.label + ': x ' + fmtCoord(b.x) + ', y ' + fmtCoord(b.y) + ', z ' + fmtCoord(b.z)
                + ', θ ' + c.values['θ'].textContent + ', φ ' + c.values['φ'].textContent
                + (mixed ? ', purity ' + Number(b.purity).toFixed(2) : ''));
            vectors.push(b);
        });
        blochStage.classList.toggle('is-3d', !!bloch.view);
        if (bloch.view) {
            bloch.view.setVectors(vectors);
            bloch.view.render();
        }
        const notice = bloch.failed === 'webgl'
            ? '3D view unavailable (WebGL is off), so only the numbers are shown.'
            : bloch.failed === 'load' ? 'The 3D view could not be loaded, so only the numbers are shown.' : '';
        blochNotice.textContent = notice;
        show(blochNotice, !!notice);
        show(blochHint, !!bloch.view);
    }

    /** Loads Three.js + bloch-view.js once, on the first entry to Step mode. */
    function ensureBlochView() {
        if (bloch.view || bloch.loading || bloch.failed) return;
        const body = document.body || {};
        const data = body.dataset || {};
        if (!data.threeUri || !data.blochUri) { bloch.failed = 'load'; return; }
        bloch.loading = true;
        Promise.all([import(data.threeUri), import(data.blochUri)]).then(([THREE, mod]) => {
            const view = mod.createBlochView(THREE, blochStage);
            if (!view) { bloch.failed = 'webgl'; return; }
            view.onLost(() => { bloch.view = null; bloch.failed = 'webgl'; render(); });
            bloch.view = view;
            view.setSlots(bloch.cells.map(c => c.slot));
        }).catch(err => {
            console.error('Quantum Studio: could not load the 3D Bloch view', err);
            bloch.failed = 'load';
        }).finally(() => {
            bloch.loading = false;
            render();
        });
    }

    // Canvas became visible again: the spheres may have been laid out while hidden.
    document.addEventListener('tabChanged', ev => {
        if (ev.detail && ev.detail.viewId === 'canvas' && bloch.view) bloch.view.render();
    });

    // Restore: a file left in Step mode in this session (webview state) asks again once it is shown.
    if (activeUri() && stateFor(activeUri()).mode === 'step') ensureBlochView();
    render();
})();
