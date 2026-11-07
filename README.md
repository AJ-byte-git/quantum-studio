# Quantum Studio — VS Code Extension

Interactive Qiskit development environment for VS Code. Combines real-time circuit monitoring, an interactive learning roadmap, AI-assisted tutoring, and seamless backend integration for quantum simulation and analysis.

**Status**: Active Development  
**Latest Version**: 0.0.1  
**Minimum VS Code**: 1.108.0

---

## 📋 Table of Contents

1. [Overview](#overview)
2. [Features](#features)
3. [Architecture](#architecture)
4. [Getting Started](#getting-started)
5. [Development](#development)
6. [Building & Publishing](#building--publishing)
7. [Project Structure](#project-structure)
8. [Backend Integration](#backend-integration)
9. [Configuration](#configuration)
10. [Troubleshooting](#troubleshooting)

---

## 🎯 Overview

Quantum Studio is a VS Code extension that provides:

- **Real-time Circuit Monitoring**: Live analysis of Python Qiskit code with visual circuit diagrams
- **Interactive Learning**: Structured quantum computing curriculum with adaptive progression
- **Practice Exercises**: Hands-on coding challenges with immediate feedback
- **AI Tutor**: Context-aware chatbot assistant for debugging and learning
- **Backend Sync**: Seamless integration with the backend for progress tracking and simulation

The extension communicates with a Node.js/Express backend which handles:
- User authentication (Keycloak)
- Progress persistence (PostgreSQL)
- Circuit extraction & simulation (qiskit-runner container)
- AI model integration (Google Gemini)

---

## ✨ Features

### Monitor Tab
- **Live Circuit Visualization**: Real-time rendering of quantum circuits from Python code
- **Circuit Metrics**: Qubit count, gate count, circuit depth
- **Multi-circuit Support**: Dropdown selector for files with multiple circuits
- **Error Resilience**: Graceful fallback to last valid circuit on code errors

### Learn Tab
- **Curriculum**: Structured quantum computing lessons
- **Concepts**: Interactive explanations with visualizations
- **Gate Library**: Reference for all quantum gates
- **Progress Tracking**: Visual indicators for completed lessons

### Practice Tab
- **Exercises**: Hands-on coding challenges
- **Automatic Grading**: Immediate feedback on correctness
- **Difficulty Levels**: Progressive challenges from beginner to advanced
- **Retry Mechanism**: Practice until mastery

### Settings Tab
- **API Key Management**: Store encrypted AI provider keys
- **Profile Management**: User account and progress settings
- **Feature Toggles**: Enable/disable specific functionality

### Chat Sidebar
- **AI Assistant**: Real-time chatbot for questions and debugging
- **Context Awareness**: References current code, circuit, and learning level
- **Socratic Mode**: Guided learning through hints and questions

---

## 🏗️ Architecture

### Extension Structure

```text
quantum-studio/ (VS Code Extension - TypeScript)
├── frontend/
│   ├── src/
│   │   ├── extension.ts                 # Entry point
│   │   ├── QuantumSidebarProvider.ts    # UI provider + logic
│   │   ├── QuantumHoverProvider.ts      # Hover documentation
│   │   ├── services/
│   │   │   ├── CircuitExtractorService.ts   # Backend HTTP client
│   │   │   ├── AuthService.ts               # Keycloak auth
│   │   │   ├── AIService.ts                 # AI chat integration
│   │   │   └── StateManager.ts              # Local state
│   │   └── state/
│   │       └── StateManager.ts              # VS Code state helpers
│   ├── media/
│   │   ├── icon.svg                    # Extension icon
│   │   ├── sidebar.css                 # All sidebar styles (theme tokens)
│   │   ├── tabs.js                     # Tab bar, Settings panel
│   │   ├── circuit-views.js            # Circuit store, Monitor, Canvas
│   │   ├── analyze.js                  # Analyze tab (4 cards)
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
    ├─ AuthService → Keycloak
    ├─ AIService → Backend Chat Proxy
    └─ StateManager → Local Storage
    ↓
Backend (Node.js Express)
    ├─ /api/circuit/extract → qiskit-runner
    ├─ /api/auth → Keycloak
    ├─ /api/ai/chat → Google Gemini
    └─ /api/practice → PostgreSQL
```

---

## 🚀 Getting Started

### Prerequisites

- **VS Code**: 1.108.0 or later
- **Node.js**: 18 LTS or later
- **npm**: 9.0+
- **TypeScript**: 5.0+
- **Backend**: `quantum-studio-backend` running on `http://localhost:3000`

### Installation

#### 1. Clone Repository

```bash
git clone https://github.com/your-org/quantum-studio.git
cd quantum-studio
```

#### 2. Install Dependencies

```bash
npm install
```

#### 3. Configure Backend URL (Optional)

Create `.env` in project root:

```bash
QUANTUM_STUDIO_BACKEND_URL=http://localhost:3000
KEYCLOAK_URL=http://localhost:8080
```

#### 4. Compile TypeScript

```bash
npm run compile
```

#### 5. Launch Extension in Development

Press `F5` in VS Code to open a new Extension Development Host window with Quantum Studio loaded.

#### 6. Test the Extension

- Open a Python file with Qiskit code
- The Quantum Studio sidebar opens automatically
- You should see Monitor, Learn, Practice, and Settings tabs

---

## 💻 Development

### Build Commands

```bash
# Compile TypeScript to JavaScript
npm run compile

# Watch mode (auto-recompile on file changes)
npm run watch

# Lint code
npm run lint

# Run tests
npm run test

# Prepare for publishing
npm run vscode:prepublish
```

### Code Style

- **Language**: TypeScript with strict typing
- **Formatting**: 2-space indentation
- **Linter**: ESLint (`npm run lint`)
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
npm install -g vsce
vsce package
# Output: quantum-studio-0.0.1.vsix
```

### Publish to VS Code Marketplace

```bash
vsce login <publisher-name>
vsce publish
```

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
│   │   │   ├── TelemetryService.ts
│   │   │   ├── ErrorLogger.ts
│   │   │   ├── PythonPathResolver.ts
│   │   │   ├── EnvironmentValidator.ts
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
│       └── analyze.js
├── package.json
├── tsconfig.json
├── CONTRIBUTING.md
└── FRONTEND_ARCHITECTURE.md
```

---

## 🔌 Backend Integration

### Connection

The extension connects to `quantum-studio-backend` via HTTP:

**Development**: `http://localhost:3000`  
**Production**: `https://api.quantumstudio.dev` (configurable)

### API Endpoints Used

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/api/auth/login` | GET | Initiate Keycloak login |
| `/api/auth/logout` | GET | Logout |
| `/api/auth/me` | GET | Get current user |
| `/api/circuit/extract` | POST | Extract circuits from code |
| `/api/ai/chat` | POST | AI chat |
| `/api/practice` | POST/GET | Exercise tracking |
| `/api/progress` | GET/POST | Learning progress |

### Authentication

The extension uses Keycloak via OpenID Connect:

1. User clicks "Login" → local callback server spins up
2. Browser opens Keycloak login page
3. After login, Keycloak → backend → redirects with JWT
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
  "quantumStudio.circuitViewer.pythonPath": "auto",
  "quantumStudio.circuitViewer.maxQubits": 25,
  "quantumStudio.circuitViewer.maxGates": 100
}
```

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
2. Check firewall / proxy settings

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
- `../quantum-studio-backend/README.md` — Backend setup

---

## 📞 Support

Contact: `support@quantumstudio.dev`

---

## 📄 License

[Specify your license here]

---

**Last Updated**: 2026-09-26  
**Status**: Active Development
