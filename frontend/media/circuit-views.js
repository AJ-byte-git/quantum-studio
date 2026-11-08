/* =========================================================================
   circuit-views.js: Monitor (spec §3) and Canvas (spec §4) on one shared
   circuit store, plus the shared circuit selection used by Analyze (§5).

   Hooks for analyze.js (Session C):
     window.circuitStore.getActiveFile()       → activeFile payload or null
     window.circuitStore.getEntry(uri?)        → per-file entry (default: active file)
     window.circuitStore.getSelectedName()     → selected circuit name or null
     window.circuitStore.getSelectedCircuit()  → CircuitMetadata or null
     window.circuitStore.hasCircuits()         → true once the active file has ≥1 extracted circuit
     window.circuitStore.select(name)          → change the shared selection
     window.circuitStore.mountSelector(el)     → render the shared selector into el (shown when >1 circuit)
     window.circuitStore.subscribe(fn)         → fn(state) after every render; returns unsubscribe
   DOM event (on document): 'circuitSelectionChanged', detail { uri, name, circuit, reason }
     reason: 'user' | 'auto' (re-extraction changed it) | 'file' (active file changed)

   Security: circuit names, error messages and textDraw are user-derived and
   are only ever inserted with textContent.
   ========================================================================= */

(function () {
    'use strict';

    const vscode = window.vscode;
    const SLOW_AFTER_MS = 2000;   // spec §4 step 4
    const COPIED_MS = 1500;       // spec §4 "Copy"
    const DEPTH_WARNING = 50;     // spec §3 diagnostics
    const RUNNER_HINT = 'docker compose --profile qiskit up -d qiskit-runner';

    // ── Store ──────────────────────────────────────────────────────────────
    // status ∈ 'idle' | 'loading' | 'slow' | 'live' | 'stale' | 'cancelled' | 'error'
    const state = {
        activeFile: null,
        files: {},
        selected: {},
    };
    /** `${uri}\n${name}` of large circuits the user chose to draw anyway. */
    const revealed = new Set();
    const subscribers = new Set();
    const selectorSlots = new Set();

    let slowTimer = null;
    let tickTimer = null;
    let copiedTimer = null;

    function entryFor(uri) {
        if (!uri) return null;
        if (!state.files[uri]) {
            state.files[uri] = {
                circuits: [], lastValidAt: null, elapsedMs: null, status: 'idle',
                error: null, code: null, requestId: null, startedAt: null,
            };
        }
        return state.files[uri];
    }

    function activeUri() {
        return state.activeFile && state.activeFile.isQuantum ? state.activeFile.uri : null;
    }

    function activeEntry() {
        const uri = activeUri();
        return uri ? entryFor(uri) : null;
    }

    function selectedName(uri) {
        return (uri && state.selected[uri]) || null;
    }

    function selectedCircuit(uri) {
        const e = uri ? state.files[uri] : null;
        const name = selectedName(uri);
        return (e && name && e.circuits.find(c => c.name === name)) || null;
    }

    function emitSelection(uri, reason) {
        document.dispatchEvent(new CustomEvent('circuitSelectionChanged', {
            detail: { uri, name: selectedName(uri), circuit: selectedCircuit(uri), reason },
        }));
    }

    /** Keep the selection if the name still exists, otherwise use the last circuit (spec §3). */
    function reconcileSelection(uri) {
        const e = state.files[uri];
        const names = e ? e.circuits.map(c => c.name) : [];
        const prev = state.selected[uri] || null;
        const next = names.includes(prev) ? prev : (names[names.length - 1] || null);
        state.selected[uri] = next;
        return prev !== next;
    }

    // ── Timers (slow state + elapsed ticker), active file only ─────────────
    function clearTimers() {
        clearTimeout(slowTimer);
        clearInterval(tickTimer);
        slowTimer = null;
        tickTimer = null;
    }

    function armTimers(entry) {
        clearTimers();
        if (!entry || (entry.status !== 'loading' && entry.status !== 'slow') || !entry.startedAt) return;
        const goSlow = () => {
            entry.status = 'slow';
            render();
            tickTimer = setInterval(renderStatusOnly, 1000);
        };
        const wait = SLOW_AFTER_MS - (Date.now() - entry.startedAt);
        if (wait <= 0) goSlow(); else slowTimer = setTimeout(goSlow, wait);
    }

    // ── Messages from the extension (handoff §6.6) ─────────────────────────
    window.addEventListener('message', event => {
        const msg = event.data;
        if (!msg || typeof msg.type !== 'string') return;
        switch (msg.type) {
            case 'activeFile': onActiveFile(msg); break;
            case 'extractStart': onExtractStart(msg); break;
            case 'extractResult': onExtractTerminal(msg, e => {
                e.circuits = Array.isArray(msg.circuits) ? msg.circuits : [];
                e.lastValidAt = Date.now();
                e.elapsedMs = typeof msg.elapsedMs === 'number' ? msg.elapsedMs : null;
                e.status = 'live';
                e.error = null;
                e.code = null;
            }); break;
            case 'extractError': onExtractTerminal(msg, e => {
                e.error = msg.error || 'Circuit extraction failed.';
                e.code = msg.code || null;
                e.status = e.circuits.length ? 'stale' : 'error';
            }); break;
            case 'extractCancelled': onExtractTerminal(msg, e => {
                e.status = 'cancelled';
            }); break;
        }
    });

    function onActiveFile(msg) {
        const prevUri = activeUri();
        state.activeFile = {
            uri: msg.uri || null,
            fileName: msg.fileName || '',
            isQuantum: !!msg.isQuantum,
            framework: msg.framework || null,
            config: msg.config || { maxQubits: 25, maxGates: 100 },
        };
        const uri = activeUri();
        if (uri) reconcileSelection(uri);
        clearTimers();
        armTimers(activeEntry());
        render();
        if (uri !== prevUri) emitSelection(uri, 'file');
    }

    function onExtractStart(msg) {
        const e = entryFor(msg.uri);
        if (!e) return;
        e.requestId = msg.requestId;
        e.startedAt = Date.now();
        e.status = 'loading';
        if (msg.uri === activeUri()) {
            armTimers(e);
            render();
        }
    }

    // Results for other files are stored (never rendered) so that switching
    // back to a file whose request finished in the background shows it.
    function onExtractTerminal(msg, apply) {
        const e = entryFor(msg.uri);
        if (!e) return;
        if (e.requestId !== null && msg.requestId !== e.requestId) return; // older request
        apply(e);
        e.startedAt = null;
        const changed = reconcileSelection(msg.uri);
        if (msg.uri === activeUri()) {
            clearTimers();
            render();
            if (changed) emitSelection(msg.uri, 'auto');
        }
    }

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

    function plural(n, one, many) {
        return n === 1 ? one : many;
    }

    // ── Shared selector ────────────────────────────────────────────────────
    function renderSelector(slot) {
        const uri = activeUri();
        const e = activeEntry();
        const circuits = e ? e.circuits : [];
        slot.replaceChildren();
        slot.classList.add('circuit-selector');
        if (!uri || circuits.length <= 1) {
            slot.hidden = true;
            return;
        }
        slot.hidden = false;
        const select = el('select', { className: 'select', attrs: { 'aria-label': 'Circuit' } });
        circuits.forEach(c => select.appendChild(el('option', { text: c.name, attrs: { value: c.name } })));
        select.value = selectedName(uri) || '';
        select.addEventListener('change', () => selectCircuit(select.value));
        slot.appendChild(select);
    }

    function selectCircuit(name) {
        const uri = activeUri();
        const e = activeEntry();
        if (!uri || !e || !e.circuits.some(c => c.name === name)) return;
        if (state.selected[uri] === name) return;
        state.selected[uri] = name;
        render();
        emitSelection(uri, 'user');
    }

    // ── Render: everything ─────────────────────────────────────────────────
    function render() {
        renderMonitor();
        renderCanvas();
        renderAnalyzeShell();
        document.querySelectorAll('[data-circuit-selector]').forEach(renderSelector);
        selectorSlots.forEach(slot => { if (slot.isConnected) renderSelector(slot); else selectorSlots.delete(slot); });
        subscribers.forEach(fn => { try { fn(state); } catch (err) { console.error(err); } });
    }

    function renderStatusOnly() {
        renderCanvasStatus(activeEntry());
    }

    // ── Monitor (spec §3) ──────────────────────────────────────────────────
    function renderMonitor() {
        const uri = activeUri();
        const e = activeEntry();
        show($('monitor-empty'), !uri);
        show($('monitor-main'), !!uri);
        if (!uri || !e) return;

        // Header: file name + framework badge + status dot
        $('monitor-file').textContent = state.activeFile.fileName || '';
        $('monitor-file').title = state.activeFile.fileName || '';
        $('monitor-badge').textContent = state.activeFile.framework === 'cirq' ? 'Cirq' : 'Qiskit';
        const dot = $('monitor-dot');
        dot.classList.toggle('is-live', e.status === 'live');
        dot.classList.toggle('is-warn', e.status === 'stale' || e.status === 'cancelled');
        dot.title = statusWord(e.status);

        const has = e.circuits.length > 0;
        const busy = e.status === 'idle' || e.status === 'loading' || e.status === 'slow';
        show($('monitor-loading'), !has && busy);
        renderErrorBox('monitor', !has && (e.status === 'error' || e.status === 'cancelled') ? e : null);

        const stale = $('monitor-stale');
        show(stale, has && e.status === 'stale');
        stale.title = e.status === 'stale' ? staleTitle(e) : '';

        show($('monitor-body'), has);
        if (!has) return;

        const c = selectedCircuit(uri) || e.circuits[e.circuits.length - 1];
        $('m-qubits').textContent = String(c.num_qubits ?? '—');
        $('m-gates').textContent = String(c.num_gates ?? '—');
        $('m-depth').textContent = String(c.depth ?? '—');
        $('m-tcount').textContent = String(c.tCount ?? '—');
        $('m-twoq').textContent = String(c.twoQubitGates ?? '—');
        $('monitor-count').textContent = String(e.circuits.length);

        // Diagnostics card (hidden when empty)
        const list = $('monitor-diagnostics-list');
        list.replaceChildren();
        const unused = Array.isArray(c.unusedQubits) ? c.unusedQubits : [];
        if (unused.length) {
            list.appendChild(diagnostic(unused.length === 1
                ? 'Qubit ' + unused[0] + ' unused'
                : 'Qubits ' + unused.join(', ') + ' unused'));
        }
        if (typeof c.depth === 'number' && c.depth > DEPTH_WARNING) {
            list.appendChild(diagnostic('Depth ' + c.depth + ' — may be slow to simulate'));
        }
        show($('monitor-diagnostics'), list.childElementCount > 0);
    }

    function diagnostic(text) {
        return el('li', { className: 'diagnostic' }, [icon('warning'), el('span', { text })]);
    }

    /**
     * Tooltip of the "Showing last valid state" banner. RUNNER_BUSY is transient
     * (V2 spec §2.5): the last valid state stays, and the next edit retries.
     */
    function staleTitle(e) {
        return e.code === 'RUNNER_BUSY' ? 'Runner busy' : (e.error || '');
    }

    function statusWord(status) {
        return ({ live: 'Live', stale: 'Showing last valid state', cancelled: 'Cancelled',
            loading: 'Updating…', slow: 'Still running…', error: 'Error', idle: '' })[status] || '';
    }

    /** Error with no previous valid result: message, plus the runner hint for RUNNER_UNAVAILABLE. */
    function renderErrorBox(prefix, e) {
        const box = $(prefix + '-error');
        show(box, !!e);
        if (!e) return;
        $(prefix + '-error-text').textContent = e.status === 'cancelled'
            ? 'Cancelled. Edit the file or press Refresh to try again.'
            : (e.error || 'Circuit extraction failed.');
        const hint = $(prefix + '-error-hint');
        show(hint, e.status === 'error' && e.code === 'RUNNER_UNAVAILABLE');
        hint.textContent = RUNNER_HINT;
    }

    // ── Canvas (spec §4) ───────────────────────────────────────────────────
    function renderCanvas() {
        const uri = activeUri();
        const e = activeEntry();
        show($('canvas-empty'), !uri);
        show($('canvas-main'), !!uri);
        if (!uri || !e) return;

        const has = e.circuits.length > 0;
        renderErrorBox('canvas', !has && e.status === 'error' ? e : null);

        const c = has ? (selectedCircuit(uri) || e.circuits[e.circuits.length - 1]) : null;
        const cfg = state.activeFile.config || {};
        const maxQ = typeof cfg.maxQubits === 'number' ? cfg.maxQubits : 25;
        const maxG = typeof cfg.maxGates === 'number' ? cfg.maxGates : 100;
        const isLarge = !!c && (c.num_qubits > maxQ || c.num_gates > maxG);
        const key = c ? uri + '\n' + c.name : '';
        const gated = isLarge && !revealed.has(key);

        // Large-circuit gate: placeholder + [Show drawing] (no new request)
        show($('canvas-large'), !!c && gated);
        if (c && gated) {
            $('canvas-large-text').textContent = 'Large circuit (' + c.num_qubits + ' ' + plural(c.num_qubits, 'qubit', 'qubits')
                + ' · ' + c.num_gates + ' ' + plural(c.num_gates, 'gate', 'gates') + ')';
        }

        const drawing = $('canvas-drawing');
        const showDrawing = !!c && !gated;
        show($('canvas-drawing-wrap'), showDrawing);
        if (showDrawing) {
            drawing.textContent = c.textDraw || 'No drawing available for this circuit.';
            drawing.classList.toggle('is-placeholder', !c.textDraw);
        } else {
            drawing.textContent = '';
        }

        const copyBtn = $('canvas-copy');
        if (!copiedTimer) copyBtn.disabled = !(c && c.textDraw);
        renderCanvasStatus(e);
    }

    /** Status line state machine (spec §4 "Status Line States"). Stale replaces the line. */
    function renderCanvasStatus(e) {
        const line = $('canvas-status');
        const stale = $('canvas-stale');
        if (!line || !stale) return;
        // Ticking "Still running… Ns": update the number in place so the
        // Cancel button keeps keyboard focus.
        if (e && e.status === 'slow' && line.dataset.state === 'slow') {
            const secsEl = line.querySelector('.slow-secs');
            if (secsEl) secsEl.textContent = slowText(e);
            return;
        }
        line.replaceChildren();
        line.dataset.state = e ? e.status : '';
        if (!e) return;

        const isStale = e.status === 'stale';
        show(stale, isStale);
        stale.title = isStale ? staleTitle(e) : '';
        show(line, !isStale);

        switch (e.status) {
            case 'live': {
                const secs = e.elapsedMs !== null ? (e.elapsedMs / 1000).toFixed(1) + 's' : '';
                line.append(el('span', { className: 'status-live' }, [icon('circle-filled')]),
                    el('span', { text: secs ? 'Live · updated in ' + secs : 'Live' }));
                break;
            }
            case 'idle':
            case 'loading':
                line.append(icon('loading', 'codicon-modifier-spin'), el('span', { text: 'Updating…' }));
                break;
            case 'slow': {
                const cancel = el('button', { className: 'link-btn', text: 'Cancel', attrs: { type: 'button' } });
                cancel.addEventListener('click', () => {
                    if (e.requestId !== null) vscode.postMessage({ type: 'extractCancel', requestId: e.requestId });
                });
                line.append(icon('loading', 'codicon-modifier-spin'), el('span', { className: 'slow-secs', text: slowText(e) }), cancel);
                break;
            }
            case 'cancelled':
                line.append(icon('debug-stop'), el('span', { text: e.circuits.length ? 'Cancelled · showing last valid state' : 'Cancelled' }));
                break;
            case 'error':
                // Error text is shown in the error box above.
                break;
        }
    }

    function slowText(e) {
        const secs = e.startedAt ? Math.floor((Date.now() - e.startedAt) / 1000) : 0;
        return 'Still running… ' + secs + 's';
    }

    // ── Analyze shell: empty state vs Session C's content ──────────────────
    function renderAnalyzeShell() {
        const uri = activeUri();
        show($('analyze-empty'), !uri);
        show($('analyze-content'), !!uri);
    }

    // ── Canvas actions ─────────────────────────────────────────────────────
    function wireCanvas() {
        const copyBtn = $('canvas-copy');
        const refreshBtn = $('canvas-refresh');
        const showBtn = $('canvas-show-drawing');

        if (copyBtn) copyBtn.addEventListener('click', () => {
            const c = selectedCircuit(activeUri());
            if (!c || !c.textDraw) return;
            copyText(c.textDraw).then(() => {
                const label = $('canvas-copy-label');
                label.textContent = 'Copied';
                clearTimeout(copiedTimer);
                copiedTimer = setTimeout(() => {
                    copiedTimer = null;
                    label.textContent = 'Copy';
                    renderCanvas();
                }, COPIED_MS);
            }).catch(err => console.error('Copy failed', err));
        });

        if (refreshBtn) refreshBtn.addEventListener('click', () => {
            vscode.postMessage({ type: 'extractRefresh' });
        });

        if (showBtn) showBtn.addEventListener('click', () => {
            const uri = activeUri();
            const c = selectedCircuit(uri);
            if (!c) return;
            revealed.add(uri + '\n' + c.name);
            renderCanvas();
        });
    }

    function copyText(text) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            return navigator.clipboard.writeText(text);
        }
        return new Promise((resolve, reject) => {
            const ta = document.createElement('textarea');
            ta.value = text;
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            ta.remove();
            if (ok) resolve(); else reject(new Error('execCommand copy failed'));
        });
    }

    // ── Public store API (for analyze.js) ──────────────────────────────────
    window.circuitStore = {
        getActiveFile: () => state.activeFile,
        getEntry: uri => (uri ? state.files[uri] : activeEntry()) || null,
        getSelectedName: () => selectedName(activeUri()),
        getSelectedCircuit: () => selectedCircuit(activeUri()),
        hasCircuits: () => { const e = activeEntry(); return !!e && e.circuits.length > 0; },
        select: selectCircuit,
        mountSelector: slot => { if (slot) { selectorSlots.add(slot); renderSelector(slot); } },
        subscribe: fn => { subscribers.add(fn); return () => subscribers.delete(fn); },
    };

    wireCanvas();
    render();
})();
