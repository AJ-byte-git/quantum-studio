# Quantum Teleportation

## Introduction / Conceptual Overview

Quantum teleportation is a protocol that transfers the **complete quantum state** of a qubit from one party (Alice) to another (Bob) using only:
1. A pre-shared **entangled Bell pair**
2. **Two classical bits** of communication

The transferred state is destroyed at Alice's end and reconstructed at Bob's end — satisfying the **No-Cloning Theorem**, which forbids duplicating an unknown quantum state. Despite the evocative name, teleportation transmits *information*, not matter, and is bounded by the speed of light (the classical channel is required).

Teleportation is foundational to:
- **Quantum networks and the Quantum Internet**
- **Measurement-based quantum computing** (where single-qubit measurements + classical feed-forward replace gates)
- **Quantum repeaters** for long-distance entanglement distribution
- **Distributed quantum computing** across multiple QPUs

---

## Mathematical Formulation / Deep Dive

### Setup

Let Alice hold an unknown qubit:
$$|\psi\rangle = \alpha|0\rangle + \beta|1\rangle, \quad |\alpha|^2 + |\beta|^2 = 1$$

Alice and Bob share a Bell pair $|\Phi^+\rangle = \frac{|00\rangle + |11\rangle}{\sqrt{2}}$ (qubits $A$ and $B$ respectively). The full 3-qubit system is:

$$|\psi\rangle \otimes |\Phi^+\rangle_{AB} = (\alpha|0\rangle + \beta|1\rangle) \otimes \frac{|00\rangle + |11\rangle}{\sqrt{2}}$$

Expanding:
$$= \frac{1}{\sqrt{2}}\bigl(\alpha|000\rangle + \alpha|011\rangle + \beta|100\rangle + \beta|111\rangle\bigr)$$

### Bell Measurement Decomposition

Alice performs a **Bell measurement** on her two qubits (the unknown qubit and her half of the Bell pair). We rewrite the 3-qubit state in the Bell basis for Alice's qubits.

Recall the four Bell states:
$$|\Phi^\pm\rangle = \frac{|00\rangle \pm |11\rangle}{\sqrt{2}}, \quad |\Psi^\pm\rangle = \frac{|01\rangle \pm |10\rangle}{\sqrt{2}}$$

Rewriting Alice's qubit pair in this basis:

$$= \frac{1}{2}\Bigl[|\Phi^+\rangle(\alpha|0\rangle + \beta|1\rangle) + |\Phi^-\rangle(\alpha|0\rangle - \beta|1\rangle) + |\Psi^+\rangle(\alpha|1\rangle + \beta|0\rangle) + |\Psi^-\rangle(\alpha|1\rangle - \beta|0\rangle)\Bigr]$$

### Classical Communication and Correction

Each Bell measurement outcome (2 bits) determines Bob's qubit state and the required correction:

| Alice measures | Bob's state | Correction gate |
|---|---|---|
| $\|\Phi^+\rangle$ | $\alpha\|0\rangle + \beta\|1\rangle$ | $I$ (none) |
| $\|\Phi^-\rangle$ | $\alpha\|0\rangle - \beta\|1\rangle$ | $Z$ |
| $\|\Psi^+\rangle$ | $\alpha\|1\rangle + \beta\|0\rangle$ | $X$ |
| $\|\Psi^-\rangle$ | $-\alpha\|1\rangle + \beta\|0\rangle$ | $ZX$ |

After Bob applies the correction, his qubit becomes $|\psi\rangle = \alpha|0\rangle + \beta|1\rangle$ — exactly Alice's original state. Alice's qubit is now in a definite basis state (collapsed by measurement), so no cloning has occurred.

### Why Classical Communication Is Required

Without Alice's 2 classical bits, Bob's qubit is in a **maximally mixed state** $\rho = I/2$ — he has zero information about $\alpha$ and $\beta$. The classical channel is the information bottleneck, preventing faster-than-light communication.

---

## Step-by-Step Walkthrough / Execution

### Full Protocol

```
Step 1: Share entanglement
        Alice         Bob
        |ψ⟩  q0 ─────────────────────── [Alice's data qubit]
             q1 ──Bell pair──────── q2  [Shared entangled pair]

Step 2: Bell Measurement (Alice)
        q0: ──●──H──[M]─────── c0
              │
        q1: ──X──────[M]─────── c1

Step 3: Classical Communication
        Alice sends c0, c1 to Bob

Step 4: Correction (Bob)
        q2: ──[X if c1]──[Z if c0]──  →  |ψ⟩
```

**Full circuit diagram:**
```
q0 (|ψ⟩): ─────────────●──H──M ──────────────
                        │     ║
q1 (Bell): ──H──●───────X─────╫──M ───────────
                │             ║   ║
q2 (Bob):  ─────X─────────────╫───╫──X──Z── |ψ⟩
                               ║   ║  ↑   ↑
                               ╚══[c0] ╚══[c1]
                               (classical feed-forward)
```

---

## Qiskit Code Example

```python
from qiskit import QuantumCircuit, QuantumRegister, ClassicalRegister
from qiskit_aer import AerSimulator
from qiskit.visualization import plot_histogram
import numpy as np

def build_teleportation_circuit(alpha, beta):
    """
    Teleport state |ψ⟩ = alpha|0⟩ + beta|1⟩ from Alice to Bob.
    Qubits: q0=Alice's data, q1=Alice's Bell half, q2=Bob's Bell half
    """
    qr = QuantumRegister(3, 'q')
    cr = ClassicalRegister(2, 'c')   # Classical bits for Bell measurement
    qc = QuantumCircuit(qr, cr)

    # --- Step 1: Prepare |ψ⟩ on q0 ---
    # General state: alpha|0⟩ + beta|1⟩
    theta = 2 * np.arccos(np.abs(alpha))   # RY angle
    qc.ry(theta, qr[0])
    qc.barrier(label='Prepare |ψ⟩')

    # --- Step 2: Create Bell pair on q1, q2 ---
    qc.h(qr[1])
    qc.cx(qr[1], qr[2])
    qc.barrier(label='Bell Pair')

    # --- Step 3: Bell Measurement (Alice on q0, q1) ---
    qc.cx(qr[0], qr[1])
    qc.h(qr[0])
    qc.barrier(label='Bell Measurement')
    qc.measure(qr[0], cr[0])   # c[0] → controls Z correction
    qc.measure(qr[1], cr[1])   # c[1] → controls X correction

    # --- Step 4: Classical feed-forward corrections on Bob's qubit (q2) ---
    with qc.if_else((cr[1], 1)):   # If c[1] == 1, apply X
        qc.x(qr[2])
    with qc.if_else((cr[0], 1)):   # If c[0] == 1, apply Z
        qc.z(qr[2])

    return qc

# --- Build and simulate ---
alpha, beta = 1/np.sqrt(2), 1/np.sqrt(2)  # Teleport |+⟩ state
qc = build_teleportation_circuit(alpha, beta)
print(qc.draw('text'))

# Simulate with statevector to verify Bob's qubit
from qiskit.quantum_info import Statevector, partial_trace, DensityMatrix

# Without measurement: verify the math
qc_no_measure = QuantumCircuit(3)
qc_no_measure.ry(2 * np.arccos(np.abs(alpha)), 0)
qc_no_measure.h(1)
qc_no_measure.cx(1, 2)
qc_no_measure.cx(0, 1)
qc_no_measure.h(0)

sv = Statevector(qc_no_measure)
print("\nFull statevector after Bell rotation (before measurement):")
print(sv.draw('text'))

# Simulate full protocol
sim = AerSimulator()
job = sim.run(qc, shots=1024)
counts = job.result().get_counts()
print("\nClassical outcomes (c0, c1):", counts)
# All 4 outcomes should be ~equally likely (25% each)
```

---

## Real-World Applications & NISQ Limitations

### Applications

**Quantum Networks**: Teleportation is the core primitive of the quantum internet. Nodes share entangled pairs (via entanglement swapping through repeaters), and data qubits are teleported between them. The Netherlands' Delft–Leiden quantum link (2022) and China's Micius satellite experiments have demonstrated long-distance teleportation.

**Measurement-Based Quantum Computing (MBQC)**: In the one-way quantum computer model, a large entangled "cluster state" is prepared, and computation proceeds entirely through adaptive single-qubit measurements. Each measurement teleports the logical qubit forward through the cluster — gates are implemented implicitly.

**Gate Teleportation**: In fault-tolerant architectures, expensive non-Clifford gates (like the T gate) are implemented by teleporting the qubit through a "magic state," converting a hard gate preparation problem into a simpler teleportation problem.

**Distributed Quantum Computing**: When a quantum algorithm is too large for a single QPU, it can be split across multiple processors. Non-local gates between processors are implemented via teleportation, using pre-shared entanglement.

### NISQ Limitations

**Bell Pair Fidelity**: Real entangled pairs are never perfect. A depolarizing channel with error rate $p$ produces a Werner state $\rho = (1-p)|\Phi^+\rangle\langle\Phi^+| + \frac{p}{4}I$, degrading teleportation fidelity. The classical fidelity limit (no entanglement) is $F = 2/3$; quantum teleportation must exceed this to be useful.

**Classical Communication Latency**: The 2-bit classical message introduces a latency floor equal to the propagation delay of the classical channel — milliseconds over optical fiber vs. nanoseconds for on-chip gate times. This limits the throughput of teleportation-based protocols in distributed systems.

**Mid-Circuit Measurement Support**: Not all hardware supports classical feed-forward (applying gates conditioned on mid-circuit measurement outcomes). IBM Quantum's newer devices support this via dynamic circuits, but many NISQ devices require post-selection or deferred measurement tricks.

**Decoherence of Shared Bell Pair**: In a real network, Bob's half of the Bell pair must be stored in a quantum memory while waiting for Alice's measurement and classical message. Quantum memory decoherence times ($T_1, T_2$) limit how long the entanglement can be held — currently $\sim 1\,\text{ms}$ to $\sim 1\,\text{s}$ depending on the platform.

---

## References

- Bennett, C. H., et al. (1993). Teleporting an Unknown Quantum State via Dual Classical and Einstein-Podolsky-Rosen Channels. *Physical Review Letters*, 70(13), 1895. https://doi.org/10.1103/PhysRevLett.70.1895
- Bouwmeester, D., et al. (1997). Experimental Quantum Teleportation. *Nature*, 390, 575–579. https://doi.org/10.1038/37539
- [IBM Quantum Learning: Teleportation](https://learning.quantum.ibm.com/course/basics-of-quantum-information/quantum-protocols-and-algorithms#teleportation)
- Nielsen, M. A., & Chuang, I. L. (2010). *Quantum Computation and Quantum Information*, Ch. 1.3.7. Cambridge University Press.
- Pirandola, S., et al. (2015). Advances in Quantum Teleportation. *Nature Photonics*, 9, 641–652. https://doi.org/10.1038/nphoton.2015.154
