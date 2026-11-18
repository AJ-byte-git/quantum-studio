/* =========================================================================
   circuit-views.js: Monitor (spec §3) and Canvas (spec §4) on one shared
   circuit store, plus the shared circuit selection used by Analyze (§5).

   Hooks for analyze.js (Session C):
     window.circuitStore.getActiveFile()       → activeFile payload or null
     window.circuitStore.getEntry(uri?)        → per-file entry (default: active file)
     window.circuitStore.getSelectedName()     → selected circuit name or null
     window.circuitStore.getSelectedCircuit()  → CircuitMetadata or null
     window.circuitStore.hasCircuits()         → true once the active file has ≥1 extracted circuit
     window.circuitStore.getCircuitNames()     → the active file's circuit names, in file order (Compare card, V2-F6)
     window.circuitStore.select(name)          → change the shared selection
     window.circuitStore.mountSelector(el)     → render the shared selector into el (shown when >1 circuit)
     window.circuitStore.subscribe(fn)         → fn(state) after every render; returns unsubscribe
   DOM event (on document): 'circuitSelectionChanged', detail { uri, name, circuit, reason }
     reason: 'user' | 'auto' (re-extraction changed it) | 'file' (active file changed)

   Hooks for inspector.js (Canvas Step mode, V2 spec §4, "F1"):
     window.circuitStore.registerStepMode(hooks) → hooks = {
         stepping(uri)        Step mode is on: the Live status line is hidden, Refresh is the inspector's
         drawing(uri)         the inspected circuit to draw instead of the live one, or null (Live drawing)
         current(uri)         instruction indices of the current step (marked .is-step)
         jump(uri, indices)   a gate span of the drawn snapshot was clicked
         refresh(uri) }       the Canvas Refresh button in Step mode
     window.circuitStore.renderCanvas()        re-render Canvas (drawing, highlight, status)
     window.circuitStore.highlightStep()       re-apply only the highlight (a step change)

   Line mapping (V2 spec §5, "F2"): the Canvas drawing is built from text
   nodes plus <span>s taken from the circuit's `drawingMap`. The extension
   posts `cursorLine` (Canvas highlights the instructions from that line);
   a click on a mapped gate posts `revealLine`; selection changes post
   `circuitSelected` (the extension draws the gutter hints for it). A cursor
   on a line inside a control-flow block (`bodyLines`) highlights the block.

   Diagnostics (V2 spec §6, "F3"): the Monitor card lists the selected
   circuit's `diagnostics` from the runner; the extension posts
   `diagnosticsConfig` ({ enabled, disabledRules }) from the settings, and a
   click on an entry with a line posts `revealLine`.

   Security: circuit names, error messages and textDraw are user-derived and
   are only ever inserted with textContent / text nodes.
   ========================================================================= */

(function () {
    'use strict';

    const vscode = window.vscode;
    const SLOW_AFTER_MS = 2000;   // spec §4 step 4
    const COPIED_MS = 1500;       // spec §4 "Copy"
    const RUNNER_HINT = 'docker compose --profile qiskit up -d qiskit-runner';

    // ── Store ──────────────────────────────────────────────────────────────
    // status ∈ 'idle' | 'loading' | 'slow' | 'live' | 'stale' | 'cancelled' | 'error'
    const state = {
        activeFile: null,
        files: {},
        selected: {},
        /** Cursor line (1-based) per file URI, or null: what Canvas highlights (V2 F2). */
        cursor: {},
        /** Settings mirrored from the extension (`diagnosticsConfig`). */
        diagnostics: { enabled: true, disabledRules: [] },
    };
    /** `${uri}\n${name}` of large circuits the user chose to draw anyway. */
    const revealed = new Set();
    const subscribers = new Set();
    const selectorSlots = new Set();

    let slowTimer = null;
    let tickTimer = null;
    let copiedTimer = null;
    /** Canvas Step mode hooks from inspector.js (V2 F1), or null. */
    let stepMode = null;

    function isStepping(uri) {
        return !!(stepMode && uri && stepMode.stepping(uri));
    }

    /** In Step mode with a result: the inspected circuit (its drawing matches the steps). */
    function stepDrawing(uri) {
        return isStepping(uri) ? (stepMode.drawing(uri) || null) : null;
    }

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
        if (uri) vscode.postMessage({ type: 'circuitSelected', uri, name: selectedName(uri) });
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
            case 'cursorLine': onCursorLine(msg); break;
            case 'diagnosticsConfig': onDiagnosticsConfig(msg); break;
        }
    });

    function onDiagnosticsConfig(msg) {
        state.diagnostics = {
            enabled: msg.enabled !== false,
            disabledRules: Array.isArray(msg.disabledRules) ? msg.disabledRules.filter(r => typeof r === 'string') : [],
        };
        render();
    }

    /** The extension sends null whenever the shown extraction no longer matches the document. */
    function onCursorLine(msg) {
        if (typeof msg.uri !== 'string') return;
        state.cursor[msg.uri] = Number.isInteger(msg.line) ? msg.line : null;
        if (msg.uri === activeUri()) applyHighlight();
    }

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
    const SELECTOR_TITLE = 'Monitor, Canvas and Analyze show the circuit chosen here';
    /** One id per selector slot (several slots exist), so each <label for> finds its own <select>. */
    const selectorIds = new WeakMap();
    let selectorSeq = 0;

    function selectorId(slot) {
        let id = selectorIds.get(slot);
        if (!id) {
            id = 'circuit-select-' + (++selectorSeq);
            selectorIds.set(slot, id);
        }
        return id;
    }

    /** Spec §3 "Circuit Selector": "Choose circuit · N in this file" above the dropdown; hidden with ≤ 1 circuit. */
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
        const id = selectorId(slot);
        const label = el('label', { className: 'circuit-selector-label', text: 'Choose circuit', attrs: { for: id } }, [
            el('span', { className: 'circuit-selector-count', text: ' · ' + circuits.length + ' in this file' }),
        ]);
        const select = el('select', { className: 'select', title: SELECTOR_TITLE, attrs: { id } });
        circuits.forEach(c => select.appendChild(el('option', { text: c.name, attrs: { value: c.name } })));
        select.value = selectedName(uri) || '';
        select.addEventListener('change', () => selectCircuit(select.value));
        slot.append(label, select);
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

        renderDiagnostics(uri, c);
    }

    /** The runner's diagnostics for the selected circuit (V2 spec §6). Hidden when empty or switched off. */
    function renderDiagnostics(uri, c) {
        const list = $('monitor-diagnostics-list');
        list.replaceChildren();
        const muted = state.diagnostics.disabledRules;
        const items = state.diagnostics.enabled && Array.isArray(c.diagnostics)
            ? c.diagnostics.filter(d => d && typeof d.message === 'string' && !muted.includes(d.rule))
            : [];
        items.forEach(d => list.appendChild(diagnosticItem(uri, d)));
        show($('monitor-diagnostics'), items.length > 0);
    }

    const SEVERITY_ICON = { error: 'error', warning: 'warning', info: 'info' };

    /** One entry: severity icon + message; with a line it is a button that reveals the line. */
    function diagnosticItem(uri, d) {
        const severity = SEVERITY_ICON[d.severity] ? d.severity : 'info';
        const li = el('li', { className: 'diagnostic is-' + severity });
        const body = [icon(SEVERITY_ICON[severity]), el('span', { className: 'diagnostic-text', text: d.message })];
        if (Number.isInteger(d.line) && d.line > 0) {
            body.push(el('span', { className: 'diagnostic-line', text: 'Line ' + d.line }));
            const button = el('button', { className: 'diagnostic-link', title: 'Go to line ' + d.line, attrs: { type: 'button' } }, body);
            button.addEventListener('click', () => vscode.postMessage({ type: 'revealLine', uri, line: d.line }));
            li.appendChild(button);
        } else {
            body.forEach(node => li.appendChild(node));
        }
        return li;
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
        const snapshot = stepDrawing(uri);
        renderErrorBox('canvas', !has && !snapshot && e.status === 'error' ? e : null);

        // Step mode draws the circuit that was inspected, not the latest extraction (V2 F1).
        const c = snapshot || (has ? (selectedCircuit(uri) || e.circuits[e.circuits.length - 1]) : null);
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
            renderDrawing(drawing, c);
        } else {
            drawing.textContent = '';
            drawn = null;
        }

        const copyBtn = $('canvas-copy');
        if (!copiedTimer) copyBtn.disabled = !(c && c.textDraw);
        $('canvas-drawing-wrap').classList.toggle('is-stepping', !!snapshot);
        renderCanvasStatus(e);
    }

    /** Status line state machine (spec §4 "Status Line States"). Stale replaces the line. */
    function renderCanvasStatus(e) {
        const line = $('canvas-status');
        const stale = $('canvas-stale');
        if (!line || !stale) return;
        // Step mode: inspector.js shows its own status (running, paused, cancelled).
        if (isStepping(activeUri())) {
            show(line, false);
            show(stale, false);
            line.dataset.state = 'step';
            return;
        }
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

    // ── Canvas drawing with gate ↔ line mapping (V2 spec §5) ───────────────
    /** What #canvas-drawing currently holds: { circuit, uri, spans: Map<index, HTMLElement[]>, lit: [] }. */
    let drawn = null;

    /**
     * (Re)builds the drawing only when the circuit changed: text nodes for the
     * plain parts, a <span class="gate-span"> per stretch of characters that
     * belongs to the same instruction(s). Spans of vertically adjacent gates
     * can share a border row, so a stretch may belong to several instructions.
     */
    function renderDrawing(drawing, c) {
        const uri = activeUri();
        if (drawn && drawn.circuit === c && drawn.uri === uri && drawing.firstChild) {
            applyHighlight();
            return;
        }
        drawing.classList.toggle('is-placeholder', !c.textDraw);
        drawn = { circuit: c, uri, spans: new Map(), lit: [] };
        if (!c.textDraw) {
            drawing.textContent = 'No drawing available for this circuit.';
            return;
        }
        const map = Array.isArray(c.drawingMap) && Array.isArray(c.lines) ? c.drawingMap : null;
        if (!map) {
            drawing.textContent = c.textDraw;
            return;
        }

        const rows = c.textDraw.split('\n');
        const byRow = rows.map(() => []);
        map.forEach(entry => {
            if (!entry || !Number.isInteger(entry.index) || !Array.isArray(entry.spans)) return;
            entry.spans.forEach(sp => {
                if (sp && Number.isInteger(sp.row) && byRow[sp.row] && Number.isInteger(sp.colStart)
                    && Number.isInteger(sp.colEnd) && sp.colEnd > sp.colStart && sp.colStart >= 0) {
                    byRow[sp.row].push([sp.colStart, sp.colEnd, entry.index]);
                }
            });
        });

        const frag = document.createDocumentFragment();
        rows.forEach((row, r) => {
            if (r > 0) frag.appendChild(document.createTextNode('\n'));
            // Columns are code points (runner contract), not UTF-16 units.
            const chars = Array.from(row);
            const spans = byRow[r];
            if (!spans.length) {
                frag.appendChild(document.createTextNode(row));
                return;
            }
            const cuts = new Set([0, chars.length]);
            spans.forEach(([a, b]) => { cuts.add(Math.min(a, chars.length)); cuts.add(Math.min(b, chars.length)); });
            const points = [...cuts].sort((x, y) => x - y);
            for (let k = 0; k + 1 < points.length; k++) {
                const a = points[k];
                const b = points[k + 1];
                const text = chars.slice(a, b).join('');
                const owners = spans.filter(([s0, s1]) => s0 <= a && b <= s1).map(sp => sp[2]);
                if (!owners.length) {
                    frag.appendChild(document.createTextNode(text));
                    continue;
                }
                const unique = [...new Set(owners)].sort((x, y) => x - y);
                const span = el('span', { className: 'gate-span', text });
                span.dataset.gates = unique.join(' ');
                const lineNos = [...new Set(unique.map(i => lineOf(c, i)).filter(n => n !== null))].sort((x, y) => x - y);
                if (lineNos.length) {
                    span.title = (lineNos.length === 1 ? 'Line ' : 'Lines ') + lineNos.join(', ');
                    span.classList.add('is-linked');
                }
                unique.forEach(i => {
                    if (!drawn.spans.has(i)) drawn.spans.set(i, []);
                    drawn.spans.get(i).push(span);
                });
                frag.appendChild(span);
            }
        });
        drawing.replaceChildren(frag);
        applyHighlight();
    }

    /** The source line (1-based) of instruction `i`, or null. */
    function lineOf(c, i) {
        const origin = Array.isArray(c.lines) ? c.lines[i] : null;
        return origin && Number.isInteger(origin.line) ? origin.line : null;
    }

    function gatesOf(span) {
        return (span.dataset.gates || '').split(' ').filter(Boolean).map(Number);
    }

    /**
     * Every line an instruction is attributed to: its call chain and, for a
     * control-flow block, the lines of its body (recursively), so a cursor on
     * a line inside the block highlights the block.
     */
    function originHasLine(origin, line) {
        if (!origin) return false;
        if (origin.line === line) return true;
        if (Array.isArray(origin.callLines) && origin.callLines.includes(line)) return true;
        return Array.isArray(origin.bodyLines)
            && origin.bodyLines.some(block => Array.isArray(block) && block.some(inner => originHasLine(inner, line)));
    }

    /**
     * Highlights every instruction whose line, a line of its call chain, or a
     * line inside its body, is the cursor line. In Step mode (V2 F1) it marks
     * the current step's instruction instead (.is-step), and the cursor is ignored.
     */
    function applyHighlight() {
        if (!drawn) return;
        drawn.lit.forEach(span => span.classList.remove('is-hl', 'is-step'));
        drawn.lit = [];
        const uri = activeUri();
        if (drawn.uri === uri && stepDrawing(uri) === drawn.circuit) {
            (stepMode.current(uri) || []).forEach(i => (drawn.spans.get(i) || []).forEach(span => {
                span.classList.add('is-step');
                drawn.lit.push(span);
            }));
            keepStepInView();
            return;
        }
        const e = activeEntry();
        const line = uri ? state.cursor[uri] : null;
        if (!e || drawn.uri !== uri || !Number.isInteger(line)
            || e.status === 'stale' || e.status === 'cancelled' || e.status === 'error') return;
        const lines = Array.isArray(drawn.circuit.lines) ? drawn.circuit.lines : [];
        lines.forEach((origin, i) => {
            if (!originHasLine(origin, line)) return;
            (drawn.spans.get(i) || []).forEach(span => {
                span.classList.add('is-hl');
                drawn.lit.push(span);
            });
        });
    }

    /** Wide circuits scroll inside the drawing: keep the current step's gate in view (horizontally only). */
    function keepStepInView() {
        const wrap = $('canvas-drawing-wrap');
        if (!wrap || !drawn.lit.length || typeof wrap.getBoundingClientRect !== 'function') return;
        const box = wrap.getBoundingClientRect();
        if (!box.width) return;
        let left = Infinity;
        let right = -Infinity;
        drawn.lit.forEach(span => {
            const r = span.getBoundingClientRect();
            left = Math.min(left, r.left);
            right = Math.max(right, r.right);
        });
        const margin = 16;
        if (left < box.left) wrap.scrollLeft -= box.left - left + margin;
        else if (right > box.right) wrap.scrollLeft += Math.min(right - box.right + margin, left - box.left - margin);
    }

    function setHover(span, on) {
        if (!drawn || !span) return;
        gatesOf(span).forEach(i => (drawn.spans.get(i) || []).forEach(s => s.classList.toggle('is-hover', on)));
    }

    /** True while the drawing shows Step mode's inspected circuit (gate clicks pick steps). */
    function drawingIsStep() {
        return !!drawn && stepDrawing(drawn.uri) === drawn.circuit;
    }

    /** The gate span under an event: any mapped span in Step mode, only line-linked ones in Live mode. */
    function spanAt(ev) {
        if (!ev.target.closest) return null;
        return ev.target.closest(drawingIsStep() ? '.gate-span' : '.gate-span.is-linked');
    }

    function wireDrawing() {
        const drawing = $('canvas-drawing');
        if (!drawing) return;
        drawing.addEventListener('mouseover', ev => {
            const span = spanAt(ev);
            if (span) setHover(span, true);
        });
        drawing.addEventListener('mouseout', ev => {
            const span = spanAt(ev);
            if (span) setHover(span, false);
        });
        drawing.addEventListener('click', ev => {
            const span = spanAt(ev);
            if (!span || !drawn) return;
            // Step mode (V2 F1, decision D1): jump to that gate's step.
            if (drawingIsStep()) {
                stepMode.jump(drawn.uri, gatesOf(span));
                return;
            }
            // Canvas → Editor: reveal and select the gate's line.
            const line = gatesOf(span).map(i => lineOf(drawn.circuit, i)).find(n => n !== null);
            if (line !== undefined) vscode.postMessage({ type: 'revealLine', uri: drawn.uri, line });
        });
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
            // What is drawn (in Step mode the inspected circuit), else the selection.
            const c = (drawn && drawn.circuit) || selectedCircuit(activeUri());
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
            const uri = activeUri();
            // Step mode (V2 F1): re-extract, then re-inspect.
            if (isStepping(uri)) stepMode.refresh(uri);
            else vscode.postMessage({ type: 'extractRefresh' });
        });

        if (showBtn) showBtn.addEventListener('click', () => {
            const uri = activeUri();
            const c = stepDrawing(uri) || selectedCircuit(uri);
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
        getCircuitNames: () => { const e = activeEntry(); return e ? e.circuits.map(c => c.name) : []; },
        select: selectCircuit,
        mountSelector: slot => { if (slot) { selectorSlots.add(slot); renderSelector(slot); } },
        subscribe: fn => { subscribers.add(fn); return () => subscribers.delete(fn); },
        registerStepMode: hooks => { stepMode = hooks || null; renderCanvas(); },
        renderCanvas: () => renderCanvas(),
        highlightStep: () => applyHighlight(),
    };

    wireCanvas();
    wireDrawing();
    render();
})();
