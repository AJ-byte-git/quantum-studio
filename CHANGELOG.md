# Changelog

All notable changes to Quantum Studio are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.1.0] - Preview

The first public preview. Quantum Studio needs its self-hosted backend to do anything: see the [README](README.md#️-requirements-this-extension-does-nothing-without-its-backend).

### See your circuit
- **Monitor** shows live metrics (qubits, gates, depth, T-gates, two-qubit gates) for the circuit in the active Python file, and keeps the last valid result while you are mid-edit.
- **Canvas** draws the circuit with Qiskit's own text drawing, a moment after you stop typing.
- **Gate ↔ line linking**: put the cursor on a line to light up its gates; click a gate to jump to its line. Works inside `if`, `for` and `while` blocks.
- **Several circuits in one file**: pick which one to look at; Monitor, Canvas and Analyze follow your choice.

### Understand what it does
- **Step mode** plays a circuit one instruction at a time, with the top amplitudes and a 3D Bloch sphere per qubit. It marks the current gate in the drawing and its line in the editor.
- **Analyze** runs six cards on the selected circuit: Simulation, Statevector, Noise, Optimize (with a check that the behaviour is preserved), Observable (exact expectation values and a sweep chart) and Compare (do two circuits do the same thing?).
- **Parameters**: circuits with `Parameter` or `ParameterVector` get sliders; Step mode and the Observable value follow them.
- **Target**: try a circuit on a **fake IBM device** (local snapshots of real chips, no IBM account needed) and see the SWAPs, extra depth and noise it would cost, with a map of the qubits in use.

### Catch mistakes early
- **Quantum diagnostics** underline quantum-specific mistakes in the editor and list them in the Problems panel and Monitor: a gate after a measurement, a classical bit overwritten before it is read, an unused qubit, and more. Mute single rules in settings. A quick fix hands the line to Chat.

### Get help
- **Chat** answers questions about your code and circuit with your own Google Gemini key, with an optional Socratic mode.
- **Agent mode** edits the active file toward a goal, checks each edit with the simulator within caps, and shows a diff you Accept or Reject. Nothing is applied without your Accept.
- **Learn** has a curriculum, a gate library, coding challenges and your attempt history.

### Make it yours
- **Settings** for the backend address and the request timeouts, with no reload needed.
- **Sign-in** with Keycloak, remembered for 30 days, and your Gemini keys stored encrypted in your own database.
- Analyze cards fold open and closed, and your layout is remembered per workspace.
- Works with light, dark and high-contrast themes.

### Known limits
- Simulation runs in a Docker container on your machine (1 CPU core and 1 GB of RAM by default), so heavy runs take time and CPU.
- Fake-device runs are limited to 10 qubits (Optimize 15) and 2,000 shots.
- Chat and Agent depend on your Gemini key's quota.
- Real IBM hardware is not supported.

### Development history
Older commit messages mention milestones such as V1, V2-GA, V2-F1…F7, V2-AUTH and V2-T. They are internal labels: V1 is the initial UI, and the V2-* labels together make up the features listed above.
