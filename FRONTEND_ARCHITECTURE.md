# QUANTUM STUDIO Frontend — Architecture Guide

## 📋 Overview

This document describes the architecture of the QUANTUM STUDIO VS Code extension frontend, focusing on:

- Extension activation and lifecycle
- Component hierarchy and data flow
- Service layer and backend communication
- Webview integration and message protocol
- State management
- Error handling

**Document Version**: 1.0  
**Last Updated**: 2026-09-26

---

## 🏗️ High-Level Architecture

```text
┌─────────────────────────────────────────────────────────┐
│           VS CODE EXTENSION PROCESS                      │
├─────────────────────────────────────────────────────────┤
│                                                           │
│  extension.ts (Activation)                              │
│  └── QuantumSidebarProvider (Main Provider)             │
│      ├── Webview (HTML/CSS/JS)                          │
│      │   ├── Monitor Tab (Circuit Visualization)        │
│      │   ├── Learn Tab (Curriculum)                     │
│      │   ├── Practice Tab (Exercises)                   │
│      │   ├── Settings Tab (Configuration)               │
│      │   └── Chat Sidebar (AI Assistant)                │
│      │                                                   │
│      └── Services (Business Logic)                      │
│          ├── CircuitExtractorService (HTTP)             │
│          ├── AuthService (Keycloak)                     │
│          ├── AIService (Chat)                           │
│          ├── StateManager (Local State)                 │
│          └── StorageService (Persistent Storage)        │
│                                                           │
│  QuantumHoverProvider (Hover Documentation)             │
│                                                           │
│  State Management                                        │
│  ├── User State (Session)                               │
│  ├── Circuit State (Current Circuit Data)               │
│  └── Progress State (Learning Progress)                 │
│                                                           │
└─────────────────────────────────────────────────────────┘
         │                    │                    │
         │ HTTP Requests      │ Webview Messages  │ Commands
         ▼                    ▼                    ▼
    ┌─────────────────────────────────────────────────────┐
    │              BACKEND (Node.js / Express)            │
    │  /api/quantum/extract-circuit, /api/auth/*, etc.   │
    └─────────────────────────────────────────────────────┘
```

---

## 📁 Component Hierarchy

### 1. **extension.ts** — Entry Point

**Purpose**: Activate extension, set up providers and commands

**Responsibilities**:
- Check VS Code version
- Instantiate providers (QuantumSidebarProvider, QuantumHoverProvider)
- Register commands
- Set up subscriptions
- Handle activation events

**Flow**:

```typescript
export async function activate(context: vscode.ExtensionContext) {
  // 1. Initialize services
  // 2. Register providers
  // 3. Register commands
  // 4. Setup event listeners
}

export function deactivate() {
  // Cleanup
}
```

---

### 2. **QuantumSidebarProvider** — Main UI Provider

**Purpose**: Manage the main sidebar webview and coordinate user interactions

**Responsibilities**:
- Create and manage webview
- Handle file changes and code extraction
- Message routing (extension ↔ webview)
- Update UI based on state changes
- Coordinate with services

**File Structure**:

```typescript
export class QuantumSidebarProvider implements vscode.WebviewViewProvider {
  // Webview management
  private _view?: vscode.WebviewView;
  private webviewHtml: string;

  // Services
  private circuitExtractor: CircuitExtractorService;
  private authService: AuthService;
  private aiService: AIService;
  private stateManager: StateManager;

  // State
  private lastValidCircuits: CircuitMetadata[] = [];
  private currentFile?: vscode.TextDocument;

  // Methods
  async resolveWebviewView(): Promise<void>
  private setupFileWatchers(): void
  private onActiveEditorChanged(): void
  private extractAndSendCircuits(): void
  private onWebviewMessage(message: any): Promise<void>
  private getHtmlForWebview(): string
}
```

**Lifecycle**:

1. **Construction** → Services initialized
2. **Resolution** → Webview created, HTML rendered
3. **File Watching** → Triggers on file save, editor change
4. **Circuit Extraction** → Calls CircuitExtractorService
5. **Message Handling** → Routes webview messages to services
6. **Disposal** → Cleanup on deactivation

---

### 3. **QuantumHoverProvider** — Hover Documentation

**Purpose**: Show quantum documentation on hover

**Responsibilities**:
- Detect hover over quantum syntax
- Provide hover information
- Link to documentation
- Show examples

**Implementation**:

```typescript
export class QuantumHoverProvider implements vscode.HoverProvider {
  async provideHover(document, position, token): Promise<vscode.Hover> {
    // Get word at cursor position
    // Look up in documentation
    // Return formatted markdown
  }
}
```

---

## 🔄 Data Flow

### Circuit Extraction Flow

```
User saves Python file
    ↓
File watcher triggered: onDidSaveTextDocument()
    ↓
QuantumSidebarProvider.extractAndSendCircuits()
    ↓
1. Get active editor code
2. Post 'loading' message to webview
    ↓
CircuitExtractorService.extractCircuits(code)
    ↓
HTTP POST /api/quantum/extract-circuit
    ↓
Backend receives code
    ↓
Forwards to qiskit-runner container
    ↓
Container extracts circuits (Python)
    ↓
Returns { success, circuits[], error }
    ↓
CircuitExtractorService parses response
    ↓
Store in lastValidCircuits
    ↓
Post 'circuitsExtracted' message to webview
    ↓
Webview renders circuit diagram
    ↓
User sees circuit visualization
```

---

### Message Protocol: Extension ↔ Webview

#### Extension → Webview Messages

**Message Type**: `loading`
```typescript
{
  type: 'loading',
  data: boolean  // true = show spinner, false = hide
}
```

**Message Type**: `circuitsExtracted`
```typescript
{
  type: 'circuitsExtracted',
  data: {
    circuits: CircuitMetadata[],
    count: number
  }
}
```

**Message Type**: `circuitsError`
```typescript
{
  type: 'circuitsError',
  data: {
    error: string,
    circuits?: CircuitMetadata[]  // Previous valid circuits
  }
}
```

**Message Type**: `authChanged`
```typescript
{
  type: 'authChanged',
  data: {
    authenticated: boolean,
    user?: { name, email }
  }
}
```

#### Webview → Extension Messages

**Message Type**: `refreshCircuits`
```typescript
{
  type: 'refreshCircuits'
}
```
Handler: Calls `extractAndSendCircuits()`

**Message Type**: `login`
```typescript
{
  type: 'login'
}
```
Handler: Calls `AuthService.login()`

**Message Type**: `logout`
```typescript
{
  type: 'logout'
}
```
Handler: Calls `AuthService.logout()`

**Message Type**: `selectExercise`
```typescript
{
  type: 'selectExercise',
  data: { exerciseId: string }
}
```
Handler: Calls `StateManager.selectExercise()`

---

## 🔌 Service Layer

### 1. **CircuitExtractorService**

**Purpose**: Extract quantum circuits via backend API

**Interface**:

```typescript
export class CircuitExtractorService {
  async extractCircuits(code: string): Promise<{
    success: boolean;
    circuits: CircuitMetadata[];
    error: string | null;
  }>

  shouldAutoRender(circuit: CircuitMetadata): boolean
}
```

**Flow**:

```
1. Receive Python code
2. HTTP POST to backend
3. Wait for response (5s timeout)
4. Parse JSON response
5. Return structured result
```

**Error Handling**:

- HTTP errors → return `{ success: false, error: message }`
- Timeout → return timeout error
- Invalid JSON → return parse error
- Network error → return connection error

---

### 2. **AuthService**

**Purpose**: Handle user authentication via Keycloak

**Interface**:

```typescript
export class AuthService {
  async login(): Promise<string>              // Returns JWT
  async logout(): Promise<void>
  async getToken(): Promise<string | null>
  async isAuthenticated(): Promise<boolean>
  onAuthChanged(callback): void               // Subscribe to auth changes
}
```

**Flow**:

```
User clicks Login
    ↓
AuthService.login()
    ↓
Start local HTTP server (port 3001)
    ↓
Open Keycloak login in browser
    ↓
User authenticates
    ↓
Keycloak redirects to localhost:3001/callback
    ↓
Local server captures authorization code
    ↓
Exchange code for JWT token
    ↓
Store token in SecretStorage
    ↓
Close local server
    ↓
Return token to extension
```

**Token Storage**:

```typescript
// Store
await context.secrets.store('quantumstudio-token', jwtToken);

// Retrieve
const token = await context.secrets.get('quantumstudio-token');

// Delete
await context.secrets.delete('quantumstudio-token');
```

---

### 3. **AIService**

**Purpose**: Send chat messages to AI backend

**Interface**:

```typescript
export class AIService {
  async sendMessage(message: string, context?: {
    code?: string;
    circuit?: CircuitMetadata;
    currentLesson?: string;
  }): Promise<{
    response: string;
    metadata?: any;
  }>

  onMessageReceived(callback): void
  onError(callback): void
}
```

**Flow**:

```
User sends chat message
    ↓
AIService.sendMessage()
    ↓
Include context (current code, circuit, lesson)
    ↓
HTTP POST to /api/ai/chat
    ↓
Backend adds Gemini prompt context
    ↓
Backend calls Google Gemini API
    ↓
Gemini returns response
    ↓
Backend forwards to extension
    ↓
AIService processes response
    ↓
Post message to webview
    ↓
Webview displays in chat
```

---

### 4. **StateManager**

**Purpose**: Manage local extension state

**Interface**:

```typescript
export class StateManager {
  // User state
  async setCurrentUser(user: UserInfo): Promise<void>
  async getCurrentUser(): Promise<UserInfo | null>

  // Circuit state
  async setCurrentCircuit(circuit: CircuitMetadata): Promise<void>
  async getCurrentCircuit(): Promise<CircuitMetadata | null>

  // Progress state
  async saveProgress(lessonId: string, status: string): Promise<void>
  async getProgress(): Promise<ProgressMap>

  // Subscriptions
  onStateChanged(callback): void
}
```

**Storage Backends**:

```typescript
// Memento (session-scoped, lost on close)
context.workspaceState.update(key, value);

// Global State (persistent across sessions)
context.globalState.update(key, value);

// SecretStorage (encrypted, for tokens)
context.secrets.store(key, value);

// File system (for large data)
fs.writeFileSync(path, JSON.stringify(data));
```

---

### 5. **StorageService**

**Purpose**: Abstract storage operations

**Interface**:

```typescript
export class StorageService {
  async get(key: string): Promise<any>
  async set(key: string, value: any): Promise<void>
  async delete(key: string): Promise<void>
  async clear(): Promise<void>
}
```

---

## 🌐 Webview Integration

### Webview HTML Structure

**File**: `frontend/media/circuit-viewer.js` and `circuit-viewer.css`

```html
<!DOCTYPE html>
<html>
<head>
  <link rel="stylesheet" href="circuit-viewer.css">
</head>
<body>
  <div id="app">
    <!-- Tabs -->
    <div class="tabs">
      <div class="tab active" data-tab="monitor">Monitor</div>
      <div class="tab" data-tab="learn">Learn</div>
      <div class="tab" data-tab="practice">Practice</div>
      <div class="tab" data-tab="settings">Settings</div>
    </div>

    <!-- Tab content -->
    <div id="monitor" class="tab-content"></div>
    <div id="learn" class="tab-content"></div>
    <div id="practice" class="tab-content"></div>
    <div id="settings" class="tab-content"></div>
  </div>

  <script src="circuit-viewer.js"></script>
</body>
</html>
```

### Webview JavaScript Pattern

```javascript
(function() {
  const vscode = acquireVsCodeApi();
  
  // Listen for messages from extension
  window.addEventListener('message', event => {
    const message = event.data;
    
    switch(message.type) {
      case 'circuitsExtracted':
        renderCircuits(message.data.circuits);
        break;
      case 'loading':
        toggleLoading(message.data);
        break;
      // ... other message types
    }
  });

  // Send messages to extension
  function sendMessage(type, data) {
    vscode.postMessage({ type, data });
  }

  // Event handlers
  document.getElementById('refreshBtn').addEventListener('click', () => {
    sendMessage('refreshCircuits', {});
  });
})();
```

**Key Points**:

- Use `acquireVsCodeApi()` to get API (must be called synchronously)
- Window object shared with extension (but sandboxed CSS/scripts)
- Two-way message passing via `postMessage()` and `onDidReceiveMessage()`
- Webview loses state on reload

---

## 🔄 State Management Pattern

### User State

```typescript
interface UserState {
  authenticated: boolean;
  userId: string;
  userName: string;
  email: string;
  token?: string;
}
```

**Storage**: SecretStorage (token), GlobalState (user info)

### Circuit State

```typescript
interface CircuitState {
  currentCode: string;
  circuits: CircuitMetadata[];
  selectedCircuitIndex: number;
  lastExtracted: Date;
  error?: string;
}
```

**Storage**: WorkspaceState (per workspace)

### Progress State

```typescript
interface ProgressState {
  completedLessons: Set<string>;
  currentLesson: string;
  practiceAttempts: Map<string, number>;
  streaks: { [key: string]: number };
}
```

**Storage**: GlobalState (persistent)

---

## ⚙️ Lifecycle Management

### Extension Activation

```typescript
1. VS Code loads extension
2. extension.ts activate() called
3. Create providers
4. Register commands
5. Set up event listeners
6. Extension ready
```

### Extension Deactivation

```typescript
1. User disables extension or closes VS Code
2. extension.ts deactivate() called
3. Cleanup resources
4. Stop listeners
5. Close connections
```

### Provider Lifecycle

```typescript
1. resolveWebviewView() called
2. Webview created and HTML set
3. Message handlers registered
4. File watchers set up
5. Data fetched from backend
6. Webview displayed
7. User interacts with webview
8. dispose() called on close
```

---

## 🛡️ Error Handling

### Service-Level Error Handling

Each service catches errors and returns structured results:

```typescript
try {
  const result = await this.circuitExtractor.extractCircuits(code);
  if (!result.success) {
    console.error('Extraction failed:', result.error);
    return { error: result.error, circuits: [] };
  }
  return result;
} catch (error) {
  console.error('Network error:', error);
  return { error: error.message, circuits: [] };
}
```

### UI-Level Error Handling

Provider shows user-friendly error messages:

```typescript
try {
  await this.extractAndSendCircuits();
} catch (error) {
  vscode.window.showErrorMessage(`Circuit extraction failed: ${error.message}`);
  // Still display last valid circuits
}
```

### Resilience Strategies

1. **Last Valid State**: Keep `lastValidCircuits` for fallback
2. **Timeouts**: 5-second timeout on backend calls
3. **Retry Logic**: User can manually retry via "Refresh" button
4. **Error Logging**: All errors logged to "Quantum Studio" output channel
5. **User Notifications**: Toast messages for user awareness

---

## 🔐 Security Considerations

### Token Management

- Store JWT in SecretStorage (encrypted by VS Code)
- Never log tokens to console
- Refresh tokens before expiration
- Clear on logout

### Code Handling

- Code sent to backend via HTTPS (production)
- Never stored locally
- Limited to 8KB for prompt context
- Execution only in sandboxed container

### XSS Prevention

- Webview uses `restrictedContext` mode
- No eval() or inline scripts
- Content Security Policy enforced
- User input sanitized before display

---

## 📊 Performance Optimization

### Lazy Loading

```typescript
// Load services on demand, not all at activation
let aiService: AIService | undefined;

function getAIService(): AIService {
  if (!aiService) {
    aiService = new AIService(context);
  }
  return aiService;
}
```

### Debouncing File Changes

```typescript
private extractDebounce: NodeJS.Timeout | undefined;

private resetExtractTimer() {
  if (this.extractDebounce) {
    clearTimeout(this.extractDebounce);
  }
  
  this.extractDebounce = setTimeout(() => {
    this.extractAndSendCircuits();
  }, 1000);  // Wait 1s after last change
}
```

### Caching

```typescript
private circuitCache: Map<string, CircuitMetadata[]> = new Map();

async extractCircuits(code: string): Promise<CircuitMetadata[]> {
  const codeHash = hash(code);
  
  if (this.circuitCache.has(codeHash)) {
    return this.circuitCache.get(codeHash)!;
  }
  
  const circuits = await this.doExtraction(code);
  this.circuitCache.set(codeHash, circuits);
  return circuits;
}
```

---

## 🧪 Testing Strategy

### Unit Tests

Test services in isolation:

```typescript
describe('CircuitExtractorService', () => {
  it('should extract simple circuit', async () => {
    const service = new CircuitExtractorService('http://localhost:3000');
    const result = await service.extractCircuits(code);
    expect(result.success).toBe(true);
  });
});
```

### Integration Tests

Test extension with mock backend:

```typescript
describe('QuantumSidebarProvider', () => {
  it('should update UI on circuit extraction', async () => {
    // Setup mock backend
    // Create provider
    // Simulate file save
    // Assert UI updates
  });
});
```

### E2E Tests

Test full workflow with real backend.

---

## 📚 Related Documentation

- **README.md** — User-facing documentation
- **CONTRIBUTING.md** — Contribution guidelines
- Parent directory documentation:
  - **ARCHITECTURE.md** — System-wide architecture
  - **API_DOCUMENTATION.md** — Backend endpoints
  - **DEPLOYMENT.md** — Deployment procedures

---

**Last Updated**: 2026-09-26  
**Status**: Current
