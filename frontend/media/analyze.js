/* =========================================================================
   analyze.js: the Analyze tab (spec §5, handoff §9).

   Four independent cards (Simulation, Statevector, Noise, Optimize) render
   into #analyze-content. They work on the shared circuit selection owned by
   circuit-views.js (window.circuitStore) and talk to the extension host with
   analyzeRun / analyzeCancel, receiving analyzeResult / analyzeCancelled.

   Security: circuit names, error messages and every result value come from
   the user's code or the server. They are only ever inserted with
   textContent; the static card markup below contains no such data.
   ========================================================================= */

(function () {
    'use strict';

    const vscode = window.vscode;
    const store = window.circuitStore;
    const root = document.getElementById('analyze-content');
    if (!root || !store) return;

    const CANCEL_AFTER_MS = 2000;      // spec §5 "Running and Cancel"
    const MIN_SHOTS = 1;
    const MAX_SHOTS = 100000;          // spec §5 "Control Values"
    const NOISE_SHOTS = 1000;          // fixed and not shown
    const SHOW_ALL_MAX_STATES = 16;    // spec §5 "Result Rendering"
    const TOP_OUTCOMES = 32;
    const SV_MIN_PROBABILITY = 1e-6;
    const RUNNER_HINT = 'docker compose --profile qiskit up -d qiskit-runner';
    const MINUS = '−';
    const BASIS_ORDER = ['rz', 'sx', 'x', 'cx'];

    const NOISE_MODELS = [
        ['depolarizing', 'Depolarizing'],
        ['bit_flip', 'Bit Flip'],
        ['phase_flip', 'Phase Flip'],
        ['thermal_relaxation', 'Thermal Relaxation'],
        ['readout', 'Readout Error'],
    ];

    const CARDS = [
        { op: 'simulate', title: 'Simulation', button: 'Run Simulation', placeholder: 'Results will appear after you run.' },
        { op: 'statevector', title: 'Statevector', button: 'Compute', placeholder: 'Results will appear after you compute.' },
        { op: 'noise', title: 'Noise', button: 'Run with Noise', placeholder: 'Results will appear after you run.' },
        { op: 'optimize', title: 'Optimize', button: 'Transpile', placeholder: 'Results will appear after you transpile.' },
    ];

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

    function icon(name, extra) {
        return el('i', { className: 'codicon codicon-' + name + (extra ? ' ' + extra : ''), attrs: { 'aria-hidden': 'true' } });
    }

    function note(text) {
        return el('div', { className: 'analyze-note', text });
    }

    // ── Static markup ──────────────────────────────────────────────────────
    function controlsFor(op) {
        switch (op) {
            case 'simulate':
                return el('div', { className: 'analyze-controls' }, [
                    el('label', { className: 'control-row' }, [
                        el('span', { className: 'control-label', text: 'Shots' }),
                        el('input', {
                            className: 'input', attrs: {
                                id: 'an-shots', type: 'number', min: String(MIN_SHOTS), max: String(MAX_SHOTS),
                                step: '1', value: '1000', inputmode: 'numeric',
                            },
                        }),
                    ]),
                ]);
            case 'noise': {
                const select = el('select', { className: 'select', attrs: { id: 'an-noise-model' } });
                NOISE_MODELS.forEach(([value, label]) => select.appendChild(el('option', { text: label, attrs: { value } })));
                select.value = 'depolarizing';
                return el('div', { className: 'analyze-controls' }, [
                    el('label', { className: 'control-row' }, [
                        el('span', { className: 'control-label', text: 'Model' }),
                        select,
                    ]),
                    el('label', { className: 'control-row' }, [
                        el('span', { className: 'control-label', text: 'p =' }),
                        el('span', { className: 'slider-row' }, [
                            el('span', { className: 'slider-value', text: '0.010', attrs: { id: 'an-noise-p-value' } }),
                            el('input', {
                                className: 'slider', attrs: {
                                    id: 'an-noise-p', type: 'range', min: '0', max: '0.2', step: '0.001', value: '0.01',
                                    'aria-label': 'Noise probability p',
                                },
                            }),
                        ]),
                    ]),
                ]);
            }
            case 'optimize': {
                const group = el('div', { className: 'radio-group', attrs: { role: 'radiogroup', 'aria-label': 'Optimization level' } });
                [0, 1, 2, 3].forEach(level => {
                    const input = el('input', { attrs: { type: 'radio', name: 'an-opt-level', value: String(level) } });
                    if (level === 2) input.checked = true;
                    group.appendChild(el('label', { className: 'radio' }, [input, el('span', { text: String(level) })]));
                });
                return el('div', { className: 'analyze-controls' }, [
                    el('div', { className: 'control-row' }, [
                        el('span', { className: 'control-label', text: 'Level' }),
                        group,
                    ]),
                ]);
            }
            default:
                return null;
        }
    }

    const controllers = {};
    let seq = 0;

    const selectorSlot = el('div', { className: 'analyze-selector' });
    const hint = el('div', { className: 'analyze-hint', attrs: { 'aria-live': 'polite' } });
    root.append(selectorSlot, hint);

    CARDS.forEach(card => {
        const label = el('span', { text: card.button });
        const spinner = icon('loading', 'codicon-modifier-spin');
        spinner.hidden = true;
        const btn = el('button', { className: 'btn-primary analyze-run', attrs: { type: 'button' } }, [spinner, label]);
        const cancelBtn = el('button', { className: 'link-btn', text: 'Cancel', attrs: { type: 'button' } });
        const cancelRow = el('span', { className: 'analyze-cancel' }, [cancelBtn]);
        cancelRow.hidden = true;
        const validation = el('div', { className: 'analyze-validation', attrs: { role: 'alert' } });
        validation.hidden = true;
        const results = el('div', { className: 'analyze-results', attrs: { 'aria-live': 'polite' } });

        const section = el('section', { className: 'card analyze-card', attrs: { 'data-op': card.op } }, [
            el('h2', { text: card.title }),
            controlsFor(card.op),
            el('div', { className: 'analyze-actions' }, [btn, cancelRow]),
            validation,
            results,
        ]);
        root.appendChild(section);

        const ctl = {
            op: card.op, card, btn, label, spinner, cancelRow, validation, results,
            running: false, requestId: null, slowTimer: null,
        };
        controllers[card.op] = ctl;
        showPlaceholder(ctl);

        btn.addEventListener('click', () => run(ctl));
        cancelBtn.addEventListener('click', () => {
            if (ctl.running && ctl.requestId) vscode.postMessage({ type: 'analyzeCancel', requestId: ctl.requestId });
        });
    });

    // Control wiring
    const shotsInput = document.getElementById('an-shots');
    const pSlider = document.getElementById('an-noise-p');
    const pValue = document.getElementById('an-noise-p-value');
    shotsInput.addEventListener('input', () => hideValidation(controllers.simulate));
    shotsInput.addEventListener('keydown', e => { if (e.key === 'Enter') run(controllers.simulate); });
    pSlider.addEventListener('input', () => { pValue.textContent = Number(pSlider.value).toFixed(3); });

    store.mountSelector(selectorSlot);

    // ── Params and validation ──────────────────────────────────────────────
    /** Returns `{ params }` or `{ error }` (shown inline; no request is sent). */
    function collectParams(op) {
        switch (op) {
            case 'simulate': {
                const raw = String(shotsInput.value || '').trim();
                const n = Number(raw);
                if (!/^\d+$/.test(raw) || n < MIN_SHOTS || n > MAX_SHOTS) {
                    return { error: 'Shots must be a whole number from 1 to 100,000.' };
                }
                return { params: { shots: n } };
            }
            case 'statevector':
                return { params: {} };
            case 'noise': {
                const model = document.getElementById('an-noise-model').value;
                const p = Math.round(Number(pSlider.value) * 1000) / 1000;
                if (!NOISE_MODELS.some(m => m[0] === model) || !(p >= 0 && p <= 0.2)) {
                    return { error: 'Choose a noise model and a p value from 0.000 to 0.200.' };
                }
                return { params: { model, p, shots: NOISE_SHOTS } };
            }
            case 'optimize': {
                const checked = root.querySelector('input[name="an-opt-level"]:checked');
                const level = checked ? Number(checked.value) : 2;
                return { params: { level } };
            }
        }
        return { error: 'Unknown analysis.' };
    }

    function showValidation(ctl, text) {
        ctl.validation.replaceChildren(icon('warning'), el('span', { text }));
        ctl.validation.hidden = false;
    }

    function hideValidation(ctl) {
        ctl.validation.hidden = true;
        ctl.validation.replaceChildren();
    }

    // ── Running state ──────────────────────────────────────────────────────
    function run(ctl) {
        if (ctl.running || !store.hasCircuits()) return;
        const file = store.getActiveFile();
        const circuit = store.getSelectedName();
        if (!file || !file.uri || !circuit) return;

        const collected = collectParams(ctl.op);
        if (collected.error) {
            showValidation(ctl, collected.error);
            return;
        }
        hideValidation(ctl);

        ctl.running = true;
        ctl.requestId = ctl.op + '-' + (++seq);
        ctl.results.replaceChildren();
        ctl.label.textContent = 'Running…';
        ctl.spinner.hidden = false;
        ctl.cancelRow.hidden = true;
        clearTimeout(ctl.slowTimer);
        ctl.slowTimer = setTimeout(() => { if (ctl.running) ctl.cancelRow.hidden = false; }, CANCEL_AFTER_MS);
        updateAvailability();

        vscode.postMessage({
            type: 'analyzeRun', requestId: ctl.requestId, op: ctl.op,
            uri: file.uri, circuit, params: collected.params,
        });
    }

    function finish(ctl) {
        ctl.running = false;
        ctl.requestId = null;
        clearTimeout(ctl.slowTimer);
        ctl.slowTimer = null;
        ctl.cancelRow.hidden = true;
        ctl.label.textContent = ctl.card.button;
        ctl.spinner.hidden = true;
        updateAvailability();
    }

    function showPlaceholder(ctl) {
        ctl.results.replaceChildren(el('div', { className: 'analyze-placeholder', text: ctl.card.placeholder }));
    }

    /** Selection or file changed: drop in-flight work and clear every card (spec §5 "Locked Decisions"). */
    function resetAll() {
        Object.values(controllers).forEach(ctl => {
            if (ctl.running && ctl.requestId) vscode.postMessage({ type: 'analyzeCancel', requestId: ctl.requestId });
            finish(ctl);
            hideValidation(ctl);
            showPlaceholder(ctl);
        });
    }

    /** Run buttons need at least one extracted circuit for the active file (spec §5 "Circuit Context"). */
    function updateAvailability() {
        const has = store.hasCircuits();
        Object.values(controllers).forEach(ctl => { ctl.btn.disabled = !has || ctl.running; });
        hint.hidden = has;
        if (!has) {
            const entry = store.getEntry();
            const failed = entry && (entry.status === 'error' || entry.status === 'cancelled');
            hint.textContent = failed
                ? 'No circuit could be extracted from this file. Fix the problem shown in Monitor, then try again.'
                : 'Analysis unlocks once a circuit has been extracted from this file.';
        }
    }

    // ── Messages from the extension (handoff §6.6) ─────────────────────────
    window.addEventListener('message', event => {
        const msg = event.data;
        if (!msg || typeof msg.type !== 'string') return;
        if (msg.type !== 'analyzeResult' && msg.type !== 'analyzeCancelled') return;
        const ctl = controllers[msg.op];
        if (!ctl || !ctl.running || ctl.requestId !== msg.requestId) return; // stale or reset
        finish(ctl);
        if (msg.type === 'analyzeCancelled') {
            ctl.results.replaceChildren(el('div', { className: 'analyze-placeholder' }, [icon('debug-stop'), el('span', { text: ' Cancelled.' })]));
            return;
        }
        if (!msg.ok) {
            renderError(ctl, msg.error, msg.code);
            return;
        }
        try {
            RENDERERS[ctl.op](ctl.results, msg.result || {});
        } catch (err) {
            console.error('Analyze render failed', err);
            renderError(ctl, 'The analysis returned a result that could not be displayed.', 'INVALID_RESPONSE');
        }
    });

    document.addEventListener('circuitSelectionChanged', resetAll);
    store.subscribe(updateAvailability);
    updateAvailability();

    function renderError(ctl, error, code) {
        // RUNNER_BUSY is transient (V2 spec §2.5): every runner slot was taken.
        const text = code === 'RUNNER_BUSY' ? 'Runner busy, try again.' : (error || 'Analysis failed.');
        const box = el('div', { className: 'analyze-error' }, [
            icon('warning'),
            el('span', { text }),
        ]);
        const nodes = [box];
        if (code === 'RUNNER_UNAVAILABLE') {
            nodes.push(el('code', { className: 'error-hint', text: RUNNER_HINT }));
        }
        ctl.results.replaceChildren(...nodes);
    }

    // ── Shared formatting helpers (handoff §9) ─────────────────────────────
    function bitWidth(key) {
        return String(key).replace(/ /g, '').length;
    }

    /** Every basis state with the same register spacing as `template` (e.g. "01 1"). */
    function allStates(template, bits) {
        const out = [];
        for (let i = 0; i < (1 << bits); i++) {
            const raw = i.toString(2).padStart(bits, '0');
            let k = 0;
            out.push(Array.from(template, ch => (ch === ' ' ? ' ' : raw[k++])).join(''));
        }
        return out;
    }

    /**
     * Applies the outcome-limiting rule of spec §5. `counts` ranks the rows;
     * `secondary` (optional) breaks ties before the bitstring does.
     * Returns `{ keys, more }`.
     */
    function limitOutcomes(counts, numClbits, secondary) {
        const observed = new Set(Object.keys(counts || {}));
        Object.keys(secondary || {}).forEach(k => observed.add(k));
        const template = observed.values().next().value;
        if (template === undefined) return { keys: [], more: 0 };
        const bits = bitWidth(template) || Number(numClbits) || 0;
        const val = (m, k) => (m && m[k]) || 0;
        const cmp = (a, b) => (val(counts, b) - val(counts, a))
            || (val(secondary, b) - val(secondary, a))
            || (a < b ? -1 : a > b ? 1 : 0);
        if (Math.pow(2, bits) <= SHOW_ALL_MAX_STATES) {
            return { keys: allStates(template, bits).sort(cmp), more: 0 };
        }
        const keys = Array.from(observed).sort(cmp);
        return { keys: keys.slice(0, TOP_OUTCOMES), more: Math.max(0, keys.length - TOP_OUTCOMES) };
    }

    function formatPercent(count, shots) {
        const pct = shots > 0 ? (count * 100) / shots : 0;
        if (pct === 0) return '0%';
        if (pct < 0.1) return '<0.1%';
        const r = Math.round(pct * 10) / 10;
        return (Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)) + '%';
    }

    function round3(x) {
        const r = Math.round(Number(x) * 1000) / 1000;
        return r === 0 ? 0 : r; // fold -0
    }

    /** `{ negative, text }`: the sign is folded into the joining operator by the caller. */
    function formatAmplitude(re, im) {
        const r = round3(re);
        const i = round3(im);
        const abs = x => Math.abs(x).toFixed(3);
        if (i === 0) return { negative: r < 0, text: abs(r) };
        if (r === 0) return { negative: i < 0, text: abs(i) + 'i' };
        if (r < 0 && i < 0) return { negative: true, text: '(' + abs(r) + '+' + abs(i) + 'i)' };
        return { negative: false, text: '(' + (r < 0 ? MINUS : '') + abs(r) + (i < 0 ? MINUS : '+') + abs(i) + 'i)' };
    }

    function formatDelta(before, after) {
        if (before === after) return '0%';
        if (!before) return '—';
        const pct = Math.round(((after - before) * 100) / before);
        if (pct === 0) return '0%';
        return (pct < 0 ? MINUS : '+') + Math.abs(pct) + '%';
    }

    /**
     * rows: [{ label, bars: [{ fraction, text, muted? }] }]. One track per bar;
     * `opts.muted` makes bars muted unless a bar says otherwise.
     */
    function renderBars(rows, opts) {
        const defaultMuted = !!(opts && opts.muted);
        const list = el('div', { className: 'bar-list' });
        rows.forEach(row => {
            const tracks = el('span', { className: 'bar-stack' });
            const values = el('span', { className: 'bar-values' });
            row.bars.forEach(bar => {
                const fill = el('span', { className: 'bar-fill' + ((bar.muted ?? defaultMuted) ? ' muted' : '') });
                fill.style.width = (Math.max(0, Math.min(1, bar.fraction || 0)) * 100).toFixed(2) + '%';
                tracks.appendChild(el('span', { className: 'bar-track' }, [fill]));
                values.appendChild(el('span', { text: bar.text }));
            });
            list.appendChild(el('div', { className: 'bar-row' }, [
                el('span', { className: 'bar-label', text: '|' + row.label + '⟩' }),
                tracks,
                values,
            ]));
        });
        return list;
    }

    function maxOf(keys, ...maps) {
        let m = 0;
        keys.forEach(k => maps.forEach(map => { m = Math.max(m, (map && map[k]) || 0); }));
        return m;
    }

    function moreLine(more) {
        return more > 0 ? el('div', { className: 'analyze-caption', text: '+' + more + ' more outcomes' }) : null;
    }

    function orderedBasis(gates) {
        const list = Array.isArray(gates) ? gates.slice() : BASIS_ORDER.slice();
        const rank = g => { const i = BASIS_ORDER.indexOf(g); return i < 0 ? BASIS_ORDER.length : i; };
        return list.sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));
    }

    // ── Renderers (spec §5 "Result Rendering") ─────────────────────────────
    const RENDERERS = {
        simulate(target, r) {
            const counts = r.counts || {};
            const shots = Number(r.shots) || Object.values(counts).reduce((a, b) => a + b, 0);
            const { keys, more } = limitOutcomes(counts, r.numClbits);
            const max = maxOf(keys, counts);
            const rows = keys.map(k => ({
                label: k,
                bars: [{ fraction: max ? (counts[k] || 0) / max : 0, text: formatPercent(counts[k] || 0, shots) }],
            }));
            target.replaceChildren(...[
                renderBars(rows),
                moreLine(more),
                el('div', { className: 'analyze-caption', text: 'Bit order: qₙ₋₁…q₀ (Qiskit)' }),
                r.measurementsAdded ? note('No measurements in circuit — measured all qubits.') : null,
            ].filter(Boolean));
        },

        statevector(target, r) {
            const amps = (Array.isArray(r.amplitudes) ? r.amplitudes : [])
                .filter(a => Number(a.probability) >= SV_MIN_PROBABILITY);
            const lines = [];
            const lead = '|ψ⟩ = ';
            const indent = ' '.repeat(lead.length);
            amps.forEach((a, idx) => {
                const { negative, text } = formatAmplitude(a.re, a.im);
                const term = text + '|' + a.basis + '⟩';
                if (idx === 0) lines.push(lead + (negative ? MINUS : '') + term);
                else lines.push(indent + (negative ? MINUS : '+') + ' ' + term);
            });
            if (!amps.length) lines.push(lead + '0');
            if (r.truncated) {
                const rest = Math.max(0, (Number(r.totalNonZero) || 0) - (Array.isArray(r.amplitudes) ? r.amplitudes.length : 0));
                lines.push(indent + '… ' + rest + ' more terms');
            }
            target.replaceChildren(...[
                el('pre', { className: 'statevector', text: lines.join('\n') }),
                r.measurementsRemoved ? note('Final measurements removed.') : null,
            ].filter(Boolean));
        },

        noise(target, r) {
            const ideal = r.ideal || {};
            const noisy = r.noisy || {};
            const shots = Number(r.shots) || NOISE_SHOTS;
            const { keys, more } = limitOutcomes(ideal, null, noisy);
            const max = maxOf(keys, ideal, noisy);
            const rows = keys.map(k => ({
                label: k,
                bars: [
                    { fraction: max ? (ideal[k] || 0) / max : 0, text: formatPercent(ideal[k] || 0, shots), muted: true },
                    { fraction: max ? (noisy[k] || 0) / max : 0, text: formatPercent(noisy[k] || 0, shots), muted: false },
                ],
            }));
            const legend = el('div', { className: 'bar-legend' }, [
                el('span', { className: 'legend-swatch muted' }), el('span', { text: 'Ideal' }),
                el('span', { className: 'legend-swatch' }), el('span', { text: 'Noisy' }),
            ]);
            const fidelity = Number(r.hellingerFidelity);
            target.replaceChildren(...[
                legend,
                renderBars(rows),
                moreLine(more),
                el('div', { className: 'analyze-summary', text: 'Hellinger fidelity ' + (Number.isFinite(fidelity) ? fidelity.toFixed(3) : '—') }),
                r.measurementsAdded ? note('No measurements in circuit — measured all qubits.') : null,
            ].filter(Boolean));
        },

        optimize(target, r) {
            const before = r.before || {};
            const after = r.after || {};
            const row = (name, b, a) => el('div', { className: 'opt-row' }, [
                el('span', { className: 'opt-label', text: name }),
                el('span', { className: 'opt-values', text: b + ' → ' + a }),
                el('span', { className: 'opt-delta', text: '(' + formatDelta(Number(b), Number(a)) + ')' }),
            ]);
            target.replaceChildren(...[
                row('Depth', before.depth ?? '—', after.depth ?? '—'),
                row('Gates', before.gates ?? '—', after.gates ?? '—'),
                Number(r.level) === 0 ? note('Level 0 applies no optimization') : null,
                el('div', { className: 'analyze-caption', text: 'Basis ' + orderedBasis(r.basisGates).join(', ') + ' · compared with level 0' }),
            ].filter(Boolean));
        },
    };
})();
