# Noise & Decoherence

Quantum systems are extremely sensitive to their environment. Any unintended interaction can corrupt the quantum state, leading to errors. This sensitivity is the biggest hurdle to building large-scale quantum computers.

## Decoherence
Decoherence is the process where a quantum system loses its "quantumness" (superposition and entanglement) and starts behaving like a classical system. It occurs because the qubit becomes entangled with its environment (air molecules, thermal fluctuations, magnetic fields).

## Key Noise Metrics
1. **$T_1$ (Relaxation Time)**: The time it takes for a qubit in the $|1\rangle$ state to decay to the ground state $|0\rangle$. This is a "bit-flip" type error.
2. **$T_2$ (Dephasing Time)**: The time it takes for a qubit to lose its relative phase information. This is a "phase-flip" type error.
3. **Gate Fidelity**: A measure of how close the actual operation on the hardware is to the ideal mathematical operation. Current state-of-the-art is $>99.9\%$ for 1-qubit gates and $>99\%$ for 2-qubit gates.

## Types of Quantum Noise
- **Bit-flip Error ($X$)**: $|0\rangle \leftrightarrow |1\rangle$.
- **Phase-flip Error ($Z$)**: $|1\rangle \leftrightarrow -|1\rangle$.
- **Depolarizing Noise**: A combination of $X, Y,$ and $Z$ errors that turns the qubit into a completely random state.
- **Crosstalk**: When an operation on one qubit unintentionally affects neighboring qubits.

## Combating Noise
- **Cryogenics**: Running superconducting qubits at temperatures colder than outer space (~15 millikelvin).
- **Vacuum Chambers**: Isolating trapped ions from the atmosphere.
- **Error Mitigation**: Using software techniques (like Zero-Noise Extrapolation) to estimate and subtract noise from results.
- **Error Correction**: The ultimate goal, involving logical qubits.
