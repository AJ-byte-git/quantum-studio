# Quantum Entanglement

**Entanglement** is a uniquely quantum phenomenon where the states of two or more particles become correlated such that the state of one cannot be described independently of the others, even when separated by large distances.

## The Bell States
The simplest examples of entanglement are the four **Bell States** (or EPR pairs) for two qubits:

1. $|\Phi^+\rangle = \frac{1}{\sqrt{2}}(|00\rangle + |11\rangle)$
2. $|\Phi^-\rangle = \frac{1}{\sqrt{2}}(|00\rangle - |11\rangle)$
3. $|\Psi^+\rangle = \frac{1}{\sqrt{2}}(|01\rangle + |10\rangle)$
4. $|\Psi^-\rangle = \frac{1}{\sqrt{2}}(|01\rangle - |10\rangle)$

## Creating Entanglement
In a quantum circuit, entanglement is typically created using a **Hadamard (H)** gate followed by a **Controlled-NOT (CX)** gate.

```mermaid
graph LR
    Q0[q0] --- H[H] --- CX_C(( ))
    Q1[q1] ----------- CX_T[X]
    CX_C --- CX_T
```

1. Start: $|00\rangle$
2. Apply H on q0: $\frac{1}{\sqrt{2}}(|0\rangle + |1\rangle)|0\rangle = \frac{1}{\sqrt{2}}(|00\rangle + |10\rangle)$
3. Apply CX(0,1): $\frac{1}{\sqrt{2}}(|00\rangle + |11\rangle) = |\Phi^+\rangle$

## Einstein's "Spooky Action at a Distance"
If Alice and Bob share a $|\Phi^+\rangle$ state and Alice measures her qubit in the Z-basis:
- If she gets 0, Bob's qubit *instantly* collapses to 0.
- If she gets 1, Bob's qubit *instantly* collapses to 1.

This correlation holds regardless of distance and has been experimentally verified (Bell Test experiments).

## Applications
- **Quantum Teleportation**: Transferring a quantum state using entanglement and classical bits.
- **Superdense Coding**: Sending two classical bits using one qubit.
- **Error Correction**: Spreading information across multiple entangled qubits to protect against noise.
