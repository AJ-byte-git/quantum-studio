# NISQ Devices & Models

**NISQ** (Noisy Intermediate-Scale Quantum), a term coined by John Preskill in 2018, describes the current era of quantum computing hardware.

## Key Characteristics
- **Noisy**: The qubits are not error-corrected. Every operation adds a small amount of noise, limiting the "depth" (number of sequential operations) of circuits.
- **Intermediate-Scale**: Systems typically have between 50 and several hundred physical qubits. This scale is "intermediate" because it's too large for classical supercomputers to simulate easily, but too small for full-scale fault-tolerant computing.

## The Challenge
In the NISQ era, we must design algorithms that are:
1. **Short-Depth**: They must finish before the qubits decohere (within the "coherence window").
2. **Robust to Noise**: They should provide meaningful results even if some gates fail or introduce phase errors.

## Variational Quantum Algorithms (VQAs)
VQAs are the "workhorses" of the NISQ era. They use a **Hybrid Quantum-Classical** approach:
- A quantum computer runs a parameterized circuit to calculate a value.
- A classical optimizer adjusts the parameters to minimize a cost function.
- This repeats in a loop, making the algorithm more resilient to fixed hardware errors.
- Examples: **VQE** (for chemistry) and **QAOA** (for optimization).

## Leading Hardware Architectures
1. **Superconducting Transmons**: (IBM, Google, Rigetti). Fast gates, but short coherence times and fixed connectivity.
2. **Trapped Ions**: (IonQ, Quantinuum). Long coherence times and all-to-all connectivity, but slower gate speeds.
3. **Neutral Atoms**: (QuEra, Pasqal). Using lasers to trap rubidium or cesium atoms; excellent for large-scale simulation.
4. **Photonic Systems**: (Xanadu, PsiQuantum). Operating at room temperature; uses light and interferometers.
