# Quantum Fourier Transform (QFT)

## Introduction / Conceptual Overview

The **Quantum Fourier Transform (QFT)** is the quantum analogue of the Discrete Fourier Transform (DFT). It is a linear transformation on quantum states that maps computational basis states to Fourier basis states, and is the core subroutine in several of the most powerful quantum algorithms, including Shor's factoring algorithm and Quantum Phase Estimation.

The DFT on $N = 2^n$ points maps a vector $(x_0, \ldots, x_{N-1})$ to:
$$\tilde{x}_k = \frac{1}{\sqrt{N}} \sum_{j=0}^{N-1} x_j \, \omega_N^{jk}, \quad \omega_N = e^{2\pi i / N}$$

The QFT does exactly the same thing on quantum amplitudes:
$$\text{QFT}: |j\rangle \mapsto \frac{1}{\sqrt{N}} \sum_{k=0}^{N-1} e^{2\pi i jk / N} |k\rangle$$

**Complexity Comparison**:

| Algorithm | Time Complexity | Advantage |
|---|---|---|
| Classical DFT (naive) | $O(N^2)$ | — |
| Classical FFT (Cooley-Tukey) | $O(N \log N) = O(n \cdot 2^n)$ | Fast Fourier Transform |
| Quantum QFT | $O(n^2)$ gates | **Exponential speedup** |

The QFT is exponentially faster than the FFT — but this speedup comes with a catch: you cannot read out the amplitudes directly (measurement collapses the state). The speedup is only realized when the QFT is used as a subroutine whose *output quantum state* is further processed.

---

## Mathematical Formulation / Deep Dive

### Formal Definition

For an $n$-qubit system with $N = 2^n$ basis states, the QFT acts as:

$$\text{QFT}_N |j\rangle = \frac{1}{\sqrt{N}} \sum_{k=0}^{N-1} e^{2\pi i jk / N} |k\rangle$$

As a unitary matrix, the QFT is:

$$\text{QFT}_N = \frac{1}{\sqrt{N}} \begin{pmatrix} 1 & 1 & 1 & \cdots & 1 \\ 1 & \omega & \omega^2 & \cdots & \omega^{N-1} \\ 1 & \omega^2 & \omega^4 & \cdots & \omega^{2(N-1)} \\ \vdots & & & \ddots & \vdots \\ 1 & \omega^{N-1} & \omega^{2(N-1)} & \cdots & \omega^{(N-1)^2} \end{pmatrix}$$

where $\omega = e^{2\pi i / N}$.

### Product Representation (Key to Efficient Circuit)

The crucial insight is the **binary fraction representation** of the QFT output. Writing $j = j_{n-1} 2^{n-1} + \cdots + j_1 2 + j_0$ in binary:

$$\text{QFT}_N|j\rangle = \frac{1}{\sqrt{N}} \bigotimes_{l=1}^{n} \left(|0\rangle + e^{2\pi i \, j / 2^l}|1\rangle\right)$$

In binary fraction notation ($.j_{n-l}\cdots j_1 j_0 = j/2^l$ for appropriate bits):

$$= \frac{1}{\sqrt{N}} \left(|0\rangle + e^{2\pi i \, 0.j_0}|1\rangle\right) \otimes \left(|0\rangle + e^{2\pi i \, 0.j_1 j_0}|1\rangle\right) \otimes \cdots \otimes \left(|0\rangle + e^{2\pi i \, 0.j_{n-1}\cdots j_0}|1\rangle\right)$$

This product form reveals that each qubit of the output is in a **single-qubit superposition** with a phase determined by the binary fractions of $j$ — exactly implementable by one Hadamard and several controlled-phase rotations per qubit.

### Circuit Construction

The QFT on $n$ qubits uses these gate types:

**Hadamard gate** $H$: Acts on each qubit first.

**Controlled-$R_k$ gate** (controlled phase rotation):
$$R_k = \begin{pmatrix} 1 & 0 \\ 0 & e^{2\pi i / 2^k} \end{pmatrix}$$

**SWAP gates**: Reverse the qubit order at the end (QFT outputs qubits in reversed bit order).

**Gate count**: $n$ Hadamard gates + $n(n-1)/2$ controlled-$R_k$ gates + $\lfloor n/2 \rfloor$ SWAP gates = $O(n^2)$ total.

### QFT Circuit for $n = 3$:

```
q0: ──H──R2──R3────────────SWAP──
         │    │                   |
q1: ─────●───┼──H──R2────  ─── SWAP
              │    │              |
q2: ──────────●────●──H──── ─────●
```

Where $R_k$ is controlled from the qubit that has the $\bullet$ symbol.

---

## Step-by-Step Walkthrough / Execution

### QFT on $|j\rangle = |5\rangle = |101\rangle$ (3 qubits, $N=8$)

**Goal**: compute $\frac{1}{\sqrt{8}} \sum_{k=0}^{7} e^{2\pi i \cdot 5k/8}|k\rangle$

**Step 1 — Apply $H$ to $q_0$ (most significant qubit $j_2=1$)**:
$$|1\rangle \xrightarrow{H} \frac{|0\rangle + e^{2\pi i \cdot 0.1}|1\rangle}{\sqrt{2}} = \frac{|0\rangle - |1\rangle}{\sqrt{2}}$$
(since $0.1_{\text{binary}} = 1/2$, $e^{2\pi i/2} = -1$)

**Step 2 — Apply $R_2$ to $q_0$ controlled on $q_1$ (bit $j_1=0$)**:
Phase added: $e^{2\pi i \cdot 0 / 4} = 1$ → no change.

**Step 3 — Apply $R_3$ to $q_0$ controlled on $q_2$ (bit $j_0=1$)**:
Phase added: $e^{2\pi i \cdot 1/8} = e^{i\pi/4}$ → $q_0$ becomes $\frac{|0\rangle + e^{i\pi/4}(-1)|1\rangle}{\sqrt{2}} = \frac{|0\rangle + e^{i5\pi/4}|1\rangle}{\sqrt{2}}$

**Step 4** — Continue similarly for $q_1$ and $q_2$, then apply SWAPs.

**Final state**: $\frac{1}{2\sqrt{2}} \sum_{k=0}^{7} e^{2\pi i \cdot 5k/8}|k\rangle$ ✓

---

## Qiskit Code Example

```python
from qiskit import QuantumCircuit
from qiskit.circuit.library import QFT
from qiskit_aer import AerSimulator
from qiskit.quantum_info import Statevector
import numpy as np

# ── Method 1: Manual QFT circuit construction ──
def manual_qft(n: int) -> QuantumCircuit:
    """Build QFT circuit on n qubits from scratch."""
    qc = QuantumCircuit(n)

    for j in range(n):
        # Hadamard on qubit j
        qc.h(j)
        # Controlled phase rotations from all following qubits
        for k in range(j + 1, n):
            angle = 2 * np.pi / (2 ** (k - j + 1))
            qc.cp(angle, k, j)   # Controlled-phase: control=k, target=j

    # SWAP to reverse qubit order
    for i in range(n // 2):
        qc.swap(i, n - 1 - i)

    return qc

# ── Method 2: Using Qiskit's built-in QFT ──
def qiskit_qft(n: int) -> QuantumCircuit:
    return QFT(n, do_swaps=True, approximation_degree=0)

# ── Verify on |5⟩ = |101⟩ ──
n = 3
target_state = 5   # |101⟩

# Prepare |5⟩
prep = QuantumCircuit(n)
for i, bit in enumerate(format(target_state, f'0{n}b')):
    if bit == '1':
        prep.x(n - 1 - i)

# Build full circuit
qft_circ = manual_qft(n)
full_circ = prep.compose(qft_circ)

# Get statevector
sv = Statevector(full_circ)
N = 2 ** n
print(f"QFT of |{target_state}⟩ (N={N}):")
print(f"{'State':8s} {'Expected amplitude':35s} {'Got':35s} {'Match':5s}")
for k in range(N):
    expected = np.exp(2j * np.pi * target_state * k / N) / np.sqrt(N)
    got = sv[k]
    match = np.isclose(abs(expected), abs(got), atol=1e-6)
    print(f"|{format(k,'03b')}⟩   {expected:.4f}   {got:.4f}   {'✓' if match else '✗'}")

# ── Gate count comparison ──
print("\n--- QFT Complexity ---")
for bits in range(2, 9):
    qc = manual_qft(bits)
    print(f"n={bits}: {qc.count_ops()} gates, depth={qc.depth()}")

# ── Visualize ──
print(manual_qft(4).draw('text'))

# ── Inverse QFT (IQFT) - used in QPE ──
def inverse_qft(n: int) -> QuantumCircuit:
    """Inverse QFT = QFT†"""
    return manual_qft(n).inverse()

print("\nInverse QFT circuit:")
print(inverse_qft(3).draw('text'))
```

---

## Real-World Applications & NISQ Limitations

### Applications

**Shor's Factoring Algorithm**: The QFT is the computational heart of Shor's algorithm. Period finding (which reduces factoring to order finding) requires detecting the period $r$ of a modular exponentiation function. The QFT converts periodic amplitude patterns into sharp peaks in the Fourier domain, making $r$ directly measurable. Without the QFT, Shor's algorithm would not work.

**Quantum Phase Estimation (QPE)**: QPE uses the inverse QFT to decode a phase encoded in a quantum register into a binary fraction. This subroutine underpins quantum chemistry simulations (VQE energy estimation), and quantum linear systems algorithms (HHL).

**Quantum Signal Processing**: QFT-based techniques apply to quantum simulation of physical systems with periodic spatial structure (lattice systems, crystals). The QFT maps position-space operators to momentum-space operators, enabling efficient Hamiltonian simulation.

**Solving Linear Systems (HHL Algorithm)**: The HHL algorithm uses QPE (which uses QFT) to find eigenvalues of matrices, enabling exponentially faster solutions to sparse linear systems — relevant to fluid dynamics, machine learning, and financial modeling.

**Hidden Subgroup Problems**: The QFT over finite groups is the core of a unifying framework for quantum algorithms. Shor's algorithm solves the hidden subgroup problem over $\mathbb{Z}_N$; the QFT over non-Abelian groups is an active area of research with potential cryptographic applications.

### NISQ Limitations

**Phase Rotation Precision**: The controlled-$R_k$ gates require exponentially precise phase rotations ($e^{2\pi i / 2^k}$). For large $k$, these phases differ by less than $1/2^k$ radians. Gate calibration errors on physical hardware limit the useful precision to $k \lesssim 10$, effectively capping the QFT to $n \lesssim 10$ useful qubits on NISQ devices.

**Circuit Depth**: The QFT has $O(n^2)$ depth after accounting for two-qubit gate scheduling. For $n = 20$, this is ~400 gate layers. With CNOT error rates of $\sim 10^{-3}$ and $n(n-1)/2 \approx 190$ controlled-phase gates, the total infidelity accumulates significantly.

**Approximation Techniques**: The **approximate QFT** drops $R_k$ gates with $k > m$ (where $m$ is an approximation cutoff). Since small-angle rotations contribute negligibly to the output fidelity, this reduces gate count from $O(n^2)$ to $O(nm)$ while maintaining fidelity $> 1 - O(n^2/2^{2m})$.

**Measurement Bottleneck**: The QFT output cannot be read out efficiently — measuring collapses the Fourier amplitudes to a single sample. Multiple runs give a distribution from which the target information (e.g., a period) must be extracted classically using the continued fractions algorithm. On NISQ hardware, shot noise requires many repetitions to get reliable statistics.

---

## References

- Coppersmith, D. (1994). An Approximate Fourier Transform Useful in Quantum Factoring. *IBM Research Report* RC19642. https://arxiv.org/abs/quant-ph/0201067
- Shor, P. W. (1994). Algorithms for Quantum Computation: Discrete Logarithms and Factoring. *FOCS '94*, 124–134. https://doi.org/10.1109/SFCS.1994.365700
- [Qiskit Textbook: Quantum Fourier Transform](https://learning.quantum.ibm.com/course/fundamentals-of-quantum-algorithms/quantum-fourier-transform)
- Nielsen, M. A., & Chuang, I. L. (2010). *Quantum Computation and Quantum Information*, §5.1. Cambridge University Press.
- Hales, L., & Hallgren, S. (2000). An Improved Quantum Fourier Transform Algorithm and Applications. *FOCS 2000*, 515–525.
