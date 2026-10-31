# Hamiltonian Simulation

## Introduction / Conceptual Overview

Hamiltonian simulation is the problem of efficiently implementing the time-evolution operator of a quantum system on a quantum computer. Richard Feynman famously proposed this in 1982 as the founding motivation for quantum computing: *"Nature isn't classical, dammit, and if you want to make a simulation of nature, you'd better make it quantum mechanical."*

**The Problem**: Given a Hamiltonian $H$ (a Hermitian operator describing a quantum system's energy) and a time $t$, implement the unitary time-evolution operator:

$$U(t) = e^{-iHt}$$

on a quantum computer, applied to an initial state $|\psi(0)\rangle$, to produce:

$$|\psi(t)\rangle = e^{-iHt}|\psi(0)\rangle$$

This describes the exact dynamics of any quantum system governed by the Schrödinger equation:
$$i\hbar \frac{d}{dt}|\psi(t)\rangle = H|\psi(t)\rangle$$

**Why is this hard classically?** For $n$ particles (qubits), the Hilbert space is $2^n$-dimensional. Storing $|\psi\rangle$ requires $2^n$ complex amplitudes. For $n=300$ (a modest molecule), this exceeds the number of atoms in the observable universe. Classical simulation is intractable.

**Why is this natural for quantum computers?** A quantum computer *is* a quantum system. Implementing $e^{-iHt}$ as a quantum circuit reuses the same physical substrate that the simulated system would use.

**Complexity**: A quantum computer can simulate a local $k$-body Hamiltonian on $n$ qubits to precision $\epsilon$ in time:
$$O\left(\text{poly}(n, t, 1/\epsilon)\right)$$

versus classical exponential scaling.

---

## Mathematical Formulation / Deep Dive

### Structure of Quantum Hamiltonians

Most physically relevant Hamiltonians decompose into a sum of local terms:
$$H = \sum_j H_j$$

where each $H_j$ acts on at most $k$ qubits (for chemistry: $k=2$; for lattice models: $k=1,2$). Examples:

**Transverse-Field Ising Model (TFIM)**:
$$H_{TFIM} = -J\sum_{\langle i,j\rangle} Z_i Z_j - h\sum_i X_i$$

**Molecular Hamiltonian** (second quantized, Jordan-Wigner):
$$H_{mol} = \sum_{pq} h_{pq} a_p^\dagger a_q + \frac{1}{2}\sum_{pqrs} h_{pqrs} a_p^\dagger a_q^\dagger a_r a_s$$

where $a_p, a_p^\dagger$ are fermionic annihilation/creation operators, mapped to qubits via:
$$a_j \to \left(\prod_{k<j} Z_k\right) \frac{X_j + iY_j}{2}$$

**Heisenberg Model**:
$$H_{Heis} = J\sum_{\langle i,j\rangle}(X_iX_j + Y_iY_j + Z_iZ_j) - B\sum_i Z_i$$

### The Core Challenge: Non-Commutativity

If $H = H_A + H_B$ and $[H_A, H_B] = 0$ (they commute), then:
$$e^{-i(H_A + H_B)t} = e^{-iH_A t}e^{-iH_B t}$$

and simulation is trivial — implement each exponential separately. The problem arises when $[H_A, H_B] \neq 0$, as for most physical Hamiltonians.

### Suzuki-Trotter Product Formulas

The Trotter-Suzuki decomposition approximates $e^{-iHt}$ by breaking time $t$ into $r$ small steps of size $\Delta t = t/r$, and approximating each step:

**First-order Trotter (Lie-Trotter)**:
$$e^{-i(H_A + H_B)\Delta t} \approx e^{-iH_A\Delta t} e^{-iH_B\Delta t} + O(\Delta t^2)$$

**Second-order Suzuki (Trotter-Suzuki)**:
$$e^{-i(H_A + H_B)\Delta t} \approx e^{-iH_A\Delta t/2} e^{-iH_B\Delta t} e^{-iH_A\Delta t/2} + O(\Delta t^3)$$

**$2k$-th order formula**: Recursively defined, with error $O(\Delta t^{2k+1})$ per step.

**Full simulation** over time $t$:
$$e^{-iHt} \approx \left(e^{-iH_1\Delta t} e^{-iH_2\Delta t} \cdots e^{-iH_L\Delta t}\right)^r$$

**Error analysis**: The Trotter error for the 1st-order formula is:
$$\left\|e^{-iHt} - \left(\prod_j e^{-iH_j t/r}\right)^r\right\| \leq \frac{t^2}{2r}\sum_{j<k}\|[H_j, H_k]\|$$

To achieve precision $\epsilon$, set $r = O(t^2 \Lambda^2 / \epsilon)$ where $\Lambda$ bounds the commutator norms.

### Advanced Simulation Methods

**Qubitization and Quantum Signal Processing (QSP)**: Achieve near-optimal $O(t + \log(1/\epsilon))$ gate complexity by encoding $H$ in a block of a larger unitary. QSP applies polynomial transformations to the eigenvalues of $H$ via a sequence of signal operators and processing operators.

**Linear Combination of Unitaries (LCU)**: Express $H = \sum_k \alpha_k U_k$ as a weighted sum of unitaries. Use quantum amplitude amplification to implement $e^{-iHt}$ via a prepare-select-unprepare structure. Gate complexity: $O(\alpha t \cdot \text{poly}\log(1/\epsilon))$ where $\alpha = \sum_k |\alpha_k|$.

**Randomized Simulation (qDRIFT)**: Sample individual Hamiltonian terms $H_j$ randomly with probability proportional to $|h_j|$ and simulate each for short times. Achieves $O(\lambda^2 t^2 / \epsilon)$ gate complexity with simpler circuits than Trotter, where $\lambda = \sum_j |h_j|$.

---

## Step-by-Step Walkthrough / Execution

### Trotterized Simulation of the 2-Qubit TFIM

**Hamiltonian**: $H = -Z_0 Z_1 - 0.5(X_0 + X_1)$ (coupling $J=1$, field $h=0.5$)

**Decomposition**: $H = H_{ZZ} + H_X$ where $H_{ZZ} = -Z_0Z_1$, $H_X = -0.5X_0 - 0.5X_1$

**Exponentials**:
$$e^{-iH_{ZZ}\Delta t} = e^{i\Delta t Z_0 Z_1}: \text{ implemented as RZZ}(2\Delta t)$$
$$e^{-iH_X\Delta t} = e^{i0.5\Delta t X_0} \otimes e^{i0.5\Delta t X_1}: \text{ implemented as RX}(-\Delta t) \text{ on each qubit}$$

**Circuit for 1 Trotter step**:
```
q0: ──RZZ(2Δt)──RX(-Δt)──
      │
q1: ──RZZ(2Δt)──RX(-Δt)──
```

**Repeat $r$ times** to simulate total time $t = r \cdot \Delta t$.

---

## Qiskit Code Example

```python
from qiskit import QuantumCircuit
from qiskit.quantum_info import Statevector, Operator, state_fidelity
from qiskit_aer import AerSimulator
import numpy as np
from scipy.linalg import expm

# ══════════════════════════════════════════
# Hamiltonian Simulation: 2-Qubit TFIM
# ══════════════════════════════════════════

def exact_evolution(H_matrix: np.ndarray, t: float, psi0: np.ndarray) -> np.ndarray:
    """Compute exact time evolution using matrix exponential (classical)."""
    U_exact = expm(-1j * H_matrix * t)
    return U_exact @ psi0

def trotter_circuit(n_qubits: int, J: float, h: float,
                    dt: float, n_steps: int) -> QuantumCircuit:
    """
    1st-order Trotterized TFIM simulation.
    H = -J * sum(ZZ) - h * sum(X)
    """
    qc = QuantumCircuit(n_qubits)

    for step in range(n_steps):
        # e^{-i H_{ZZ} dt} = RZZ(2J*dt) on all adjacent pairs
        for i in range(n_qubits - 1):
            qc.rzz(2 * J * dt, i, i + 1)

        # e^{-i H_X dt} = RX(-2h*dt) on all qubits
        for i in range(n_qubits):
            qc.rx(-2 * h * dt, i)

    return qc

# ── Setup ──
n = 2
J = 1.0    # ZZ coupling strength
h = 0.5    # Transverse field strength

# Build Hamiltonian matrix
ZZ = np.kron(np.diag([1,-1]), np.diag([1,-1]))
XI = np.kron(np.array([[0,1],[1,0]]), np.eye(2))
IX = np.kron(np.eye(2), np.array([[0,1],[1,0]]))
H_matrix = -J * ZZ - h * (XI + IX)

eigenvalues = np.linalg.eigvalsh(H_matrix)
print(f"TFIM Hamiltonian eigenvalues: {eigenvalues}")
print(f"Ground state energy E₀ = {eigenvalues[0]:.6f}")

# ── Simulate for various times ──
t_values = np.linspace(0, 3.0, 20)
psi0_vec = np.array([1, 0, 0, 0], dtype=complex)   # |00⟩

# Initial state in Qiskit (|00⟩)
psi0 = Statevector.from_label('00')

fidelities = []
for t in t_values:
    # Exact state
    psi_exact = exact_evolution(H_matrix, t, psi0_vec)

    # Trotterized state (r steps, dt = t/r)
    r = max(1, int(10 * t))   # 10 Trotter steps per unit time
    dt = t / r if r > 0 else t
    qc = trotter_circuit(n, J, h, dt, r)
    psi_trotter = Statevector(qc)

    # Fidelity
    fidelity = np.abs(np.dot(psi_exact.conj(), psi_trotter.data))**2
    fidelities.append(fidelity)

print("\nFidelity of Trotter simulation vs exact:")
for i in range(0, len(t_values), 4):
    t = t_values[i]
    f = fidelities[i]
    r = max(1, int(10 * t))
    print(f"  t={t:.2f}, r={r:3d} Trotter steps: fidelity = {f:.6f}")

# ── Convergence with Trotter steps ──
print("\nConvergence with number of Trotter steps (t=2.0):")
t_fixed = 2.0
psi_exact = exact_evolution(H_matrix, t_fixed, psi0_vec)

for r in [1, 2, 5, 10, 20, 50, 100]:
    dt = t_fixed / r
    qc = trotter_circuit(n, J, h, dt, r)
    psi_trotter = Statevector(qc)
    fidelity = np.abs(np.dot(psi_exact.conj(), psi_trotter.data))**2
    error = 1 - fidelity
    print(f"  r={r:3d}: fidelity={fidelity:.8f}, error={error:.2e}")

# ── 2nd order (Suzuki) vs 1st order ──
def suzuki_circuit(n_qubits, J, h, dt, n_steps):
    """2nd-order Suzuki-Trotter (symmetric splitting)."""
    qc = QuantumCircuit(n_qubits)
    for step in range(n_steps):
        # Half step ZZ
        for i in range(n_qubits - 1):
            qc.rzz(J * dt, i, i + 1)
        # Full step X
        for i in range(n_qubits):
            qc.rx(-2 * h * dt, i)
        # Half step ZZ
        for i in range(n_qubits - 1):
            qc.rzz(J * dt, i, i + 1)
    return qc

print("\n2nd-order Suzuki vs 1st-order Trotter (t=2.0, r=5):")
r = 5
dt = t_fixed / r
qc1 = trotter_circuit(n, J, h, dt, r)
qc2 = suzuki_circuit(n, J, h, dt, r)

for label, qc in [("1st Trotter", qc1), ("2nd Suzuki", qc2)]:
    sv = Statevector(qc)
    fid = np.abs(np.dot(psi_exact.conj(), sv.data))**2
    print(f"  {label}: fidelity={fid:.8f} (depth={qc.depth()})")
```

---

## Real-World Applications & NISQ Limitations

### Applications

**Quantum Chemistry**: Simulating molecular electronic structure to compute reaction energies, bond dissociation curves, and transition states. Classically intractable for active spaces beyond ~50 orbitals. Near-term targets: FeMoco (16 electrons, 54 spin-orbitals) for nitrogen fixation; Cytochrome P450 for drug metabolism.

**Condensed Matter Physics**: Simulating the Hubbard model (strongly correlated electrons in metals), the Heisenberg model (magnetic materials), and topological phases. Understanding high-temperature superconductivity — a problem intractable classically — is a primary motivation.

**Materials Science**: Predicting properties of new materials at the atomic level, including battery electrolytes, photovoltaics, and catalysts. Simulating defect dynamics in semiconductors.

**Quantum Field Theory**: Lattice QCD simulations to understand quark confinement and nuclear structure. IBM and Google have simulated 1+1D Schwinger models (quantum electrodynamics) on superconducting hardware.

**Drug Discovery**: Protein-ligand binding free energy calculations; enzyme active site simulations; molecular dynamics beyond accessible classical timescales.

**Nuclear Physics**: Simulating nuclear shell models, alpha decay, and neutron star equation of state — systems with strong correlations beyond mean-field theory.

### NISQ Limitations

**Trotter Step Count vs. Coherence**: Achieving chemical accuracy ($\epsilon = 1\,\text{kcal/mol} \approx 1.6 \times 10^{-3}\,\text{Ha}$) for molecules like FeMoco requires $r \sim 10^9$ Trotter steps with 1st-order formulas. Even with 8th-order formulas and LCU optimizations, current estimates require $\sim 10^{10}$–$10^{11}$ T-gates on fault-tolerant hardware — far beyond near-term reach.

**Gate Overhead from Compilation**: Each Pauli exponential $e^{-i\theta P}$ compiles to at most $O(n)$ CNOT gates. For a molecular Hamiltonian with $L \sim n^4$ Pauli terms, each Trotter step requires $O(n^5)$ CNOTs. For $n=100$ orbitals, this is $O(10^{10})$ CNOTs per step.

**Qubit Requirements**: Full QPE-based simulation of FeMoco requires ~$10^6$ physical qubits (accounting for quantum error correction overhead). Current hardware has $\sim 10^3$ noisy physical qubits — 3 orders of magnitude short.

**NISQ Alternatives**: For near-term use:
- **VQE + UCCSD ansatz**: Variational simulation, no Trotter error but barren plateau challenges
- **qDRIFT**: Randomized Trotter with simpler circuits
- **MERA/tensor-network ansätze**: Exploit entanglement structure for specific systems
- **Classical shadows**: Measure many Pauli observables simultaneously from shallow circuits

**Qubit Encoding Overhead**: Jordan-Wigner encoding of $n$ fermionic modes uses $n$ qubits but produces strings of $Z$ operators of length $O(n)$, increasing two-qubit gate counts. Bravyi-Kitaev encoding reduces this to $O(\log n)$ but adds measurement overhead.

---

## References

- Feynman, R. P. (1982). Simulating Physics with Computers. *International Journal of Theoretical Physics*, 21(6/7), 467–488. https://doi.org/10.1007/BF02650179
- Lloyd, S. (1996). Universal Quantum Simulators. *Science*, 273(5278), 1073–1078. https://doi.org/10.1126/science.273.5278.1073
- Suzuki, M. (1991). General Theory of Fractal Path Integrals with Applications to Many-body Theories and Statistical Physics. *Journal of Mathematical Physics*, 32(2), 400–407.
- Babbush, R., et al. (2018). Encoding Electronic Spectra in Quantum Circuits with Linear T Complexity. *Physical Review X*, 8, 041015. https://doi.org/10.1103/PhysRevX.8.041015
- Campbell, E. (2019). Random Compiler for Fast Hamiltonian Simulation. *Physical Review Letters*, 123, 070503. https://doi.org/10.1103/PhysRevLett.123.070503
- [Qiskit: Hamiltonian Simulation Tutorial](https://learning.quantum.ibm.com/tutorial/hamiltonian-simulation)
- McArdle, S., et al. (2020). Quantum Computational Chemistry. *Reviews of Modern Physics*, 92, 015003. https://doi.org/10.1103/RevModPhys.92.015003
