# Quantum Studio

**Qiskit in your VS Code sidebar.** Open a Python file with a `QuantumCircuit` and see the circuit drawn live, step through it with a 3D Bloch sphere per qubit, simulate it, add noise, check how it would fare on a fake IBM device, and let an AI agent edit it and verify its own changes. Every result is computed by real Qiskit, not by a local approximation.

> **Preview (0.1.0).** Expect rough edges. Please report them in the [issue tracker](https://github.com/AJ-byte-git/quantum-studio/issues).

<!--
SCREENSHOTS TO CAPTURE (not added yet; do not publish broken image links).
Save them in an `images/` folder at the repository root and add each with
`![alt text](images/<file>.png)` here. Images appear on the Marketplace only once the repository is public.

  1. images/canvas-live.png    Canvas tab, Live mode: a Bell-state file open, the circuit drawing beside the code, the gate under the cursor highlighted.
  2. images/step-bloch.gif     Canvas tab, Step mode: playing a short circuit one gate at a time, with the 3D Bloch spheres turning (a 5 to 10 second GIF).
  3. images/analyze.png        Analyze tab: the Simulation histogram open, the Target dropdown showing a fake IBM device, the parameter strip with a slider.
  4. images/monitor-diagnostics.png   Monitor tab with a diagnostic listed, and the same line underlined in the editor.
  5. images/agent-diff.png     Chat tab in Agent mode: the run log and the diff with Accept / Reject.
-->

---

## ⚠️ Requirements: this extension does nothing without its backend

Quantum Studio is a front end. **All circuit work happens in a backend that you run yourself, on your own machine.** Without it the sidebar cannot extract, draw, simulate or analyse anything, and you cannot sign in.

You need:

- **Docker** with Compose v2: runs the Qiskit runner, PostgreSQL, Redis and Keycloak
- **Node.js 20 LTS or newer**: runs the backend API
- **A Keycloak user**: the backend signs you in through Keycloak (the setup guide shows how to create one)
- **VS Code 1.109 or newer**

**Set up the backend first:** follow the [backend repository's Getting Started guide](https://github.com/AJ-byte-git/quantum-studio-backend#-getting-started). When `curl http://localhost:3000/health` answers `ok`, open VS Code, open a Python file that uses Qiskit, and sign in from the gear icon in the sidebar's title bar.

The extension looks for the backend at `http://localhost:3000` (setting `quantumStudio.backendUrl`).

---

## ✨ Features

The sidebar has five tabs: **Monitor**, **Canvas**, **Analyze**, **Chat** and **Learn**. Settings opens from the gear icon in the sidebar's title bar (or **Quantum Studio: Open Settings** in the Command Palette).

### Monitor
- **Live metrics** for the circuit in the active Python file: qubits, gates, depth, T-gates and two-qubit gates
- **Quantum diagnostics**: quantum-specific mistakes (a gate after a measurement, a classical bit overwritten before it is read, an unused qubit, a depth that is slow to simulate, …) are listed here, underlined in the editor and shown in the Problems panel. A quick fix hands the line to the Chat tab. Switch them off or mute single rules with `quantumStudio.diagnostics.enabled` / `quantumStudio.diagnostics.disabledRules`
- **Multi-circuit files**: a selector appears when a file defines more than one circuit, and the choice is shared with Canvas and Analyze
- **Error resilience**: while the code has an error, the last valid result stays on screen

### Canvas
- **Live circuit diagram**: Qiskit's own text drawing, refreshed a moment after you stop typing. It keeps showing the last valid circuit while you are mid-edit
- **Gate ↔ line linking**: put the cursor on a line and its gates light up in the drawing (also for lines inside `if`/`for`/`while` blocks); click a gate to jump to the line that made it. A thin bar marks the lines that produce gates (setting `quantumStudio.canvas.lineHints`)
- **Step mode (State Inspector)**: switch Canvas from `Live` to `Step` and play the circuit one instruction at a time. The current gate is marked in the drawing and its line in the editor, with the top amplitudes and a 3D Bloch sphere per qubit (drag to rotate, up to 8 at a time; circuits up to 12 qubits, stopping before the first measurement, reset or classical control). The spheres use [Three.js](https://threejs.org) (MIT), bundled with the extension, with no network access

### Parameters
Circuits with symbolic parameters (`Parameter`, `ParameterVector`) get a slider and number box per parameter (default range −π…π, editable) at the top of Analyze and above the scrubber in Step mode. Values and ranges are remembered per file. Step mode and the Observable value follow the sliders after a short pause; the other cards say "Parameters changed. Run again".

### Analyze
Six cards that run on the selected circuit. Each card's title folds it open or closed; **Simulation** starts open, and your layout is remembered per workspace.
- **Simulation**: measurement histogram for a chosen number of shots
- **Statevector**: the circuit's amplitudes
- **Noise**: simulate under a noise model of your choice and strength, compared with the ideal result
- **Optimize**: transpile at optimization level 0–3 and see what changed, with an automatic check that the behaviour is preserved
- **Observable**: the exact expectation value ⟨O⟩ of a Pauli observable (`ZZ`, `0.5*XX + 0.5*ZI`, or `Z0 Z1`), and a sweep chart of ⟨O⟩ against one parameter
- **Compare**: pick two circuits from the file and see whether they do the same thing (up to global phase, ≤ 10 qubits), or how far apart they are
- **Target** (dropdown at the top): **Ideal simulator** is the default. Pick a **fake IBM device** to see how a circuit fares on a real chip's layout and noise: the SWAPs it needs, how much deeper it gets, how much noisier. Fake devices are **local snapshots** of real chips: **no IBM account, no network, no cost**, and not live hardware

Long runs show a **Cancel** link.

### Chat
- **Ask**: an AI assistant for questions and debugging. A context toggle lets it see your current code and circuit; Socratic mode answers with hints and questions
- **Agent** (`Ask | Agent` toggle): give a goal for the active Qiskit file. The agent edits it, checks the edit with the simulator (extraction, simulation, statevector, diagnostics, equivalence) within caps (5 edit attempts, 10 runner calls, 2 minutes by default), and shows a diff you **Accept** or **Reject**. Nothing is applied without Accept, and one Ctrl+Z undoes it
- Both use **your own Google Gemini API key**, which you add in Settings

### Learn
A structured curriculum with progress indicators, a gate library, coding challenges with automatic checking, and your attempt history.

### Errors are always shown
When a request to the backend fails, you see why, with the backend's own message and error code: in place (an Analyze card, the key form, a Chat reply) or as a notification.

---

## ⚙️ Settings

Open **Settings** and search for "Quantum Studio". All of them apply at once, without a reload.

| Setting | Default | What it does |
|---|---|---|
| `quantumStudio.backendUrl` | `http://localhost:3000` | Where your backend runs: `http(s)://host[:port]`, no path. Your sign-in is kept and checked again against the new address |
| `quantumStudio.timeouts.extractMs` | `10000` | How long to wait for circuit extraction (Monitor, Canvas, diagnostics) |
| `quantumStudio.timeouts.analyzeMs` | `30000` | How long to wait for an analysis (Analyze cards, Step mode) |
| `quantumStudio.diagnostics.enabled` | `true` | Underline quantum-specific mistakes in the editor, Problems panel and Monitor |
| `quantumStudio.diagnostics.disabledRules` | `[]` | Rule ids to mute (for example `unused-qubit`) |
| `quantumStudio.canvas.lineHints` | `true` | Mark the lines that produced gates with a thin bar |
| `quantumStudio.circuitViewer.maxQubits` | `25` | Above this, Canvas shows a placeholder instead of drawing automatically |
| `quantumStudio.circuitViewer.maxGates` | `100` | Same, for the gate count |
| `quantumStudio.features.hover` | `true` | Hover documentation for quantum gates |
| `quantumStudio.features.sidebar` | `true` | The Quantum Studio sidebar |
| `quantumStudio.features.healthCheck` | `true` | The health check command |
| `quantumStudio.telemetry.enabled` | `false` | Writes usage events to the developer console. Opt-in; nothing is sent anywhere |

**Timeouts fit together in layers:** the runner's own limit is shortest, then the backend's, then the extension's. The extension warns once if its timeouts are not longer than the backend's. The backend-side limits are described in the [backend README](https://github.com/AJ-byte-git/quantum-studio-backend#-configuration).

### Commands

**Quantum Studio: Open Settings**, **Login**, **Logout**, **Health Check**, **Show Documentation**, **Toggle Domain**, **Reset Progress**, and **Accept / Reject Agent Proposal** (shown in the agent's diff editor).

---

## ⚠️ Limitations

- **Simulation runs on your computer**, inside the `qiskit-runner` Docker container. By default it is capped at 1 CPU core and 1 GB of RAM. A heavy run can keep that core busy for up to 20 seconds, and up to 4 runs can execute at once. Expect fan noise and faster battery drain on a laptop during heavy runs. Monitor it with `docker stats qiskit-runner`.
- **Qubit caps.** Simulation and Noise stop at 20 qubits and Statevector at 16 by default. Step mode stops at 12 qubits. Compare is limited to 10 qubits. Each extra qubit doubles the memory a statevector needs. The caps and the CPU / memory limits are set in the backend's `docker-compose.yml`; the [backend README](https://github.com/AJ-byte-git/quantum-studio-backend#-configuration) lists them.
- **Fake devices are smaller than the chips they copy.** Device runs take up to 10 qubits (Optimize 15), 14 qubits after routing, and 2,000 shots. Statevector, Observable and Compare always use the ideal simulator. Fake devices are snapshots, not live hardware, and real IBM hardware is out of scope.
- **Chat and Agent depend on Google's Gemini quota.** They need your own API key. A free-tier key allows only a small number of requests per minute and per day (the limits are Google's, they differ by model and change over time; check Google AI Studio). The extension defaults to the model with the most generous free tier, and an Agent run is paced and capped (about 12 model calls). When the quota runs out you see Google's message and the run stops; nothing is applied.
- **The backend is required.** Without it there is no sign-in, no drawing and no analysis. See [Requirements](#️-requirements-this-extension-does-nothing-without-its-backend).
- **Python files only.** Circuits are found in Python code that uses Qiskit. Circuits built in ways that only exist at run time (for example from user input) may not be found.

---

## 🔒 Privacy

- **Your code goes to your own backend.** When you edit a Qiskit file, its text is sent to the backend you configured (by default `localhost`), where the runner executes it to extract the circuit. Nothing is sent to any server of the extension's author.
- **What your backend stores** while you are signed in: your learning progress and exercise attempts, and the name and path of each workspace folder you open. It is all in your own PostgreSQL database.
- **No telemetry.** The `quantumStudio.telemetry.enabled` setting only writes events to the developer console; it sends nothing anywhere.
- **Google Gemini only for Chat and Agent.** Your file's text and your question are sent from your backend to Google's Gemini API, with your own key, only when you use Ask or Agent. No other feature contacts an external service. Google's terms and the privacy rules of your key's plan apply to what you send.
- **Your API key** is stored encrypted in your own database, not in the extension.
- **Sign-in** goes through your own Keycloak. The tokens are kept in VS Code's secret storage.
- The 3D Bloch spheres and the formula rendering are bundled with the extension; the sidebar loads nothing from the internet.

---

## 🐛 Troubleshooting

- **The sidebar says it cannot reach the backend.** Check `curl http://localhost:3000/health` and that `quantumStudio.backendUrl` matches. Check the runner with `curl http://localhost:5001/health`; if it is down, run `docker compose --profile qiskit up -d qiskit-runner` in the backend folder.
- **"Please sign in again".** The backend answers a missing or expired sign-in with 403. Sign in again from Settings (gear icon).
- **No circuit shown.** Open a Python file that creates a `QuantumCircuit`, and check you are signed in.
- **The machine slows down during analysis.** See [Limitations](#️-limitations).

---

## 🤝 Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the dev setup, the code standards, how to run the tests and how to build and publish the extension, and [FRONTEND_ARCHITECTURE.md](FRONTEND_ARCHITECTURE.md) for how the extension is built.

## 📄 License

[MIT](LICENSE). Copyright (c) 2026 Anirudha Joshi.
