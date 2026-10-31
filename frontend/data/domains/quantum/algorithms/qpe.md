# Quantum Phase Estimation (QPE)

## Introduction / Conceptual Overview

Quantum Phase Estimation (QPE) is one of the most important subroutines in all of quantum computing. Given a unitary operator $U$ and one of its eigenstates $|u\rangle$, QPE estimates the corresponding eigenvalue phase $\phi$ with exponential precision using a polynomial number of operations.

**Formal Problem Statement**: Given a unitary $U$ and eigenvector $|u\rangle$ satisfying:
$$U|u\rangle = e^{2\pi i \phi}|u\rangle, \quad \phi \in [0, 1)$$

Estimate $\phi$ to $n$ bits of precision using:
- $n$ ancilla ("counting") qubits
- $O(2^n)$ controlled applications of $U$
- One Inverse QFT

**Why it matters**: QPE is the engine behind:

| Algorithm | How QPE Is Used |
|---|---|
| Shor's Factoring | Estimate period $r$ of modular exponentiation |
| Quantum Chemistry (VQE assist) | Estimate energy eigenvalues of molecular Hamiltonians |
| HHL Linear Systems | Estimate eigenvalues of coefficient matrix $A$ |
| Quantum Simulation | Estimate energy levels of physical systems |
| Quantum Counting | Count solutions to search problems |

---

## Mathematical Formulation / Deep Dive

### Setup and Registers

QPE uses two quantum registers:
- **Counting register**: $n$ qubits initialized to $|0\rangle^{\otimes n}$ — will store the phase estimate
- **Eigenstate register**: $m$ qubits initialized to $|u\rangle$ — the eigenstate of $U$

### Phase Kickback Mechanics

Recall: when a controlled-$U$ gate has $|1\rangle$ as control and $|u\rangle$ as target:
$$\text{CU}|1\rangle|u\rangle = |1\rangle (U|u\rangle) = e^{2\pi i\phi}|1\rangle|u\rangle$$

The phase $e^{2\pi i\phi}$ is "kicked back" to the control qubit. With the control in superposition:
$$\text{CU}\left(\frac{|0\rangle + |1\rangle}{\sqrt{2}}\right)|u\rangle = \frac{|0\rangle + e^{2\pi i\phi}|1\rangle}{\sqrt{2}}|u\rangle$$

### Full QPE Derivation

**Step 1 — Initialize**:
$$|0\rangle^{\otimes n} \otimes |u\rangle$$

**Step 2 — Hadamard on counting register**:
$$H^{\otimes n}|0\rangle^{\otimes n} \otimes |u\rangle = \frac{1}{\sqrt{2^n}} \sum_{j=0}^{2^n-1} |j\rangle \otimes |u\rangle$$

**Step 3 — Controlled-$U^{2^k}$ gates**: For each counting qubit $k$ (from 0 to $n-1$), apply $\text{CU}^{2^k}$ with counting qubit $k$ as control:

$$\frac{1}{\sqrt{2^n}} \sum_{j=0}^{2^n-1} e^{2\pi i \phi j} |j\rangle \otimes |u\rangle$$

This works because $j = \sum_{k=0}^{n-1} j_k 2^k$, so:
$$\prod_{k=0}^{n-1} e^{2\pi i \phi j_k 2^k} = e^{2\pi i \phi \sum_k j_k 2^k} = e^{2\pi i \phi j}$$

The eigenstate register returns to $|u\rangle$ unchanged (its phase is global).

**Step 4 — Inverse QFT on counting register**:

Recall QFT: $|j\rangle \to \frac{1}{\sqrt{N}}\sum_k e^{2\pi i jk/N}|k\rangle$

The state before IQFT is:
$$\frac{1}{\sqrt{N}} \sum_{j=0}^{N-1} e^{2\pi i \phi j}|j\rangle$$

This is exactly the QFT of $|\tilde\phi\rangle = |\phi \cdot N\rangle$ (where $\phi \cdot N$ is the integer closest to $\phi \cdot 2^n$). Applying IQFT:

$$\text{IQFT} \cdot \frac{1}{\sqrt{N}} \sum_{j} e^{2\pi i \phi j}|j\rangle = |\tilde\phi\rangle$$

**Step 5 — Measure counting register**: The measured value $\tilde\phi$ satisfies:
$$\phi \approx \frac{\tilde\phi}{2^n}$$

with precision $\delta\phi = 2^{-n}$ using $n$ counting qubits.

### Success Probability and Precision

If $\phi$ is exactly representable in $n$ bits (i.e., $\phi \cdot 2^n \in \mathbb{Z}$), success probability is exactly 1. If not:

$$P(\text{best estimate}) \geq \frac{4}{\pi^2} \approx 0.405$$

Using $n + O(\log(1/\epsilon))$ counting qubits, the success probability can be boosted to $1 - \epsilon$ via standard amplitude amplification arguments.

### Computational Complexity

- **Gate count**: $n$ Hadamards + $\sum_{k=0}^{n-1} (\text{cost of } U^{2^k})$ + IQFT ($O(n^2)$)
- **Dominant cost**: Implementing $U^{2^{n-1}}$ — the most expensive controlled unitary. For Hamiltonian simulation with $L$ Trotter steps, each $U^{2^k}$ costs $O(2^k \cdot L)$ gates.
- **Total**: $O(2^n \cdot \text{cost}(U))$ in general

---

## Step-by-Step Walkthrough / Execution

### Example: QPE for the T Gate

The T gate has eigenvalues $\{+1, e^{i\pi/4}\}$ with eigenvectors $|0\rangle$ and $|1\rangle$.

For eigenvector $|1\rangle$: $T|1\rangle = e^{i\pi/4}|1\rangle$

The eigenphase is $\phi = 1/8$ (since $e^{2\pi i \cdot (1/8)} = e^{i\pi/4}$).

Using $n = 3$ counting qubits, we expect to measure $\tilde\phi = 1/8 \cdot 2^3 = 1$ → binary `001`.

**Circuit**:
```
Counting:  |0⟩ ──H──────────────────────────● ────IQFT──[M]
           |0⟩ ──H──────────────────●────── │ ────IQFT──[M]
           |0⟩ ──H──────────●────── │────── │ ────IQFT──[M]
                             │       │       │
Eigenstate:|1⟩ ─────────────T───────T²──────T⁴─────────────
```
After IQFT, the counting register collapses to $|001\rangle$ → readout `001` = 1 → $\phi = 1/8$ ✓

---

## Qiskit Code Example

```python
from qiskit import QuantumCircuit, QuantumRegister, ClassicalRegister
from qiskit.circuit.library import QFT
from qiskit_aer import AerSimulator
from qiskit.quantum_info import Operator
import numpy as np

def qpe_circuit(unitary: QuantumCircuit, eigenstate: QuantumCircuit,
                n_counting: int) -> QuantumCircuit:
    """
    General QPE circuit.
    unitary: 1-qubit unitary gate U
    eigenstate: circuit that prepares the eigenstate |u⟩
    n_counting: number of counting qubits (precision = 1/2^n bits)
    """
    n_eigenstate = eigenstate.num_qubits
    total_qubits = n_counting + n_eigenstate

    counting = QuantumRegister(n_counting, 'count')
    eigen = QuantumRegister(n_eigenstate, 'eigen')
    classical = ClassicalRegister(n_counting, 'c')
    qc = QuantumCircuit(counting, eigen, classical)

    # Step 1: Prepare eigenstate
    qc.compose(eigenstate, qubits=eigen, inplace=True)
    qc.barrier(label='Eigenstate Prep')

    # Step 2: Hadamard on all counting qubits
    qc.h(counting)
    qc.barrier(label='Superposition')

    # Step 3: Controlled-U^(2^k) for each counting qubit
    for k in range(n_counting):
        # Apply U^(2^k) controlled on counting qubit k
        power = 2 ** k
        controlled_U = unitary.power(power).control(1)
        qc.compose(
            controlled_U,
            qubits=[counting[k]] + list(eigen),
            inplace=True
        )
    qc.barrier(label='Controlled-U')

    # Step 4: Inverse QFT on counting register
    iqft = QFT(n_counting, do_swaps=True, inverse=True)
    qc.compose(iqft, qubits=counting, inplace=True)
    qc.barrier(label='IQFT')

    # Step 5: Measure counting register
    qc.measure(counting, classical)
    return qc

# ── Example: Estimate phase of T gate ──
# T gate: eigenvalue e^(iπ/4) for |1⟩, so φ = 1/8
T_gate = QuantumCircuit(1, name='T')
T_gate.t(0)

# Eigenstate: |1⟩
eigenstate = QuantumCircuit(1)
eigenstate.x(0)   # Prepare |1⟩

# Build QPE circuit with 4 counting qubits
n = 4
qc = qpe_circuit(T_gate, eigenstate, n)
print(f"QPE Circuit for T-gate ({n} counting qubits):")
print(qc.draw('text'))

# Simulate
sim = AerSimulator()
job = sim.run(qc, shots=2048)
counts = job.result().get_counts()

# Interpret results
print(f"\nResults for T-gate phase estimation (φ = 1/8 = 0.125):")
N = 2 ** n
for bitstring, count in sorted(counts.items(), key=lambda x: -x[1])[:5]:
    phi_est = int(bitstring, 2) / N
    print(f"  |{bitstring}⟩: {count} shots → φ ≈ {phi_est:.4f} "
          f"({'✓ Correct' if abs(phi_est - 0.125) < 1/N else '✗'})")

# ── Test with different numbers of counting qubits ──
print("\n--- Precision vs. counting qubits ---")
for n_bits in range(2, 7):
    qc_test = qpe_circuit(T_gate, eigenstate, n_bits)
    job = sim.run(qc_test, shots=4096)
    counts = job.result().get_counts()
    best = max(counts, key=counts.get)
    phi_est = int(best, 2) / (2 ** n_bits)
    error = abs(phi_est - 0.125)
    print(f"  n={n_bits}: best estimate = {phi_est:.5f}, error = {error:.5f}")
```

---

## Real-World Applications & NISQ Limitations

### Applications

**Quantum Chemistry — Ground State Energy**: In quantum chemistry, the Hamiltonian $H$ of a molecule (e.g., $H_2$, LiH) is encoded as a sum of Pauli operators. QPE applied to the time-evolution operator $U = e^{-iHt}$ estimates the energy eigenvalues. The ground-state energy determines bond lengths, reaction energies, and molecular properties. For small molecules, QPE gives chemically accurate results ($< 1\,\text{kcal/mol}$) beyond classical DFT methods.

**Shor's Algorithm — Order Finding**: The core of Shor's factoring algorithm is finding the order $r$ of $a \pmod{N}$ (i.e., the smallest $r$ such that $a^r \equiv 1 \pmod{N}$). QPE applied to $U|y\rangle = |ay \bmod N\rangle$ estimates the phases $k/r$ for $k = 0, 1, \ldots, r-1$. Classical continued-fractions post-processing then extracts $r$.

**HHL Algorithm — Linear Systems**: The HHL algorithm for solving $Ax = b$ uses QPE to estimate eigenvalues $\lambda_j$ of $A$. These eigenvalues are then inverted (via controlled rotations) to construct $A^{-1}|b\rangle$, potentially achieving exponential speedup over classical Gaussian elimination.

**Quantum Counting**: Combining QPE with Grover's oracle $Q = -A\mathcal{O}A^{-1}\mathcal{O}$ estimates the number of solutions $M$ to a search problem. The eigenvalues of $Q$ encode $M$ as $\pm e^{\pm 2i\arcsin(\sqrt{M/N})}$, recoverable by QPE in $O(\sqrt{N/M})$ controlled operations.

### NISQ Limitations

**Exponential Circuit Depth**: The $\text{CU}^{2^{n-1}}$ gate in the last counting qubit requires implementing $U$ raised to the $2^{n-1}$-th power. For Hamiltonian simulation with Trotter steps, this means $2^{n-1} \cdot L$ Trotter gates — exponentially deep for large $n$. On NISQ hardware, this is the primary obstacle.

**Coherence Time Requirements**: For quantum chemistry with chemical accuracy ($\delta\phi \sim 10^{-3}$ Hartree), approximately $n \sim 10$–$20$ counting qubits are needed, requiring circuit depths of thousands to millions of gates. Current $T_1, T_2 \sim 100\,\mu\text{s}$ and gate times of $\sim 100\,\text{ns}$ allow roughly $10^3$ gate operations — far short of full QPE requirements.

**Eigenstate Preparation**: QPE assumes a perfect eigenstate $|u\rangle$ as input. If the input is a superposition of eigenstates $|u\rangle = \sum_k c_k |u_k\rangle$, QPE produces a mixture of phase estimates. Preparing the correct eigenstate (e.g., the ground state) is itself a hard quantum problem — this is why VQE (which avoids eigenstate preparation via variational ansatz) is preferred on NISQ devices.

**Alternatives for NISQ**: Rather than full QPE, NISQ algorithms use:
- **VQE**: Replaces QPE with variational energy minimization
- **Hadamard Test**: Single-ancilla phase estimation (fewer qubits, lower precision)
- **Iterative QPE (IQPE)**: Uses a single counting qubit and many rounds with classical feed-forward, trading parallelism for fewer qubits

---

## References

- Kitaev, A. Yu. (1995). Quantum Measurements and the Abelian Stabilizer Problem. *arXiv:quant-ph/9511026*. https://arxiv.org/abs/quant-ph/9511026
- Cleve, R., et al. (1998). Quantum Algorithms Revisited. *Proceedings of the Royal Society A*, 454, 339–354. https://doi.org/10.1098/rspa.1998.0164
- [Qiskit Learning: Quantum Phase Estimation](https://learning.quantum.ibm.com/course/fundamentals-of-quantum-algorithms/quantum-phase-estimation)
- Nielsen, M. A., & Chuang, I. L. (2010). *Quantum Computation and Quantum Information*, §5.2. Cambridge University Press.
- Brassard, G., et al. (2002). Quantum Amplitude Amplification and Estimation. *Contemporary Mathematics*, 305, 53–74.
- Bauer, B., et al. (2020). Quantum Algorithms for Quantum Chemistry and Quantum Materials Science. *Chemical Reviews*, 120(22), 12685–12717. https://doi.org/10.1021/acs.chemrev.9b00829
