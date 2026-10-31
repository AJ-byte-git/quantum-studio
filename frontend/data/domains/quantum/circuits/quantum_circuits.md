# Quantum Circuits & The Circuit Model

## Introduction / Conceptual Overview

The **quantum circuit model** is the dominant framework for describing and executing quantum computations. Just as classical computers execute programs as sequences of Boolean logic gates on bits, quantum computers execute quantum programs as sequences of unitary gates and measurements on qubits. The circuit model is both physically realizable (on superconducting, trapped-ion, and photonic hardware) and mathematically rigorous, making it the lingua franca of quantum computing.

A quantum circuit is a directed acyclic graph (DAG) where:
- **Nodes** represent quantum gates or measurements
- **Edges** (wires) represent qubits flowing through time (left to right)
- **Time** is implicit — left is earlier, right is later

The model assumes **perfect isolation** between gate operations and **ideal unitary evolution**, assumptions that break down on real NISQ hardware due to noise and decoherence.

---

## Mathematical Formulation / Deep Dive

### State Space

An $n$-qubit system lives in a $2^n$-dimensional complex Hilbert space $\mathcal{H} = (\mathbb{C}^2)^{\otimes n}$. The computational basis states are tensor products of single-qubit states:

$$|q_{n-1} q_{n-2} \cdots q_1 q_0\rangle \in \{|0\rangle, |1\rangle\}^{\otimes n}$$

A general $n$-qubit state is a superposition:

$$|\psi\rangle = \sum_{x=0}^{2^n - 1} \alpha_x |x\rangle, \quad \sum_{x} |\alpha_x|^2 = 1$$

### Gates as Unitary Operators

Every gate $G$ acting on $k$ qubits is a $2^k \times 2^k$ unitary matrix satisfying $G^\dagger G = I$. When a gate $G_A$ acts on qubit $A$ in a multi-qubit system, its action on the full system is described by the tensor product:

$$G_A \otimes I_B \otimes \cdots$$

For example, applying a Hadamard $H$ to qubit 0 of a 2-qubit system:

$$H \otimes I = \frac{1}{\sqrt{2}}\begin{pmatrix}1&1\\1&-1\end{pmatrix} \otimes \begin{pmatrix}1&0\\0&1\end{pmatrix} = \frac{1}{\sqrt{2}}\begin{pmatrix}1&0&1&0\\0&1&0&1\\1&0&-1&0\\0&1&0&-1\end{pmatrix}$$

### Circuit as Matrix Product

A circuit of $L$ sequential gates $G_1, G_2, \ldots, G_L$ acts as:

$$|\psi_\text{out}\rangle = G_L \cdots G_2 G_1 |\psi_\text{in}\rangle$$

Note the **reverse ordering**: the rightmost gate in the circuit diagram is the leftmost in the matrix product.

### Circuit Depth and Width

| Property | Definition | Significance |
|---|---|---|
| **Width** | Number of qubits | Memory requirement |
| **Depth** | Longest path through the DAG | Runtime / decoherence exposure |
| **Gate count** | Total number of gates | Raw complexity |
| **T-count** | Number of T gates | Fault-tolerant cost |
| **Two-qubit gate count** | CX/CZ count | Dominant error source on hardware |

Depth is the critical metric for NISQ hardware: deeper circuits accumulate more error. Gates on **independent qubits** can execute in parallel, reducing depth:

```
Depth = 3 (sequential):          Depth = 2 (parallelized):
q0: ──H──X──Z──                  q0: ──H──X──
q1: ──────────                    q1: ──H──X──
```

### Measurement and Collapse

Measurement is **not** unitary. Measuring qubit $q$ in the computational basis performs a projective measurement:

$$P_0 = |0\rangle\langle 0|, \quad P_1 = |1\rangle\langle 1|$$

The probability of outcome $b \in \{0,1\}$ is $p(b) = \langle\psi|P_b|\psi\rangle$, and the post-measurement state collapses to $P_b|\psi\rangle / \sqrt{p(b)}$. This is irreversible and consumes quantum information.

### Mid-Circuit Measurement and Classical Conditioning

Modern quantum circuits support **mid-circuit measurements** — measuring a qubit and using the classical result to condition later gates. This enables:
- **Quantum error correction** (syndrome measurement → correction)
- **Teleportation circuits**
- **Adaptive algorithms**

---

## Step-by-Step Walkthrough / Execution

### Building a Bell State Circuit

**Goal**: Prepare the maximally entangled state $|\Phi^+\rangle = \frac{|00\rangle + |11\rangle}{\sqrt{2}}$

**Step 1**: Start in $|00\rangle$

**Step 2**: Apply $H$ to qubit 0:
$$H \otimes I \, |00\rangle = \frac{|0\rangle + |1\rangle}{\sqrt{2}} \otimes |0\rangle = \frac{|00\rangle + |10\rangle}{\sqrt{2}}$$

**Step 3**: Apply CNOT with qubit 0 as control, qubit 1 as target:
$$\text{CNOT} \cdot \frac{|00\rangle + |10\rangle}{\sqrt{2}} = \frac{|00\rangle + |11\rangle}{\sqrt{2}} = |\Phi^+\rangle$$

**Circuit diagram**:
```
q0: ──H──●──
          │
q1: ─────X──
```

### The Four Bell States

By varying the initial state or pre-applying Pauli gates, all four maximally entangled Bell states can be prepared:

| Circuit Prep | Bell State | Expression |
|---|---|---|
| $H, \text{CNOT}$ | $\|\Phi^+\rangle$ | $(|00\rangle + |11\rangle)/\sqrt{2}$ |
| $X, H, \text{CNOT}$ | $\|\Phi^-\rangle$ | $(|00\rangle - |11\rangle)/\sqrt{2}$ |
| $H, \text{CNOT}, X_1$ | $\|\Psi^+\rangle$ | $(|01\rangle + |10\rangle)/\sqrt{2}$ |
| $H, \text{CNOT}, Z_0 X_1$ | $\|\Psi^-\rangle$ | $(|01\rangle - |10\rangle)/\sqrt{2}$ |

---

## Qiskit Code Example

```python
from qiskit import QuantumCircuit, QuantumRegister, ClassicalRegister
from qiskit.visualization import circuit_drawer
from qiskit_aer import AerSimulator

# --- 1. Define registers ---
qr = QuantumRegister(2, name='q')
cr = ClassicalRegister(2, name='c')
qc = QuantumCircuit(qr, cr)

# --- 2. Build the Bell state circuit ---
qc.h(qr[0])          # Hadamard on qubit 0
qc.cx(qr[0], qr[1])  # CNOT: control=q0, target=q1

# --- 3. Measure both qubits ---
qc.measure(qr, cr)

# --- 4. Visualize ---
print(qc.draw('text'))

# --- 5. Simulate ---
simulator = AerSimulator()
job = simulator.run(qc, shots=1024)
counts = job.result().get_counts()
print("Measurement counts:", counts)
# Expected: {'00': ~512, '11': ~512}

# --- 6. Inspect circuit properties ---
print(f"Circuit width (qubits): {qc.num_qubits}")
print(f"Circuit depth:          {qc.depth()}")
print(f"Gate counts:            {qc.count_ops()}")

# --- 7. Mid-circuit measurement example ---
qc2 = QuantumCircuit(2, 2)
qc2.h(0)
qc2.measure(0, 0)          # Measure qubit 0 mid-circuit
qc2.cx(0, 1)               # Conditional CX based on classical bit
qc2.measure(1, 1)
print(qc2.draw('text'))
```

---

## Real-World Applications & NISQ Limitations

### Applications of the Circuit Model

- **Cryptography**: Shor's algorithm (period finding) runs as a fixed quantum circuit
- **Search**: Grover's circuit with oracle + diffusion layers
- **Simulation**: Trotterized Hamiltonian simulation maps to a repeated circuit pattern
- **Optimization**: QAOA alternates between problem and mixer Hamiltonian circuit blocks
- **Machine Learning**: Parameterized quantum circuits (PQCs) serve as quantum neural networks

### NISQ Limitations

**Decoherence**: Qubits lose coherence over time (characterized by $T_1$ relaxation and $T_2$ dephasing times). On IBM superconducting hardware, $T_1 \approx T_2 \approx 100\,\mu s$. A circuit with depth 100 and gate times of $\sim 100\,\text{ns}$ uses only $10\,\mu s$ — leaving only a 10× margin. Deep circuits exceed this budget.

**Gate Fidelity**: Two-qubit gates (CX, CZ) have typical error rates of $0.1\%$–$1\%$ on current hardware. A circuit with 100 CX gates accumulates $\sim 1 - (0.999)^{100} \approx 10\%$ failure probability — making the output unreliable.

**Crosstalk**: Gates on neighboring qubits leak energy into each other, causing correlated errors not captured by single-gate error models.

**Connectivity Constraints**: Physical qubits are only connected to neighbors (e.g., IBM's heavy-hex lattice). Connecting non-adjacent qubits requires SWAP gates, each adding 3 CX gates and tripling the error budget.

**Mitigation Strategies**:
- **Transpilation**: Qiskit's transpiler maps logical circuits to hardware-native gate sets and routing
- **Error Mitigation**: Zero-noise extrapolation (ZNE), probabilistic error cancellation (PEC)
- **Circuit Compression**: Gate cancellation, peephole optimization, and commutation-based reordering

---

## References

- Nielsen, M. A., & Chuang, I. L. (2010). *Quantum Computation and Quantum Information*. Cambridge University Press. https://www.cambridge.org/9781107002173
- [Qiskit: Circuit Basics](https://docs.quantum.ibm.com/guides/circuit-basics)
- [Qiskit: Transpiler Overview](https://docs.quantum.ibm.com/guides/transpile)
- [IBM Quantum: Circuit Optimization](https://docs.quantum.ibm.com/guides/optimize-for-hardware)
- Preskill, J. (2018). Quantum Computing in the NISQ Era and Beyond. *Quantum*, 2, 79. https://doi.org/10.22331/q-2018-08-06-79
