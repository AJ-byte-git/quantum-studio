# Variational Quantum Algorithms (VQA)

## Introduction / Conceptual Overview

Variational Quantum Algorithms (VQAs) are a family of **hybrid quantum-classical algorithms** specifically designed for the Noisy Intermediate-Scale Quantum (NISQ) era. Rather than requiring the deep, coherent circuits of fault-tolerant algorithms like Shor's or full QPE, VQAs offload the optimization burden to a classical computer while using the quantum processor for tasks that are hard classically.

**Core Idea**: The quantum computer prepares a parameterized quantum state (the **ansatz**) and measures an observable (the **cost function**). A classical optimizer adjusts the parameters to minimize the cost, iterating until convergence.

```
 ┌──────────────────┐       parameters θ        ┌───────────────────┐
 │  Classical       │ ─────────────────────────► │  Quantum Device   │
 │  Optimizer       │                            │  U(θ)|0⟩ → |ψ(θ)⟩│
 │  (COBYLA, BFGS,  │ ◄─────────────────────────│  Measure ⟨H⟩      │
 │   ADAM, SPSA)    │       cost E(θ)            └───────────────────┘
 └──────────────────┘
```

**Why VQAs for NISQ?**
- Short circuit depths (shallow ansatz) → less decoherence
- Error robustness: cost function landscape is smooth; small gate errors shift the minimum but don't eliminate it
- Hardware flexibility: ansatz can be chosen to match device connectivity

The two most prominent VQAs are:

| Algorithm | Problem Solved | Cost Function |
|---|---|---|
| **VQE** (Variational Quantum Eigensolver) | Ground state energy of quantum systems | $\langle\psi(\theta)|H|\psi(\theta)\rangle$ |
| **QAOA** (Quantum Approximate Optimization Algorithm) | Combinatorial optimization (Max-Cut, TSP) | Expected cut value |

---

## Mathematical Formulation / Deep Dive

### The Variational Principle

VQE is grounded in the **Rayleigh-Ritz variational principle** from quantum mechanics:

$$E_0 \leq \langle\psi(\theta)|H|\psi(\theta)\rangle \equiv E(\theta) \quad \forall\, \theta, \forall\, |\psi(\theta)\rangle$$

where $E_0$ is the true ground state energy. The quantum state $|\psi(\theta)\rangle$ is guaranteed to have energy **at or above** the ground state. Therefore, minimizing $E(\theta)$ over all parameters $\theta$ gives the best approximation to $E_0$ achievable by the ansatz class.

### Hamiltonian Decomposition

Physical Hamiltonians are decomposed into sums of Pauli operators (efficient for quantum measurement):

$$H = \sum_k h_k P_k, \quad P_k \in \{I, X, Y, Z\}^{\otimes n}$$

For the $H_2$ molecule in the STO-3G basis:
$$H_{H_2} = g_0 I + g_1 Z_0 + g_2 Z_1 + g_3 Z_0 Z_1 + g_4 X_0 X_1 + g_5 Y_0 Y_1$$

The coefficients $g_k$ are computed classically via quantum chemistry methods (Hartree-Fock, MP2). This decomposition is key: each Pauli term $P_k$ can be measured independently on the quantum device.

The expectation value is:
$$E(\theta) = \sum_k h_k \langle\psi(\theta)|P_k|\psi(\theta)\rangle$$

Each $\langle P_k \rangle$ is estimated by measuring in the appropriate basis (Z for ZZ terms, rotated to X or Y basis for X and Y terms).

### Ansatz Design

The ansatz $U(\theta)$ is a parameterized quantum circuit $|\psi(\theta)\rangle = U(\theta)|0\rangle^n$.

**Hardware-Efficient Ansatz (HEA)**: Gates chosen from the native gate set of the hardware, with alternating single-qubit rotations and entangling layers:
```
Layer 1: Ry(θ₀)──Ry(θ₁)──Ry(θ₂)──Ry(θ₃)
         │                          │
         CX──────CX─────────────────┘
Layer 2: Ry(θ₄)──Ry(θ₅)──Ry(θ₆)──Ry(θ₇)
```
Advantage: shallow depth, hardware-native. Disadvantage: may not capture physically relevant states.

**Chemically-Inspired Ansatz (UCCSD)**: Based on the Unitary Coupled Cluster with Singles and Doubles excitations:
$$|\psi_{UCCSD}\rangle = e^{T - T^\dagger}|\psi_{HF}\rangle$$

where $T = T_1 + T_2$ contains single ($T_1$) and double ($T_2$) excitation operators, and $|\psi_{HF}\rangle$ is the Hartree-Fock reference state. UCCSD encodes domain knowledge but is deeper.

**Barren Plateaus**: A critical challenge for VQAs. For deep, random-parameter ansätze on $n$ qubits, the gradient of the cost function vanishes exponentially:
$$\text{Var}\left[\frac{\partial E}{\partial \theta_k}\right] = O\left(\frac{1}{2^n}\right)$$

This means gradients become unmeasurably small for large systems, making classical optimization infeasible without careful ansatz design.

### QAOA Formulation

QAOA addresses combinatorial optimization. For a problem encoded as an Ising Hamiltonian $C$ (cost) and mixer $B = \sum_j X_j$, the QAOA ansatz of depth $p$ is:

$$|\vec{\gamma}, \vec{\beta}\rangle = e^{-i\beta_p B} e^{-i\gamma_p C} \cdots e^{-i\beta_1 B} e^{-i\gamma_1 C} |+\rangle^n$$

Parameters $\{\gamma_k, \beta_k\}$ are optimized classically to maximize $\langle C \rangle$. For the Max-Cut problem on an unweighted graph $G = (V, E)$:

$$C = \frac{1}{2}\sum_{(i,j)\in E}(1 - Z_i Z_j)$$

**Approximation ratio**: For any graph, $p=1$ QAOA achieves a $\geq 0.6924$ approximation ratio for Max-Cut (Farhi et al., 2014) — beating random assignment (0.5) but not the best classical algorithm (0.878 by Goemans-Williamson). Higher $p$ improves the ratio.

---

## Step-by-Step Walkthrough / Execution

### VQE for $H_2$ Ground State

**Step 1 — Map $H_2$ to qubit Hamiltonian**: Using Jordan-Wigner or Bravyi-Kitaev transformation, the 4-mode fermionic $H_2$ Hamiltonian maps to a 2-qubit Pauli Hamiltonian.

**Step 2 — Choose ansatz**: For 2-qubit VQE, a single RY-CNOT-RY layer suffices.

**Step 3 — Initialize**: Set $\theta = \theta_0$ (random or Hartree-Fock-motivated).

**Step 4 — Quantum evaluation**: Prepare $|\psi(\theta)\rangle$, measure each Pauli term $\langle P_k \rangle$.

**Step 5 — Classical update**: Compute $E(\theta) = \sum_k h_k \langle P_k\rangle$, run optimizer step.

**Step 6 — Iterate**: Repeat Steps 4–5 until $|E(\theta_{t+1}) - E(\theta_t)| < \epsilon$.

**Result**: Converged energy $E^*$ approximates $E_0$ (ground state energy).

---

## Qiskit Code Example

```python
from qiskit import QuantumCircuit
from qiskit.quantum_info import SparsePauliOp, Statevector
from qiskit_aer import AerSimulator
from qiskit_aer.primitives import Estimator
import numpy as np
from scipy.optimize import minimize

# ══════════════════════════════════════════
# PART 1: VQE for H₂ molecule (minimal)
# ══════════════════════════════════════════

# H₂ Hamiltonian at equilibrium bond length (STO-3G basis, 2 qubits)
# Coefficients from PySCF quantum chemistry calculation
H2_hamiltonian = SparsePauliOp.from_list([
    ("II", -1.0523732),
    ("IZ",  0.3979374),
    ("ZI", -0.3979374),
    ("ZZ", -0.0112801),
    ("XX",  0.1809312),
    ("YY",  0.1809312),
])
print("H₂ Hamiltonian (2-qubit):")
print(H2_hamiltonian)
print(f"True ground state energy (classical): {min(np.linalg.eigvalsh(H2_hamiltonian.to_matrix().real)):.6f} Ha")

# ── Hardware-efficient ansatz ──
def h2_ansatz(theta: np.ndarray) -> QuantumCircuit:
    """
    2-qubit ansatz for H₂ with 2 parameters.
    Captures the 2-electron, 2-orbital ground state.
    """
    qc = QuantumCircuit(2)
    qc.ry(theta[0], 0)
    qc.ry(theta[1], 1)
    qc.cx(0, 1)
    qc.ry(theta[2], 0)
    qc.ry(theta[3], 1)
    return qc

# ── Cost function ──
estimator = Estimator()

def cost_function(theta: np.ndarray) -> float:
    """Evaluate ⟨ψ(θ)|H|ψ(θ)⟩ using the Estimator primitive."""
    qc = h2_ansatz(theta)
    job = estimator.run([qc], [H2_hamiltonian])
    result = job.result()
    return result.values[0]

# ── Run VQE ──
np.random.seed(42)
theta_init = np.random.uniform(-np.pi, np.pi, 4)
history = {'energies': [], 'params': []}

def callback(theta):
    E = cost_function(theta)
    history['energies'].append(E)
    if len(history['energies']) % 10 == 0:
        print(f"  Iteration {len(history['energies'])}: E = {E:.6f} Ha")

print("\nRunning VQE for H₂...")
result = minimize(
    cost_function,
    theta_init,
    method='COBYLA',
    options={'maxiter': 200, 'rhobeg': 0.5},
    callback=callback
)

print(f"\nVQE Result:")
print(f"  Ground state energy: {result.fun:.6f} Ha")
print(f"  Optimal parameters:  {result.x}")
print(f"  Function evaluations: {result.nfev}")

# ══════════════════════════════════════════
# PART 2: QAOA for Max-Cut (3 nodes)
# ══════════════════════════════════════════

# Graph: 0--1--2--0 (triangle)
# Cost Hamiltonian: C = 1/2 * (3I - Z₀Z₁ - Z₁Z₂ - Z₀Z₂)
maxcut_hamiltonian = SparsePauliOp.from_list([
    ("ZZI",  0.5),
    ("IZZ",  0.5),
    ("ZIZ",  0.5),
])

def qaoa_circuit(gamma: float, beta: float, p: int = 1) -> QuantumCircuit:
    """QAOA circuit for triangle Max-Cut, p layers."""
    n = 3
    qc = QuantumCircuit(n)

    # Initial state |+⟩⊗n
    qc.h(range(n))

    for layer in range(p):
        # Problem unitary: e^{-iγC}
        g = gamma[layer] if hasattr(gamma, '__len__') else gamma
        qc.rzz(2 * g, 0, 1)
        qc.rzz(2 * g, 1, 2)
        qc.rzz(2 * g, 0, 2)
        # Mixer unitary: e^{-iβB}
        b = beta[layer] if hasattr(beta, '__len__') else beta
        qc.rx(2 * b, range(n))

    return qc

def qaoa_cost(params):
    gamma, beta = params[0], params[1]
    qc = qaoa_circuit(gamma, beta)
    job = estimator.run([qc], [maxcut_hamiltonian])
    return -job.result().values[0]   # Negate: minimize = maximize cut

print("\n\nRunning QAOA (p=1) for triangle Max-Cut...")
qaoa_result = minimize(
    qaoa_cost,
    x0=[0.5, 0.5],
    method='COBYLA',
    options={'maxiter': 100}
)
print(f"QAOA Max-Cut value: {-qaoa_result.fun:.4f} (max possible = 2)")
print(f"Optimal γ={qaoa_result.x[0]:.4f}, β={qaoa_result.x[1]:.4f}")
```

---

## Real-World Applications & NISQ Limitations

### Applications

**Quantum Chemistry (VQE)**: VQE is the leading near-term approach for computing molecular ground-state energies beyond classical DFT accuracy. Demonstrated on IBM hardware for $H_2$ (2016, Kandala et al.), $LiH$, $BeH_2$, and $H_2O$. Future targets include FeMoco (nitrogen fixation catalyst) and transition metal complexes relevant to drug design.

**Combinatorial Optimization (QAOA)**: QAOA has been applied to portfolio optimization (Markowitz model as QUBO), vehicle routing, protein folding (lattice models), and logistics scheduling. Google's 53-qubit Sycamore processor ran QAOA circuits demonstrating quantum advantage claims (though contested classically).

**Quantum Machine Learning (QML)**: Parameterized quantum circuits serve as "quantum neural networks" — data is encoded into qubit states, trainable rotations applied, and measurement outcomes used for classification. Applied to HEP particle physics data, image classification, and finance fraud detection.

**Quantum Error Mitigation**: VQA structure allows zero-noise extrapolation (ZNE) and probabilistic error cancellation (PEC) to be applied to the cost function evaluation, effectively extending the coherent depth of NISQ devices.

**Quantum Approximate Linear Algebra**: Variational versions of the HHL algorithm (VQLS) solve linear systems without deep QPE circuits, trading precision for NISQ compatibility.

### NISQ Limitations

**Barren Plateaus**: The most fundamental challenge. For hardware-efficient ansätze with random initialization and $n \geq 20$ qubits, gradients vanish as $O(4^{-n})$. Even the best classical optimizer cannot escape this — the optimizer literally cannot detect which direction to move. Mitigation strategies include layer-by-layer training, parameter correlation analysis, and quantum natural gradient.

**Classical Optimizer Bottleneck**: The classical optimization loop often requires thousands to millions of cost function evaluations. Each evaluation requires running the quantum circuit and measuring enough shots ($\sim 10^3$–$10^4$) to estimate $\langle H \rangle$. Total runtime scales as $O(N_\text{eval} \times N_\text{shots} \times t_\text{circuit})$, often requiring hours of quantum processor time.

**Measurement Overhead**: Computing $E(\theta) = \sum_k h_k \langle P_k\rangle$ requires measuring each of the $L$ Pauli terms separately (or in commuting groups). For the FeMoco Hamiltonian, $L \sim 10^5$ — requiring a prohibitive number of circuit executions. Measurement grouping and classical shadow tomography reduce this but don't eliminate it.

**Local Minima**: The cost landscape $E(\theta)$ can have exponentially many local minima. Classical optimizers get trapped, and there is no known efficient quantum algorithm for escaping. Strategies like warm-starting from classical solutions (Hartree-Fock or mean-field) help in chemistry but not in general.

**No Provable Quantum Advantage**: Unlike Shor's or Grover's algorithms, VQAs have **no proven quantum advantage** for any problem. The best classical simulation of VQE ($n \leq 50$ qubits, shallow circuits) is computationally feasible on high-performance supercomputers, suggesting the quantum advantage may only emerge for large, deep circuits — exactly where NISQ devices fail.

---

## References

- Peruzzo, A., et al. (2014). A Variational Eigenvalue Solver on a Photonic Chip. *Nature Communications*, 5, 4213. https://doi.org/10.1038/ncomms5213
- Farhi, E., Goldstone, J., & Gutmann, S. (2014). A Quantum Approximate Optimization Algorithm. *arXiv:1411.4028*. https://arxiv.org/abs/1411.4028
- Cerezo, M., et al. (2021). Variational Quantum Algorithms. *Nature Reviews Physics*, 3, 625–644. https://doi.org/10.1038/s42254-021-00348-9
- McClean, J. R., et al. (2018). Barren Plateaus in Quantum Neural Network Training Landscapes. *Nature Communications*, 9, 4812. https://doi.org/10.1038/s41467-018-07090-4
- Kandala, A., et al. (2017). Hardware-Efficient Variational Quantum Eigensolver for Small Molecules and Quantum Magnets. *Nature*, 549, 242–246. https://doi.org/10.1038/nature23879
- [Qiskit Patterns: VQE Tutorial](https://docs.quantum.ibm.com/guides/variational-quantum-eigensolver)
- [Nature: Variational Quantum Algorithms (Review)](https://www.nature.com/articles/s42254-021-00348-9)
