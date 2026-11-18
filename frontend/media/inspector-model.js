/* =========================================================================
   inspector-model.js: the Canvas Step mode state machine (V2 spec §4, "F1").

   No DOM here, so it runs under plain Node for the unit tests
   (frontend/test/inspector.test.js). inspector.js keeps one state per file
   URI and calls `reduce(state, action)`, which returns
   `{ state, effects }`. Effects are messages to post to the extension:

     { type: 'inspectRun', requestId, uri, circuit, refresh, parameterValues? }
     { type: 'inspectCancel', requestId }
     { type: 'inspectStep', uri, line }      line: 1-based, or null (no mark)

   status: 'idle'    Live mode, or Step mode with nothing requested yet
           'loading' request in flight (< 2s)      'slow' (≥ 2s, Cancel shown)
           'ready'   result shown (`stale`: the code changed since; `updating`: a request for
                     new parameter values is in flight and the shown result stays, V2-F4)
           'paused'  the code changed and there is no result: "Refresh to re-run"
           'error'   the request failed (`error`); the Live drawing stays usable
           'cancelled'
   ========================================================================= */

(function (root) {
    'use strict';

    const MAX_QUBITS = 12;          // V2 spec §4.3 (the runner checks it too)
    const SPHERE_WINDOW = 8;        // spheres shown at once (research §3.2)

    function initial() {
        return {
            mode: 'live',
            status: 'idle',
            requestId: null,
            circuit: null,        // circuit the request / result is for
            version: null,        // document version of the inspected extraction
            snapshot: null,       // that extraction's circuit (drawing, drawingMap, lines)
            result: null,         // the /inspect result
            elapsedMs: null,
            current: 0,           // current step, 0 … lastStep(state)
            stale: false,
            valuesKey: null,      // JSON of the parameter values the shown / requested steps are for (V2-F4)
            updating: false,      // a parameter-value re-run is in flight; the shown steps stay meanwhile (V2-F4)
            error: null,          // { message, code, parameters }
            note: null,           // a message shown with the paused banner (e.g. why Refresh failed)
            lastLine: undefined,  // last line posted with inspectStep (skip repeats)
            window: 0,            // first qubit of the sphere window (> 8 qubits)
        };
    }

    function lastStep(s) {
        return s.result && Array.isArray(s.result.steps) ? Math.max(0, s.result.steps.length - 1) : 0;
    }

    function clamp(n, lo, hi) {
        return Math.max(lo, Math.min(hi, n));
    }

    /** Source line (1-based) of step k's instruction, or null (step 0, unknown line). */
    function lineOfStep(s, k) {
        const step = s.result && s.result.steps ? s.result.steps[k] : null;
        const line = step && step.op ? step.op.line : null;
        return Number.isInteger(line) && line > 0 ? line : null;
    }

    /** Instruction indices (in qc.data) the drawing marks as the current step. */
    function currentIndices(s) {
        const step = s.result && s.result.steps ? s.result.steps[s.current] : null;
        return step && Number.isInteger(step.index) ? [step.index] : [];
    }

    /** The step a click on gate spans of these instructions jumps to, or null if none is reachable. */
    function stepForGates(s, indices) {
        const last = lastStep(s);
        const reachable = (indices || []).filter(i => Number.isInteger(i) && i >= 0 && i + 1 <= last).sort((a, b) => a - b);
        return reachable.length ? reachable[0] + 1 : null;
    }

    /** The step that a scrubber key moves to, or null if the key is not one of the scrubber's. */
    function stepForKey(s, key) {
        const last = lastStep(s);
        switch (key) {
            case 'ArrowLeft': case 'ArrowDown': return clamp(s.current - 1, 0, last);
            case 'ArrowRight': case 'ArrowUp': return clamp(s.current + 1, 0, last);
            case 'Home': return 0;
            case 'End': return last;
            default: return null;
        }
    }

    /** Text of the "step k / N" label. */
    function stepLabel(s) {
        return 'step ' + s.current + ' / ' + lastStep(s);
    }

    /** The decoration the editor should show now: the current step's line while fresh. */
    function wantedLine(s) {
        if (s.mode !== 'step' || s.status !== 'ready' || s.stale) return null;
        return lineOfStep(s, s.current);
    }

    /** Appends an inspectStep effect if the wanted line changed. */
    function syncLine(s, uri, effects) {
        const line = wantedLine(s);
        if (line !== s.lastLine) {
            s.lastLine = line;
            effects.push({ type: 'inspectStep', uri, line });
        }
    }

    /** Qubit windows for the sphere picker: [{ start, end, label }], end inclusive. */
    function sphereWindows(numQubits) {
        const out = [];
        for (let start = 0; start < numQubits; start += SPHERE_WINDOW) {
            const end = Math.min(numQubits, start + SPHERE_WINDOW) - 1;
            out.push({ start, end, label: start === end ? String(start) : start + '–' + end });
        }
        return out;
    }

    let seq = 0;
    function nextRequestId() {
        return 'inspect-' + (++seq);
    }

    /**
     * Starts a request for `circuit` (cancelling one in flight). A circuit wider
     * than the Inspector's cap fails at once, without a request.
     */
    function request(s, uri, action, effects, refresh, soft) {
        if (s.requestId && (s.status === 'loading' || s.status === 'slow' || s.updating)) {
            effects.push({ type: 'inspectCancel', requestId: s.requestId });
        }
        s.updating = false;
        const circuit = action.circuit || null;
        const sameCircuit = s.circuit === circuit;
        s.circuit = circuit;
        s.error = null;
        s.note = null;
        if (!sameCircuit) {
            s.result = null;
            s.snapshot = null;
            s.current = 0;
            s.window = 0;
        }
        if (!circuit) {
            s.status = 'idle';
            s.requestId = null;
            return;
        }
        if (Number.isInteger(action.numQubits) && action.numQubits > MAX_QUBITS) {
            s.status = 'error';
            s.requestId = null;
            s.result = null;
            s.snapshot = null;
            s.error = {
                message: 'The Inspector is limited to ' + MAX_QUBITS + ' qubits (circuit has ' + action.numQubits + ').',
                code: 'LIMIT_EXCEEDED',
            };
            return;
        }
        s.requestId = nextRequestId();
        s.valuesKey = action.parameterValues ? JSON.stringify(action.parameterValues) : null;
        if (soft) s.updating = true; else s.status = 'loading';
        const msg = { type: 'inspectRun', requestId: s.requestId, uri, circuit, refresh: !!refresh };
        if (action.parameterValues && typeof action.parameterValues === 'object') msg.parameterValues = action.parameterValues;
        effects.push(msg);
    }

    /**
     * Actions:
     *   { type: 'enter', circuit, numQubits }        the user chose Step
     *   { type: 'leave' }                            the user chose Live
     *   { type: 'show', circuit, numQubits }         selection or active file changed while in Step mode
     *   { type: 'refresh', circuit, numQubits }      Refresh (re-extract, then inspect)
     *   { type: 'params', circuit, numQubits, parameterValues }
     *                                                the parameter values changed (committed 300 ms after the
     *                                                last slider move, latest wins): inspect again, keeping the
     *                                                steps shown until the new ones arrive (V2-F4)
     *   { type: 'slow', requestId }                  2s passed
     *   { type: 'result', msg }                      inspectResult from the extension
     *   { type: 'cancelled', msg }                   inspectCancelled
     *   { type: 'stale', stale }                     inspectStale
     *   { type: 'goto', step }                       scrubber / slider / buttons
     *   { type: 'key', key }                         scrubber keys (← → Home End)
     *   { type: 'gates', indices }                   click on gate spans in the drawing
     *   { type: 'window', start }                    sphere picker
     *   { type: 'hidden' }                           the file is no longer active (the extension clears the mark)
     */
    function reduce(prev, uri, action) {
        const s = Object.assign({}, prev);
        const effects = [];
        switch (action.type) {
            case 'enter':
                s.mode = 'step';
                request(s, uri, action, effects, false);
                break;
            case 'leave':
                if (s.requestId && (s.status === 'loading' || s.status === 'slow' || s.updating)) {
                    effects.push({ type: 'inspectCancel', requestId: s.requestId });
                }
                s.updating = false;
                s.mode = 'live';
                s.status = s.result ? 'ready' : 'idle';
                s.requestId = null;
                break;
            case 'show':
                if (s.mode !== 'step') break;
                request(s, uri, action, effects, false);
                break;
            case 'refresh':
                if (s.mode !== 'step') break;
                request(s, uri, action, effects, true);
                break;
            case 'params':
                if (s.mode !== 'step') break;
                // With steps on screen for this circuit they stay (and the scrubber with them) until the new ones arrive.
                request(s, uri, action, effects, false, s.status === 'ready' && !!s.result && s.circuit === (action.circuit || null));
                break;
            case 'slow':
                if (s.status === 'loading' && action.requestId === s.requestId) s.status = 'slow';
                break;
            case 'result': {
                const msg = action.msg || {};
                if (!s.requestId || msg.requestId !== s.requestId) break;   // older or cancelled request
                s.requestId = null;
                s.updating = false;
                if (msg.ok && msg.result && Array.isArray(msg.result.steps)) {
                    const keep = s.result && s.circuit === msg.circuit;
                    s.status = 'ready';
                    s.result = msg.result;
                    s.snapshot = msg.snapshot || null;
                    s.version = msg.version;
                    s.elapsedMs = typeof msg.elapsedMs === 'number' ? msg.elapsedMs : null;
                    s.stale = false;
                    s.error = null;
                    s.note = null;
                    s.current = keep ? clamp(s.current, 0, lastStep(s)) : 0;
                    const n = msg.result.numQubits || 0;
                    if (s.window >= n) s.window = 0;
                } else if (msg.code === 'STALE') {
                    // The code changed: keep the steps already shown (they still match their drawing).
                    s.stale = true;
                    s.status = s.result ? 'ready' : 'paused';
                    s.note = msg.error && msg.error !== 'Paused, code changed. Refresh to re-run.' ? msg.error : null;
                } else {
                    s.status = 'error';
                    s.result = null;
                    s.snapshot = null;
                    s.error = {
                        message: msg.error || 'The Inspector failed.',
                        code: msg.code || null,
                        parameters: Array.isArray(msg.parameters) ? msg.parameters.filter(p => typeof p === 'string') : null,
                    };
                }
                break;
            }
            case 'cancelled': {
                const msg = action.msg || {};
                if (!s.requestId || msg.requestId !== s.requestId) break;
                s.requestId = null;
                s.updating = false;
                s.status = s.result ? 'ready' : 'cancelled';
                if (s.result) s.note = 'Cancelled. Showing the previous result.';
                break;
            }
            case 'stale':
                s.stale = !!action.stale;
                if (!s.stale && s.status === 'paused') s.status = s.result ? 'ready' : 'idle';
                break;
            case 'goto':
                if (s.status !== 'ready') break;
                s.current = clamp(Math.round(Number(action.step) || 0), 0, lastStep(s));
                break;
            case 'key': {
                if (s.status !== 'ready') break;
                const next = stepForKey(s, action.key);
                if (next !== null) s.current = next;
                break;
            }
            case 'gates': {
                if (s.status !== 'ready') break;
                const next = stepForGates(s, action.indices);
                if (next !== null) s.current = next;
                break;
            }
            case 'window':
                if (Number.isInteger(action.start) && action.start >= 0) s.window = action.start;
                break;
            case 'hidden':
                // The extension cleared the mark itself; post it again when the file is back.
                s.lastLine = undefined;
                return { state: s, effects };
        }
        syncLine(s, uri, effects);
        return { state: s, effects };
    }

    const api = {
        MAX_QUBITS, SPHERE_WINDOW, initial, reduce, lastStep, lineOfStep, currentIndices,
        stepForGates, stepForKey, stepLabel, sphereWindows, wantedLine,
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.InspectorModel = api;
})(typeof window !== 'undefined' ? window : this);
