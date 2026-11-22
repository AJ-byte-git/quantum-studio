# QUANTUM STUDIO Frontend — Architecture Guide

## 📋 Overview

This document describes the architecture of the QUANTUM STUDIO VS Code extension frontend:

- Extension activation and lifecycle
- Component hierarchy and data flow
- Service layer and backend communication
- Webview integration and message protocol
- State management
- Error handling

The behaviour of each tab is specified in the maintainers' UI design spec (`docs/planning/UI_DESIGN_SPEC.md`, the "spec"; the `docs/` folder is not part of this repository). This guide describes how it is built. For setup and prerequisites, see [README.md](README.md): the extension needs the Quantum Studio backend running locally (Docker with Compose v2, Node.js 20+), and it talks to the address in the `quantumStudio.backendUrl` setting (default `http://localhost:3000`; see "Settings and timeouts" below).

**Document Version**: 2.3 (UI rebuild: 5-tab shell, live circuit pipeline, Analyze tab; V2: RUNNER_BUSY, gate ↔ line mapping, quantum diagnostics)
**Last Updated**: 2026-11-09

---

## 🏗️ High-Level Architecture

```text
┌──────────────────────────────────────────────────────────────────┐
│                  VS CODE EXTENSION HOST (Node 22)                │
├──────────────────────────────────────────────────────────────────┤
│  extension.ts (activation, editor events, commands)              │
│  └── QuantumSidebarProvider (WebviewViewProvider)                │
│      ├── LiveCircuitController  (Monitor + Canvas pipeline)      │
│      ├── LineMappingController  (gate ↔ line, line hints)        │
│      ├── DiagnosticsController  (squiggles, Problems, quick fix) │
│      ├── CircuitExtractorService (fetch → /api/circuit/*)        │
│      ├── AuthService, AIService, ProgressService, …              │
│      └── Webview (one HTML document)                             │
│          ├── Tab bar: Monitor | Canvas | Analyze | Chat | Learn  │
│          ├── Settings panel (overlay, opened from title-bar gear)│
│          ├── inline <script>: acquireVsCodeApi, Chat, Learn      │
│          ├── tabs.js          (tab bar, compact mode, Settings)  │
│          ├── circuit-views.js (circuit store, Monitor, Canvas)   │
│          └── analyze.js       (4 Analyze cards)                  │
│                                                                  │
│  QuantumHoverProvider (hover documentation)                      │
└──────────────────────────────────────────────────────────────────┘
          │ fetch + Bearer JWT              │ postMessage
          ▼                                 ▼
┌──────────────────────────────┐   (extension ↔ webview, see
│ Backend (Node/Express :3000) │    "Message Protocol" below)
│ /api/circuit/extract         │
│ /api/circuit/simulate …      │──► qiskit-runner (:5001, Docker)
└──────────────────────────────┘
```

There is **no local circuit parsing**. The old regex parser (`QiskitInterpreter`) and the webview SVG drawer were removed. All metrics, drawings and analyses come from real Qiskit in the runner (spec §3).

---

## 📁 Component Hierarchy

### 1. **extension.ts** — Entry Point

**Responsibilities**:
- Instantiate `QuantumSidebarProvider` and `QuantumHoverProvider`
- `onDidChangeActiveTextEditor` → `provider.updateDetection()` + `provider.onActiveEditorChanged(editor)`
- `onDidChangeTextDocument` (active document only) → `provider.updateDetection()` + `provider.onDocumentChanged(doc)`
- Auth changes → `provider.refreshAuthStatus()` + `provider.onAuthChanged(signedIn)`
- Commands: `quantum-studio.openSettings` → `provider.showSettings()` (title-bar gear and Command Palette "Quantum Studio: Open Settings"), plus `login`, `logout`, `toggleDomain`, `resetProgress`, `showDocumentation`, `healthCheck`

`package.json` contributes the `openSettings` command with `$(settings-gear)` in the view's `view/title` menu, and declares `quantumStudio.circuitViewer.maxQubits` (default 25), `quantumStudio.circuitViewer.maxGates` (default 100) `quantumStudio.canvas.lineHints` (default `true`, see LineMappingController), `quantumStudio.diagnostics.enabled` (default `true`) and `quantumStudio.diagnostics.disabledRules` (default `[]`, see DiagnosticsController). It also registers the `CodeActionProvider` and the `quantum-studio.askChat` command of the diagnostics quick fix.

---

### 2. **QuantumSidebarProvider** — Main UI Provider

**File**: `frontend/src/QuantumSidebarProvider.ts`

**Responsibilities**:
- Build the webview HTML shell (tab bar, views, Settings panel) and load the media files
- Route webview messages to services
- Own the `LiveCircuitController`, the `LineMappingController` and the in-flight Analyze requests
- Post `activeFile` whenever the active editor (or its quantum detection) changes

**Circuit-related members**:

```typescript
private readonly _extractor = new CircuitExtractorService();
private readonly _live: LiveCircuitController;             // Monitor + Canvas
private readonly _lines: LineMappingController;            // gate ↔ line mapping (V2 spec §5)
private readonly _analyzeRequests = new Map<string, AbortController>(); // keyed by webview requestId

public onDocumentChanged(doc)          // → _postActiveFile(); _live.schedule(doc)
public onActiveEditorChanged(editor)   // → _postActiveFile(editor); _live.runNow(doc)
public onAuthChanged(signedIn)         // sign-in → runNow(force); sign-out → _live.reset()
public showSettings()                  // posts showSettings; queued if the view is hidden
private _runAnalyze(msg)               // handles analyzeRun
```

`runNow` is also called on the webview's `ready` message (forced) and when the view becomes visible. `ready` also calls `_lines.onWebviewReady()`; `circuitSelected` and `revealLine` go to `_lines`.

**Eligibility** for live extraction: the document is Python, a quantum domain is detected, and the user is signed in.

**`analyzeRun`** reads the **current text** of the active editor. If its URI differs from `msg.uri`, it replies `analyzeResult { ok: false, code: 'FILE_CHANGED' }`. Otherwise it calls `CircuitExtractorService.analyze()` with an `AbortController` stored under the request's `requestId`; `analyzeCancel` aborts it and the provider replies `analyzeCancelled`.

---

### 3. **QuantumHoverProvider** — Hover Documentation

**Purpose**: Show quantum documentation on hover

**Responsibilities**:
- Detect hover over quantum syntax
- Provide hover information
- Link to documentation
- Show examples

---

## 🔄 Data Flow

### Live Circuit Pipeline (Monitor + Canvas, spec §4)

```
Edit in a Qiskit .py file
    ↓
extension.ts → provider.onDocumentChanged(doc)
    ↓
LiveCircuitController.schedule(doc)      300 ms trailing debounce
    ↓
runNow(doc)
    ├─ not eligible (not Python / not quantum / signed out) → stop
    ├─ skip-identical: same text as last request for this URI → stop (unless force)
    ├─ latest wins: abort the in-flight request (it posts nothing)
    └─ post extractStart { requestId, uri, version }     version = the document version requested
    ↓
CircuitExtractorService.extractCircuits(code, signal)   quantumStudio.timeouts.extractMs (default 10 s)
    ↓
POST /api/circuit/extract  →  backend  →  qiskit-runner (sandboxed subprocess)
    ↓
post extractResult { requestId, uri, version, circuits, elapsedMs }   (also kept as the file's "shown" extraction)
  or extractError  { requestId, uri, error, code }
    ↓
circuit-views.js store: files[uri] updated (stored for every URI, rendered only for the active file)
    ↓
Monitor metrics + diagnostics, Canvas drawing + status line, Analyze availability
```

Canvas shows `Still running… Ns` with **Cancel** after 2 s. Cancel posts `extractCancel`, the controller aborts and posts `extractCancelled`.

One extract response serves both Monitor and Canvas, so they always agree.

### Gate ↔ Line Mapping (V2 spec §5)

```
Cursor moves in the active Qiskit file (onDidChangeTextEditorSelection)
    ↓  100 ms debounce
LineMappingController → post cursorLine { uri, line }   line = cursor line (1-based),
    ↓                                                    or null if the shown extraction is stale
circuit-views.js: highlight every instruction whose lines[i].line, lines[i].callLines or (recursively)
                  lines[i].bodyLines contains it, so a cursor inside an if/for/while block lights the block

Click on a mapped gate in Canvas
    ↓
post revealLine { uri, line } → LineMappingController.reveal → select the line, revealRange(InCenterIfOutsideViewport)

Canvas selection changes (user / re-extraction / file switch)
    ↓
post circuitSelected { uri, name } → line hints for that circuit
```

**Staleness**: `LiveCircuitController.isCurrent(doc)` is true only while the extraction Canvas shows was made from the document's current content (same `version`, or the same text after an undo, which skip-identical does not re-request). While it is false (edited and not yet re-extracted, syntax error, cancelled, runner busy) the line hints are cleared, `cursorLine` is `null` and `revealLine` is ignored, so nothing points at a line that has moved. An edit clears them immediately, without the debounce.

### Canvas Step Mode: the State Inspector (V2 spec §4, "F1")

Canvas has a `Live | Step` toggle (`#canvas-mode`, a radiogroup: click, or ←/→ on the focused button). In Step mode the user plays the selected circuit one instruction at a time.

```
Step (inspector.js; first time: import() Three.js + bloch-view.js)
    ↓
post inspectRun { requestId: "inspect-<n>", uri, circuit, refresh: false, parameterValues? }
    ↓
InspectorController.run
    ├─ not the active file                         → inspectResult { ok: false, code: FILE_CHANGED }
    ├─ refresh: LiveCircuitController.runNow(doc, { force: true }), then wait until no extraction is in flight
    ├─ document ≠ the extraction Canvas shows       → inspectResult { ok: false, code: STALE }   (no request)
    ├─ circuit not in that extraction               → inspectResult { ok: false, code: CIRCUIT_NOT_FOUND }
    ├─ same circuit + extraction + parameter values as the last result → the cached result (no request; refresh never uses it)
    └─ CircuitExtractorService.analyze('inspect', { code: <the shown extraction's text>, circuit, parameterValues? })   quantumStudio.timeouts.analyzeMs (default 30 s)
         ↓  POST /api/circuit/inspect
    post inspectResult { requestId, uri, circuit, ok: true, version, snapshot, result, elapsedMs, cached }
      or inspectResult { …, ok: false, error, code, parameters? }   or inspectCancelled { requestId, uri }
    ↓
inspector.js: scrubber + state panel; Canvas draws `snapshot` (the inspected circuit) and marks the step

Scrubbing (slider, ◀ ▶, ←/→ Home/End, a click on a gate in the drawing) is local: no request
    ↓
post inspectStep { uri, line | null } → InspectorController: whole-line editor decoration (no cursor move)

Document edited → InspectorController → inspectStale { uri, stale: true } → banner "Paused, code changed. Refresh to re-run"
```

- **One request, all steps.** The runner returns every step at once (`/inspect`, see the backend's architecture guide), so scrubbing never waits on the network. Step 0 is |0…0⟩; step *k* is the state after instruction *k−1*; the label reads `step k / N`, where N is the last step computed (steps past a stop point are not reachable).
- **What is inspected.** The text of the extraction Canvas shows, not the editor's current text, so the steps always match the drawing (the response carries that circuit as `snapshot`). While the document differs from it the extension answers `STALE` and the panel shows the paused banner instead of requesting (spec: "unless that file is stale"). **Refresh** (the banner's, or Canvas's Refresh button in Step mode) sends `refresh: true`: a forced extraction first, then the inspection of its text; if that extraction fails, the old steps stay with the paused banner and the error underneath.
- **Live updates pause.** In Step mode Canvas keeps drawing the snapshot (extraction continues for Monitor and diagnostics); nothing is re-inspected automatically. Leaving Step mode cancels a request in flight, clears the mark and shows the latest Live state.
- **Switching** circuit (selector, or a re-extraction that changes it) or file while that file is in Step mode clears the panel and asks again (the extension's cache answers at once when nothing changed); a stale file shows the paused banner. The mode is remembered per file for the session (webview state `inspectorModes`, so it survives the sidebar being hidden).
- **Drawing.** The current step's spans get `.is-step` (`--step-highlight`); the F2 cursor highlight is off in Step mode. A click on a gate span jumps to that instruction's step (decision D1); in Live mode the F2 click → `revealLine` stays. Wide circuits scroll the drawing horizontally to keep the current gate in view. If the request failed (or there is no result) Canvas shows the Live drawing with its Live behaviour.
- **Status**: `Inspecting…`, after 2 s `Still running… Ns [Cancel]` (`inspectCancel`), `Cancelled. Press Refresh to try again.`, `Step mode · computed in 0.1s`. Errors appear in the panel: `RUNNER_BUSY` → "Runner busy, try again."; `RUNNER_UNAVAILABLE` adds the `docker compose` hint; `UNBOUND_PARAMETERS` → plain text "This circuit has unbound parameters: θ" with Try again when every name has a slider in the parameter strip (V2-F4: only a race can cause it); for a name without a slider (an older runner that lists no `parameters`) the old text "Assign values in code to step through it, for example:" plus `qc.assign_parameters({"θ": 0.5})` stays (`assign_parameters` accepts the name as a string key whatever the Python variable is called); a circuit wider than 12 qubits fails without a request (`LIMIT_EXCEEDED`).
- **State panel** (`#inspector-panel`): the step's caption (`After cx on q_0, q_1 · line 4`), the notices ("Inspector supports unitary prefixes only. Stopped at line N (measure).", "Truncated: showing the first 200 of N instructions."), the amplitudes (basis `|01⟩`, a probability bar, `re+im·i` to 3 decimals, the percentage; `+N more basis states`; below 260 px the value moves under its bar) and the Bloch section. Everything goes in through `textContent`.
- **Bloch spheres** (`bloch-view.js`, research §3.2 scope): one sphere per qubit, at most 8; with more qubits a picker `Show qubits 0–7 ▾` chooses a window of 8 (the amplitude list always covers the whole state). Each cell has the 3D sphere (wireframe, axes, `|0⟩ |1⟩ |+⟩ |−⟩ |+i⟩ |−i⟩`, an arrow as long as the Bloch vector), the qubit name, the readout x, y, z, θ, φ (also the cell's `aria-label`, the text alternative) and `purity 0.50` when the qubit is mixed. Without WebGL only the readouts show, with a notice.

### Analyze Flow (spec §5)

```
User clicks Run in a card (analyze.js)
    ↓
client-side validation (e.g. shots 1–100,000) → inline message, no request
    ↓
post analyzeRun { requestId: "<op>-<n>", op, uri, circuit, params }
    ↓
provider._runAnalyze → reads the active document's current text
    ↓
CircuitExtractorService.analyze(op, { code, circuit, ...params }, signal)   quantumStudio.timeouts.analyzeMs (default 30 s)
    ↓
POST /api/circuit/<op>
    ↓
post analyzeResult { requestId, op, ok: true, result, meta }
  or analyzeResult { requestId, op, ok: false, error, code }
  or analyzeCancelled { requestId, op }
    ↓
analyze.js renders the card (ignores results whose requestId is no longer current)
```

---

### Parameters, Observable and Sweep (V2 spec §7, "F4")

A circuit with symbolic parameters (`Parameter`, `ParameterVector`) gets a **parameter strip**: a slider and a number box per parameter. `/extract` lists them as `parameters: [{ name }]` in Qiskit's order (`ParameterVector` elements as `θ[0]`, `θ[1]`, …).

```
param-strip.js ── ONE store (window.paramStore, params-model.js) ── two mounts:
   top of Analyze                                  above the scrubber in Canvas Step mode (#inspector-params)

slider / number box / range edit
    ↓ onChange (at once)                           the strips repaint; Analyze cards compare values
    ↓ onCommit (300 ms after the LAST edit)        latest wins: one commit per burst
        ├─ Step mode:  inspector.js → action 'params' → inspectRun { …, parameterValues }   (steps on screen stay)
        ├─ Observable: analyze.js → analyzeRun { op: 'observable', params: { observable, parameterValues } }   (only after a first Compute)
        └─ persistence: post parametersSave { uri, data } → provider → ParameterStorage → workspaceState
```

- **Decision D1 (what re-runs).** Only **Step mode** and the **Observable value** follow the sliders (about 0.1 s of runner work each, debounced, latest wins: a newer commit cancels the request in flight). **Simulation, Statevector, Noise and Optimize never re-run by themselves**: every request carries the current `parameterValues`, the card remembers the values it ran with (`usedKey`), and while the strip differs it shows "Parameters changed. Run again" under the button, hiding it again when the values are back or the card runs. A **sweep** never re-runs either; it also shows the notice, but moving the *swept* parameter does not count (its value is not part of the sweep). Nothing runs while you are not interacting (V1 spec §14.1). **Only the showing view auto-updates**: Step mode while the Canvas tab is open, the Observable value while the Analyze tab is open (`paramStore.isVisible(view)`, from `window.quantumTabs` in `tabs.js` and `document.visibilityState`). A commit for a hidden view sends nothing; when the view is shown again (`tabChanged`, `visibilitychange`) it compares the current values with the ones its result was computed for (`valuesKey` / `usedKey`) and re-runs once if they differ, so dragging a slider with the other tab open costs nothing and values moved away and back cost no request. The backend gives `/inspect` and `/observable` their own 120/min bucket (the other analysis routes share 30/min).
- **The strip** (`param-strip.js`, one component). Per parameter: name (text only), slider, number box (Enter applies; Escape reverts; `1.5`, `1e-2`, `pi/2`, `-2pi`, `3π/4` are read), and a "range" toggle that reveals min/max (`reset` → −π…π; min < max and both finite, else an inline message and nothing changes). Defaults: value 0, range −π…π; a value is always clamped into its range. More than 6 parameters show the first 6 and "Show all (N)" / "Show fewer". Hidden when the selected circuit has no parameters. While the file is stale (the code has an error and Canvas shows the last valid state) it shows the last known parameters **disabled** and makes no request. Slider keys: the browser's range-input keys (arrows, Page Up/Down, Home/End).
- **The store** (`params-model.js`, no DOM, unit-tested under Node): `{ [uri]: { [circuit]: { [name]: { value, min, max } } } }` plus the names' order from `/extract`. `onChange` / `onCommit` / `onPersist`; `valuesKey()` (a string that changes exactly when a value does) is what the cards, the sweep and the Inspector's cache compare. A fresh extraction (`syncFile`) adds entries for new parameters and **drops** parameters that are gone from a circuit that is still in the file, from the store and from storage (D3). A circuit that has vanished from the file **keeps** its values (code is often commented out for a while); a circuit whose extraction has no `parameters` list (an older runner) is left alone.
- **Persistence (D3).** Values **and** edited ranges are remembered per file URI + circuit + parameter name across VS Code restarts: the webview posts the file's data (`parametersSave`, after each commit and each pruning), `ParameterStorage` (`frontend/src/services/ParameterStorage.ts`) validates it (finite numbers, `min < max`, value clamped, ≤ 100 circuits × 1,000 parameters per file) and caps the workspace at **200 circuits**, the least recently changed first (each circuit remembers when its values last changed; an unchanged circuit keeps its age) and keeps it in `workspaceState` under `quantumStudio.parameters.v1`; the host posts everything back as `parametersState` after `ready`, and the store merges it (stored entries win over defaults made meanwhile).
- **Observable card** (Analyze card 5, after Optimize). An input with the hint "Qiskit order: rightmost letter = qubit 0, or write Z0 Z1", **Compute**, and the result `⟨O⟩ = 0.873000` (6 decimals; `Im = …` only if the runner sends `imag`). Two syntaxes, detected automatically: dense Qiskit labels (`ZZ`, `0.5*XX + 0.5*ZI`) and sparse terms (`Z0 Z1`, `0.5*X0 - 0.25*Z1 Y2`); real coefficients; ≤ 64 terms, ≤ 1,000 characters. `observable-parser.js` mirrors the runner's rules and messages, so a wrong label length (`Label 'ZZZ' has 3 letters but the circuit has 2 qubits…`) is reported while typing (after a 300 ms pause) and on Compute with no request; the runner's message wins if the two ever differ. After the first successful Compute for a circuit the value **follows the sliders** (D1), using the text that was computed (editing the box does nothing until Compute); the old value stays on screen until the new one arrives. A selection or file change resets the card. Errors use the V1 card pattern (Running…, Cancel after 2 s, `RUNNER_BUSY`, the error text).
- **Sweep** (inside the Observable card; hidden with a note when the circuit has no parameters). Parameter menu (the circuit's parameters), From/To (default the parameter's range, `-π`…`π`; the same number syntax as the number box), Points (default 25, 2–50), **Run sweep** → `analyzeRun { op: 'sweep', params: { observable, parameter, start, stop, points, parameterValues } }`; the other parameters are bound from the strip. The inputs are checked client-side (points, From ≠ To, numbers, the observable).

- **Compare card** (Analyze card 6, after Observable; V2 spec §9, "F6"). Two dropdowns, `Circuit A ▼` and `Circuit B ▼`, list the file's circuits (`circuitStore.getCircuitNames()`). **Defaults**: A = the shared selected circuit, B = the next circuit in the file (wrapping to the first; the store selects the file's last circuit by itself, so the usual default is last → first). The same circuit may be chosen twice (trivially equivalent). With **one** circuit the dropdowns are hidden, the card says "Add a second circuit to compare" and **Check** is disabled. A re-extraction keeps the user's choice while both circuits still exist, else it falls back to the defaults; changing a dropdown **clears the result** (it belonged to the old pair) and cancels a run in flight; changing the shared selection resets every card as before. **Check** → `analyzeRun { op: 'equivalence', params: { circuitA, circuitB, parameterValues } }` with the V1 card pattern (Running…, Cancel after 2 s, `RUNNER_BUSY`, the error text; the extension passes `circuitA`/`circuitB` through to `POST /api/circuit/equivalence`). **Parameters**: `parameterValues` is built from the stored values of **both** circuits (not only the strip's): for a name in both, one value (the selected circuit's first, then A's, then B's), so the runner binds both circuits identically; values for a third circuit are ignored. **Stale**: the result remembers the values it was checked with (a key over the pair's parameters) and shows "Parameters changed. Run again" when a slider moves; it never re-runs by itself (a heavy op, D1). **Result** (`compare-model.js`, plain text via `textContent`): `pass` icon + "Equivalent (up to global phase)" (+ "Global phase differs by π/2" when the runner reports a phase), or `error` icon + "Different · process fidelity 0.7300"; for different qubit counts "Different: A has 3 qubits, B has 2 qubits" with no fidelity. A small caption gives the details (fidelity to 6 decimals, "exact, ideal", "measurements ignored"). A fidelity below 1 never prints as `1.0000` (it reads `>0.9999`). Mid-circuit measurement, the 10-qubit limit and unbound parameters arrive as the runner's own message in the card's error box.
- **Optimize self-check line.** Under the Depth/Gates rows the Optimize result shows the runner's `selfCheck`: `pass` icon "Behaviour preserved", `error` icon "Behaviour changed (fidelity 0.9800)" (shown plainly, in the error colour; it would mean a Qiskit bug or a binding problem), or `info` icon "Self-check skipped: more than 10 qubits" (the reason comes from the runner). An older runner that sends no `selfCheck` shows no line.
- **The chart** (`sweep-chart.js`, no library): an SVG built with `createElementNS` and `setAttribute`/`textContent` only (no `innerHTML`; the parameter name is only ever text). Axes with 4–5 "nice" ticks (1-2-5), faint grid, the curve with a dot per point, and a dashed vertical **marker at the swept parameter's slider value** that follows the slider without a request. Hovering moves a readout to the nearest point; the chart is one tab stop: ←/→ step through the points, Home/End jump, Escape clears; the readout `θ = 1.047, ⟨O⟩ = 0.500` is drawn beside the point and repeated as `aria-live` text under the chart. Under it, the accessible summary as text: "Minimum ⟨O⟩ = −1.000 at θ = −3.142. Maximum ⟨O⟩ = 1.000 at θ = 0. 25 points from θ = −3.142 to 3.142." The chart is redrawn at the real pixel width (a `ResizeObserver` on its container, minimum 180 px), so text never shrinks and a 220 px sidebar stays usable. Colours come from classes in `sidebar.css` (`--chart-primary`, `--chart-grid`, `--chart-marker`, `--card-bg`, `--border`, `--fg`, `--desc`); nothing is a literal.

### The Target switch: fake IBM devices (V2 spec §8, "F5")

A `Target` dropdown at the very top of Analyze (above the circuit selector and the parameter strip) chooses between the **Ideal simulator** (the default: today's behaviour) and one of the backend's **fake IBM devices**: local snapshots of real chips (their connections, native gates and measured errors). No IBM account, no network, not live hardware; the caption under the dropdown says so. The choice is remembered per workspace.

- **Files.** `frontend/media/target-model.js` (no DOM: `TargetStore` = `window.targetStore`, the wording and the map geometry; unit-tested under Node), `frontend/media/device-map.js` (the SVG map), `analyze.js` (the cards), `frontend/src/services/TargetStorage.ts` (`workspaceState`, key `quantumStudio.target.v1`, validated like `ParameterStorage`).
- **The list.** At load `analyze.js` posts `devicesFetch`; the host calls `GET /api/circuit/devices` (`CircuitExtractorService.devices()`) and answers `devicesResult { ok, devices | error }`. The dropdown lists `Ideal simulator` and `<name> · <n> qubits` for each device. If it cannot be loaded (signed out, backend down) the caption says why ("Devices unavailable: sign in to choose a device.") with a **Retry**, and showing the Analyze tab asks again. A remembered device that the list no longer has falls back to Ideal.
- **Per card.** The target travels as `params.target = { type: 'device', name }` of `analyzeRun`, only where it applies (`TargetModel.requestTarget`):
  - **Simulation** shows the device histogram next to the ideal one (two series in the existing bar style, legend `Ideal` / the device name) and their Hellinger fidelity, plus "6% of shots gave answers the ideal circuit never gives". Shots are limited to 2,000 with a device (checked before sending; the backend checks too).
  - **Noise** gains a **Device noise** model, offered only while a device is the target and chosen for you when you pick one; it uses the chip's measured errors, so the `p` slider goes away. The other models ignore the target and the card says so.
  - **Optimize** does real routing: Depth and Gates from all-to-all to the chip, **SWAPs added**, the layout (`q0→12 · q1→17 …`), the native gate counts, the F6 self-check line, the map and Details.
  - **Statevector, Observable (and its sweep), Compare and Step mode** stay ideal and say so ("Ideal simulation; the target applies to Simulation, Noise and Optimize"), under the card title and, for Step mode, under the scrubber (`#inspector-target-note`, set by `inspector.js`). They never send a target.
- **Presentation: explain first, details on demand.** Every device result opens with a plain-language line built from the backend's facts (`TargetModel.summarize`): "Needed 6 SWAPs because qubits 0 and 3 aren't connected → 3× deeper → noisier", or "No SWAPs needed: …" with the native-gate cost, with links to the Learn lessons **NISQ devices** (`q-026`, `hardware/nisq.md`) and **Noise & decoherence** (`q-024`, `hardware/noise.md`) (they bring the Learn tab forward and post `openLesson`). Then the numbers, the **device map**, and a **Details** expander (`<details>` inside the result): the layout with each qubit's readout error and T1/T2, the qubits only SWAPs pass through, the native gates, the two-qubit error of every connection used, and the snapshot date.
- **The map (F5-1).** A hand-drawn SVG coupling graph (`createElementNS` and `setAttribute`/`textContent` only; no library, no `innerHTML`; a server-supplied name is only ever text). By default the **neighbourhood**: the qubits the circuit uses plus every qubit one link away; **Show full map** draws the whole chip, larger than the sidebar (it scrolls, starting at the qubits in use). Used qubits and links are highlighted and the used qubits numbered; a link the snapshot marks **unusable** (two-qubit error 1.0) is dashed and named in its tooltip and in Details. Colours are theme tokens (`.dmap-*` in `sidebar.css`: `--chart-primary`, `--chart-muted`, `--chart-grid`, `--error`). Coordinates come from the backend (`map.qubits`), which falls back to a computed layout for a snapshot without any. A chip whose neighbourhood is the whole chip (5 and 7 qubits) has no toggle.
- **Stale results.** A result is "for" the target it ran with: changing the Target (or Noise's model) shows "Target changed. Run again" under it (the existing notice, never a re-run by itself). "Parameters changed. Run again" is unchanged and wins when both apply.
- **Parameters** (F4) apply to device runs: `parameterValues` travel with them.
- **Not changed**: the analysis messages, the ideal results and their rendering, the shared circuit selector, the strip. The shared `.link-btn` rule now colours its text with `--emphasis` (the link colour) instead of `--accent` (the button fill, which is black on the black sidebar in High Contrast themes), so every link button (Cancel, Refresh, Retry, range, the Learn links) is readable there.

### Chat Agent Mode (V2 spec §10, "F7")

**Files**: `services/AgentController.ts` (run lifecycle, polling, diff, Accept/Reject), `services/AgentService.ts` (HTTP), `media/agent-model.js` (wording, no DOM), `media/agent-view.js` (toggle + run card), `media/api-keys.js` (Settings model dropdown).

- **Toggle**: `Ask | Agent` at the top of the Chat header, a radiogroup like Canvas `Live | Step` (arrow keys switch). Ask is the existing single-turn chat, unchanged. In Agent mode:
  - the input placeholder reads "Describe a goal for the current file…" and the send button reads Run;
  - Socratic and the context preview (Ask features) are hidden.
  - The host remembers the mode for the session (`agentMode`) and re-posts it on `ready`.
- **Needs an active Qiskit file**. Otherwise a hint shows above the input and nothing is sent. The webview knows from `activeFile`; the host checks again (`_agentTarget`: Python, a Qiskit domain detected, not Cirq, signed in).
- **Start**: `agentStart { goal, apiKeyId? }`. The host takes the active document's text, `version` and SHA-256, and the Canvas-selected circuit, then `POST /api/ai/agent`.
- **Polling (F7-3)**: `GET /api/ai/agent/:runId` about once a second, **only while the view is visible and the run is not finished**. The next poll is scheduled after each answer, so polls never overlap. Hidden → the timer stops (the run continues in the backend). Visible again → one poll right away. A finished run is never polled again. A 404 (backend restarted) ends the run locally with a message.
- **Run card** (`agent-view.js`, all text via `textContent`/DOM nodes; agent output is untrusted):
  - the goal and the run log (actions and results only, e.g. "Edited lines 4–9", "Simulated ghz: 000 49.8 % · 111 50.2 % ✓");
  - a status chip: Running · Verified ✓ · Goal not verified · Failed · Cancelled · Outdated;
  - the reason (unverified/failed), the final explanation (≤ 5 sentences), "Proposal: lines 2–6" or "Best attempt so far (attempt n)";
  - the usage counter: "This run used N of your Gemini requests · tokens · sandbox runs · model";
  - buttons: Cancel (running), Show diff / Accept / Reject (a proposal), and Re-run on the current file (outdated, unverified, failed, cancelled).
  - A new run gets a new card; the old one stays, without buttons.
- **Diff**: `vscode.diff` between two read-only virtual documents served by `AgentController` (a `TextDocumentContentProvider` for scheme **`quantum-studio-agent`**): what the run started from ↔ the proposal. It opens by itself once when a run ends with a proposal that is not outdated. The diff editor's title bar has Accept ($(check)) and Reject ($(close)), commands `quantum-studio.agentAccept` / `agentReject`, shown when `resourceScheme == quantum-studio-agent && isInDiffEditor`.
  - The diff editor is not "the active file": `extension.ts` ignores active-editor changes to that scheme, and the provider's `_activeEditor()` falls back to the last real editor. Monitor, Canvas, Analyze, Ask and Agent therefore keep working on the user's file, and the live pipeline never extracts a proposal.
- **Outdated (U1)**: on every change of the run's document (any editor, also while the diff has focus), the proposal is Outdated when the text's SHA-256 differs from the one the run started from (an unchanged `version` skips the hash). Undoing back to the same text clears it. Outdated → Accept is disabled and Re-run is offered; a proposal that arrives already outdated does not open the diff.
- **Accept**: re-opens the document, re-checks the hash (never applies to changed text; it warns instead), then applies **one `WorkspaceEdit` with one replacement** covering only the changed middle of the file (`minimalReplacement`, never splitting a CRLF or a surrogate pair). One Ctrl+Z undoes it. It then closes the agent's diff tabs and shows the file; the live pipeline re-extracts it as after any edit. **Reject** discards the proposal. Nothing is ever applied without Accept.
- After a run ends the host refreshes the key list, so the keys' "Used N times" counters follow.

**Settings → AI API Keys (V2-F7, `media/api-keys.js`)**:
- Pasting a key shows "Checking key…". After 400 ms the host calls `POST /api/ai/models { key }`, which validates the key with Google and lists its models. A **model dropdown** fills in, preselected on the recommended newest stable **Flash-Lite**, each option labelled like "Gemini 3.5 Flash Lite · free tier". A hint reads "Free-tier limits are set by Google and can change; check AI Studio."
- An invalid key → "Google rejected this key… it was not saved", and Save stays disabled. If Google cannot be reached, the backend's built-in list is shown with a note. **There is no free-text model field.** Save failures are shown in the form (`apiKeyAddResult`).
- Saved keys: after each key-list refresh the host asks `GET /api/ai/models?apiKeyId=` per key (cached 10 min here, 1 h in the backend). A key whose stored model Google no longer offers (e.g. `gemini-2.0-flash`) shows a warning with a dropdown and "Use this model" → `PATCH /api/api-keys/:id`.
- The key list and the Chat key selector are now built with DOM nodes (labels are user text), no longer with `innerHTML` templates.

### Message Protocol: Extension ↔ Webview

Every webview module (`tabs.js`, `circuit-views.js`, `analyze.js`, `inspector.js`) adds its own `message` listener and handles only its own message types.

#### Extension → Webview (circuit pipeline)

| `type` | Payload |
|--------|---------|
| `activeFile` | `{ uri, fileName, isQuantum, framework, config: { maxQubits, maxGates } }` |
| `extractStart` | `{ requestId, uri, version }` |
| `extractResult` | `{ requestId, uri, version, circuits: CircuitMetadata[], elapsedMs }` |
| `extractError` | `{ requestId, uri, error, code, line?, rule? }`: `line` (V2 F3) is the 1-based line of a runtime error in the user's code; absent for syntax errors and everything else. `rule` is the runner's diagnostics id for that error (`compose-width`), when it has one |
| `extractCancelled` | `{ requestId, uri }` |
| `cursorLine` | `{ uri, line }`: the cursor line (1-based) of the active editor, or `null` when Canvas must highlight nothing (V2 F2) |
| `analyzeResult` | `{ requestId, op, ok: true, result, meta }` or `{ requestId, op, ok: false, error, code }` |
| `analyzeCancelled` | `{ requestId, op }` |
| `showSettings` | `{}` |
| `diagnosticsConfig` | `{ enabled, disabledRules }`: the diagnostics settings, posted on `ready` and whenever they change; the Monitor card hides itself when `enabled` is false and filters muted rules (V2 F3) |
| `inspectResult` | `{ requestId, uri, circuit, ok: true, version, snapshot: CircuitMetadata, result: InspectResult, elapsedMs, cached }` or `{ requestId, uri, circuit, ok: false, error, code, parameters? }`; client codes `STALE`, `FILE_CHANGED`, `CIRCUIT_NOT_FOUND` besides the backend's (V2 F1) |
| `inspectCancelled` | `{ requestId, uri }` (V2 F1) |
| `inspectStale` | `{ uri, stale }`: the document stopped (or, after an undo, started again) matching the inspected text (V2 F1) |
| `chatPrefill` | `{ text }`: show the Chat tab and type `text` into the input. Nothing is sent (V2 F3 quick fix) |
| `parametersState` | `{ files: { [uri]: { [circuit]: { [name]: { value, min, max } } } } }`: the parameter strip's remembered values and ranges, posted after `ready` (V2 F4) |
| `targetState` | `{ target: { type: 'ideal' } \| { type: 'device', name } }`: the Analyze Target remembered for this workspace, posted after `ready` (V2 F5) |
| `devicesResult` | `{ ok: true, devices: DeviceInfo[] }` or `{ ok: false, error, code? }`: the answer to `devicesFetch`, the curated fake IBM devices (V2 F5) |
| `agentState` | `{ mode: 'ask' \| 'agent', notice, run: null \| { id, goal, fileName, status: 'starting' \| queued \| running \| succeeded \| unverified \| failed \| cancelled, steps, usage, caps, explanation, reason, error, proposal: { label, attempt, editedLines } \| null, verification, outdated, outcome: null \| 'applied' \| 'rejected' } }`: the whole Agent state, after every change and on `ready` (V2 F7). The proposal text stays in the extension |
| `apiKeyModelsResult` | `{ requestId, ok: true, models, source, reason? }` or `{ requestId, ok: false, error, code }`: the pasted key's models (V2 F7) |
| `apiKeyModelStatus` | `{ statuses: { [keyId]: { storedModelAvailable, models, source } } }`: per saved key, whether its model still exists (V2 F7) |
| `apiKeyAddResult` | `{ ok, error?, code? }`: the outcome of `addApiKey` (V2 F7; `code` since V2-T) |
| `apiKeyDeleteResult` | `{ id, ok, error? }`: the outcome of `deleteApiKey`; an error shows above the key list (V2-T) |
| `backendData.apiKeysError` | a string when the key list could not be loaded; shown above the list instead of "No keys found." (V2-T) |
| `exerciseSaveFailed` | `{ exerciseId, error }`: the attempt was checked but not saved to the account; shown under its feedback (V2-T) |
| `analyzeCardsState` | `{ cards: { [op]: boolean } }`: the remembered open (`true`) / closed Analyze cards, posted after `ready`; missing ops take the defaults (V2-T, X-1) |

#### Webview → Extension (circuit pipeline)

| `type` | Payload |
|--------|---------|
| `ready` | `{}`, posted on `DOMContentLoaded` after all modules have run. The host re-runs extraction (forced) |
| `extractRefresh` | `{}`, Canvas Refresh → `runNow(force)` |
| `extractCancel` | `{ requestId }` |
| `circuitSelected` | `{ uri, name }`: Canvas's selected circuit (or `null`), on every selection change; drives the line hints (V2 F2) |
| `revealLine` | `{ uri, line }`: a mapped gate was clicked; select and reveal that line (V2 F2) |
| `analyzeRun` | `{ requestId, op, uri, circuit, params }` (`op` ∈ `simulate`, `statevector`, `noise`, `optimize`, `observable`, `sweep`, `equivalence` (V2 F6: `params` carries `circuitA`, `circuitB`); `params` may carry `parameterValues: { name: number }`, V2 F4) `params.target` (V2 F5): `{ type: 'device', name }` on `simulate`, `optimize` and `noise` with `model: 'device'`; the host sends only a well-formed device and drops anything else |
| `analyzeCancel` | `{ requestId }` |
| `inspectRun` | `{ requestId, uri, circuit, refresh, parameterValues? }`: Step mode wants the steps of `circuit`; `refresh` re-extracts first and bypasses the cache (V2 F1); `parameterValues` is the parameter strip's current values (V2 F4) |
| `inspectCancel` | `{ requestId }` (V2 F1) |
| `inspectStep` | `{ uri, line }`: the current step's source line (1-based) to mark in the editor, or `null` to clear the mark (V2 F1) |
| `parametersSave` | `{ uri, data }`: the parameter strip's values and ranges for one file, `{ [circuit]: { [name]: { value, min, max } } }` or `null` to clear; sent after each 300 ms commit and each pruning (V2 F4) |
| `targetSave` | `{ target }`: the user chose a target; the host stores it (validated) in `workspaceState`; the ideal target clears it (V2 F5) |
| `devicesFetch` | `{}`: ask for the device list (at load, on Retry, and when Analyze is shown after a failure) (V2 F5) |
| `agentMode` | `{ mode: 'ask' \| 'agent' }` (V2 F7) |
| `agentStart` | `{ goal, apiKeyId? }`: run the agent on the active file (V2 F7) |
| `agentCancel`, `agentShowDiff`, `agentAccept`, `agentReject`, `agentRerun` | `{}` (V2 F7) |
| `apiKeyModels` | `{ requestId, key }`: list the models of a key being added (V2 F7; the key is never logged) |
| `apiKeyUpdateModel` | `{ id, model }`: replace a saved key's model (V2 F7) |
| `analyzeCardsSave` | `{ cards: { [op]: boolean } }`: a card was opened or closed; stored (validated) in `workspaceState` (V2-T, X-1) |

The pre-existing messages (`update`, `detail`, `authStatus`, `authChecking`, `chatMessage`, `aiResponse`, login/logout, API keys, Learn and practice messages) are unchanged, except that `update` no longer carries `metrics`, `warnings` or `gateOperations`.

---

## 🔌 Service Layer

### 1. **CircuitExtractorService**

**File**: `frontend/src/services/CircuitExtractorService.ts`
**Purpose**: Client for the backend circuit endpoints (spec §12)

```typescript
export class CircuitExtractorService {
  extractCircuits(code: string, signal?: AbortSignal): Promise<ExtractionResult>   // timeouts.extractMs (default 10 s)
  analyze(op: AnalyzeOp, payload: Record<string, unknown>, signal?: AbortSignal): Promise<AnalyzeResult> // 30 s
}
```

- Transport is a private `postJson()` over `authFetch()` (the shared authenticated fetch, see AuthService) to the `quantumStudio.backendUrl` address; it never builds an `Authorization` header itself.
- Signals are combined with `AbortSignal.any([signal, AbortSignal.timeout(ms)])`. A caller abort returns `{ cancelled: true }`; a timeout returns `CLIENT_TIMEOUT`. `postJson()` never throws.
- `CircuitMetadata` carries the spec §12.3 fields: `name, qasm, textDraw, num_qubits, num_gates, framework, depth, tCount, twoQubitGates, numClbits, unusedQubits, hasMeasurements, ops`, plus (V2, optional) `lines: ({ line, callLines } | null)[]` parallel to `qc.data` and `drawingMap: { index, spans: { row, colStart, colEnd }[] }[] | null` (rows/columns of `textDraw`, code points, end-exclusive; see `BACKEND_ARCHITECTURE.md`).

**Error codes** returned to callers:

| Source | Codes |
|--------|-------|
| Backend envelope `{ status, error, code }` | `VALIDATION_ERROR`, `CIRCUIT_NOT_FOUND`, `PAYLOAD_TOO_LARGE`, `EXECUTION_ERROR`, `EXECUTION_TIMEOUT`, `UNSUPPORTED_CIRCUIT`, `LIMIT_EXCEEDED`, `NO_CIRCUITS`, `RATE_LIMITED`, `RUNNER_UNAVAILABLE`, `RUNNER_BUSY` (503, transient, see Error Handling), `INTERNAL_ERROR`, `RUNNER_TIMEOUT` |
| Client-side | `NOT_AUTHENTICATED` (signed out, the session really expired, or HTTP **401 or 403** that survived `authFetch`'s refresh and retry: keycloak-connect answers a missing or expired token with a plain-text 403 "Access denied"), `BACKEND_UNAVAILABLE` (also when a needed token refresh can't reach the backend: the user is still signed in), `CLIENT_TIMEOUT`, `INVALID_RESPONSE`, `HTTP_ERROR`; the provider adds `FILE_CHANGED` |

A `NOT_AUTHENTICATED` error from an HTTP 401/403 carries the message "Your session has expired. Please sign in again."; with no session it says "Not authenticated. Please sign in first." Since V2-AUTH an access token that merely ran out is refreshed silently, so this appears only when the user really is signed out.

### 2. **LiveCircuitController**

**File**: `frontend/src/services/LiveCircuitController.ts`

```typescript
class LiveCircuitController {
  schedule(doc)                            // 300 ms trailing debounce (edits)
  runNow(doc, opts?: { force?: boolean })  // editor switch, visibility, sign-in, ready, Refresh
  cancel(requestId: number)                // user Cancel → extractCancelled
  getShown(uri)                            // the file's last successful extraction { requestId, version, text, circuits }
  getCurrentFailure(doc)                   // the latest failed run { error, code, line? } while doc is still its text (V2 F3)
  isCurrent(doc)                           // that extraction matches doc (same version, or same text)
  onDidSettle                              // event(uri): a request started or ended (any outcome)
  reset()                                  // sign-out: abort and forget
  dispose()
}
```

- **Skip-identical**: `Map<uri, lastRequestedText>`, bypassed by `force`.
- **Latest wins**: one in-flight request; a new one aborts it. A superseded request posts nothing. If the superseded request was for a different file, that file's remembered text is cleared so returning to it re-requests.
- **Document version per request**: each request remembers `doc.version`; a successful one becomes the file's *shown* extraction (what Canvas draws), which `isCurrent` compares with the document.

### 2b. **LineMappingController** (V2 spec §5)

**File**: `frontend/src/services/LineMappingController.ts`, owned by the provider.

- **Editor → Canvas**: `onDidChangeTextEditorSelection` for the active editor, debounced 100 ms → `cursorLine { uri, line }`. Duplicate posts are skipped.
- **Canvas → Editor**: `reveal(uri, line)` focuses the editor showing `uri`, selects the line (from its first non-blank character) and calls `revealRange(…, InCenterIfOutsideViewport)`. Ignored for an out-of-range line or a stale extraction.
- **Line hints**: one `TextEditorDecorationType`: a 2 px left border in the theme colour `charts.blue` on the whole line plus an overview-ruler mark (no gutter icons). Applied to every visible editor of the file, on each line in any `callLines` of the circuit selected in Canvas (the default selection is the last circuit, as in Canvas). Setting `quantumStudio.canvas.lineHints` (default `true`) turns them off; changes apply at once.
- **Staleness**: everything is gated on `isCurrent(doc)` (see Data Flow). It refreshes on `onDidSettle`, active-editor and visible-editor changes, configuration changes, and document edits (immediately).
- It subscribes to these editor events itself (`extension.ts` is unchanged) and disposes them with the provider.

---

### 2c. **DiagnosticsController** (V2 spec §6)

**File**: `frontend/src/services/DiagnosticsController.ts`, owned by the provider.

```
LiveCircuitController (shown extraction, latest failure) ──onDidSettle──▶ DiagnosticsController
    one DiagnosticCollection 'quantumStudio' ── squiggles + Problems (source "Quantum Studio", code = rule id)
    diagnosticsConfig { enabled, disabledRules } ──▶ webview (Monitor card)
```

- **Source**: each circuit's `diagnostics` from the runner, for **every circuit** of the file. With more than one circuit the message is prefixed with the circuit name (`bell: q0 is used after measurement`). Severity map: `error` → Error, `warning` → Warning, `info` → Information. The range is the whole trimmed line (the runner has no columns). A diagnostic whose `line` is `null` has no squiggle and appears in the Monitor card only.
- **Runtime errors**: when the latest run failed with an exception in the user's code (`line` set), the file shows that one Error on the line, message without the `(line N)` suffix, code = the runner's `rule` for the error (`compose-width` for a compose/append width mistake) or `runtime-error` for any other exception. Syntax errors (no `line`) add nothing: Pylance already underlines them.
- **Staleness** (differs from line mapping on purpose): whenever `LiveCircuitController.isCurrent(doc)` holds, the runner's fresh diagnostics *replace* what the file shows. While it does not (edited and not yet re-extracted, syntax error, cancelled, runner busy or down) the **last ones are kept** instead of cleared, so a half-typed line does not wipe every other warning. Kept entries follow the edits (`shiftLine`, from each `contentChanges` event, whose ranges refer to the text before the edit): a diagnostic moves with its line when lines are inserted or deleted above it, and is dropped when its own line is changed or deleted, so none ever sits on a line the runner did not mean. Closing a file or signing out forgets them. A runtime error of the latest run (`getCurrentFailure(doc)`: kept with the document version and text it was made from, ends at the next success) is shown in addition while the document is still that text. The file also publishes on open, save, active/visible editor change: reopening a file whose text matches the last extraction starts no request, so nothing else would.
- **Settings**: `quantumStudio.diagnostics.enabled` (default `true`; `false` clears every squiggle and hides the Monitor card) and `quantumStudio.diagnostics.disabledRules` (string array of rule ids, default `[]`; muted in the editor, Problems and the Monitor card; `runtime-error` and `compose-width` can be muted too). Changes apply at once, without a reload.
- **Monitor card** (`circuit-views.js`): lists the *selected* circuit's `diagnostics` (the old client-side "unused qubit" / "depth" computation is gone: those are now the runner rules `unused-qubit` and `depth`). One Codicon per severity (`error`, `warning`, `info`, coloured with `--error` / `--warning` / `--info`); an entry with a line is a button that posts `revealLine`; hidden when empty. Text goes in through `textContent` only.
- **Quick fix** (`DiagnosticsCodeActionProvider`, registered for Python in `extension.ts`): on any diagnostic whose `source` is "Quantum Studio" it offers **Ask Quantum Studio Chat about this**, which runs `quantum-studio.askChat`. That opens the sidebar on the Chat tab (`QuantumSidebarProvider.prefillChat`; if the view is not loaded yet the text waits for `ready`) and posts `chatPrefill { text }`, where `text` is the diagnostic, its rule id and the line's code plus "What does this mean, and how should I fix it?". The webview sets the textarea's `value` and focuses it. **It never sends anything**: the user reviews the text and presses Send, and only then is a key used.

### 2d. **InspectorController** (V2 spec §4)

**File**: `frontend/src/services/InspectorController.ts`, owned by the provider (messages `inspectRun`, `inspectCancel`, `inspectStep`).

- **Requests**: `run()` as in the Data Flow above. It inspects the text of `LiveCircuitController.getShown(uri)` and answers `STALE` without a request while `isCurrent(doc)` is false. With `refresh` it calls `runNow(doc, { force: true })` and waits (`isInFlight` + `onDidSettle`) for the extraction to finish. The last result per file is cached (4 files) and reused while the circuit, the extraction version and its text are unchanged. `cancel()` aborts the fetch; the pending `run()` posts `inspectCancelled`. The result is shape-checked (`isInspectResult`) before it is posted.
- **Staleness**: it keeps the text of each file's last inspection and posts `inspectStale` whenever the document stops (or starts again) matching it, on every edit of that file and after each request.
- **Current-step decoration (D1)**: one `TextEditorDecorationType`, whole line, background `editor.stackFrameHighlightBackground` (the debugger's current-statement colour), an outline in `contrastActiveBorder` (visible in High Contrast only) and an overview-ruler mark. Shown on every visible editor of the file, only while the document is exactly the inspected text. It never moves the cursor or the selection; when the line changes it calls `revealRange(…, InCenterIfOutsideViewport)`, which scrolls only if the line is out of view. Cleared on `inspectStep null` (leaving Step mode, another circuit, loading), when the active editor shows another file, when the document goes stale (back if an undo restores the text), when the webview is hidden or reloaded (`onWebviewReset`), on sign-out (`reset`) and on dispose.
- `LiveCircuitController` gained `isInFlight(uri)`; `CircuitExtractorService.analyze()` accepts `'inspect'` (`CircuitOp`) and returns `parameters` for `UNBOUND_PARAMETERS`; `InspectStep` / `InspectResult` type the response.
- **Parameter values (V2-F4)**: `inspectRun` may carry `parameterValues`; they are checked (`sanitizeParameterValues`: finite numbers only, ≤ 1,000) and sent to `/inspect`, and the cache is keyed by them too (`parameterValuesKey`), so a slider move is never answered with another point's result.

### 2e. **ParameterStorage** (V2 spec §7)

**File**: `frontend/src/services/ParameterStorage.ts`, used by the provider (message `parametersSave`; `parametersState` on `ready`). Keeps the parameter strip's values and ranges in `workspaceState` (`quantumStudio.parameters.v1`), per file URI + circuit + parameter, across VS Code restarts. The webview decides what to prune; this class only stores what it is sent, after validation (`sanitizeFile`: finite numbers, `min < max`, the value clamped, bounded sizes), keeps at most 200 circuits per workspace (least recently changed first, `MAX_CIRCUITS`), and returns it with `all()`. It also holds `sanitizeParameterValues()` / `parameterValuesKey()` for backend requests. `_runAnalyze` passes `parameterValues` from the webview through `sanitizeParameterValues` too.

### 2f. **TargetStorage** (V2 spec §8)

**File**: `frontend/src/services/TargetStorage.ts`, used by the provider (message `targetSave`; `targetState` on `ready`). Keeps the Analyze Target in `workspaceState` (`quantumStudio.target.v1`) across VS Code restarts. `sanitizeTarget` keeps only `{ type: 'device', name }` with `name` matching `^[A-Za-z0-9_]{1,64}$`; anything else is the Ideal simulator, and the ideal target stores nothing. The provider applies it to every `analyzeRun` too. `CircuitExtractorService.devices()` is the `GET /api/circuit/devices` call (same auth and error handling as the analysis calls; the provider turns `NOT_AUTHENTICATED` into "sign in to choose a device.").

### 2g. **CardStateStorage** (V2 spec §12 X-1)

**File**: `frontend/src/services/CardStateStorage.ts`, used by the provider (message `analyzeCardsSave`; `analyzeCardsState` on `ready`). Keeps which Analyze cards are open in `workspaceState` (`quantumStudio.analyzeCards.v1`). `sanitizeCardStates` keeps booleans for the six card ops only; the defaults (Simulation open, the others closed) live in the webview (`media/card-collapse.js`).

### 2h. **ExtensionConfig** and **UserErrors** (V2-T)

**Files**: `frontend/src/services/ExtensionConfig.ts`, `frontend/src/services/UserErrors.ts`.

- `ExtensionConfig` reads `quantumStudio.backendUrl` (`normalizeBackendUrl`: `http(s)://host[:port]`, trailing `/` trimmed; an invalid value → the default, reported once per value) and `quantumStudio.timeouts.extractMs` / `analyzeMs` (1000 ms … 180 s / 900 s; else the default). They are read on **every request**, so a change applies without a reload. `onDidChange` tells `extension.ts`, which calls `AuthService.recheckAfterBackendChange()` for a new URL (tokens kept; the cached profile dropped; an unreachable backend shows "backend unavailable") and re-runs `checkLayering()`.
- `checkLayering()` reads the backend's unauthenticated `GET /health` (`timeouts: { extractMs, analyzeMs }`) at activation and after a settings change, and warns once per combination when ours are not longer (runner < backend < extension).
- `describeError(err)` / `errorText(err)` turn any failure into what the user is told: the backend envelope's `error` and `code` (`HttpStatusError` parses it), "not signed in", "Cannot reach the Quantum Studio backend at <url> (ECONNREFUSED)", or a timeout. `ErrorLogger.report(context, err)` logs and shows it as a notification with **Show Details**; `ErrorLogger.wrap` uses it, so a wrapped failure is never silent.

### 3. **AuthService** and **TokenManager**

**Files**: `frontend/src/services/AuthService.ts`, `TokenManager.ts`, `LoginCallbackServer.ts`
**Purpose**: Sign the user in through the backend (which talks to Keycloak) and keep the session alive

**Interface** (singleton, `AuthService.getInstance()`):

```typescript
class AuthService {
  initialize(context): Promise<AuthUser | null>   // load stored tokens, fetch the profile via /api/auth/me
  login(): Promise<void>                          // browser sign-in flow below (one at a time)
  logout(): Promise<void>                         // POST /api/auth/logout (best effort), clears the tokens; no browser tab
  getStatus(): Promise<AuthUser | null>           // validates the session; a backend outage keeps the cached user
  get currentUser(): AuthUser | null              // cached, no network call
  authFetch(path, init?): Promise<Response>       // Bearer + refresh + one retry (below)
  authenticatedGet(path): Promise<unknown>        // GET through authFetch, parsed JSON; throws HttpStatusError
  readonly onAuthChanged: Event<AuthUser | null>
}
export function authFetch(path, init?)            // shortcut every service uses
```

**Sign-in flow** (V2-AUTH; the token never appears in a URL):

```
User clicks Sign in
    ↓
startCallbackServer(): a local server on 127.0.0.1:<random port>, path /callback/<random secret>
(any other path or method → 404 and ignored; a `nonce` must match; gives up after 2 minutes)
    ↓
Open  <backendUrl>/api/auth/login?redirect=<that URL>&nonce=<n>
    ↓
Backend redirects to Keycloak (offline_access + PKCE); the user signs in
    ↓
Backend callback exchanges the code and sends the browser to <that URL>?code=<one-time code>&nonce=<n>
    ↓
Local server hands the code over and closes
    ↓
POST /api/auth/exchange { code }  →  { accessToken, refreshToken, expiresIn }
    ↓
TokenManager stores them in SecretStorage; /api/auth/me fetches the profile; onAuthChanged fires
```

**TokenManager** is the single owner of the tokens:

- **Storage**: SecretStorage key `quantum-studio.tokens` (one JSON value: access token, refresh token, the access token's expiry read from its `exp` claim). Nothing is sent to the webview or logged. An old `quantum-studio.access_token` secret (access token only) is read for the upgrade path: it works until it expires or is rejected, then the user is signed out with the one notification and the old secret is deleted.
- **`getAccessToken()`**: refreshes first if the token expires within 60 s. **Single-flight**: any number of concurrent callers (and the reactive path) share one `POST /api/auth/refresh`. If Keycloak returns a new refresh token (rotation), it is stored. If the refresh can't reach the backend but the token is still valid, the old token is used.
- **`authFetch(path, init)`**: the one authenticated fetch. Every service that talks to the backend (`AIService`, `ApiKeyService`, `CircuitExtractorService`, `PracticeService`, `ProgressService`, `ProjectService`, and `AuthService.authenticatedGet`, which `ChallengeService` uses) goes through it, keeping its own timeouts, abort signals and error mapping. A 401/403 triggers **one** refresh and **one** retry of that request, never a loop. (A 403 within 10 s of the token being issued is returned as is: it is not about expiry.)
- **Refresh outcomes**: success → carry on. `REFRESH_EXPIRED` (idle for 30 days, signed out elsewhere, revoked) → **signed out**: tokens cleared, `onAuthChanged(null)` (the webview shows the lock overlay) and **one** notification "Your Quantum Studio sign-in has expired." with a **Sign in** button; later failing requests throw `NotAuthenticatedError` quietly, so notifications don't stack, until the next sign-in. `AUTH_UNAVAILABLE`, a network error or the backend being down → **not** signed out: `BackendUnavailableError` ("backend unavailable" in `CircuitExtractorService`), tokens kept, recovery on the next call.
- **Backend down at start-up**: if tokens exist but `/api/auth/me` can't be reached (network error, 5xx), `AuthService` keeps the tokens and sets `backendUnavailable` (event `onAvailabilityChanged`). The sidebar then shows a "Backend unavailable. You are still signed in" overlay with a **Retry now** button, not the sign-in lock, and the Account section says "Reconnecting…". It looks again every 15 s (while the window is focused), on window focus, when the sidebar becomes visible and on Retry; when the backend answers, the user is signed in and `onAuthChanged` fires. A real rejection (`REFRESH_EXPIRED`, 401/403 after the retry) still signs out. Signing out stops the polling.
- **Several VS Code windows**: `SecretStorage.onDidChange` reloads the tokens, so a refresh, sign-in or sign-out in one window reaches the others (the other windows don't show the notification). Before refreshing, a window adopts tokens another window already refreshed; if Keycloak rejects a rotated refresh token that another window has already replaced, the new one is adopted instead of signing out. Storage reads and writes run one at a time so a reload can't undo a write.

The backend must be configured with a Keycloak realm, a confidential client and a redirect URI of `http://localhost:3000/api/auth/callback` (see the backend README, "Keycloak setup").

---

### 4. **AIService**

**File**: `frontend/src/services/AIService.ts`
**Purpose**: Send chat messages to the backend, which calls the user's configured AI provider

```typescript
class AIService {
  chat(message: string, code: string, isSocratic: boolean, apiKeyId?: string)
    : Promise<{ reply: string; switchedToKey?: string }>   // throws Error with a user-friendly message
}
```

**Flow**:

```
User sends chat message
    ↓
AIService.chat(message, code, isSocratic, apiKeyId?)
    ↓
POST /api/ai/chat  (Bearer token)
    ↓
Backend picks the user's stored API key (encrypted in the database), calls the provider (Gemini)
    ↓
Reply returned to the extension, posted to the webview, shown in Chat
```

AI provider keys are added per user in Settings; they are not environment variables. Since V2-F7 the backend sends the key to Gemini in a header (never in a URL), and a retired model or Gemini's free-tier limit come back as clear messages (`MODEL_UNAVAILABLE`, `GEMINI_RATE_LIMITED`).

### 4b. **AgentController** / **AgentService** (V2 spec §10)

See "Chat Agent Mode" above. `AgentService` wraps `/api/ai/agent` and `/api/ai/models` (+ `PATCH /api/api-keys/:id`) through `backendJson`, the transport `CircuitExtractorService` now exports (auth refresh, timeouts, error envelopes; never throws). `AgentController` takes the service, a post function, a host (`targetDocument`, `selectedCircuit`, `onRunFinished`) and optional timers (tests use fake ones).

---

### 5. **StateManager** (`frontend/src/state/StateManager.ts`)

**Purpose**: Local extension state (singleton, `StateManager.getInstance()`)

```typescript
class StateManager {
  setContext(context): void
  getGlobal<T>(key, default) / updateGlobal(key, value)       // globalState
  getWorkspace<T>(key, default) / updateWorkspace(key, value) // workspaceState
  getProgress(domainId, userId?): string[]                    // local per-user progress cache
  saveProgress(domainId, lessonId, userId?): Promise<void>
  getDisabledDomains() / toggleDomain(domainId) / isDomainEnabled(domainId)
  isFeatureEnabled(featureKey): boolean                       // quantumStudio.features.*
}
```

Learn progress is authoritative in the backend (`ProgressService`); the `StateManager` cache is an offline fallback. Tokens live in `SecretStorage`, owned by `AuthService`, not here.

---

## 🌐 Webview Integration

### File Layout

| File | Role |
|------|------|
| `frontend/src/QuantumSidebarProvider.ts` | HTML shell, inline script (Chat, Learn, auth UI), host-side message handling |
| `frontend/media/sidebar.css` | Every sidebar style. Theme token aliases on `:root` (spec §11), no colour literals |
| `frontend/media/tabs.js` | Tab bar, compact (icon-only) mode with overflow guard, arrow-key navigation, `activeTab` persistence, Settings panel |
| `frontend/media/circuit-views.js` | Shared circuit store and selector; Monitor (spec §3) and Canvas (spec §4) |
| `frontend/media/analyze.js` | The 6 Analyze cards (spec §5; Observable with its sweep, V2 F4; Compare, V2 F6), the Optimize self-check line, "Parameters changed. Run again", and the Target switch with its device results (V2 F5) |
| `frontend/media/params-model.js` | The parameter store (V2 F4): values, ranges, the 300 ms commit, pruning, the shape `workspaceState` keeps. No DOM, so the unit tests run it under Node |
| `frontend/media/param-strip.js` | The parameter strip (V2 F4), mounted in Analyze and in Step mode on one shared store (`window.paramStore`) |
| `frontend/media/observable-parser.js` | The client-side observable check (V2 F4): the runner's two syntaxes and messages. No DOM |
| `frontend/media/compare-model.js` | Wording of the Compare result and the Optimize self-check line (V2 F6): default pair, fidelity and phase formatting. No DOM |
| `frontend/media/target-model.js` | The Target switch (V2 F5): `TargetStore` (`window.targetStore`), the plain-language summary, Details and outcome wording, the map's neighbourhood and projection. No DOM, so the unit tests run it under Node |
| `frontend/media/device-map.js` | The device map (V2 F5): hand-drawn SVG, neighbourhood by default, "Show full map" |
| `frontend/media/sweep-chart.js` | The sweep line chart (V2 F4): hand-drawn SVG, layout/ticks/summary are pure functions |
| `frontend/media/inspector-model.js` | Canvas Step mode state machine (V2 F1): `reduce(state, uri, action)` → `{ state, effects }`, scrubber keys, gate clicks, sphere windows. No DOM, so the unit tests run it under Node |
| `frontend/media/inspector.js` | Canvas Step mode UI (V2 F1): toggle, scrubber, status and paused banner, state panel; messaging; lazy-loads the 3D view |
| `frontend/media/bloch-view.js` | ES module (V2 F1): the 3D Bloch spheres on one WebGL renderer; `import()`ed on the first entry to Step mode |
| `node_modules/@vscode/codicons/dist/codicon.css` | Tab and button icons (`@vscode/codicons` 0.0.36) |
| `node_modules/three/build/three.module.js` (+ `three.core.js`) | Three.js **0.186.1**, pinned exactly in `dependencies`; the only Three.js files packaged (`.vscodeignore`) |

The legacy `circuit-viewer.js` / `circuit-viewer.css` were deleted.

### Webview HTML Structure

```html
<head>
  <link rel="stylesheet" href="…/katex.min.css">
  <link rel="stylesheet" href="…/codicon.css">
  <link rel="stylesheet" href="…/sidebar.css">
</head>
<body data-three-uri="…/node_modules/three/build/three.module.js" data-bloch-uri="…/media/bloch-view.js">
  <div class="tabs" id="nav-tabs" role="tablist">            <!-- 5 tabs, Codicon + label -->
    monitor (dashboard) · canvas (circuit-board) · analyze (graph) · chat (comment-discussion) · learn (mortar-board)
  </div>
  <div id="detail-view">…</div>                              <!-- lesson detail overlay -->
  <div id="settings-panel" class="settings-panel" hidden>    <!-- wraps #account-view; ← Back -->
  <div class="content">
    <div id="auth-lock" class="locked-overlay">…</div>       <!-- covers content only; tabs stay visible -->
    <div id="monitor-view" class="view">…</div>
    <div id="canvas-view"  class="view">…</div>          <!-- #canvas-mode toggle, #inspector-scrubber, #inspector-status,
                                                              #inspector-paused, #inspector-panel (V2 F1) -->
    <div id="analyze-view" class="view">
      <div id="analyze-empty" class="empty-state">…</div>
      <div id="analyze-content" hidden></div>                <!-- filled by analyze.js -->
    </div>
    <div id="chat-view" class="view">…</div>
    <div id="learn-view" class="view">…</div>
  </div>
  <script> const vscode = acquireVsCodeApi(); window.vscode = vscode; … </script>
  <script src="…/tabs.js"></script>
  <script src="…/circuit-views.js"></script>
  <script src="…/analyze.js"></script>
  <script src="…/inspector-model.js"></script>
  <script src="…/inspector.js"></script>
</body>
```

The inline script runs first because `acquireVsCodeApi()` may be called only once; the modules use `window.vscode`.

**Three.js loading (V2 F1)**: no CDN and no network. The provider puts the `asWebviewUri` of `node_modules/three/build/three.module.js` and of `media/bloch-view.js` on `<body>` (`localResourceRoots` is the extension folder, so both are reachable; `three.module.js` imports `./three.core.js` next to it). `inspector.js` calls `import()` on both the first time a file enters Step mode, then `createBlochView(THREE, stage)`. Nothing is loaded for users who never open Step mode.

### Shared Circuit Store (`circuit-views.js`)

```js
state = {
  activeFile: { uri, fileName, isQuantum, framework, config },
  files: { [uri]: { circuits, lastValidAt, elapsedMs, status, error, code, requestId, startedAt } },
  selected: { [uri]: circuitName },         // shared selection across Monitor, Canvas, Analyze
  cursor: { [uri]: line | null },           // from cursorLine (V2 F2)
  diagnostics: { enabled, disabledRules }   // from diagnosticsConfig (V2 F3)
}
// status ∈ 'idle' | 'loading' | 'slow' | 'live' | 'stale' | 'cancelled' | 'error'
```

- Results are stored for every URI; only the active file is rendered.
- Selection: keep the current name if it still exists after re-extraction, otherwise the last circuit.
- Selector (`renderSelector`, every `[data-circuit-selector]` and `mountSelector()` slot; hidden with 0 or 1 circuit): a visible `<label for>` "Choose circuit" with a muted count "· N in this file" stacked above the `<select>` (ids `circuit-select-N`, one per slot), and the tooltip "Monitor, Canvas and Analyze show the circuit chosen here".
- Public API used by `analyze.js`: `window.circuitStore.{getActiveFile, getEntry, getSelectedName, getSelectedCircuit, hasCircuits, select, mountSelector(el), subscribe(fn)}`.
- Hooks for `inspector.js` (V2 F1): `registerStepMode({ stepping(uri), drawing(uri), current(uri), jump(uri, indices), refresh(uri) })`, `renderCanvas()`, `highlightStep()`. In Step mode Canvas draws `drawing(uri)` (the inspected circuit) when there is one, marks `current(uri)` with `.is-step`, sends gate clicks to `jump`, hides its Live status line, and its Refresh button calls `refresh`. Copy copies what is drawn.
- DOM event `circuitSelectionChanged` on `document`, detail `{ uri, name, circuit, reason: 'user' | 'auto' | 'file' }`. It also fires on a file switch. Each one also posts `circuitSelected { uri, name }` to the extension.
- **Canvas drawing (V2 F2)**: with a `drawingMap`, the `<pre>` is built from text nodes plus `<span class="gate-span">` elements, one per stretch of characters owned by the same instruction(s) (vertically adjacent gates can share a border row, so a stretch may have several owners, kept in `data-gates`). Columns are code points (`Array.from(row)`). Spans of instructions with a line get `is-linked` (pointer cursor, `title` "Line 7"), `is-hover` lights the whole gate under the pointer, and `is-hl` marks the instructions from the cursor line. The DOM is rebuilt only when the circuit changes; highlights are class toggles. Without a map (older runner, or the runner could not map the drawing) the drawing is plain text. No highlight while the entry is `stale`, `cancelled` or `error`.

### Analyze Tab (`analyze.js`)

- Six independent cards (Simulation, Statevector, Noise, Optimize, Observable, Compare), under the parameter strip (V2 F4, "Parameters, Observable and Sweep" above), each with a controller `{ running, requestId, slowTimer }`. Cards can run at the same time; a card runs one request at a time.
- **Collapsible** (V2 spec §12 X-1, V2-T; supersedes the V1 "cards never collapse"): each card is `<section>` → `<h2><button class="card-toggle" aria-expanded aria-controls>` (chevron, title, a hidden "result ready" dot) + a `role="region"` body holding everything else. `media/card-collapse.js` is the state (no DOM): Simulation open, the others closed by default; `analyzeCardsState` restores, every toggle posts `analyzeCardsSave`. A closed body is `hidden`, so its run button cannot be used; a result or error that arrives for a closed card sets the dot (a cancel does not), and opening clears it. A closed Observable card does not follow the sliders and catches up when opened. The Target and the parameter strip are outside the cards and never fold.
- Locked controls: shots 1000 (integer 1–100,000, validated client-side); noise model Depolarizing, p slider 0.000–0.200 step 0.001 shown to 3 decimals, noise shots fixed at 1000; optimization level radios 0–3, default 2.
- Running: the button reads `Running…` with a spinning Codicon. A Cancel link appears after 2 s and posts `analyzeCancel`.
- Run buttons are disabled, with a hint, until the active file has at least one extracted circuit.
- `circuitSelectionChanged` (selection or file change) cancels in-flight requests and resets every card to its placeholder; late results for old request IDs are ignored.
- Rendering helpers: `limitOutcomes` (≤ 16 basis states → show all including 0 %, otherwise the top 32 observed plus `+N more outcomes`), `formatPercent`, `formatAmplitude`, `formatDelta`, `renderBars`. Noise rows show a muted ideal bar and an accent noisy bar, scaled to the same maximum.
- Errors render inside the card in `--warning`; `RUNNER_UNAVAILABLE` adds the `docker compose --profile qiskit up -d qiskit-runner` hint.

### Theme (spec §11)

`sidebar.css` defines aliases such as `--bg`, `--fg`, `--accent`, `--button-border`, `--card-bg`, `--code-bg`, `--code-fg`, `--warning`, `--chart-primary`, `--chart-muted`, `--shadow` on `:root`, each mapped to a `--vscode-*` token. Components use only these aliases; there are no `#hex`, `rgb()` or `hsl()` literals in the stylesheet, the webview scripts or the provider's inline styles. Primary buttons take their border from `--button-border` so they stay outlined in High Contrast, where `button.background` is unset. The Canvas gate highlight uses `--gate-highlight` (`editor.findMatchHighlightBackground`) plus an outline in `--gate-highlight-border` (`editor.findMatchHighlightBorder`, which High Contrast themes set instead of a background); hover uses `--hover-bg`. Step mode (V2 F1) marks the current step with `--step-highlight` (`editor.stackFrameHighlightBackground`, the colour of the editor decoration on the step's line, falling back to `--gate-highlight`) and `--step-highlight-border` (`contrastActiveBorder`, High Contrast only). The 3D spheres read `--fg` (labels), `--desc` (wireframe, axes) and `--chart-primary` (arrow) at render time through the browser (a probe element resolves `var()`, a 1×1 canvas any colour syntax) and again whenever VS Code changes the theme (a `MutationObserver` on `<body>`'s class and `<html>`'s style).

---

## 🔄 State Management Pattern

| State | Where it lives |
|-------|----------------|
| Auth token | `AuthService` (VS Code SecretStorage) |
| Circuit data and selection | Webview memory (`circuit-views.js` store). Rebuilt from a forced re-extraction on `ready` |
| Analyze results | Webview memory, per card. Cleared on selection or file change |
| Active tab | `vscode.setState({ activeTab })`, merged with existing webview state |
| Learn progress | `ProgressService` / backend |

---

## ⚙️ Lifecycle Management

### Provider Lifecycle

```
1. resolveWebviewView() → HTML shell set, message handler registered
2. Webview modules run → 'ready' posted on DOMContentLoaded
3. Host posts activeFile and runs a forced extraction
4. Editor events → schedule() / runNow()
5. View hidden → webview unloaded; on visible: updateDetection() + runNow() + pending showSettings
6. dispose() → controller disposed, in-flight Analyze requests aborted
```

---

## 🛡️ Error Handling

- **Services never throw** for network or HTTP failures. `postJson()` maps them to codes (see CircuitExtractorService above).
- **Monitor / Canvas**: an error with a previous valid result shows the stale banner `⚠ Showing last valid state` and keeps the last metrics and drawing. Without a previous result it shows the error text, plus the runner hint for `RUNNER_UNAVAILABLE`.
- **Analyze**: errors appear inside the card, never as popups. An unexpected failure in the host still answers the card (`analyzeResult` with the error), so it never stays at "Running…".
- **Every user action shows its failure** (V2-T, spec T2): inline where it happened (Analyze cards, Step mode, the Target device list, the Settings key form and key list, Chat replies and the agent card, an exercise's feedback), otherwise a notification through `ErrorLogger.report` (sign-in, sign-out when the server-side session could not be ended, a lesson completed here but not saved to the account, the agent and local-storage handlers). The text is `describeError()`: the backend's `error` and `code`. Background work (live extraction, agent polling, workspace sync, the Learn data loaded after sign-in) keeps its status UI and writes failures to the **Quantum Studio Errors** output channel only.
- **`RUNNER_BUSY`** (V2-GA: every runner job slot stayed taken for 2 s; backend `503` with `Retry-After: 1`) is **transient**. Monitor and Canvas keep the last valid state with the stale banner, whose tooltip reads "Runner busy" (`staleTitle()` in `circuit-views.js`); without a previous result the error box shows the backend's "Runner busy, try again.". Analyze shows "Runner busy, try again." inside the card. There is no automatic retry: the next edit or **Refresh** re-requests (switching back to the file does not, because of skip-identical). While Canvas is stale this way, line hints and cursor highlights are off.
- **Signed out / expired token**: requests fail with `NOT_AUTHENTICATED` and the message "Please sign in again" (never "HTTP 403").
- **Timeouts** (extension → backend): `quantumStudio.timeouts.extractMs` (default 10 s) and `quantumStudio.timeouts.analyzeMs` (default 30 s); each must stay longer than the backend's (`EXTRACT_TIMEOUT_MS` 8 s, `ANALYZE_TIMEOUT_MS` 25 s), which stay longer than the runner's (5 s, 20 s).

---

## 🔐 Security Considerations

### Token Management

- JWT kept by `AuthService` in SecretStorage; sent only as `Authorization: Bearer` to the configured backend (`quantumStudio.backendUrl`); use `https://` for anything that is not your own machine
- Cleared on logout

### Network Exposure

- The backend and its Docker services bind to `127.0.0.1` only (backend README, "Security notes"). The qiskit-runner executes arbitrary Python and must never be exposed to a network.

### Code Handling

- The active file's code is sent to the backend, which executes it only inside the sandboxed qiskit-runner container
- Code is never stored by the extension

### XSS Prevention

- Circuit names, error messages, `textDraw` and every analysis result are user- or server-derived. `circuit-views.js` and `analyze.js` insert them only with `textContent` or text nodes, never `innerHTML`; the mapped Canvas drawing is text nodes inside `<span>`s created with `createElement`.
- The webview runs with `enableScripts`. It has an inline bootstrap script and no Content-Security-Policy meta tag yet; adding a nonce-based CSP is a possible follow-up.

---

## 📊 Performance Optimization

- **Debounce**: 300 ms trailing debounce on edits (`LiveCircuitController`).
- **Skip-identical**: no request when the text equals the last requested text for that URI.
- **Latest wins**: superseded requests are aborted, so at most one extract is in flight.
- **One response, two tabs**: Monitor and Canvas share each extract result.
- **Large circuits**: Canvas gates drawings above `maxQubits` / `maxGates` behind a "Show drawing" button (no extra request).
- **Runner latency**: since V2-GA the runner forks each request from a warm pool with Qiskit preloaded (`/extract` ≈ 15 ms on the Bell circuit, see `BACKEND_ARCHITECTURE.md`).
- **Line mapping**: cursor moves are debounced (100 ms) and only change CSS classes; the mapped drawing is rebuilt only when a new extraction arrives.
- **State Inspector (V2 F1)**: `/inspect` runs only on entering Step mode, on Refresh, or when the selection/file changes while in Step mode (V1 spec §14.1); a result whose circuit and extraction are unchanged is reused from the extension's cache without a request. Scrubbing is local. Three.js is loaded only on the first entry to Step mode. The 3D view renders **on change only** (step change, drag, resize, theme change, qubit window): there is no animation loop; `requestAnimationFrame` is used once per change to merge several changes into one frame (measured: 0 frames in 3 idle seconds; 7 step changes in one task → 1 frame). One WebGL renderer draws every sphere into its own rectangle (`setViewport` + `setScissor`) of a single canvas laid over the sphere grid, with one shared camera.

---

## 🧪 Testing

- Unit tests (stubbed, no VS Code needed): `npm run test:unit` compiles and runs `frontend/test/run.js`. `auth.test.js` (V2-AUTH) tests `TokenManager` with a shared fake SecretStorage, a scripted backend `fetch` and a controllable clock (proactive refresh, single-flight, one reactive retry, `REFRESH_EXPIRED` → one notification, `AUTH_UNAVAILABLE` → still signed in, rotation, two windows, the old-secret upgrade) and the sign-in callback server over real loopback (wrong path, method or nonce ignored, timeout). `diagnostics.test.js` loads the compiled controllers against a small `vscode` stub (`vscode-stub.js`): squiggles, severity map, circuit-name prefix, staleness, runtime error, settings, quick fix, and the runtime-error line of `LiveCircuitController`. `monitor.test.js` runs `media/circuit-views.js` against a fake DOM (`fake-dom.js`): the Monitor card, `diagnosticsConfig`, text-only insertion, and the Canvas highlight for lines inside control-flow blocks. `inspector.test.js` (V2 F1) tests the Step-mode state machine and the scrubber (`media/inspector-model.js`: requests, results, staleness, Refresh, superseded and cancelled requests, keys, gate clicks, the 12-qubit cap, sphere windows), then `circuit-views.js` + `inspector.js` together in the fake DOM (toggle, slider, the `.is-step` mark, gate click → step vs Live `revealLine`, the paused banner, errors as text, the mode kept in webview state). `inspector-controller.test.js` tests `InspectorController` (the inspected text, cache, STALE, Refresh sequencing, errors with `parameters`, cancel, `inspectStale`, and the decoration: whole line, no selection change, reveal, every way it is cleared). `parameters.test.js` (V2 F4) tests the observable parser (both syntaxes and every error), the parameter store (defaults, clamping, ranges, the debounced commit, pruning, persistence, bad stored data), `ParameterStorage` (including the 200-circuit LRU cap), the sweep chart (ticks, layout, summary, keyboard, marker), and the strip, the Analyze cards and Step mode together in the fake DOM (hidden without parameters, one shared store, saved once per burst, stale → disabled, "Show all (N)", every card sends `parameterValues`, "Parameters changed. Run again", Observable validation and auto-update with latest wins, the sweep, Step mode re-runs). `compare.test.js` (V2 F6) tests the Compare wording model (default pair, fidelity never rounding up to 1.0000, phase as a multiple of π, the self-check line) and the Compare card and the Optimize self-check line in the fake DOM (the dropdowns and their defaults, one circuit → hint and Check disabled, running/Cancel/errors, results, a dropdown change clearing the result, both circuits' parameters sent, the stale notice, text-only insertion). The 3D view itself needs a browser and is checked by hand (F5). `target.test.js` (V2-F5) covers the Target model (device list, store, wording, map neighbourhood and projection), the SVG map, `TargetStorage`, `CircuitExtractorService.devices()`, and the Analyze cards running the real scripts in the fake DOM (the selector, what each card sends and shows, the "stays ideal" notes, the stale notice, Learn links, no `innerHTML`). `agent.test.js` (V2-F7) covers the Agent wording model (chips, actions, usage counter, the no-file hint), the toggle and run card in the fake DOM (click and arrow keys, aria, placeholder, every status, Outdated → Accept disabled + Re-run, the "already running" message, a new card per run, agent text never markup), the Settings model dropdown (Checking key… → dropdown with the Flash-Lite default, invalid key → no save, the retired-model warning), and `AgentController` with fake timers (polls every second only while visible and running, stops when hidden or finished, the automatic diff, Outdated during and after the run, Accept = exactly one WorkspaceEdit with one replacement, Reject, Cancel, AGENT_BUSY, Re-run on the current text). `vscode-stub.js` gained `WorkspaceEdit`, `Uri`, `Position`, `applyEdit`, `openTextDocument` and `commands`. `collapse.test.js` (V2-T, X-1) covers the collapse model (defaults, sanitizing, persistence, the dot), the card headers in the fake DOM with the real `analyze.js` (aria wiring, native button + focus ring, toggling and `analyzeCardsSave`, `analyzeCardsState`, the hidden run button, the result-ready dot incl. sweep and errors but not cancels, the Observable not following the sliders while closed, the Target and strip not folding) and `CardStateStorage`. `config.test.js` (V2-T, T1/T2) covers `ExtensionConfig` (URL validation, defaults, invalid values, change events), every request following the URL setting live (`TokenManager`, the circuit endpoints and their timeout setting), the layering warning (both cases, once, silent when the backend is down or old), `HttpStatusError` / `describeError`, the sign-out warning when the server-side session could not be ended, and `recheckAfterBackendChange` (tokens kept, "backend unavailable" for an unreachable new URL).
- Compile: `npm run compile` (runs `node node_modules/typescript/bin/tsc -p ./`, which also works where `node_modules/.bin` files are not executable).
- Lint: `npm run lint` runs ESLint 9 with the flat config in `eslint.config.js` over `frontend/src` (TypeScript), `frontend/media` (webview scripts; `bloch-view.js` is an ES module) and `frontend/test`. It reports 0 errors; the warnings are `no-explicit-any` at the JSON and network boundaries. There are no VS Code integration tests yet (the stubbed unit tests above are all there is), so `npm run test` (`vscode-test`) has nothing to run.
- Manual verification: run the backend (backend README), press `F5`, and walk through the five tabs. The maintainers' checklist lives in `docs/handoff/UI_REBUILD.md` §10.3–§10.4 (not in this repository).

---

## 🌐 Backend Endpoints Used

The extension talks to the backend at `quantumStudio.backendUrl` (default `http://localhost:3000`). Every call except `/health` carries `Authorization: Bearer <access token>` (see AuthService and TokenManager above).

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/health` | GET | No sign-in needed; reports the backend's timeouts (the extension warns if its own are not longer) |
| `/api/auth/login` | GET | Opens the Keycloak sign-in in the browser |
| `/api/auth/exchange`, `/api/auth/refresh` | POST | One-time code → tokens; token refresh |
| `/api/auth/logout` | POST | Sign-out (ends the session at Keycloak) |
| `/api/auth/me` | GET | The current user |
| `/api/circuit/extract` | POST | Extract circuits from code (Monitor, Canvas, diagnostics) |
| `/api/circuit/simulate`, `/statevector`, `/noise`, `/optimize`, `/observable`, `/sweep`, `/equivalence` | POST | Analyze cards |
| `/api/circuit/inspect` | POST | Canvas Step mode |
| `/api/circuit/devices` | GET | The fake IBM devices for the Target switch; `simulate`, `noise` and `optimize` take a `target` |
| `/api/ai/chat` | POST | Ask |
| `/api/ai/agent` (+ `GET`/`DELETE /:runId`) | POST | Agent mode runs |
| `/api/ai/models` | POST / GET | The models a Gemini key offers (Settings) |
| `/api/api-keys` | GET/POST/PATCH/DELETE | The user's AI keys (Settings) |
| `/api/practice` | POST/GET | Exercise attempts |
| `/api/progress` | GET/POST | Learning progress |
| `/api/projects`, `/api/projects/sync` | GET / POST | The workspace folders (name and path) synced while signed in |
| `/api/challenges/daily`, `/streak` | GET | Daily challenge and streak |

---

## 📚 Related Documentation

- `README.md` — The Marketplace page: requirements, features, settings, limitations, privacy
- `CONTRIBUTING.md` — Contribution guidelines
- [BACKEND_ARCHITECTURE.md](https://github.com/AJ-byte-git/quantum-studio-backend/blob/main/BACKEND_ARCHITECTURE.md) — Backend architecture and API
- Maintainers' planning documents (not in this repository): `docs/planning/UI_DESIGN_SPEC.md` (UI and API specification), `docs/handoff/UI_REBUILD.md` (rebuild plan and checklist)

---

**Last Updated**: 2026-11-08
**Status**: Current
