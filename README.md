# Quantum Studio — VS Code Extension

Interactive Qiskit development environment for VS Code. Combines real-time circuit monitoring, an interactive learning roadmap, AI-assisted tutoring, and seamless backend integration for quantum simulation and analysis.

**Status**: Active Development  
**Latest Version**: 0.0.1  
**Minimum VS Code**: 1.108.0

---

## 📋 Table of Contents

1. [Overview](#-overview)
2. [Features](#-features)
3. [Limitations](#-limitations)
4. [Architecture](#-architecture)
5. [Getting Started](#-getting-started)
6. [Development](#-development)
7. [Building & Publishing](#-building--publishing)
8. [Project Structure](#-project-structure)
9. [Backend Integration](#-backend-integration)
10. [Configuration](#-configuration)
11. [Troubleshooting](#-troubleshooting)

---

## 🎯 Overview

Quantum Studio is a VS Code extension that provides:

- **Live Circuit Monitoring**: metrics and a circuit diagram that update as you type in a Python Qiskit file
- **Analysis**: simulation, statevector, noise and optimization runs on your own machine
- **Interactive Learning**: structured curriculum, gate library and practice challenges
- **AI Tutor**: context-aware chat assistant for debugging and learning
- **Backend Sync**: progress tracking and simulation through a backend you run locally

The extension needs the **Quantum Studio backend running on your own machine** (see [Prerequisites](#prerequisites)). It communicates with a Node.js/Express backend which handles:
- User authentication (Keycloak)
- Progress persistence (PostgreSQL)
- Circuit extraction & simulation (qiskit-runner container)
- AI model integration (Google Gemini)

---

## ✨ Features

The sidebar has five tabs: **Monitor**, **Canvas**, **Analyze**, **Chat** and **Learn**. Settings opens from the gear icon in the sidebar's title bar (or **Quantum Studio: Open Settings** in the Command Palette). Everything that touches your circuit is computed by real Qiskit, not by a local approximation.

### Monitor
- **Live metrics** for the circuit in the active Python file: qubits, gates, depth, T-gates and two-qubit gates
- **Quantum diagnostics**: quantum-specific mistakes (a gate after a measurement, a classical bit overwritten before it is read, an unused qubit, a depth that is slow to simulate, …) are listed here, underlined in the editor and shown in the Problems panel; a quick fix hands the line to the Chat tab, and you can switch them off or mute rules with `quantumStudio.diagnostics.enabled` / `quantumStudio.diagnostics.disabledRules`
- **Multi-circuit files**: a selector appears when a file defines more than one circuit, and the choice is shared with Canvas and Analyze
- **Error resilience**: while the code has an error, the last valid result stays on screen

### Canvas
- **Live circuit diagram**: Qiskit's own text drawing, refreshed automatically a moment after you stop typing
- **Never blank**: keeps showing the last valid circuit while you are mid-edit
- **Gate ↔ line linking**: put the cursor on a line and its gates light up in the drawing (also for lines inside `if`/`for`/`while` blocks); click a gate to jump to the line that made it. A thin bar marks the lines that produce gates (setting `quantumStudio.canvas.lineHints`)
- **Step mode (State Inspector)**: switch Canvas from `Live` to `Step` and play the circuit one instruction at a time: the current gate is marked in the drawing and its line in the editor, with the top amplitudes and a 3D Bloch sphere per qubit (drag to rotate, up to 8 at a time; circuits up to 12 qubits, stopping before the first measurement, reset or classical control). The spheres use [Three.js](https://threejs.org) (MIT), pinned in `package.json` and bundled with the extension, with no network access

### Parameters
- **Parameter strip**: circuits with symbolic parameters (`Parameter`, `ParameterVector`) get a slider and number box per parameter (default range −π…π, editable), at the top of Analyze and above the scrubber in Step mode; values and ranges are remembered per file across restarts. Step mode and the Observable value follow the sliders after a short pause; the other cards say "Parameters changed. Run again"

### Analyze
Five cards that run on the selected circuit:
- **Simulation**: measurement histogram for a chosen number of shots
- **Statevector**: the circuit's amplitudes
- **Noise**: simulate under a noise model of your choice and strength, compared with the ideal result
- **Optimize**: transpile at optimization level 0–3 and see what changed, with an automatic check that the behaviour is preserved
- **Observable**: the exact expectation value ⟨O⟩ of a Pauli observable (`ZZ`, `0.5*XX + 0.5*ZI`, or `Z0 Z1`), and a sweep chart of ⟨O⟩ against one parameter
- **Compare**: pick two circuits from the file and see whether they do the same thing (up to global phase, ≤ 10 qubits), or how far apart they are
- **Target**: a dropdown at the top of Analyze. **Ideal simulator** is the default; pick a **fake IBM device** to see how a circuit fares on real hardware: the SWAPs it needs, how much deeper it gets, how much noisier. Simulation shows the device's result next to the ideal one, Noise gains a **Device noise** model, and Optimize routes the circuit onto the chip (SWAPs, layout, native gates) with a map of the qubits in use. A plain-language summary comes first, with links to the Learn lessons; **Details** shows the layout, the measured errors and the snapshot date. Fake devices are **local snapshots of real chips**: **no IBM account, no network, no cost**, and not live hardware. Device runs are limited to 10 qubits (Optimize 15), 14 qubits after routing and 2,000 shots; Statevector, Observable and Compare stay ideal

Long runs show a **Cancel** link.

### Chat
- **AI assistant** for questions and debugging, using the AI provider key you add in Settings
- **Context toggle**: lets the assistant see your current code and circuit
- **Socratic mode**: guided learning through hints and questions
- **Streak counter** for daily practice
- **Agent mode** (`Ask | Agent` toggle): give a goal for the active Qiskit file; the agent edits it, checks the edit with the simulator (extraction, simulation, statevector, diagnostics, equivalence) within fixed caps, and shows a diff you Accept or Reject. Nothing is applied without Accept, and one Ctrl+Z undoes it
- **Privacy**: your file's text is sent to Google Gemini (with your own key) only when you use Ask or Agent

### Learn
- **Roadmap**: structured curriculum with progress indicators and an adaptive mode
- **Gate Library**: reference for the quantum gates
- **Challenges**: coding exercises with automatic validation
- **Attempt History**: your previous attempts

### Settings
Opened from the gear in the title bar. Sign in or out, manage your encrypted AI API keys (paste a Gemini key and pick a model from the ones the key offers; Flash-Lite is the default because its free tier allows the most requests), and find the developer contact.

---

## ⚠️ Limitations

### High CPU usage during simulation
Quantum Studio simulates circuits **on your own computer**, inside the `qiskit-runner`
Docker container. Circuit simulation is not sent to a quantum computer or a cloud service.
(The Chat tab is the only feature that calls an external service, and only with your own AI key.)

- Heavy analysis can keep one CPU core busy for up to 20 seconds per run, and up to
  4 runs can execute at once. Examples: Simulation/Noise with many shots or close to
  20 qubits, Statevector close to 16 qubits, Optimize at level 3 on large circuits.
- While you type, the Canvas and Monitor tabs re-run your circuit after each pause,
  which adds a light but continuous load.
- Canvas **Step mode** runs one analysis when you enter it or press Refresh (well under a
  second, even at its 12-qubit cap); scrubbing through the steps runs nothing. On a circuit
  with parameters, moving a slider re-runs it (and the Observable value, once computed) after
  a 300 ms pause, only while that tab is showing; nothing else re-runs by itself.
- On laptops, expect fan noise and faster battery drain during heavy runs.

**Monitor it:** `docker stats qiskit-runner`, or your system monitor.

### Tuning the limits
By default the runner is capped at **1 CPU core and 1 GB RAM**. You can change the
limits in `quantum-studio-backend/docker-compose.yml`:

| Setting | Default | Controls |
|---|---|---|
| `cpus` | `1.0` | CPU cores the runner may use |
| `memory` | `1G` | RAM cap |
| `MAX_SIM_QUBITS` | `20` | Largest circuit for Simulation / Noise |
| `MAX_SV_QUBITS` | `16` | Largest circuit for Statevector |

After editing, apply the change with
`docker compose --profile qiskit up -d qiskit-runner` (run it in the backend folder).

> ⚠️ Each extra qubit **doubles** the memory a statevector needs. Raise the qubit
> caps one at a time, and raise `memory` with them.

The time limits (5 seconds per circuit extraction, 20 seconds per analysis run) are fixed for now.

---

## 🏗️ Architecture

### Extension Structure

```text
quantum-studio/ (VS Code Extension - TypeScript)
├── frontend/
│   ├── src/
│   │   ├── extension.ts                 # Entry point
│   │   ├── QuantumSidebarProvider.ts    # Webview shell + message routing
│   │   ├── QuantumHoverProvider.ts      # Hover documentation
│   │   ├── services/
│   │   │   ├── CircuitExtractorService.ts   # Backend client for /api/circuit/*
│   │   │   ├── LiveCircuitController.ts     # Debounced live extraction
│   │   │   ├── LineMappingController.ts     # Gate ↔ line: cursor highlight, click-to-line, line hints
│   │   │   ├── DiagnosticsController.ts     # Quantum diagnostics: squiggles, Problems entries, quick fix
│   │   │   ├── AuthService.ts               # Keycloak sign-in via the backend
│   │   │   ├── AIService.ts                 # Chat client
│   │   │   └── ...other services
│   │   └── state/
│   │       └── StateManager.ts              # Local extension state
│   ├── media/
│   │   ├── sidebar.css                 # All sidebar styles (theme tokens)
│   │   ├── tabs.js                     # Tab bar, Settings panel
│   │   ├── circuit-views.js            # Circuit store, Monitor, Canvas
│   │   ├── analyze.js                  # Analyze tab (5 cards)
│   │   ├── param-strip.js              # Parameter strip (+ params-model.js)
│   │   ├── observable-parser.js        # Observable syntax check
│   │   ├── compare-model.js            # Compare result and self-check wording
│   │   ├── target-model.js             # Target switch: devices, wording, map geometry
│   │   ├── device-map.js               # device map (SVG)
│   │   ├── sweep-chart.js              # Sweep chart (SVG)
│   │   ├── inspector.js                # Canvas Step mode (+ inspector-model.js)
│   │   ├── bloch-view.js               # 3D Bloch spheres (Three.js)
│   │   └── ...other assets
│   └── data/
│       └── domains/quantum/            # Curriculum data
├── package.json                         # NPM configuration
├── tsconfig.json                        # TypeScript config
└── README.md                            # This file
```

### Communication Flow

```
User (VS Code Editor)
    ↓
QuantumSidebarProvider (webview)
    ↓
Services (TypeScript)
    ├─ CircuitExtractorService → Backend API
    ├─ AuthService → Backend → Keycloak
    ├─ AIService → Backend Chat Proxy
    └─ StateManager → Local Storage
    ↓
Backend (Node.js Express, http://localhost:3000)
    ├─ /api/circuit/extract|simulate|statevector|noise|optimize → qiskit-runner
    ├─ /api/auth → Keycloak
    ├─ /api/ai/chat → Google Gemini
    └─ /api/practice, /api/progress → PostgreSQL
```

---

## 🚀 Getting Started

### Prerequisites

To use the extension:

- **VS Code**: 1.108.0 or later
- **Docker** with Compose v2: runs PostgreSQL, Redis, Keycloak and the Qiskit runner
- **Node.js 20 LTS or newer**: runs the backend API
- **Git**
- **The Quantum Studio backend, running locally.** The extension does nothing useful without it. It listens on `http://localhost:3000`. Set it up by following the [backend README, Getting Started](../quantum-studio-backend/README.md#-getting-started) (clone, `.env`, `docker compose up -d`, migrations, Keycloak, `npm start`).

To build the extension from source you also need **npm** 9+ (TypeScript is installed by `npm install`).

### Installation

#### 1. Clone Repository

```bash
git clone https://github.com/AJ-byte-git/quantum-studio.git
cd quantum-studio
```

#### 2. Install Dependencies

```bash
npm install
```

#### 3. Start the Backend

The extension talks to the backend at `http://localhost:3000` (currently fixed; it is not configurable yet). Start the backend first, as described in the [backend README](../quantum-studio-backend/README.md#-getting-started), and check `curl http://localhost:3000/health`.

#### 4. Compile TypeScript

```bash
npm run compile
```

#### 5. Launch Extension in Development

Press `F5` in VS Code to open a new Extension Development Host window with Quantum Studio loaded.

#### 6. Test the Extension

- Open a Python file with Qiskit code
- The Quantum Studio sidebar opens automatically
- You should see the Monitor, Canvas, Analyze, Chat and Learn tabs; Settings is the gear icon in the sidebar's title bar
- Sign in (Settings → account) with the Keycloak user you created in the backend setup

---

## 💻 Development

### Build Commands

```bash
# Compile TypeScript to JavaScript
npm run compile

# Watch mode (auto-recompile on file changes)
npm run watch

# Prepare for publishing
npm run vscode:prepublish
```

### Code Style

- **Language**: TypeScript with strict typing
- **Formatting**: 2-space indentation
- **Linter**: not configured yet. ESLint 9 is installed but there is no `eslint.config.js`, so `npm run lint` (and therefore `npm run test`, whose `pretest` runs lint) fails. There are no automated tests yet.
- **Async**: async/await, not callbacks
- **Naming**: camelCase for functions/variables, PascalCase for classes

---

## 📦 Building & Publishing

### Build for Production

```bash
npm run vscode:prepublish
npm run compile
```

### Package as VSIX

```bash
npm install -g @vscode/vsce
vsce package
# Output: quantum-studio-0.0.1.vsix
```

`vsce` requires a `publisher` in `package.json` (and warns when there is no `LICENSE` file). Neither exists yet: `TODO(maintainer): choose the publisher ID and the license, then add them.`

### Publish to VS Code Marketplace

```bash
vsce login <publisher-name>   # TODO(maintainer): the Marketplace publisher ID
vsce publish
```

Users of the published extension still need to run the backend locally; see [Prerequisites](#prerequisites).

---

## 📁 Project Structure

```
quantum-studio/
├── frontend/
│   ├── src/
│   │   ├── extension.ts
│   │   ├── QuantumSidebarProvider.ts
│   │   ├── QuantumHoverProvider.ts
│   │   ├── services/
│   │   │   ├── AuthService.ts
│   │   │   ├── CircuitExtractorService.ts
│   │   │   ├── LiveCircuitController.ts
│   │   │   ├── TelemetryService.ts
│   │   │   ├── ErrorLogger.ts
│   │   │   ├── AssetManager.ts
│   │   │   └── ...other services
│   │   └── state/
│   │       └── StateManager.ts
│   ├── data/
│   │   └── domains/quantum/
│   │       ├── curriculum.json
│   │       ├── gates/
│   │       ├── concepts/
│   │       └── exercises.json
│   └── media/
│       ├── icon.svg
│       ├── sidebar.css
│       ├── tabs.js
│       ├── circuit-views.js
│       ├── analyze.js
│       ├── params-model.js
│       ├── param-strip.js
│       ├── observable-parser.js
│       ├── compare-model.js
│       ├── target-model.js
│       ├── device-map.js
│       ├── sweep-chart.js
│       ├── inspector-model.js
│       ├── inspector.js
│       └── bloch-view.js
├── package.json
├── tsconfig.json
├── CONTRIBUTING.md
└── FRONTEND_ARCHITECTURE.md
```

---

## 🔌 Backend Integration

### Connection

The extension connects to `quantum-studio-backend` via HTTP:

**Address**: `http://localhost:3000` (your own machine; currently fixed in the extension)

### API Endpoints Used

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/api/auth/login` | GET | Initiate Keycloak login |
| `/api/auth/logout` | GET | Logout |
| `/api/auth/me` | GET | Get current user |
| `/api/circuit/extract` | POST | Extract circuits from code (Monitor, Canvas) |
| `/api/circuit/simulate`, `/statevector`, `/noise`, `/optimize` | POST | Analyze tab cards |
| `/api/circuit/devices` | GET | The fake IBM devices for the Target switch; `simulate`, `noise` and `optimize` take a `target` |
| `/api/ai/chat` | POST | AI chat |
| `/api/ai/agent` (+ `GET`/`DELETE /:runId`) | POST | Agent mode runs |
| `/api/ai/models` | POST / GET | Models a Gemini key offers (Settings) |
| `/api/practice` | POST/GET | Exercise tracking |
| `/api/progress` | GET/POST | Learning progress |

### Authentication

The extension uses Keycloak via OpenID Connect:

1. User clicks "Login" → local callback server spins up
2. Browser opens Keycloak login page
3. After login, Keycloak → backend → redirects to the local callback with a JWT
4. Token stored in VS Code `SecretStorage` (key: `quantum-studio.access_token`)
5. All backend requests include `Authorization: Bearer <jwt>`

---

## ⚙️ Configuration

### VS Code Settings

```json
{
  "quantumStudio.features.hover": true,
  "quantumStudio.features.sidebar": true,
  "quantumStudio.features.healthCheck": true,
  "quantumStudio.telemetry.enabled": false
}
```

### Circuit Viewer Settings

```json
{
  "quantumStudio.circuitViewer.maxQubits": 25,
  "quantumStudio.circuitViewer.maxGates": 100
}
```

Circuits larger than these limits show a "Show drawing" button in Canvas instead of drawing automatically.

The backend URL (`http://localhost:3000`) and the request timeouts are not settings yet.

---

## 🐛 Troubleshooting

### Extension Won't Load

1. Check VS Code version ≥ 1.108.0
2. Reload window: `Ctrl+Shift+P` → "Developer: Reload Window"

### Circuit Diagram Not Showing

1. Ensure a Python file with `QuantumCircuit` is open
2. Verify `quantum-studio-backend` is running on port 3000
3. Check you are logged in

### Backend Connection Error

1. Confirm `quantum-studio-backend` is running: `curl http://localhost:3000/health`
2. Confirm the Qiskit runner is up: `curl http://localhost:5001/health` (otherwise run `docker compose --profile qiskit up -d qiskit-runner` in the backend folder)
3. Check firewall / proxy settings

### "Please sign in again"

The backend answers a missing or expired token with 403. Sign in again from Settings (gear icon in the sidebar's title bar).

### Machine slows down during analysis

See [Limitations](#-limitations).

### Compilation Errors

```bash
rm -rf out/ node_modules/
npm install
npm run compile
```

---

## 📚 Related Documentation

- `CONTRIBUTING.md` — Contribution guidelines
- `FRONTEND_ARCHITECTURE.md` — Architecture deep-dive
- `../quantum-studio-backend/README.md` — Backend setup (required to use the extension)

---

## 📞 Support

`TODO(maintainer): confirm a support contact (the previous address, support@quantumstudio.dev, could not be verified).`

---

## 📄 License

`TODO(maintainer): choose a license and add a LICENSE file.`

---

**Last Updated**: 2026-11-08  
**Status**: Active Development
