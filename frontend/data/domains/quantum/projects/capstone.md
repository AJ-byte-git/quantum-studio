# Capstone Design Project

## Introduction / Conceptual Overview

The Capstone Design Project is the culminating experience of this quantum computing curriculum. It challenges you to integrate the full breadth of concepts covered — from quantum gates and circuits to algorithms, protocols, and hardware constraints — into a complete, independently designed quantum program.

You will select **one of three project tracks**, each targeting a different application domain: quantum simulation, quantum optimization, or quantum search. Each track has a defined problem scope, deliverables, rubric, and suggested extensions for advanced learners.

The capstone is intentionally open-ended within each track. There is no single correct implementation. You are expected to make and justify architectural decisions: choice of ansatz, oracle design, error mitigation strategy, and classical post-processing. The goal is not just to produce correct output — it is to **reason like a quantum engineer**.

---

## Project Tracks

### Track A — Quantum Chemistry Simulation (VQE)
**Simulate the ground state energy of a small molecule using the Variational Quantum Eigensolver.**

### Track B — Combinatorial Optimization (QAOA)
**Solve a Max-Cut or portfolio optimization problem on a weighted graph using QAOA.**

### Track C — Quantum Search with Oracle Design (Grover's)
**Design a structured oracle for a real constraint satisfaction problem and apply Grover's algorithm.**

---

## Mathematical Formulation / Deep Dive

### Track A: VQE for Molecular Ground State

The molecular electronic Hamiltonian in second quantization is:
$$H = \sum_{pq} h_{pq} a_p^\dagger a_q + \frac{1}{2}\sum_{pqrs} h_{pqrs} a_p^\dagger a_q^\dagger a_r a_s$$

The one- and two-electron integrals $h_{pq}$ and $h_{pqrs}$ are computed classically via Hartree-Fock. Using the Jordan-Wigner transformation:
$$a_j \to \frac{1}{2}\left(\prod_{k<j} Z_k\right)(X_j - iY_j)$$

the Hamiltonian maps to a sum of Pauli strings $H = \sum_k c_k P_k$.

The VQE objective is:
$$E_0 \approx \min_\theta \langle\psi(\theta)|H|\psi(\theta)\rangle = \min_\theta \sum_k c_k \langle P_k\rangle_\theta$$

**Suggested molecules** (ordered by difficulty):

| Molecule | Spin-orbitals | Qubits (JW) | Classical $E_0$ (Ha) | Notes |
|---|---|---|---|---|
| $H_2$ | 4 | 2 (after freeze) | $-1.137$ | Beginner |
| $LiH$ | 12 | 4 (after freeze) | $-7.882$ | Intermediate |
| $H_2O$ | 14 | 6 (after freeze) | $-75.013$ | Advanced |
| $N_2$ | 20 | 8 (after freeze) | $-108.954$ | Expert |

**UCCSD Ansatz** (chemically motivated):
$$|\psi_{UCCSD}\rangle = e^{T_1 + T_2 - T_1^\dagger - T_2^\dagger}|\psi_{HF}\rangle$$

where the single and double excitation operators are:
$$T_1 = \sum_{ia} t_i^a a_a^\dagger a_i, \qquad T_2 = \sum_{ijab} t_{ij}^{ab} a_a^\dagger a_b^\dagger a_i a_j$$

---

### Track B: QAOA for Weighted Max-Cut

Given a weighted graph $G = (V, E, w)$, the Max-Cut problem seeks a partition $S, \bar{S}$ of vertices that maximizes:
$$C(z) = \sum_{(i,j)\in E} w_{ij}\frac{1 - z_i z_j}{2}, \quad z_i \in \{-1, +1\}$$

Encoded as an Ising Hamiltonian ($z_i \to Z_i$):
$$C = \frac{1}{2}\sum_{(i,j)\in E} w_{ij}(I - Z_i Z_j)$$

The QAOA circuit of depth $p$ is:
$$|\vec\gamma,\vec\beta\rangle = \prod_{k=1}^p e^{-i\beta_k B} e^{-i\gamma_k C} |+\rangle^{\otimes n}$$

where $B = \sum_i X_i$ is the mixer Hamiltonian.

**Theoretical guarantees** (Farhi et al. 2014):
- $p=1$: approximation ratio $\geq 0.6924$ for unweighted Max-Cut
- $p \to \infty$: converges to optimal solution
- $p$ polynomial in $n$: expected to give polynomial speedup (unproven)

**Portfolio Optimization formulation**: Given $n$ assets with expected returns $\mu_i$ and covariance $\sigma_{ij}$, select a portfolio $x_i \in \{0,1\}$ that maximizes:
$$\text{Sharpe ratio} \approx \mu^T x - q \cdot x^T \Sigma x - \lambda\left(\sum_i x_i - B\right)^2$$

where $q$ is risk aversion and $B$ is budget (number of assets to hold). Rewrite as a QUBO and map to a quantum circuit.

---

### Track C: Grover's Search with Constraint Oracle

Design an oracle for a **constraint satisfaction problem (CSP)**:

**3-Coloring on $k$ nodes**: Given a graph $G$, is there an assignment of 3 colors such that no two adjacent nodes share a color?

Encode: 2 bits per node → $n = 2k$ total qubits. Color $c_i \in \{00, 01, 10\}$ for red/green/blue (color `11` is invalid).

The oracle $U_f$ must:
1. Compute validity of each edge (adjacent nodes have different colors)
2. Combine all edge checks into a single phase flip
3. Uncompute auxiliary qubits (no garbage)

**Oracle structure** (ancilla-based, uncomputed):
```
|x⟩ ─────────────────────────────────────────── |x⟩
|0⟩aux ── [compute f(x)] ── |f(x)⟩ ── [uncompute] ── |0⟩aux
|−⟩ ───────────────────── [phase flip if f(x)=1] ─── |−⟩
```

Using phase kickback, the ancilla-computed result kicks a $(-1)^{f(x)}$ phase back to $|x\rangle$.

**Optimal iterations**:
$$k_\text{opt} = \left\lfloor\frac{\pi}{4}\sqrt{\frac{N}{M}}\right\rfloor, \quad N = 3^k \text{ (valid colorings only)}, \quad M = \text{number of valid colorings}$$

---

## Step-by-Step Walkthrough / Execution

### Track A: Full VQE Pipeline

```
1. Choose molecule and basis set
   └── Input: molecule geometry (bond length/angle)
   └── Output: one- and two-electron integrals h_pq, h_pqrs

2. Map to qubit Hamiltonian
   └── Apply Jordan-Wigner or Bravyi-Kitaev transform
   └── Output: SparsePauliOp H with L Pauli terms

3. Choose and build ansatz
   └── UCCSD (accurate, deep) or HEA (shallow, less accurate)
   └── Count parameters: UCCSD has O(n^4) for doubles

4. Initialize parameters
   └── Option A: Random initialization
   └── Option B: MP2 amplitudes (warm start, avoids barren plateau)

5. Evaluate cost function
   └── Run circuit on simulator/hardware
   └── Measure each Pauli term and weight by coefficient
   └── Return E(θ) = Σ_k c_k ⟨P_k⟩

6. Classical optimization
   └── COBYLA: gradient-free, noisy-robust
   └── BFGS: gradient-based, faster convergence on simulators
   └── SPSA: finite-difference gradient, hardware-efficient

7. Convergence check
   └── |ΔE| < 10^{-6} Ha for simulation
   └── Track energy landscape for barren plateau detection

8. Post-processing
   └── Compare to FCI (Full Configuration Interaction) benchmark
   └── Compute dissociation curve (energy vs. bond length)
   └── Report chemical accuracy: |E_VQE - E_FCI| < 1.6×10^{-3} Ha
```

### Track B: QAOA Pipeline

```
1. Define graph G = (V, E, w)
   └── Minimum: 5-node weighted random graph
   └── Benchmark: 10-node Erdos-Renyi G(10, 0.5)

2. Build cost Hamiltonian C
   └── One ZZ term per edge, weighted by w_ij
   └── Verify: eigenvalue spectrum matches classical cut values

3. Build QAOA circuit for depth p
   └── p=1: baseline
   └── p=3: reasonable NISQ target

4. Optimize parameters (γ, β)
   └── Grid search for p=1 as initialization
   └── COBYLA or Nelder-Mead for p>1

5. Sample and decode
   └── Run circuit with many shots
   └── Take the bitstring with highest probability
   └── Compute actual cut value C(z*)

6. Benchmark
   └── Compare to: random (50%), greedy, Goemans-Williamson (87.8%)
   └── Plot approximation ratio vs. p
   └── Analyze: does higher p help on your graph?

7. Extensions
   └── Warm-starting from classical relaxation
   └── Recursive QAOA (RQAOA)
   └── Test on real IBM hardware (5–7 node graphs)
```

### Track C: Grover's Oracle Pipeline

```
1. Formalize the CSP
   └── Choose: 3-coloring, subset sum, or Sudoku (2×2)
   └── Determine encoding: bits per variable, total qubits n

2. Design the oracle circuit
   └── Phase 1: Compute constraint checks into ancillas
   └── Phase 2: Multi-controlled phase flip (Toffoli tree)
   └── Phase 3: Uncompute ancillas (mirror of Phase 1)
   └── Verify: U_f|x⟩|0⟩ = (-1)^{f(x)}|x⟩|0⟩

3. Verify oracle correctness
   └── Test all basis states classically
   └── Check: f(valid)=1, f(invalid)=0

4. Determine M (number of solutions)
   └── Count classically for verification
   └── Optional: implement quantum counting via QPE

5. Build Grover circuit
   └── H^n for superposition
   └── k_opt = floor(π/4 * sqrt(N/M)) iterations
   └── Each: oracle + diffusion operator

6. Simulate and verify
   └── Run with shots, check marked states are amplified
   └── Plot probability vs. iteration count (should peak at k_opt)

7. Analyze Tradeoffs
   └── Gate count, depth, ancilla count
   └── NISQ feasibility: can this run on 5-qubit IBM device?
```

---

## Qiskit Code Example

```python
# ══════════════════════════════════════════════════════
# TRACK A: VQE for H₂ with dissociation curve
# ══════════════════════════════════════════════════════
from qiskit_nature.second_q.drivers import PySCFDriver
from qiskit_nature.second_q.mappers import JordanWignerMapper, BravyiKitaevMapper
from qiskit_nature.second_q.circuit.library import UCCSD, HartreeFock
from qiskit.primitives import StatevectorEstimator
from qiskit_algorithms import VQE, NumPyMinimumEigensolver
from qiskit_algorithms.optimizers import COBYLA, SPSA, SLSQP
from qiskit import QuantumCircuit
import numpy as np
import matplotlib.pyplot as plt

def compute_h2_energy(bond_length: float, mapper_type: str = 'jw') -> dict:
    """
    Compute H₂ ground state energy at a given bond length using VQE.
    Returns dict with VQE and exact energies.
    """
    # Step 1: Electronic structure problem
    driver = PySCFDriver(
        atom=f"H 0 0 0; H 0 0 {bond_length}",
        basis="sto3g"
    )
    problem = driver.run()

    # Step 2: Map to qubits
    if mapper_type == 'jw':
        mapper = JordanWignerMapper()
    else:
        mapper = BravyiKitaevMapper()

    qubit_op = mapper.map(problem.second_q_ops()[0])

    # Step 3: Reference state (Hartree-Fock)
    num_particles = problem.num_particles
    num_spatial_orbs = problem.num_spatial_orbitals

    hf_state = HartreeFock(
        num_spatial_orbs,
        num_particles,
        mapper
    )

    # Step 4: UCCSD ansatz (chemically motivated)
    ansatz = UCCSD(
        num_spatial_orbs,
        num_particles,
        mapper,
        initial_state=hf_state
    )

    # Step 5: Run VQE
    estimator = StatevectorEstimator()
    optimizer = COBYLA(maxiter=500)
    vqe = VQE(estimator, ansatz, optimizer)
    vqe_result = vqe.compute_minimum_eigenvalue(qubit_op)

    # Step 6: Exact solution for comparison
    exact_solver = NumPyMinimumEigensolver()
    exact_result = exact_solver.compute_minimum_eigenvalue(qubit_op)

    # Nuclear repulsion correction
    nuclear_repulsion = problem.nuclear_repulsion_energy

    return {
        'bond_length': bond_length,
        'vqe_energy': vqe_result.eigenvalue.real + nuclear_repulsion,
        'exact_energy': exact_result.eigenvalue.real + nuclear_repulsion,
        'error_ha': abs(vqe_result.eigenvalue.real - exact_result.eigenvalue.real),
        'num_params': ansatz.num_parameters,
        'num_qubits': ansatz.num_qubits
    }

# Dissociation curve
bond_lengths = np.arange(0.4, 3.0, 0.2)
results = [compute_h2_energy(r) for r in bond_lengths]

print("H₂ Dissociation Curve:")
print(f"{'R (Å)':8s} {'VQE (Ha)':12s} {'Exact (Ha)':12s} {'Error (Ha)':12s}")
for r in results:
    chemical_accuracy = "✓" if r['error_ha'] < 1.6e-3 else "✗"
    print(f"{r['bond_length']:.2f}     {r['vqe_energy']:12.6f}  {r['exact_energy']:12.6f}"
          f"  {r['error_ha']:.2e} {chemical_accuracy}")


# ══════════════════════════════════════════════════════
# TRACK B: QAOA for Weighted Max-Cut (5 nodes)
# ══════════════════════════════════════════════════════
from qiskit.quantum_info import SparsePauliOp
from qiskit_aer.primitives import Estimator as AerEstimator
from scipy.optimize import minimize

def weighted_maxcut_hamiltonian(edges: list, weights: list, n: int) -> SparsePauliOp:
    """Build the Max-Cut cost Hamiltonian as a SparsePauliOp."""
    pauli_list = []
    for (i, j), w in zip(edges, weights):
        # Term: w/2 * (I - Z_i Z_j)
        # ZZ term: -w/2
        zz = ['I'] * n
        zz[i] = 'Z'
        zz[j] = 'Z'
        pauli_list.append((''.join(reversed(zz)), -w / 2))
        # Constant w/2 added globally
    total_weight = sum(weights)
    pauli_list.append(('I' * n, total_weight / 2))
    return SparsePauliOp.from_list(pauli_list)

def qaoa_layer(qc: QuantumCircuit, gamma: float, beta: float,
               edges: list, weights: list):
    """Add one QAOA layer (problem + mixer) to the circuit."""
    n = qc.num_qubits
    # Problem unitary
    for (i, j), w in zip(edges, weights):
        qc.rzz(2 * gamma * w, i, j)
    # Mixer unitary
    for i in range(n):
        qc.rx(2 * beta, i)

def run_qaoa(n: int, edges: list, weights: list, p: int = 2):
    """Run QAOA with p layers for Max-Cut."""
    cost_hamiltonian = weighted_maxcut_hamiltonian(edges, weights, n)
    estimator = AerEstimator()

    def cost(params):
        gammas = params[:p]
        betas = params[p:]
        qc = QuantumCircuit(n)
        qc.h(range(n))
        for k in range(p):
            qaoa_layer(qc, gammas[k], betas[k], edges, weights)
        job = estimator.run([qc], [cost_hamiltonian])
        return -job.result().values[0]   # Negate to maximize

    # Optimize
    x0 = np.random.uniform(0, np.pi, 2 * p)
    result = minimize(cost, x0, method='COBYLA', options={'maxiter': 300})
    return result, cost_hamiltonian

# 5-node random weighted graph
np.random.seed(0)
n_nodes = 5
edges = [(0,1),(0,2),(1,3),(2,3),(3,4),(1,4)]
weights = [0.8, 1.2, 0.5, 0.9, 1.1, 0.7]

print("\n\nQAOA Max-Cut (5 nodes, 6 weighted edges):")
for p in [1, 2, 3]:
    result, H = run_qaoa(n_nodes, edges, weights, p=p)
    max_cut_value = -result.fun
    max_possible = sum(weights)
    ratio = max_cut_value / max_possible
    print(f"  p={p}: expected cut = {max_cut_value:.4f} / {max_possible:.1f} "
          f"(approx ratio = {ratio:.4f})")


# ══════════════════════════════════════════════════════
# TRACK C: Grover's for 2×2 Sudoku
# ══════════════════════════════════════════════════════
# Encode a 2×2 Sudoku where each cell has value 1 or 2 (1 bit each = 4 qubits)
# Constraints: rows, columns, and no repeated values

def sudoku_oracle(qc: QuantumCircuit, cell_qubits: list, ancilla: int):
    """
    Oracle for 2x2 Sudoku (values 0 or 1 per cell):
    Grid:   q0 q1
            q2 q3
    Valid: rows and columns each have both values (one 0, one 1).
    This means: row0: q0 XOR q1 = 1, row1: q2 XOR q3 = 1,
                col0: q0 XOR q2 = 1, col1: q1 XOR q3 = 1
    Solutions: checkerboard patterns (2 solutions out of 16)
    """
    q = cell_qubits
    anc = ancilla

    # Compute: valid iff all 4 XOR constraints are satisfied
    # We use ancilla to track total validity via a multi-controlled flip
    # For simplicity: use direct phase oracle on known solutions

    # The two valid configurations are: 0101 and 1010 (in q0q1q2q3 order)
    # Oracle flips phase of these states

    # Phase flip for |0101⟩
    qc.x(q[0]); qc.x(q[2])
    qc.h(q[3])
    qc.mcx([q[0], q[1], q[2]], q[3])
    qc.h(q[3])
    qc.x(q[0]); qc.x(q[2])

    # Phase flip for |1010⟩
    qc.x(q[1]); qc.x(q[3])
    qc.h(q[3])
    qc.mcx([q[0], q[1], q[2]], q[3])
    qc.h(q[3])
    qc.x(q[1]); qc.x(q[3])

def grover_diffusion(qc: QuantumCircuit, qubits: list):
    """Standard Grover diffusion operator."""
    n = len(qubits)
    qc.h(qubits)
    qc.x(qubits)
    qc.h(qubits[-1])
    qc.mcx(qubits[:-1], qubits[-1])
    qc.h(qubits[-1])
    qc.x(qubits)
    qc.h(qubits)

# Build Grover circuit for Sudoku
n_cells = 4   # 2×2 grid, 1 bit per cell
N = 2 ** n_cells   # 16 states
M = 2              # 2 solutions

k_opt = max(1, int(np.floor(np.pi / 4 * np.sqrt(N / M))))
print(f"\n\nGrover's Sudoku Search: N={N}, M={M}, k_opt={k_opt}")

from qiskit import QuantumCircuit, ClassicalRegister
from qiskit_aer import AerSimulator

qc_sudoku = QuantumCircuit(n_cells, n_cells)
cells = list(range(n_cells))

# Initial superposition
qc_sudoku.h(cells)

# Grover iterations
for iteration in range(k_opt):
    sudoku_oracle(qc_sudoku, cells, ancilla=None)
    qc_sudoku.barrier(label=f'Oracle #{iteration+1}')
    grover_diffusion(qc_sudoku, cells)
    qc_sudoku.barrier(label=f'Diffusion #{iteration+1}')

qc_sudoku.measure(cells, range(n_cells))

sim = AerSimulator()
job = sim.run(qc_sudoku, shots=4096)
counts = job.result().get_counts()

print(f"{'State':8s} {'Shots':8s} {'Probability':12s} {'Valid?':8s}")
valid_states = {'0101', '1010'}
for state, count in sorted(counts.items(), key=lambda x: -x[1])[:6]:
    prob = count / 4096
    valid = "✓ SOLUTION" if state in valid_states else ""
    print(f"|{state}⟩   {count:6d}   {prob:.4f}       {valid}")
```

---

## Real-World Applications & NISQ Limitations

### Track A (VQE) — Real-World Impact
VQE is the leading near-term quantum chemistry algorithm. IBM demonstrated VQE for $H_2$ in 2017, achieving sub-chemical-accuracy results on real hardware. Near-term milestones include accurate simulation of FeMoco (the active site of nitrogenase, relevant to nitrogen fixation) and cytochrome P450 (relevant to drug metabolism). Chemical accuracy in these systems would directly impact fertilizer production efficiency (currently using 2% of global energy via the Haber-Bosch process) and pharmaceutical design.

**NISQ Challenges**: UCCSD circuits for $H_2O$ (6 qubits) have depth ~300 in hardware-native gates — near the coherence limit on IBM devices. Measurement overhead (many Pauli terms) requires thousands of circuit executions per optimization step. Barren plateaus afflict random initializations for $n > 10$.

### Track B (QAOA) — Real-World Impact
QAOA has been applied to financial portfolio optimization (JPMorgan), logistics (Volkswagen, D-Wave), and network scheduling. Google's team showed quantum supremacy claims on Sycamore using random circuit sampling, motivating further QAOA research. Recent work (2023) shows that for certain graph families, QAOA at finite depth $p$ matches or beats classical greedy algorithms.

**NISQ Challenges**: For large graphs ($n > 100$), QAOA requires $O(n)$ two-qubit gates per layer — accumulating significant noise. The optimization landscape for $p > 3$ has many local minima and requires careful initialization (e.g., using results from smaller graphs via QAOA warm-starting). No rigorous quantum advantage has been proven for QAOA on practically relevant problem sizes.

### Track C (Grover's) — Real-World Impact
Grover's oracle-based search underpins quantum speedups for NP-hard problems, SAT solving, and cryptanalysis. The NSA has recommended post-quantum key lengths specifically because of Grover's quadratic speedup on brute-force key search. For 3-coloring on sparse graphs (social networks, register allocation), Grover's provides a $\sqrt{3^n}$ search space reduction.

**NISQ Challenges**: The oracle for real CSPs requires deep Toffoli-tree circuits. A Toffoli gate decomposes into 6 CNOTs; for a 50-constraint CSP, the oracle may need hundreds of Toffoli gates — making coherent execution infeasible on current hardware. Ancilla requirements (for uncomputation) also multiply qubit counts.

---

## Deliverables & Rubric

### Minimum Deliverables (All Tracks)
- Working Qiskit implementation runnable on `AerSimulator`
- Correctness verification against a classical benchmark
- Written report: problem formulation, circuit design decisions, results analysis
- At least one convergence/performance plot

### Rubric

| Criterion | Points | Description |
|---|---|---|
| **Correctness** | 25 | Output matches classical solution within specified tolerance |
| **Circuit Design** | 20 | Ansatz/oracle justified; gate choices explained; depth analyzed |
| **NISQ Awareness** | 15 | Discusses decoherence, gate fidelity, and mitigation strategies |
| **Classical Benchmark** | 15 | Compares quantum result to a classical reference (exact or heuristic) |
| **Code Quality** | 10 | Readable, modular, documented code with clear variable names |
| **Written Report** | 15 | Clear explanation of all design choices; mathematical derivations correct |
| **Extension (bonus)** | +10 | Real hardware run, higher molecule, larger graph, quantum counting |

### Track-Specific Extensions

**Track A — Advanced**:
- Compute the full dissociation curve ($E$ vs. bond length) for $H_2$ or $LiH$
- Compare JW vs. Bravyi-Kitaev encodings (qubit count, gate depth, accuracy)
- Add zero-noise extrapolation (ZNE) for error mitigation on real hardware
- Implement a hardware-efficient ansatz and compare accuracy vs. UCCSD

**Track B — Advanced**:
- Implement Recursive QAOA (RQAOA) and compare to vanilla QAOA
- Apply QAOA to portfolio optimization with a real market dataset (Yahoo Finance)
- Warm-start QAOA from the Goemans-Williamson SDP relaxation
- Analyze how approximation ratio scales with $p$ (depth) empirically

**Track C — Advanced**:
- Implement quantum counting (QPE + Grover oracle) to estimate $M$ before searching
- Design an oracle for Exact Cover or Graph Isomorphism
- Analyze Trotter error in oracle uncomputation
- Implement iterative Grover's with exponential search for unknown $M$

---

## References

### Track A
- Peruzzo, A., et al. (2014). A Variational Eigenvalue Solver on a Photonic Chip. *Nature Communications*, 5, 4213. https://doi.org/10.1038/ncomms5213
- Kandala, A., et al. (2017). Hardware-Efficient Variational Quantum Eigensolver for Small Molecules. *Nature*, 549, 242–246. https://doi.org/10.1038/nature23879
- [Qiskit Nature: VQE Tutorial](https://qiskit-community.github.io/qiskit-nature/tutorials/01_electronic_structure.html)

### Track B
- Farhi, E., Goldstone, J., & Gutmann, S. (2014). A Quantum Approximate Optimization Algorithm. *arXiv:1411.4028*. https://arxiv.org/abs/1411.4028
- Zhou, L., et al. (2020). Quantum Approximate Optimization Algorithm: Performance, Mechanism, and Implementation. *Physical Review X*, 10, 021067.
- [Qiskit: QAOA Tutorial](https://learning.quantum.ibm.com/tutorial/quantum-approximate-optimization-algorithm)

### Track C
- Grover, L. K. (1996). A Fast Quantum Mechanical Algorithm for Database Search. *Proceedings of STOC '96*.
- [Qiskit: Grover's Algorithm](https://learning.quantum.ibm.com/course/fundamentals-of-quantum-algorithms/grovers-algorithm)
- Cerf, N., et al. (2000). Nested Quantum Search and NP-Complete Problems. *Physical Review A*, 61, 032303.

### General
- Nielsen, M. A., & Chuang, I. L. (2010). *Quantum Computation and Quantum Information*. Cambridge University Press.
- Preskill, J. (2018). Quantum Computing in the NISQ Era and Beyond. *Quantum*, 2, 79. https://doi.org/10.22331/q-2018-08-06-79
- [IBM Quantum Learning](https://learning.quantum.ibm.com)
