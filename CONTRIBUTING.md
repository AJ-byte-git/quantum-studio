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

```bash
npm install
npm run compile
npm run watch  # Keep TypeScript watching for changes
```

### 4. Launch Extension

In VS Code: Press `F5` or `Cmd+Shift+D` to start debugging extension.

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

Use `console.log/error/warn` (output goes to "Quantum Studio" channel):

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

export interface MyServiceConfig {
  backendUrl: string;
  timeout: number;
}

export class MyService {
  constructor(private config: MyServiceConfig) {}

  async doSomething(): Promise<string> {
    // Implementation
    return 'result';
  }
}
```

Register in `extension.ts`:

```typescript
import { MyService } from './services/MyService';

export function activate(context: vscode.ExtensionContext) {
  const config = { backendUrl: 'http://localhost:3000', timeout: 5000 };
  const myService = new MyService(config);
  
  context.subscriptions.push(
    vscode.commands.registerCommand('quantumstudio.myCommand', () => {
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
    "command": "quantumstudio.myCommand",
    "title": "Quantum Studio: My Command"
  }
]
```

**Step 2**: Register in `extension.ts`

```typescript
context.subscriptions.push(
  vscode.commands.registerCommand('quantumstudio.myCommand', async () => {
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

### Adding Backend Integration

For new backend endpoints:

**Step 1**: Create service in `frontend/src/services/`

```typescript
export class MyBackendService {
  constructor(private backendUrl: string) {}

  async fetchData(): Promise<any> {
    const response = await fetch(`${this.backendUrl}/api/my-endpoint`, {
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
    const backendUrl = process.env.QUANTUM_STUDIO_BACKEND_URL || 'http://localhost:3000';
    this.myService = new MyBackendService(backendUrl);
  }

  async resolveWebviewView(webviewView: vscode.WebviewView) {
    // Use myService
  }
}
```

---

## 🧪 Testing

### Unit Tests (When Implemented)

```bash
npm run test
```

### Manual Testing Checklist

Before submitting PR:

- [ ] Extension loads without errors
- [ ] Commands appear in command palette
- [ ] Sidebar displays correctly
- [ ] Hover information works
- [ ] No console errors in "Quantum Studio" output channel
- [ ] TypeScript compiles with zero errors
- [ ] Code passes linter

### Testing Backend Integration

Ensure backend is running:

```bash
# Terminal 1: Backend
cd quantum-studio-backend
npm run dev

# Terminal 2: qiskit-runner
docker-compose up qiskit-runner

# Terminal 3: Extension
npm run watch
# Press F5 to debug
```

---

## 🔍 Code Review Checklist

### Before Committing

```bash
# Lint code
npm run lint

# Fix linting issues
npm run lint -- --fix

# Compile TypeScript
npm run compile

# Verify no errors
npm run compile -- --noEmit
```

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
**Logs**: Output from "Quantum Studio" channel

**Example**:

```
Title: Circuit diagram not rendering for multi-qubit circuits

Environment:
- VS Code 1.108.0
- macOS 14.1
- Quantum Studio 0.0.1

Steps:
1. Open Python file with 10-qubit circuit
2. Wait for Monitor tab to load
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

## ⚡ Quick Commands Reference

```bash
# Development
npm install              # Install dependencies
npm run compile          # Compile TypeScript
npm run watch            # Watch for changes
npm run lint             # Check code style
npm run lint -- --fix    # Auto-fix style issues

# Testing
npm run pretest          # Pre-test setup
npm run test             # Run tests

# Publishing
npm run vscode:prepublish  # Prepare for publication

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

**Last Updated**: 2026-09-26
