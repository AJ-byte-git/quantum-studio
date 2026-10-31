# Quantum Error Correction (QEC)

Quantum Error Correction (QEC) is the collection of techniques required to protect quantum information from noise and decoherence. It is the path from NISQ devices to **Fault-Tolerant Quantum Computers**.

## Challenges vs. Classical EC
1. **No-Cloning Theorem**: We cannot copy a qubit state to create redundancy (e.g., $|0\rangle \to |000\rangle$ is not possible if the state is unknown).
2. **Continuous Errors**: Quantum errors are not just 0 or 1 flips; they can be small rotations by an arbitrary angle $\epsilon$.
3. **Measurement Collapse**: Measuring a qubit to see if an error occurred would destroy the superposition we are trying to protect.

## The Three Pillars of QEC

### 1. Logical Qubits
Instead of using one physical qubit, we encode information into an entangled state of many physical qubits. Even if a few physical qubits fail, the "logical" state remains intact.

### 2. Syndrome Measurement
We use **Ancilla Qubits** (extra qubits) to perform "parity checks" on the data qubits. These measurements tell us *if* and *where* an error occurred (the "syndrome") without revealing the actual state of the data.

### 3. Digitization of Errors
Remarkably, if we can correct for a full Bit-flip ($X$) and a full Phase-flip ($Z$), we automatically correct for *any* small rotation. Measuring the syndrome "collapses" the continuous error into a discrete Pauli error that we can fix.

## The Surface Code
The most popular QEC code today is the **Surface Code**. It arranges qubits in a 2D grid and uses local checks. It has a high **Error Threshold** (~1%), meaning if our hardware is better than 99% fidelity, we can theoretically build a perfect quantum computer.

## Distance and Overhead
- **Code Distance ($d$)**: The number of physical errors needed to cause a logical error.
- **Overhead**: Current estimates suggest we might need 1,000 to 10,000 physical qubits to create **one** high-quality logical qubit.
