/* =========================================================================
   analyze.js: the Analyze tab (spec §5, handoff §9).

   Six independent cards (Simulation, Statevector, Noise, Optimize and, since
   V2-F4, Observable with its sweep and, since V2-F6, Compare) render into #analyze-content. They work
   on the shared circuit selection owned by circuit-views.js
   (window.circuitStore) and talk to the extension host with analyzeRun /
   analyzeCancel, receiving analyzeResult / analyzeCancelled.

   Parameters (V2 spec §7, "F4"): the parameter strip (param-strip.js) sits at
   the top. Every request carries the current `parameterValues`. After a run a
   card remembers the values it used; when the strip differs it shows
   "Parameters changed. Run again" and does NOT re-run by itself (decision D1).
   The one exception is the Observable value: once computed for a circuit it
   follows the sliders, 300 ms after the last change (latest wins). A sweep
   never re-runs by itself; its chart marks the slider's current value.

   Compare (V2 spec §9, "F6"): two dropdowns pick two circuits of the file; Check
   asks /equivalence whether they do the same thing. Both circuits are bound from
   the stored values of both (the selected circuit's strip wins for a shared
   name). Changing a dropdown clears the result; a slider move shows the usual
   "Parameters changed. Run again" (never a re-run: it is a heavy op).
   Optimize shows the runner's `selfCheck` under its table.

   Target (V2 spec §8, "F5"): a `Target` dropdown at the very top: Ideal simulator (default) or one of
   the fake IBM devices (target-model.js, window.targetStore; the extension remembers the choice per
   workspace). It applies to Simulation (the device histogram next to the ideal one), Noise (its "Device
   noise" model) and Optimize (real routing: SWAPs, native gates, layout, the map). Each device result opens
   with a plain-language line and Learn links, then the numbers, the map (device-map.js) and a Details
   expander. Statevector, Observable (and its sweep) and Compare stay ideal and say so. A result computed for
   another target shows "Target changed. Run again" (never a re-run by itself).

   Collapsible cards (V2 spec §12 X-1, V2-T): each card's title is a button
   (chevron, aria-expanded) that shows or hides the rest of the card.
   Simulation starts expanded, the others collapsed; the choice is remembered
   per card (card-collapse.js; the extension stores it: analyzeCardsState /
   analyzeCardsSave). A collapsed card's action is hidden, so it cannot run; a
   result that arrives while it is collapsed puts a "result ready" dot on its
   header. The Target and the parameter strip are not collapsible, and a
   collapsed Observable card does not follow the sliders (it catches up when
   opened).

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
    const GATE_RANK = ['rz', 'sx', 'x', 'cx', 'ecr', 'cz', 'id'];   // how a basis is listed: the one-qubit gates, then the chip's two-qubit gate
    const DEFAULT_SWEEP_POINTS = 25;   // V2 spec §7
    const MAX_SWEEP_POINTS = 50;
    const VALIDATE_AFTER_MS = 300;     // live check of the observable text while typing
    const PARAMS_CHANGED = 'Parameters changed. Run again';
    const PARAMS = window.ParamsModel;
    const paramStore = window.paramStore;
    const Observable = window.ObservableParser;
    const Chart = window.SweepChart;
    const Compare = window.CompareModel;
    const Target = window.TargetModel;
    const targets = window.targetStore;
    const DeviceMap = window.DeviceMap;
    const TARGET_CHANGED = 'Target changed. Run again';
    const Collapse = window.CardCollapse;
    const collapse = Collapse ? Collapse.create() : null;   // V2-T X-1: which cards are expanded

    const NOISE_MODELS = [
        ['depolarizing', 'Depolarizing'],
        ['bit_flip', 'Bit Flip'],
        ['phase_flip', 'Phase Flip'],
        ['thermal_relaxation', 'Thermal Relaxation'],
        ['readout', 'Readout Error'],
        ['device', 'Device noise'],   // V2-F5: the chip's measured errors; offered while a device is the target
    ];

    const CARDS = [
        { op: 'simulate', title: 'Simulation', button: 'Run Simulation', placeholder: 'Results will appear after you run.' },
        { op: 'statevector', title: 'Statevector', button: 'Compute', placeholder: 'Results will appear after you compute.' },
        { op: 'noise', title: 'Noise', button: 'Run with Noise', placeholder: 'Results will appear after you run.' },
        { op: 'optimize', title: 'Optimize', button: 'Transpile', placeholder: 'Results will appear after you transpile.' },
        { op: 'observable', title: 'Observable', button: 'Compute', placeholder: 'Results will appear after you compute.' },
        { op: 'equivalence', title: 'Compare', button: 'Check', placeholder: 'Choose two circuits and check them.' },
    ];
    // The heavy cards never re-run by themselves; the Observable follows the sliders (and has no notice).
    const NOTICE_OPS = ['simulate', 'statevector', 'noise', 'optimize', 'sweep', 'equivalence'];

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
                NOISE_MODELS.forEach(([value, label]) => {
                    const option = el('option', { text: label, attrs: { value } });
                    if (value === 'device') { option.hidden = true; option.disabled = true; noiseDeviceOption = option; }   // until a device is the target
                    select.appendChild(option);
                });
                select.value = 'depolarizing';
                const deviceHint = el('div', { className: 'analyze-caption noise-device-hint', attrs: { id: 'an-noise-hint' } });
                deviceHint.hidden = true;
                const pRow = el('label', { className: 'control-row', attrs: { id: 'an-noise-p-row' } }, [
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
                    ]);
                return el('div', { className: 'analyze-controls' }, [
                    el('label', { className: 'control-row' }, [
                        el('span', { className: 'control-label', text: 'Model' }),
                        select,
                    ]),
                    pRow,
                    deviceHint,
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
            case 'observable':
                return el('div', { className: 'analyze-controls' }, [
                    el('label', { className: 'control-row' }, [
                        el('span', { className: 'control-label', text: 'Observable' }),
                        el('input', {
                            className: 'input', attrs: {
                                id: 'an-obs-input', type: 'text', placeholder: 'ZZ   or   0.5*X0 - Z1 Y2', autocomplete: 'off',
                                spellcheck: 'false', 'aria-describedby': 'an-obs-hint',
                            },
                        }),
                    ]),
                    el('div', {
                        className: 'analyze-caption obs-hint', attrs: { id: 'an-obs-hint' },
                        text: 'Qiskit order: rightmost letter = qubit 0, or write Z0 Z1',
                    }),
                ]);
            case 'equivalence': {
                const pick = (id, label) => {
                    const select = el('select', { className: 'select', attrs: { id, 'aria-label': label } });
                    return { select, row: el('label', { className: 'control-row' }, [el('span', { className: 'control-label', text: label }), select]) };
                };
                const a = pick('an-cmp-a', 'Circuit A');
                const b = pick('an-cmp-b', 'Circuit B');
                const none = el('div', { className: 'analyze-caption cmp-none', text: 'Add a second circuit to compare' });
                none.hidden = true;
                compareUi = { a: a.select, b: b.select, none, pickers: [a.row, b.row], names: null, pair: null };
                return el('div', { className: 'analyze-controls' }, [a.row, b.row, none]);
            }
            default:
                return null;
        }
    }

    const controllers = {};
    let noiseDeviceOption = null;   // the Noise card's "Device noise" <option> (shown while a device is the target)
    let compareUi = null;   // the Compare card's dropdowns (controlsFor('equivalence'))
    let seq = 0;
    let sweepUi = null;   // the sweep controls inside the Observable card (buildSweepBlock)

    const targetSlot = el('div', { className: 'analyze-target' });
    const selectorSlot = el('div', { className: 'analyze-selector' });
    const paramsSlot = el('div', { className: 'analyze-params' });
    const hint = el('div', { className: 'analyze-hint', attrs: { 'aria-live': 'polite' } });
    root.append(targetSlot, selectorSlot, paramsSlot, hint);
    const idealNotes = [];   // the "Ideal simulation; the target applies to…" line of each card that stays ideal

    /** The run button, Cancel, inline validation, "Parameters changed" notice and result area of one op. */
    function makeController(def) {
        const label = el('span', { text: def.button });
        const spinner = icon('loading', 'codicon-modifier-spin');
        spinner.hidden = true;
        const btn = el('button', { className: 'btn-primary analyze-run', attrs: { type: 'button' } }, [spinner, label]);
        const cancelBtn = el('button', { className: 'link-btn', text: 'Cancel', attrs: { type: 'button' } });
        const cancelRow = el('span', { className: 'analyze-cancel' }, [cancelBtn]);
        cancelRow.hidden = true;
        const validation = el('div', { className: 'analyze-validation', attrs: { role: 'alert' } });
        validation.hidden = true;
        const notice = el('div', { className: 'analyze-note param-changed', text: PARAMS_CHANGED, attrs: { role: 'status' } });
        notice.hidden = true;
        const results = el('div', { className: 'analyze-results', attrs: { 'aria-live': 'polite' } });
        const actions = el('div', { className: 'analyze-actions' }, [btn, cancelRow]);

        const ctl = {
            op: def.op, card: def, btn, label, spinner, cancelRow, validation, notice, results, actions,
            running: false, requestId: null, slowTimer: null,
            auto: false,          // the run in flight was started by a slider change (Observable only)
            usedKey: null,        // the parameter values of the result shown, or null when none is shown
            sweptName: null,      // sweep: the parameter that was swept (its value is not part of usedKey)
        };
        controllers[def.op] = ctl;
        showPlaceholder(ctl);

        btn.addEventListener('click', () => run(ctl));
        cancelBtn.addEventListener('click', () => {
            if (ctl.running && ctl.requestId) vscode.postMessage({ type: 'analyzeCancel', requestId: ctl.requestId });
        });
        return ctl;
    }

    const cardUi = {};   // op → { section, toggle, chevron, dot, body } (X-1)

    CARDS.forEach(card => {
        const ctl = makeController(card);
        const parts = [controlsFor(card.op), ctl.actions, ctl.validation, ctl.notice, ctl.results];
        if (Target && !Target.appliesTo(card.op)) {
            const idealNote = el('div', { className: 'analyze-caption target-ideal-note', text: Target.IDEAL_NOTE });
            idealNote.hidden = true;
            idealNotes.push(idealNote);
            parts.unshift(idealNote);   // right under the title
        }
        if (card.op === 'observable') parts.push(buildSweepBlock());
        // X-1: the title is the toggle (a real button: Enter / Space, focus ring); the rest is its region.
        const headId = 'an-head-' + card.op;
        const bodyId = 'an-body-' + card.op;
        const chevron = icon('chevron-down', 'card-chevron');
        const dot = el('span', { className: 'result-dot', attrs: { title: 'Result ready' } }, [el('span', { className: 'sr-only', text: ' (result ready)' })]);
        dot.hidden = true;
        const toggle = el('button', {
            className: 'card-toggle',
            attrs: { type: 'button', id: headId, 'aria-controls': bodyId, 'aria-expanded': 'true' },
        }, [chevron, el('span', { className: 'card-title', text: card.title }), dot]);
        const body = el('div', { className: 'analyze-card-body', attrs: { id: bodyId, role: 'region', 'aria-labelledby': headId } }, parts);
        const section = el('section', { className: 'card analyze-card', attrs: { 'data-op': card.op } }, [
            el('h2', { className: 'analyze-card-header' }, [toggle]), body,
        ]);
        cardUi[card.op] = { section, toggle, chevron, dot, body, title: card.title };
        if (collapse) toggle.addEventListener('click', () => collapse.toggle(card.op));
        root.appendChild(section);
    });

    /** Header and body of one card follow the collapse store. */
    function syncCard(op) {
        const ui = cardUi[op];
        if (!ui || !collapse) return;
        const open = collapse.isExpanded(op);
        ui.toggle.setAttribute('aria-expanded', String(open));
        ui.toggle.title = (open ? 'Collapse ' : 'Expand ') + ui.title;
        ui.body.hidden = !open;
        ui.section.classList.toggle('is-collapsed', !open);
        ui.chevron.className = 'codicon codicon-' + (open ? 'chevron-down' : 'chevron-right') + ' card-chevron';
        ui.dot.hidden = !collapse.hasDot(op);
    }
    /** The card a controller's results belong to (the sweep lives in the Observable card). */
    const cardOf = op => (op === 'sweep' ? 'observable' : op);
    if (collapse) {
        Collapse.OPS.forEach(syncCard);
        collapse.onChange(syncCard);
        collapse.onPersist(cards => vscode.postMessage({ type: 'analyzeCardsSave', cards }));
    }

    // Control wiring
    const shotsInput = document.getElementById('an-shots');
    const pSlider = document.getElementById('an-noise-p');
    const pValue = document.getElementById('an-noise-p-value');
    const obsInput = document.getElementById('an-obs-input');
    shotsInput.addEventListener('input', () => hideValidation(controllers.simulate));
    shotsInput.addEventListener('keydown', e => { if (e.key === 'Enter') run(controllers.simulate); });
    pSlider.addEventListener('input', () => { pValue.textContent = Number(pSlider.value).toFixed(3); });

    // ── Target (V2 spec §8) ────────────────────────────────────────────────
    const noiseSelect = document.getElementById('an-noise-model');
    const noiseHint = document.getElementById('an-noise-hint');
    const noisePRow = document.getElementById('an-noise-p-row');
    let targetUi = null;   // the Target dropdown and its caption (buildTargetSelector)

    /** The current target ({ type: 'ideal' } when the Target switch is missing). */
    function currentTarget() {
        return targets ? targets.selected() : { type: 'ideal' };
    }

    function buildTargetSelector() {
        if (!Target || !targets) return;
        const select = el('select', { className: 'select', attrs: { id: 'an-target', 'aria-label': 'Target' } });
        const caption = el('div', { className: 'analyze-caption target-caption', attrs: { id: 'an-target-caption', 'aria-live': 'polite' } });
        const retry = el('button', { className: 'link-btn target-retry', text: 'Retry', attrs: { type: 'button' } });
        retry.hidden = true;
        targetSlot.append(
            el('label', { className: 'control-row target-row' }, [el('span', { className: 'control-label', text: 'Target' }), select]),
            caption, retry);
        targetUi = { select, caption, retry };
        select.addEventListener('change', () => {
            if (!targets.select(Target.fromValue(select.value))) syncTargetUi();
        });
        retry.addEventListener('click', requestDevices);
        targets.onPersist(t => vscode.postMessage({ type: 'targetSave', target: t }));
        targets.onChange(() => { syncTargetUi(); syncNoiseControls(); syncIdealNotes(); refreshNotices(); });
        syncTargetUi();
    }

    function requestDevices() {
        if (!targetUi) return;
        targetUi.caption.textContent = 'Loading devices…';
        targetUi.retry.hidden = true;
        vscode.postMessage({ type: 'devicesFetch' });
    }

    /** The dropdown lists Ideal and the devices the backend sent; the caption says what is selected or what failed. */
    function syncTargetUi() {
        if (!targetUi) return;
        const devices = targets.devices() || [];
        const wanted = Target.valueOf(targets.selected());
        const key = devices.map(d => d.name + ':' + d.numQubits).join('|');
        if (targetUi.key !== key) {
            targetUi.key = key;
            const options = [el('option', { text: 'Ideal simulator', attrs: { value: 'ideal' } })];
            devices.forEach(d => options.push(el('option', { text: Target.deviceLabel(d), attrs: { value: Target.valueOf({ type: 'device', name: d.name }) } })));
            targetUi.select.replaceChildren(...options);
        }
        targetUi.select.value = wanted;
        const info = targets.deviceInfo();
        let text = '';
        if (targets.error()) text = 'Devices unavailable: ' + targets.error();
        else if (targets.devices() === null) text = 'Loading devices…';
        else if (info) {
            text = 'A saved copy of the chip' + (info.snapshotDate ? ' (snapshot ' + info.snapshotDate + ')' : '')
                + ': its connections, gates and measured errors. Not live hardware.';
        }
        targetUi.caption.textContent = text;
        targetUi.caption.hidden = !text;
        targetUi.retry.hidden = !targets.error();
    }

    /** "Ideal simulation; the target applies to Simulation, Noise and Optimize" on the cards that stay ideal. */
    function syncIdealNotes() {
        const device = !!targets && targets.isDevice();
        idealNotes.forEach(note => { note.hidden = !device; });
    }

    /**
     * The Noise card: "Device noise" is offered (and chosen) while a device is the target; its errors are
     * measured, so p goes away. The other models ignore the target and say so.
     */
    function syncNoiseControls(opts) {
        const device = !!targets && targets.isDevice();
        if (noiseDeviceOption) { noiseDeviceOption.hidden = !device; noiseDeviceOption.disabled = !device; }
        if (device && opts && opts.justSelected) noiseSelect.value = 'device';
        if (!device && noiseSelect.value === 'device') noiseSelect.value = 'depolarizing';
        const usesDevice = device && noiseSelect.value === 'device';
        noisePRow.hidden = usesDevice;
        const info = device ? targets.selected().name : '';
        noiseHint.hidden = !device;
        noiseHint.textContent = usesDevice
            ? 'The measured errors of ' + info + ' (readout, gates, T1/T2); no p needed.'
            : (device ? 'This model ignores the target. Choose Device noise to use the measured errors of ' + info + '.' : '');
    }
    noiseSelect.addEventListener('change', () => { syncNoiseControls(); refreshNotices(); });   // the result may no longer be for this model
    let wasDevice = false;
    if (targets) targets.onChange(t => {
        const device = t.type === 'device';
        if (device && !wasDevice) syncNoiseControls({ justSelected: true });
        wasDevice = device;
    });
    buildTargetSelector();
    syncIdealNotes();

    // ── Observable: instant client-side check, Enter computes ──────────────
    let validateTimer = null;
    obsInput.addEventListener('input', () => {
        clearTimeout(validateTimer);
        hideValidation(controllers.observable);
        validateTimer = setTimeout(() => {
            if (!obsInput.value.trim()) return;
            const check = checkObservable(obsInput.value);
            if (check.error) showValidation(controllers.observable, check.error);
        }, VALIDATE_AFTER_MS);
    });
    obsInput.addEventListener('keydown', e => { if (e.key === 'Enter') run(controllers.observable); });

    /** `{ text }` (valid for the selected circuit) or `{ error }` (the same rules and messages as the runner). */
    function checkObservable(text) {
        const circuit = store.getSelectedCircuit();
        if (!Observable) return { text };   // the runner checks it
        const res = Observable.parse(text, circuit ? circuit.num_qubits : 0);
        return res.ok ? { text } : { error: res.error };
    }

    store.mountSelector(selectorSlot);
    if (window.ParamStrip) window.ParamStrip.mount(paramsSlot);

    // ── Parameters (V2 spec §7) ────────────────────────────────────────────
    /** The strip's state for the selected circuit, or null when it has no parameters. */
    function selection() {
        return paramStore ? paramStore.selection() : null;
    }

    /** `parameterValues` for a request: every parameter of the selected circuit, or undefined. */
    function currentValues() {
        const sel = selection();
        return sel ? sel.values : undefined;
    }

    /** The key of the parameter values a result is for; the swept parameter is left out for a sweep. */
    function keyFor(ctl) {
        if (ctl.op === 'equivalence') return pairKey(ctl.pair);
        const sel = selection();
        return sel ? paramStore.valuesKey(sel.uri, sel.circuit, ctl.op === 'sweep' ? ctl.sweptName : undefined) : null;
    }

    /** The parameters of the two circuits of a Compare pair: [{ name, circuit }] (A's first, then B's new ones). */
    function pairParameterNames(pair) {
        const file = store.getActiveFile();
        if (!pair || !file || !paramStore) return [];
        const seen = new Set();
        const out = [];
        [pair.a, pair.b].forEach(circuit => paramStore.names(file.uri, circuit).forEach(name => {
            if (!seen.has(name)) { seen.add(name); out.push({ name, circuit }); }
        }));
        return out;
    }

    /** `parameterValues` for a Compare run, or undefined: the same name gets one value (the selected circuit's, then A's, then B's). */
    function pairValues(pair) {
        const file = store.getActiveFile();
        if (!file || !paramStore || !pair) return undefined;
        const selected = store.getSelectedName();
        const order = [selected, pair.a, pair.b].filter(Boolean);
        const out = {};
        order.forEach(circuit => {
            if (circuit !== pair.a && circuit !== pair.b) return;   // the strip of a third circuit is none of our business
            const values = paramStore.values(file.uri, circuit);
            Object.keys(values).forEach(name => { if (!(name in out)) out[name] = values[name]; });
        });
        return Object.keys(out).length ? out : undefined;
    }

    /** The key of the values a Compare result is for; null when neither circuit has parameters. */
    function pairKey(pair) {
        const file = store.getActiveFile();
        if (!pair || !file || !paramStore) return null;
        const values = pairValues(pair);
        if (!values) return null;
        return JSON.stringify(pairParameterNames(pair).map(p => [p.name, values[p.name]]));
    }

    /** "Parameters changed. Run again" on every result that was computed with other values (never re-runs by itself). */
    function refreshNotices() {
        NOTICE_OPS.forEach(op => {
            const ctl = controllers[op];
            const paramsChanged = ctl.usedKey !== null && keyFor(ctl) !== ctl.usedKey;
            // `usedTarget` is set while a result is on screen (usedKey is null for a circuit without parameters).
            const targetChanged = !paramsChanged && !!Target && ctl.usedTarget !== undefined
                && ctl.usedTarget !== Target.targetKey(op, currentTarget(), noiseSelect.value);
            ctl.notice.textContent = targetChanged ? TARGET_CHANGED : PARAMS_CHANGED;
            ctl.notice.hidden = !(paramsChanged || targetChanged);
        });
    }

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
                const tooMany = Target && Target.checkShots(n, currentTarget());
                if (tooMany) return { error: tooMany };
                return { params: { shots: n } };
            }
            case 'statevector':
                return { params: {} };
            case 'noise': {
                const model = document.getElementById('an-noise-model').value;
                if (model === 'device') {   // the chip's measured errors: no p
                    if (!targets || !targets.isDevice()) return { error: 'Choose a device as the target to use Device noise.' };
                    return { params: { model, shots: NOISE_SHOTS } };
                }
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
            case 'observable': {
                const check = checkObservable(obsInput.value);
                return check.error ? { error: check.error } : { params: { observable: check.text } };
            }
            case 'sweep':
                return collectSweep();
            case 'equivalence': {
                if (!compareUi || !compareUi.pair) return { error: 'Add a second circuit to compare.' };
                return { params: { circuitA: compareUi.pair.a, circuitB: compareUi.pair.b } };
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
    /**
     * Sends one analysis. `opts.auto` is the Observable following a slider: the
     * previous request is cancelled (latest wins), the shown value stays until
     * the new one arrives, and the button does not change.
     */
    function run(ctl, opts) {
        const auto = !!(opts && opts.auto);
        if ((ctl.running && !auto) || !store.hasCircuits()) return;
        const file = store.getActiveFile();
        const circuit = store.getSelectedName();
        if (!file || !file.uri || !circuit) return;

        let params;
        if (auto) {
            params = Object.assign({}, opts.params);
        } else {
            const collected = collectParams(ctl.op);
            if (collected.error) {
                showValidation(ctl, collected.error);
                return;
            }
            hideValidation(ctl);
            params = collected.params;
        }
        ctl.pair = ctl.op === 'equivalence' ? { a: params.circuitA, b: params.circuitB } : null;
        const values = ctl.op === 'equivalence' ? pairValues(ctl.pair) : currentValues();
        if (values) params.parameterValues = values;
        // The Target applies to Simulation, Optimize and Noise's Device model only (V2 spec §8).
        const target = Target ? Target.requestTarget(ctl.op, currentTarget(), params.model) : undefined;
        if (target) params.target = target;
        ctl.runTarget = Target ? Target.targetKey(ctl.op, currentTarget(), params.model) : '';

        if (ctl.running && ctl.requestId) vscode.postMessage({ type: 'analyzeCancel', requestId: ctl.requestId });
        ctl.running = true;
        ctl.auto = auto;
        ctl.requestId = ctl.op + '-' + (++seq);
        ctl.runKey = keyFor(ctl);
        ctl.runCircuit = file.uri + '\n' + circuit;
        ctl.runParams = params;
        if (!auto) {
            ctl.results.replaceChildren();
            ctl.chart = null;
            ctl.usedKey = null;
            ctl.usedTarget = undefined;
            ctl.notice.hidden = true;
            ctl.label.textContent = 'Running…';
            ctl.spinner.hidden = false;
        }
        ctl.cancelRow.hidden = true;
        clearTimeout(ctl.slowTimer);
        ctl.slowTimer = setTimeout(() => { if (ctl.running) ctl.cancelRow.hidden = false; }, CANCEL_AFTER_MS);
        updateAvailability();

        vscode.postMessage({
            type: 'analyzeRun', requestId: ctl.requestId, op: ctl.op,
            uri: file.uri, circuit, params,
        });
    }

    function finish(ctl) {
        ctl.running = false;
        ctl.auto = false;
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
            ctl.usedKey = null;
            ctl.usedTarget = undefined;
            ctl.notice.hidden = true;
            ctl.computed = null;
            ctl.chart = null;
            if (ctl.resizeObserver) { ctl.resizeObserver.disconnect(); ctl.resizeObserver = null; }
            showPlaceholder(ctl);
        });
        syncSweepControls();
        if (compareUi) compareUi.pair = null;   // A = the newly selected circuit again
        syncCompare();
    }

    // ── Compare (inside its own card): the two dropdowns ──────────────────
    /** Fills the dropdowns from the file's circuits; keeps the user's choice while both circuits still exist. */
    function syncCompare() {
        if (!compareUi || !Compare) return;
        const names = store.getCircuitNames();
        const key = names.join('\u0000');
        const two = names.length >= 2;
        compareUi.pickers.forEach(row => { row.hidden = !two; });
        compareUi.none.hidden = two || !store.hasCircuits();
        controllers.equivalence.results.hidden = !two;   // "Choose two circuits…" would contradict the hint above it
        if (!two) {
            compareUi.names = null;
            compareUi.pair = null;
            return;
        }
        const pair = (compareUi.pair && Compare.validPair(names, compareUi.pair.a, compareUi.pair.b))
            || Compare.defaultPair(names, store.getSelectedName());
        if (compareUi.names !== key) {
            compareUi.names = key;
            [compareUi.a, compareUi.b].forEach(select => select.replaceChildren(...names.map(n => el('option', { text: n, attrs: { value: n } }))));
        }
        compareUi.pair = pair;
        compareUi.a.value = pair.a;
        compareUi.b.value = pair.b;
    }

    /** A dropdown changed: the result on screen belongs to the old pair, so it goes. */
    function onComparePick() {
        const ctl = controllers.equivalence;
        compareUi.pair = { a: compareUi.a.value, b: compareUi.b.value };
        if (ctl.running && ctl.requestId) vscode.postMessage({ type: 'analyzeCancel', requestId: ctl.requestId });
        finish(ctl);
        hideValidation(ctl);
        ctl.usedKey = null;
            ctl.usedTarget = undefined;
        ctl.notice.hidden = true;
        showPlaceholder(ctl);
    }

    /** Run buttons need at least one extracted circuit for the active file (spec §5 "Circuit Context"). */
    function updateAvailability() {
        const has = store.hasCircuits();
        Object.values(controllers).forEach(ctl => {
            ctl.btn.disabled = !has || (ctl.running && !ctl.auto) || (ctl.op === 'equivalence' && !(compareUi && compareUi.pair));
        });
        hint.hidden = has;
        if (!has) {
            const entry = store.getEntry();
            const failed = entry && (entry.status === 'error' || entry.status === 'cancelled');
            hint.textContent = failed
                ? 'No circuit could be extracted from this file. Fix the problem shown in Monitor, then try again.'
                : 'Analysis unlocks once a circuit has been extracted from this file.';
        }
    }

    // ── Messages from the extension: the Target switch ─────────────────────
    //   extension → webview  devicesResult { ok, devices | error }   answer to devicesFetch (GET /devices)
    //                        targetState { target }                  the target remembered for this workspace
    //   webview → extension  devicesFetch {}, targetSave { target }
    window.addEventListener('message', event => {
        const msg = event.data;
        if (!msg || !targets) return;
        if (msg.type === 'devicesResult') {
            if (msg.ok) targets.setDevices(msg.devices); else targets.setDevicesError(msg.error);
        } else if (msg.type === 'targetState') {
            targets.load(msg.target);
        }
    });
    if (targets) {
        requestDevices();
        // Not signed in, or the backend was down: look again when Analyze is shown.
        document.addEventListener('tabChanged', e => {
            if (e && e.detail && e.detail.viewId === 'analyze' && targets.error()) requestDevices();
        });
    }

    // ── Messages from the extension (handoff §6.6) ─────────────────────────
    window.addEventListener('message', event => {
        const msg = event.data;
        if (!msg || typeof msg.type !== 'string') return;
        if (msg.type === 'analyzeCardsState') {   // X-1: the remembered open/closed cards
            if (collapse) collapse.load(msg.cards);
            return;
        }
        if (msg.type !== 'analyzeResult' && msg.type !== 'analyzeCancelled') return;
        const ctl = controllers[msg.op];
        if (!ctl || !ctl.running || ctl.requestId !== msg.requestId) return; // stale or reset
        finish(ctl);
        // X-1: a result (or error) for a collapsed card marks its header; a cancel does not.
        if (msg.type === 'analyzeResult' && collapse) collapse.resultArrived(cardOf(ctl.op));
        if (msg.type === 'analyzeCancelled') {
            ctl.usedKey = null;
            ctl.usedTarget = undefined;
            ctl.notice.hidden = true;
            ctl.results.replaceChildren(el('div', { className: 'analyze-placeholder' }, [icon('debug-stop'), el('span', { text: ' Cancelled.' })]));
            return;
        }
        if (!msg.ok) {
            ctl.usedKey = null;
            ctl.usedTarget = undefined;
            ctl.notice.hidden = true;
            renderError(ctl, msg.error, msg.code);
            return;
        }
        try {
            RENDERERS[ctl.op](ctl.results, msg.result || {}, ctl);
            ctl.usedKey = ctl.runKey;
            ctl.usedTarget = ctl.runTarget;
            if (ctl.op === 'observable') {
                ctl.computed = ctl.runCircuit;           // from now on the value follows the sliders
                ctl.computedParams = ctl.runParams;
            }
            refreshNotices();
        } catch (err) {
            console.error('Analyze render failed', err);
            ctl.usedKey = null;
            ctl.usedTarget = undefined;
            renderError(ctl, 'The analysis returned a result that could not be displayed.', 'INVALID_RESPONSE');
        }
    });

    document.addEventListener('circuitSelectionChanged', resetAll);
    store.subscribe(() => { syncCompare(); updateAvailability(); syncSweepControls(); });
    if (compareUi) {
        compareUi.a.addEventListener('change', onComparePick);
        compareUi.b.addEventListener('change', onComparePick);
    }
    syncCompare();
    updateAvailability();

    // Slider moves: the heavy cards only show the notice; the sweep marker follows; the Observable
    // value re-runs 300 ms after the last change (the store debounces), once it was computed.
    if (paramStore) {
        paramStore.onChange(() => { refreshNotices(); syncSweepControls(); moveSweepMarker(); });
        // Only while Analyze is showing: a hidden Observable card catches up when it is shown again
        // (it re-runs if its value was computed for other parameter values).
        const followSliders = () => {
            const ctl = controllers.observable;
            const sel = selection();
            if (!ctl.computed || !sel || sel.disabled || ctl.computed !== sel.uri + '\n' + sel.circuit) return;
            if (!paramStore.isVisible('analyze')) return;
            if (collapse && !collapse.isExpanded('observable')) return;   // X-1: catches up when opened
            if (ctl.usedKey === keyFor(ctl) || (ctl.running && ctl.runKey === keyFor(ctl))) return;   // already for these values
            run(ctl, { auto: true, params: ctl.computedParams });
        };
        paramStore.onCommit(followSliders);
        paramStore.onVisible(followSliders);
        if (collapse) collapse.onChange(op => { if (op === 'observable' && collapse.isExpanded(op)) followSliders(); });
    }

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

    // ── Sweep (inside the Observable card) ─────────────────────────────────
    function buildSweepBlock() {
        const def = { op: 'sweep', title: 'Sweep', button: 'Run sweep', placeholder: 'Choose a parameter and run the sweep.' };
        const ctl = makeController(def);
        const select = el('select', { className: 'select', attrs: { id: 'an-sweep-param', 'aria-label': 'Parameter to sweep' } });
        const startInput = el('input', { className: 'input', attrs: { id: 'an-sweep-start', type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': 'Sweep start' } });
        const stopInput = el('input', { className: 'input', attrs: { id: 'an-sweep-stop', type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': 'Sweep stop' } });
        const pointsInput = el('input', {
            className: 'input', attrs: {
                id: 'an-sweep-points', type: 'number', min: '2', max: String(MAX_SWEEP_POINTS), step: '1', value: String(DEFAULT_SWEEP_POINTS),
                inputmode: 'numeric', 'aria-label': 'Number of sweep points',
            },
        });
        pointsInput.value = String(DEFAULT_SWEEP_POINTS);
        const controls = el('div', { className: 'analyze-controls' }, [
            el('label', { className: 'control-row' }, [el('span', { className: 'control-label', text: 'Parameter' }), select]),
            el('div', { className: 'sweep-range' }, [
                el('label', { className: 'control-row' }, [el('span', { className: 'control-label', text: 'From' }), startInput]),
                el('label', { className: 'control-row' }, [el('span', { className: 'control-label', text: 'To' }), stopInput]),
                el('label', { className: 'control-row' }, [el('span', { className: 'control-label', text: 'Points' }), pointsInput]),
            ]),
        ]);
        const none = el('div', { className: 'analyze-caption', text: 'This circuit has no parameters to sweep.' });
        const body = el('div', { className: 'sweep-body' }, [controls, ctl.actions, ctl.validation, ctl.notice, ctl.results]);
        const block = el('div', { className: 'sweep-block' }, [el('h3', { className: 'analyze-subtitle', text: 'Sweep' }), none, body]);

        sweepUi = { ctl, select, startInput, stopInput, pointsInput, none, body, key: null };
        [startInput, stopInput, pointsInput].forEach(input => {
            input.addEventListener('input', () => hideValidation(ctl));
            input.addEventListener('keydown', e => { if (e.key === 'Enter') run(ctl); });
        });
        select.addEventListener('change', () => { fillSweepRange(); hideValidation(ctl); });
        return block;
    }

    /** `−π` and `π` for the default range, else the plain number: what the From/To boxes show. */
    function rangeText(v) {
        if (v === -Math.PI) return '-π';
        if (v === Math.PI) return 'π';
        return PARAMS.formatValue(v);
    }

    function fillSweepRange() {
        const sel = selection();
        if (!sel || !sweepUi) return;
        const entry = paramStore.entries(sel.uri, sel.circuit).find(e => e.name === sweepUi.select.value);
        if (!entry) return;
        sweepUi.startInput.value = rangeText(entry.min);
        sweepUi.stopInput.value = rangeText(entry.max);
    }

    /** The Parameter menu follows the selected circuit's parameters (and the box is hidden when there are none). */
    function syncSweepControls() {
        if (!sweepUi) return;
        const sel = selection();
        sweepUi.none.hidden = !!sel;
        sweepUi.body.hidden = !sel;
        if (!sel) { sweepUi.key = null; return; }
        const key = sel.uri + '\n' + sel.circuit + '\n' + sel.names.join('\u0000');
        if (sweepUi.key === key) return;
        const previous = sweepUi.select.value;
        sweepUi.key = key;
        sweepUi.select.replaceChildren(...sel.names.map(n => el('option', { text: n, attrs: { value: n } })));
        sweepUi.select.value = sel.names.includes(previous) ? previous : sel.names[0];
        if (!sel.names.includes(previous)) fillSweepRange();
    }

    /** `{ params }` or `{ error }` for a sweep (the same rules as the runner, so a wrong value costs no request). */
    function collectSweep() {
        const obs = checkObservable(obsInput.value);
        if (obs.error) return { error: obs.error };
        const sel = selection();
        if (!sel || !sweepUi) return { error: 'This circuit has no parameters to sweep.' };
        const start = PARAMS.parseNumber(sweepUi.startInput.value);
        const stop = PARAMS.parseNumber(sweepUi.stopInput.value);
        if (start === null || stop === null) return { error: 'From and To must be numbers (for example -3.14 or pi/2).' };
        if (start === stop) return { error: 'From and To must differ.' };
        const raw = String(sweepUi.pointsInput.value || '').trim();
        const points = Number(raw);
        if (!/^\d+$/.test(raw) || points < 2 || points > MAX_SWEEP_POINTS) {
            return { error: 'Points must be a whole number from 2 to ' + MAX_SWEEP_POINTS + '.' };
        }
        const parameter = sweepUi.select.value;
        if (!sel.names.includes(parameter)) return { error: 'Choose a parameter to sweep.' };
        sweepUi.ctl.sweptName = parameter;
        return { params: { observable: obs.text, parameter, start, stop, points } };
    }

    /** The chart's vertical marker follows the swept parameter's slider (no request). */
    function moveSweepMarker() {
        const ctl = sweepUi && sweepUi.ctl;
        const sel = selection();
        if (!ctl || !ctl.chart || !sel || !(ctl.sweptName in sel.values)) return;
        ctl.chart.setMarker(sel.values[ctl.sweptName]);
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
        const rank = g => { const i = GATE_RANK.indexOf(g); return i < 0 ? GATE_RANK.length : i; };
        return list.sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));
    }

    /** The self-check line under the Optimize table (V2 spec §9): behaviour preserved / changed / skipped. */
    function selfCheckNode(selfCheck) {
        const line = Compare ? Compare.selfCheckLine(selfCheck) : null;
        if (!line) return null;
        return el('div', { className: 'selfcheck-line is-' + line.kind, attrs: { role: 'status' } }, [icon(line.icon), el('span', { text: line.text })]);
    }

    // ── Device results (V2 spec §8): explain first, details on demand ──────
    /** "Learn: NISQ devices · Noise & decoherence": opens the lessons hardware/nisq.md and hardware/noise.md. */
    function learnLinks() {
        const row = el('div', { className: 'analyze-caption device-links' }, [el('span', { text: 'Learn: ' })]);
        Target.LESSONS.forEach((lesson, i) => {
            if (i) row.appendChild(el('span', { text: ' · ' }));
            const link = el('button', { className: 'link-btn', text: lesson.title, attrs: { type: 'button' } });
            link.addEventListener('click', () => {
                if (window.switchTab) window.switchTab('learn');
                vscode.postMessage({ type: 'openLesson', id: lesson.id, domainId: lesson.domainId });
            });
            row.appendChild(link);
        });
        return row;
    }

    /** The plain-language line and the Learn links: what a device result opens with. */
    function deviceIntro(r) {
        const summary = Target.summarize(r.device);
        return [
            summary ? el('div', { className: 'device-summary is-' + summary.kind, text: summary.headline, attrs: { role: 'status' } }) : null,
            learnLinks(),
        ].filter(Boolean);
    }

    /** The "Details" expander: layout, native gates, errors of the connections used, the snapshot. */
    function detailsNode(details) {
        const sections = Target.detailsModel(details);
        if (!sections.length) return null;
        const body = [el('summary', { text: 'Details' })];
        sections.forEach(section => {
            body.push(el('h3', { className: 'analyze-subtitle device-details-title', text: section.title }));
            section.rows.forEach(row => body.push(el('div', { className: 'device-row', text: row })));
        });
        return el('details', { className: 'device-details' }, body);
    }

    /** The map and the Details expander: what a device result ends with. */
    function deviceOutro(r) {
        const nodes = [];
        if (DeviceMap && r.map && Array.isArray(r.map.qubits) && r.device) {
            nodes.push(DeviceMap.create(document, { map: r.map, name: r.device.name }).root);
        }
        nodes.push(detailsNode(r.details));
        return nodes.filter(Boolean);
    }

    /** "Layout: q0→112 · q1→126 · …": which chip qubit each of the program's qubits sits on. */
    function layoutLine(device) {
        const layout = Array.isArray(device.layout) ? device.layout : [];
        if (!layout.length) return null;
        const shown = layout.slice(0, 6).map((p, i) => 'q' + i + '→' + p);
        return 'Layout: ' + shown.join(' · ') + (layout.length > shown.length ? ' · …' : '');
    }

    /** "Gates on the chip: ecr 12 · rz 30": the native gates the routed circuit uses (barriers left out). */
    function nativeCountsLine(device) {
        const ops = device.nativeOps || {};
        const names = Object.keys(ops).filter(k => k !== 'barrier' && Number(ops[k]) > 0)
            .sort((a, b) => (ops[b] - ops[a]) || (a < b ? -1 : 1));
        return names.length ? 'Gates on the chip: ' + names.map(k => k + ' ' + ops[k]).join(' · ') : null;
    }

    // ── Renderers (spec §5 "Result Rendering") ─────────────────────────────
    const RENDERERS = {
        simulate(target, r) {
            const counts = r.counts || {};
            const shots = Number(r.shots) || Object.values(counts).reduce((a, b) => a + b, 0);
            if (r.deviceCounts && r.device && Target) return renderDeviceSimulation(target, r, counts, shots);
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
            const onDevice = r.model === 'device' && !!r.device && !!Target;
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
                el('span', { className: 'legend-swatch' }), el('span', { text: onDevice ? r.device.name : 'Noisy' }),
            ]);
            const fidelity = Number(r.hellingerFidelity);
            const wrong = onDevice ? Target.outcomeLine(ideal, noisy) : null;
            target.replaceChildren(...[
                ...(onDevice ? deviceIntro(r) : []),
                legend,
                renderBars(rows),
                moreLine(more),
                el('div', { className: 'analyze-summary', text: 'Hellinger fidelity ' + (Number.isFinite(fidelity) ? fidelity.toFixed(3) : '—') }),
                wrong ? el('div', { className: 'analyze-caption', text: wrong }) : null,
                r.measurementsAdded ? note('No measurements in circuit — measured all qubits.') : null,
                ...(onDevice ? deviceOutro(r) : []),
            ].filter(Boolean));
        },

        observable(target, r) {
            const value = Number(r.expectation);
            const fixed6 = x => (x < 0 && Math.abs(x) >= 5e-7 ? MINUS : '') + Math.abs(x).toFixed(6);
            const terms = Number(r.terms) || 0;
            target.replaceChildren(...[
                el('div', { className: 'analyze-summary obs-value', text: '⟨O⟩ = ' + (Number.isFinite(value) ? fixed6(value) : '—') }),
                r.imag !== undefined && Number.isFinite(Number(r.imag)) ? el('div', { className: 'analyze-caption', text: 'Im = ' + fixed6(Number(r.imag)) }) : null,
                el('div', { className: 'analyze-caption', text: terms + (terms === 1 ? ' term' : ' terms') + ' · exact, ideal simulator (no shots, no noise)' }),
            ].filter(Boolean));
        },

        sweep(target, r, ctl) {
            const points = (Array.isArray(r.points) ? r.points : [])
                .filter(p => p && Number.isFinite(Number(p.value)) && Number.isFinite(Number(p.expectation)))
                .map(p => ({ value: Number(p.value), expectation: Number(p.expectation) }));
            const parameter = typeof r.parameter === 'string' ? r.parameter : String(ctl.sweptName || '');
            if (!points.length || !Chart) {
                target.replaceChildren(note('The sweep returned no points.'));
                ctl.chart = null;
                return;
            }
            ctl.sweptName = parameter;
            const sel = selection();
            const marker = sel && parameter in sel.values ? sel.values[parameter] : null;
            const chart = Chart.create(document, { points, parameter, marker });
            // The summary is real text under the chart: min and max and where they occur (accessible without the picture).
            target.replaceChildren(chart.root, el('div', { className: 'analyze-caption sweep-summary', text: Chart.summarize(points, parameter).text }));
            ctl.chart = chart;
            if (chart.root.clientWidth) chart.resize(chart.root.clientWidth);
            if (ctl.resizeObserver) ctl.resizeObserver.disconnect();
            if (typeof ResizeObserver !== 'undefined') {
                ctl.resizeObserver = new ResizeObserver(() => { if (ctl.chart === chart && chart.root.clientWidth) chart.resize(chart.root.clientWidth); });
                ctl.resizeObserver.observe(chart.root);
            }
        },

        equivalence(target, r) {
            const view = Compare ? Compare.describe(r) : null;
            if (!view) {
                target.replaceChildren(note('The comparison returned a result that could not be displayed.'));
                return;
            }
            target.replaceChildren(...[
                el('div', { className: 'compare-result is-' + view.kind, attrs: { role: 'status' } }, [
                    icon(view.icon), el('span', { text: view.headline }),
                ]),
                ...view.extra.map(line => el('div', { className: 'analyze-caption compare-extra', text: line })),
                el('div', { className: 'analyze-caption', text: view.details }),
            ]);
        },

        optimize(target, r) {
            const before = r.before || {};
            const after = r.after || {};
            if (r.device && Target) return renderDeviceOptimize(target, r, before, after);
            const row = (name, b, a) => el('div', { className: 'opt-row' }, [
                el('span', { className: 'opt-label', text: name }),
                el('span', { className: 'opt-values', text: b + ' → ' + a }),
                el('span', { className: 'opt-delta', text: '(' + formatDelta(Number(b), Number(a)) + ')' }),
            ]);
            target.replaceChildren(...[
                row('Depth', before.depth ?? '—', after.depth ?? '—'),
                row('Gates', before.gates ?? '—', after.gates ?? '—'),
                selfCheckNode(r.selfCheck),
                Number(r.level) === 0 ? note('Level 0 applies no optimization') : null,
                el('div', { className: 'analyze-caption', text: 'Basis ' + orderedBasis(r.basisGates).join(', ') + ' · compared with level 0' }),
            ].filter(Boolean));
        },
    };

    /** Simulation on a device: the device histogram next to the ideal one, and how alike they are. */
    function renderDeviceSimulation(target, r, counts, shots) {
        const device = r.deviceCounts || {};
        const { keys, more } = limitOutcomes(counts, r.numClbits, device);
        const max = maxOf(keys, counts, device);
        const rows = keys.map(k => ({
            label: k,
            bars: [
                { fraction: max ? (counts[k] || 0) / max : 0, text: formatPercent(counts[k] || 0, shots), muted: true },
                { fraction: max ? (device[k] || 0) / max : 0, text: formatPercent(device[k] || 0, shots), muted: false },
            ],
        }));
        const legend = el('div', { className: 'bar-legend' }, [
            el('span', { className: 'legend-swatch muted' }), el('span', { text: 'Ideal' }),
            el('span', { className: 'legend-swatch' }), el('span', { text: r.device.name }),
        ]);
        const fidelity = Number(r.hellingerFidelity);
        const wrong = Target.outcomeLine(counts, device);
        target.replaceChildren(...[
            ...deviceIntro(r),
            legend,
            renderBars(rows),
            moreLine(more),
            el('div', { className: 'analyze-caption', text: 'Bit order: qₙ₋₁…q₀ (Qiskit)' }),
            el('div', { className: 'analyze-summary', text: 'Hellinger fidelity ' + (Number.isFinite(fidelity) ? fidelity.toFixed(3) : '—') }),
            wrong ? el('div', { className: 'analyze-caption', text: wrong }) : null,
            r.measurementsAdded ? note('No measurements in circuit — measured all qubits.') : null,
            ...deviceOutro(r),
        ].filter(Boolean));
    }

    /** Optimize on a device: real routing. Depth and gates from all-to-all to the chip, the SWAPs, the layout. */
    function renderDeviceOptimize(target, r, before, after) {
        const device = r.device;
        const row = (name, b, a) => el('div', { className: 'opt-row' }, [
            el('span', { className: 'opt-label', text: name }),
            el('span', { className: 'opt-values', text: b + ' → ' + a }),
            el('span', { className: 'opt-delta', text: '(' + formatDelta(Number(b), Number(a)) + ')' }),
        ]);
        const swaps = Number(device.swaps) || 0;
        const layout = layoutLine(device);
        const counts = nativeCountsLine(device);
        target.replaceChildren(...[
            ...deviceIntro(r),
            row('Depth', before.depth ?? '—', after.depth ?? '—'),
            row('Gates', before.gates ?? '—', after.gates ?? '—'),
            el('div', { className: 'opt-row' }, [
                el('span', { className: 'opt-label', text: 'SWAPs added' }),
                el('span', { className: 'opt-values', text: String(swaps) }),
            ]),
            selfCheckNode(r.selfCheck),
            layout ? el('div', { className: 'analyze-caption', text: layout }) : null,
            counts ? el('div', { className: 'analyze-caption', text: counts }) : null,
            el('div', { className: 'analyze-caption', text: 'Basis ' + orderedBasis(r.basisGates).join(', ') + ' · all qubits connected → ' + device.name }),
            ...deviceOutro(r),
        ].filter(Boolean));
    }
})();
