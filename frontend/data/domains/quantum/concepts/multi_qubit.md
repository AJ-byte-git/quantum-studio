# Multi-Qubit Systems & Tensor Products

The true power of quantum computing emerges when we combine multiple qubits. The state space of a quantum system grows exponentially with the number of qubits.

## Tensor Products
The state of a multi-qubit system is the **tensor product** (denoted by $\otimes$) of the individual qubit states. 

### Two Qubits
If qubit 0 is in state $|\psi_0\rangle = \alpha_0|0\rangle + \beta_0|1\rangle$ and qubit 1 is in state $|\psi_1\rangle = \alpha_1|0\rangle + \beta_1|1\rangle$, the combined state is:
$$|\Psi\rangle = |\psi_1\rangle \otimes |\psi_0\rangle$$
$$|\Psi\rangle = \alpha_1\alpha_0|00\rangle + \alpha_1\beta_0|01\rangle + \beta_1\alpha_0|10\rangle + \beta_1\beta_0|11\rangle$$

## State Space Scaling
- **1 Qubit**: 2 complex amplitudes (1 independent parameter due to normalization).
- **2 Qubits**: 4 complex amplitudes ($2^2$).
- **$n$ Qubits**: $2^n$ complex amplitudes.

This exponential scaling means that simulating just 50 qubits requires about 16 petabytes of RAM (to store $2^{50}$ complex numbers), which is the limit of today's largest supercomputers. 

## Separable vs. Entangled States
- **Separable States**: A multi-qubit state that can be written as a product of individual qubit states (e.g., $|00\rangle$, $|++\rangle$).
- **Entangled States**: A state that **cannot** be factored into individual qubit states (e.g., the Bell state $\frac{1}{\sqrt{2}}(|00\rangle + |11\rangle)$). In an entangled system, the qubits share a collective identity.

## Qiskit Qubit Ordering (Little-Endian)
It is important to note that Qiskit (and some other frameworks) uses **little-endian** bit ordering.
In a bitstring $q_n...q_1q_0$, the qubit with index 0 is the **rightmost** (least significant) bit.
- Qubit 0: $q_0$
- Qubit 1: $q_1$
Example: $|10\rangle$ means Qubit 1 is in state $|1\rangle$ and Qubit 0 is in state $|0\rangle$.
