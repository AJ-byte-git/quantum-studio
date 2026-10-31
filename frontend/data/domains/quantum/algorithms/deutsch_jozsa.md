# Deutsch-Jozsa Algorithm

## Introduction / Conceptual Overview

The Deutsch-Jozsa algorithm, introduced by David Deutsch and Richard Jozsa in 1992, was the **first quantum algorithm proven to be exponentially faster than any possible deterministic classical algorithm** for a specific problem. While the problem itself is somewhat artificial (no known practical application), it is historically and pedagogically foundational because it gives a clean, provable separation between quantum and classical computational complexity.

**The Problem**: You are given a black-box function (oracle):
$$f: \{0,1\}^n \to \{0,1\}$$

You are promised that $f$ is either:
- **Constant**: $f(x) = 0$ for all $x$, or $f(x) = 1$ for all $x$
- **Balanced**: $f(x) = 0$ for exactly half the inputs and $f(x) = 1$ for the other half

**Determine which type $f$ is.**

| Algorithm | Queries Required |
|---|---|
| Classical (deterministic) | $2^{n-1} + 1$ (worst case) |
| Classical (randomized, high confidence) | $O(1)$ with small error probability |
| Quantum (Deutsch-Jozsa) | **1 query — exact, deterministic** |

The key insight is **quantum parallelism**: the algorithm queries the oracle on an exponential superposition of all inputs simultaneously, extracting global structure (constant vs. balanced) that requires many classical queries.

---

## Mathematical Formulation / Deep Dive

### Oracle Construction

The oracle $U_f$ is a unitary operator acting on $n+1$ qubits implementing the phase-kickback form:
$$U_f |x\rangle|y\rangle = |x\rangle|y \oplus f(x)\rangle$$

where $\oplus$ denotes XOR (addition mod 2), $x \in \{0,1\}^n$ is the query input, and $y \in \{0,1\}$ is an ancilla qubit.

When the ancilla is initialized in $|-\rangle = \frac{|0\rangle - |1\rangle}{\sqrt{2}}$, the oracle implements **phase kickback**:
$$U_f |x\rangle|-\rangle = U_f |x\rangle \cdot \frac{|0\rangle - |1\rangle}{\sqrt{2}} = (-1)^{f(x)}|x\rangle|-\rangle$$

The ancilla is unchanged, and the phase $(-1)^{f(x)}$ is "kicked back" into the query register.

### Full Algorithm Derivation

**Step 1**: Initialize to $|0\rangle^{\otimes n}|1\rangle$

**Step 2**: Apply $H^{\otimes n} \otimes H$ to all qubits:
$$|0\rangle^{\otimes n} \xrightarrow{H^{\otimes n}} \frac{1}{\sqrt{2^n}} \sum_{x=0}^{2^n-1} |x\rangle$$
$$|1\rangle \xrightarrow{H} |-\rangle = \frac{|0\rangle - |1\rangle}{\sqrt{2}}$$

Full state after Hadamard layer:
$$\frac{1}{\sqrt{2^n}} \sum_{x=0}^{2^n-1} |x\rangle \otimes |-\rangle$$

**Step 3**: Apply oracle $U_f$ (phase kickback form):
$$\frac{1}{\sqrt{2^n}} \sum_{x=0}^{2^n-1} (-1)^{f(x)}|x\rangle \otimes |-\rangle$$

**Step 4**: Apply $H^{\otimes n}$ to the query register. Using the identity:
$$H^{\otimes n}|x\rangle = \frac{1}{\sqrt{2^n}} \sum_{z=0}^{2^n-1} (-1)^{x \cdot z} |z\rangle$$

where $x \cdot z = \sum_i x_i z_i \pmod{2}$ is the bitwise dot product, the state becomes:

$$\frac{1}{2^n} \sum_{z=0}^{2^n-1} \left(\sum_{x=0}^{2^n-1} (-1)^{f(x) + x \cdot z}\right)|z\rangle \otimes |-\rangle$$

**Step 5**: Measure the query register. Examine the amplitude of $|0\rangle^{\otimes n}$ (i.e., $z = 0$):

$$A_0 = \frac{1}{2^n} \sum_{x=0}^{2^n-1} (-1)^{f(x)}$$

- If $f$ is **constant**: all $(-1)^{f(x)} = \pm 1$ (same sign) → $|A_0| = 1$ → **measuring $|0\rangle^n$ with probability 1**
- If $f$ is **balanced**: exactly half are $+1$ and half are $-1$ → $A_0 = 0$ → **probability of $|0\rangle^n$ is exactly 0**

Therefore:
- Measure all zeros $\Rightarrow$ **constant**
- Measure any non-zero string $\Rightarrow$ **balanced**

One query. Exact. Deterministic.

---

## Step-by-Step Walkthrough / Execution

### Concrete Example: $n = 2$, Balanced Function

Let $f(00)=0, f(01)=1, f(10)=1, f(11)=0$ (balanced).

**Initial**: $|00\rangle|1\rangle$

**After $H^{\otimes 3}$**: $\frac{1}{2}(|00\rangle + |01\rangle + |10\rangle + |11\rangle) \otimes |-\rangle$

**After oracle** (phases $+1,-1,-1,+1$ for $f=0,1,1,0$):
$$\frac{1}{2}(|00\rangle - |01\rangle - |10\rangle + |11\rangle) \otimes |-\rangle$$

**After $H^{\otimes 2}$ on query register**:

$$H^{\otimes 2} \cdot \frac{1}{2}(|00\rangle - |01\rangle - |10\rangle + |11\rangle)$$

Expanding using $H^{\otimes 2}|xy\rangle = \frac{1}{2}\sum_{z}(-1)^{x \cdot z_1 + y \cdot z_0}|z\rangle$:

The $|00\rangle$ amplitude is:
$$\frac{1}{4}[(+1)(+1-1-1+1)] = \frac{1}{4}[0] = 0$$

The state is orthogonal to $|00\rangle$ → measurement never gives `00` → **balanced** confirmed.

---

## Qiskit Code Example

```python
from qiskit import QuantumCircuit
from qiskit_aer import AerSimulator
import numpy as np

def constant_oracle(qc, n, value=0):
    """Constant oracle: f(x) = value for all x."""
    if value == 1:
        qc.x(n)   # Flip ancilla; f(x)=1 means y⊕1, i.e., flip the ancilla
    # value=0: do nothing

def balanced_oracle(qc, n):
    """
    Balanced oracle using a random bit string 's'.
    f(x) = 1 iff (x·s) mod 2 = 1, guaranteed balanced.
    """
    s = np.random.randint(1, 2**n)   # Random non-zero string
    s_bits = format(s, f'0{n}b')
    print(f"  Balanced oracle secret string s = {s_bits}")
    for i, bit in enumerate(reversed(s_bits)):
        if bit == '1':
            qc.cx(i, n)   # CNOT from qubit i to ancilla

def deutsch_jozsa(n, oracle_type='balanced'):
    """
    Builds and runs the Deutsch-Jozsa circuit on n input qubits.
    oracle_type: 'constant' or 'balanced'
    """
    qc = QuantumCircuit(n + 1, n)   # n query qubits + 1 ancilla, n classical bits

    # Step 1: Initialize ancilla to |1⟩
    qc.x(n)
    qc.barrier(label='Init |1⟩')

    # Step 2: Hadamard on all qubits (query + ancilla)
    for i in range(n + 1):
        qc.h(i)
    qc.barrier(label='Superposition')

    # Step 3: Apply oracle
    if oracle_type == 'constant':
        constant_oracle(qc, n, value=0)
    else:
        balanced_oracle(qc, n)
    qc.barrier(label='Oracle')

    # Step 4: Hadamard on query qubits only
    for i in range(n):
        qc.h(i)
    qc.barrier(label='Final H')

    # Step 5: Measure query register
    for i in range(n):
        qc.measure(i, i)

    return qc

# ── Run both cases ──
sim = AerSimulator()
n = 4

for oracle_type in ['constant', 'balanced']:
    print(f"\nOracle type: {oracle_type}")
    qc = deutsch_jozsa(n, oracle_type)
    job = sim.run(qc, shots=1024)
    counts = job.result().get_counts()
    result = max(counts, key=counts.get)

    if result == '0' * n:
        print(f"  Result: {result} → CONSTANT")
    else:
        print(f"  Result: {result} → BALANCED")

    print(f"  Counts: {counts}")
    print(f"  Circuit depth: {qc.depth()}")

# ── Visualize ──
qc_viz = deutsch_jozsa(3, 'balanced')
print(qc_viz.draw('text'))
```

---

## Real-World Applications & NISQ Limitations

### Significance and Applications

**Theoretical Foundation**: Deutsch-Jozsa established that quantum computers can solve certain problems with strictly fewer queries than any classical algorithm — a provable, exact quantum advantage. This motivated the query complexity model, which underpins Grover's and Simon's algorithms.

**Phase Kickback Technique**: The oracle structure here — using $|-\rangle$ as an ancilla to kick the function value into a phase — is reused in virtually every oracle-based quantum algorithm (Grover's, Simon's, Bernstein-Vazirani, Shor's). Mastering Deutsch-Jozsa teaches the most important primitive in quantum algorithm design.

**Bernstein-Vazirani Extension**: The closely related Bernstein-Vazirani algorithm uses the same circuit but solves the "find the secret string $s$ such that $f(x) = x \cdot s$" problem in 1 query vs. $n$ classical queries — another clean exponential separation.

**Simon's Problem**: Simon's algorithm (1994) extends this approach to a problem with *exponential* classical hardness (requiring $O(2^{n/2})$ classical queries) solvable in $O(n)$ quantum queries — directly inspiring Shor's factoring algorithm.

### NISQ Limitations

**Oracle Implementation Overhead**: On real hardware, the oracle $U_f$ must be compiled into native gates. For a general $n$-bit function, this compilation can require $O(2^n)$ gates — negating the query complexity advantage. The advantage is real only when the oracle has efficient structure (e.g., the balanced oracle via inner product shown above).

**Decoherence Scaling**: While the algorithm uses only 1 oracle query, the Hadamard layers act on all $n+1$ qubits simultaneously. For large $n$, the depth scales as $O(n)$ (due to the oracle) and error accumulates across all qubits. At current error rates, reliable execution is limited to $n \lesssim 5$–$10$ qubits.

**Lack of Practical Relevance**: The problem Deutsch-Jozsa solves has no known real-world application — no natural computational problem has the "guaranteed constant or balanced" structure. The algorithm is a proof of principle, not a practical tool. Grover's algorithm (unstructured search) and Shor's algorithm (factoring) are far more practically motivated.

---

## References

- Deutsch, D., & Jozsa, R. (1992). Rapid Solution of Problems by Quantum Computation. *Proceedings of the Royal Society A*, 439(1907), 553–558. https://doi.org/10.1098/rspa.1992.0167
- [Qiskit Textbook: Deutsch-Jozsa Algorithm](https://learning.quantum.ibm.com/course/basics-of-quantum-information/quantum-algorithms-for-query-problems#deutsch-jozsa-algorithm)
- Bernstein, E., & Vazirani, U. (1997). Quantum Complexity Theory. *SIAM Journal on Computing*, 26(5), 1411–1473. https://doi.org/10.1137/S0097539796300921
- Nielsen, M. A., & Chuang, I. L. (2010). *Quantum Computation and Quantum Information*, §1.4.3. Cambridge University Press.
- Cleve, R., et al. (1998). Quantum Algorithms Revisited. *Proceedings of the Royal Society A*, 454, 339–354. https://doi.org/10.1098/rspa.1998.0164
