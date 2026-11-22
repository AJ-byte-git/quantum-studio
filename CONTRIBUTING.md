# Contributing to QUANTUM STUDIO Frontend

Thank you for your interest in contributing to QUANTUM STUDIO! This document provides guidelines for contributing to the VS Code extension.

---

## 🎯 Getting Started

### 1. Fork and Clone

```bash
git clone https://github.com/your-username/quantum-studio.git
cd quantum-studio
```

### 2. Create Feature Branch

```bash
git checkout -b feature/your-feature-name
```

### 3. Set Up Development Environment

You need VS Code 1.109.0 or later, **Node.js 20 LTS or newer** and npm. Because the extension is useless without its backend, you also need Docker with Compose v2 and a locally running backend (see step 5).

```bash
npm install
npm run compile
npm run watch  # Keep TypeScript watching for changes
```

### 4. Launch Extension

In VS Code: press `F5` to open an Extension Development Host window with the extension loaded.

### 5. Run the Backend

The extension talks to the backend at the `quantumStudio.backendUrl` setting (default `http://localhost:3000`). Set it up once by following the [backend README, Getting Started](https://github.com/AJ-byte-git/quantum-studio-backend#-getting-started) (`.env`, `docker compose up -d`, runner, migrations, Keycloak), then start it with `npm start` in the backend folder. Check it with `curl http://localhost:3000/health`.

---

## 📝 Code Standards

### TypeScript

- **Strict Mode**: All TypeScript strict settings enabled
- **Type Annotations**: Always annotate function parameters and returns
- **Interfaces**: Define interfaces for complex objects
- **Naming**: camelCase for functions/variables, PascalCase for classes/interfaces

**Example**:

```typescript
interface CircuitMetadata {
  name: string;
  num_qubits: number;
  num_gates: number;
  qasm_text: string;
}

export class CircuitExtractorService {
  async extractCircuits(code: string): Promise<CircuitMetadata[]> {
    // Implementation
  }
}
```

### Async/Await

Always use async/await for asynchronous operations:

```typescript
// Good
async function loadCircuits(code: string): Promise<void> {
  const result = await this.extractor.extractCircuits(code);
  // Handle result
}

// Bad
function loadCircuits(code: string): void {
  this.extractor.extractCircuits(code).then(result => {
    // Nested promises
  });
}
```

### Error Handling

Use try-catch for async operations:

```typescript
try {
  const result = await this.circuitExtractor.extractCircuits(code);
  // Process result
} catch (error) {
  console.error('Circuit extraction failed:', error);
  vscode.window.showErrorMessage(`Error: ${error.message}`);
}
```

### Logging

Use `console.log/error/warn` for diagnostics (while debugging they appear in the Debug Console of the Extension Development Host). Errors that a user should be able to report go through `ErrorLogger`, which writes to the **Quantum Studio Errors** output channel.

**No silent failures** (V2-T): a backend call made from a user action must show its failure. Prefer an inline message where the action happened (post an error result to the webview and render it with `textContent`); otherwise call `logger.report('What the user did', err)`, which logs it and shows a notification with the backend's error text and code (`describeError()` in `UserErrors.ts`). `logger.wrap(fn, context)` does the same for a wrapped function. Never `catch(() => {})` a user action; background work (polling, live extraction) may log to the output channel instead.

```typescript
console.log('Circuit extraction started');
console.warn('Qiskit not found in container');
console.error('Backend connection failed', error);
```

---

## 📂 Project Organization

### Adding a New Service

Services handle business logic and backend communication.

**File**: `frontend/src/services/MyService.ts`

```typescript
import * as vscode from 'vscode';

import { backendUrl, analyzeTimeoutMs } from './ExtensionConfig';

export class MyService {
  async doSomething(): Promise<string> {
    // Read the settings on every call (never cache them): a changed setting then applies without a reload.
    const res = await fetch(`${backendUrl()}/health`, { signal: AbortSignal.timeout(analyzeTimeoutMs()) });
    return res.statusText;
  }
}
```

Register in `extension.ts`:

```typescript
import { MyService } from './services/MyService';

export function activate(context: vscode.ExtensionContext) {
  const myService = new MyService();
  
  context.subscriptions.push(
    vscode.commands.registerCommand('quantum-studio.myCommand', () => {
      myService.doSomething();
    })
  );
}
```

### Adding a New Command

Commands are user-triggered actions.

**Step 1**: Define in `package.json`

```json
"commands": [
  {
    "command": "quantum-studio.myCommand",
    "title": "Quantum Studio: My Command"
  }
]
```

**Step 2**: Register in `extension.ts`

```typescript
context.subscriptions.push(
  vscode.commands.registerCommand('quantum-studio.myCommand', async () => {
    try {
      const result = await doSomething();
      vscode.window.showInformationMessage(result);
    } catch (error) {
      vscode.window.showErrorMessage(`Error: ${error}`);
    }
  })
);
```

**Step 3**: Test

- Press `Ctrl+Shift+P`
- Type "Quantum Studio: My Command"
- Press Enter

### Adding a Diagnostics Rule

The quantum lint rules run in the backend's qiskit-runner, not in the extension: add the rule there (`qiskit-runner/diagnostics.py` plus its cases in `test_diagnostics.py`; the steps are in the backend's CONTRIBUTING.md). The extension needs no change: `DiagnosticsController` publishes whatever `diagnostics` the runner returns, severity and all, and the Monitor card lists it. Only add the new rule id to the description of `quantumStudio.diagnostics.disabledRules` in `package.json`, so users can find the id to mute it.

### Adding Backend Integration

For new backend endpoints:

**Step 1**: Create service in `frontend/src/services/`

Protected endpoints need the user's Keycloak token, which `TokenManager` keeps in SecretStorage. Don't read it or build an `Authorization` header yourself: call `authFetch(path, init)` from `AuthService.ts`, which adds the header, refreshes an expiring token and retries once after a 401/403. It throws `NotAuthenticatedError` when the user is signed out and `BackendUnavailableError` when a refresh can't reach the backend; a response that is still 401/403 after the retry means "signed out" (`CircuitExtractorService` maps it to `NOT_AUTHENTICATED`).

```typescript
// authFetch targets the quantumStudio.backendUrl setting (read per request). Never hardcode a backend URL.
import { authFetch } from './AuthService';

export class MyBackendService {
  async fetchData(): Promise<any> {
    const response = await authFetch('/api/my-endpoint', {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    return response.json();
  }
}
```

**Step 2**: Instantiate and use in provider

```typescript
export class QuantumSidebarProvider implements vscode.WebviewViewProvider {
  private myService: MyBackendService;

  constructor(private context: vscode.ExtensionContext) {
    this.myService = new MyBackendService();
  }

  async resolveWebviewView(webviewView: vscode.WebviewView) {
    // Use myService
  }
}
```

---

## 🧪 Testing

### Automated Tests

`npm run test:unit` runs the stubbed unit tests in `frontend/test/` (no VS Code needed; see FRONTEND_ARCHITECTURE.md → Testing). Add a test there when you change `DiagnosticsController`, `LiveCircuitController`, `InspectorController`, the Monitor card or Canvas Step mode (`inspector-model.js` holds the Step-mode state machine without any DOM, so most of its behaviour can be tested there). The 3D Bloch view (`bloch-view.js`) needs a browser with WebGL: check it by hand in the Extension Development Host (F5).

Three.js is a runtime dependency pinned to an exact version (`"three": "0.186.1"`, no `^`). To upgrade it, install the new exact version (`npm install --save-exact three@<version>`), check that `node_modules/three/build/three.module.js` and `three.core.js` still exist (the webview loads exactly these two, and `.vscodeignore` keeps only them in the `.vsix`), and try Step mode in Dark, Light and High Contrast.

The same applies to `katex` and `@vscode/codicons`: `.vscodeignore` keeps only the files they need at run time (see [Publishing](#-publishing)). If an upgrade moves one of those files, update `.vscodeignore`.

There are no VS Code integration tests yet. `npm run test` is wired to `vscode-test` (its `pretest` step compiles and lints), but there is no test suite for it to run.

### Manual Testing Checklist

Before submitting PR:

- [ ] Extension loads without errors
- [ ] Commands appear in command palette
- [ ] Sidebar shows the five tabs (Monitor, Canvas, Analyze, Chat, Learn) and Settings opens from the title-bar gear
- [ ] Hover information works
- [ ] No errors in the "Quantum Studio Errors" output channel or the Debug Console
- [ ] TypeScript compiles with zero errors (`npm run compile`)

### Testing Backend Integration

Ensure the backend is running (full setup in the [backend README](https://github.com/AJ-byte-git/quantum-studio-backend#-getting-started)):

```bash
# Terminal 1: backend services (PostgreSQL, Redis, Keycloak) and the Qiskit runner
cd quantum-studio-backend
docker compose up -d
docker compose --profile qiskit up -d qiskit-runner

# Terminal 2: backend API
cd quantum-studio-backend
npm start

# Terminal 3: extension
cd quantum-studio
npm run watch
# Press F5 to debug
```

Sign in from the extension with a Keycloak user created during the backend setup.

> The runner executes arbitrary Python code. Keep it bound to `127.0.0.1` (the default in `docker-compose.yml`) and never expose it to a network.

---

## 🔍 Code Review Checklist

### Before Committing

```bash
# Compile TypeScript
npm run compile

# Type-check without writing output
npm run compile -- --noEmit
```

### Linting

```bash
npm run lint
```

This runs ESLint 9 with the flat config in `eslint.config.js` over the extension's TypeScript (`frontend/src`), the webview scripts (`frontend/media`) and the unit tests (`frontend/test`). It must report **0 errors**. Warnings are allowed: today they are all `@typescript-eslint/no-explicit-any` (the `any` types at JSON and network boundaries). Leave an unused argument you need to keep with a leading underscore (`_arg`).

### Commit Message Format

```
type(scope): description

body (optional)

footer (optional)
```

**Types**: feat, fix, docs, style, refactor, test, chore  
**Scope**: The affected component (e.g., "sidebar", "circuit-extractor")

**Examples**:

```
feat(sidebar): add multi-circuit dropdown selector

fix(extraction): handle dynamic circuits with if_test

docs(readme): update backend integration section
```

---

## 🔄 Pull Request Process

### 1. Create Feature Branch

```bash
git checkout -b feature/my-feature
```

### 2. Make Changes

- Write clean, well-commented code
- Follow code standards above
- Test thoroughly

### 3. Commit Changes

```bash
git add .
git commit -m "feat(scope): description"
```

### 4. Push to Fork

```bash
git push origin feature/my-feature
```

### 5. Open Pull Request

- Title: Clear description of changes
- Description: What, why, how
- Link related issues
- Include testing steps

### 6. Address Feedback

- Respond to comments
- Make requested changes
- Re-request review

### 7. Merge

Maintainers will merge once approved.

---

## 🐛 Bug Reports

### Report Format

**Title**: Concise description  
**Environment**: VS Code version, OS, extension version  
**Steps to Reproduce**: Detailed steps  
**Expected**: What should happen  
**Actual**: What actually happened  
**Screenshots**: If applicable  
**Logs**: Output from the "Quantum Studio Errors" channel

**Example**:

```
Title: Circuit diagram not rendering for multi-qubit circuits

Environment:
- VS Code 1.109.0
- macOS 14.1
- Quantum Studio 0.0.1
- Backend: local, commit abc1234

Steps:
1. Open Python file with 10-qubit circuit
2. Open the Canvas tab
3. Observe: No diagram appears

Expected: Diagram should render

Actual: "No quantum circuits detected" message shown

Logs:
[Error] Extraction failed: Circuit too large
```

---

## 💡 Feature Requests

### Request Format

**Title**: Clear feature description  
**Problem**: What issue does it solve  
**Proposed Solution**: How should it work  
**Alternatives**: Other options considered  
**Context**: Use cases, examples  

**Example**:

```
Title: Add support for Cirq circuits

Problem: Extension only supports Qiskit; Cirq users can't visualize circuits

Proposed Solution:
- Detect Cirq imports
- Extract Cirq circuits similarly to Qiskit
- Render Cirq circuit format

Alternatives:
- Convert Cirq to Qiskit (lossy)
- Display only Qiskit support (current)

Context: Many researchers use Cirq for VQE and QAOA algorithms
```

---

## 📚 Documentation

### Update Documentation When

- Adding/removing commands
- Changing configuration options
- Modifying API integration
- Adding new features
- Fixing bugs related to documented behavior

### Files to Update

- **README.md**: Features, setup, usage
- **This file**: Contribution guidelines
- **Code comments**: Complex logic, edge cases
- **TypeScript interfaces**: JSDoc comments

### JSDoc Format

```typescript
/**
 * Extract quantum circuits from Python code
 * @param code Python source code containing QuantumCircuit definitions
 * @returns Promise resolving to array of circuit metadata
 * @throws Error if extraction fails or times out
 */
async extractCircuits(code: string): Promise<CircuitMetadata[]> {
  // Implementation
}
```

---

## 🎓 Learning Resources

### VS Code Extension Development

- [VS Code Extension API](https://code.visualstudio.com/api)
- [Webview API](https://code.visualstudio.com/api/extension-guides/webview)
- [Extension Examples](https://github.com/microsoft/vscode-extension-samples)

### Quantum Computing

- [Qiskit Documentation](https://qiskit.org/documentation)
- [Quantum Computing Basics](https://quantum.ibm.com/composer)
- [Circuit Visualization](https://qiskit.org/documentation/stubs/qiskit.circuit.QuantumCircuit.draw.html)

### TypeScript

- [TypeScript Handbook](https://www.typescriptlang.org/docs)
- [Strict Mode Guide](https://www.typescriptlang.org/tsconfig#strict)

---

## 📦 Publishing

The extension is packaged with `@vscode/vsce` (a pinned devDependency, so there is nothing to install globally). Run everything from the extension's folder. Publishing to the Marketplace is the maintainer's step; contributors only need `npm run package` to build a `.vsix` to try.

### Build and inspect a package

```bash
npm run package          # compiles (vscode:prepublish), then writes quantum-studio-0.1.0.vsix
node node_modules/@vscode/vsce/vsce ls   # list exactly which files go into it
```

`.vscodeignore` decides what ships: the compiled `out/`, `frontend/media` and `frontend/data`, the run-time files of `katex`, `@vscode/codicons` and `three`, `package.json`, `README.md`, `CHANGELOG.md`, `LICENSE` and the icon. Sources, tests, `.vscode/`, docs and the rest of `node_modules` stay out. When you add a file the webview loads at run time, make sure it is not excluded, then check it in the `vsce ls` output.

To try the `.vsix`, install it into a throw-away profile so it cannot disturb your own:

```bash
code --install-extension quantum-studio-0.1.0.vsix --user-data-dir /tmp/qs-profile --extensions-dir /tmp/qs-ext
code --user-data-dir /tmp/qs-profile --extensions-dir /tmp/qs-ext
```

### The publisher placeholder

`package.json` has `"publisher": "REPLACE-WITH-PUBLISHER-ID"` because no Marketplace publisher is registered yet. `vsce package` works with the placeholder, so the `.vsix` builds; `vsce publish` does not (the Marketplace rejects an unknown publisher). Before the first publish:

1. Create a publisher at <https://marketplace.visualstudio.com/manage> and a Personal Access Token with the **Marketplace > Manage** scope (Azure DevOps, organisation: all accessible organisations).
2. Change **one line** in `package.json`: `"publisher": "<your-publisher-id>"`.
3. `node node_modules/@vscode/vsce/vsce login <your-publisher-id>`, then `node node_modules/@vscode/vsce/vsce publish`. (Add `--pre-release` to publish on the pre-release channel. The `"preview": true` flag already shows a "Preview" badge.)

### Before a release

- `npm run compile`, `npm run lint` (0 errors) and `npm run test:unit` pass.
- The version in `package.json` and the top entry of `CHANGELOG.md` agree.
- The README's relative links and images resolve: `vsce` rewrites them against the `repository` URL in `package.json`, so **images only show on the Marketplace once the repository is public**. The README lists the screenshots still to capture (in a comment at the top); put them in `images/`, which `.vscodeignore` keeps out of the package.
- Packaging the extension does not rebuild or change the backend. Say in the release notes which backend version it was tested with.

---

## ⚡ Quick Commands Reference

```bash
# Development
npm install              # Install dependencies
npm run compile          # Compile TypeScript
npm run watch            # Watch for changes

npm run lint             # ESLint (0 errors expected)
npm run test:unit        # Compile + the stubbed unit tests

# Publishing (see "Publishing" below)
npm run package          # Build the .vsix

# Cleanup
rm -rf out/              # Remove compiled output
rm -rf node_modules/     # Remove dependencies
```

---

## 🤝 Code of Conduct

- Be respectful and inclusive
- Assume good intent
- Provide constructive feedback
- Report harassment to maintainers

---

## ❓ Questions?

- Read the main README.md
- Check parent directory documentation
- Open a GitHub discussion
- Contact maintainers

---

Thank you for contributing! 🎉

**Last Updated**: 2026-11-08
