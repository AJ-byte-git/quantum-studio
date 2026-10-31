# Superdense Coding

## Introduction / Conceptual Overview

Superdense coding is a quantum communication protocol that allows a sender (Alice) to transmit **two classical bits** of information to a receiver (Bob) by sending only **one qubit**, provided they share a pre-distributed entangled Bell pair. It is the communication-theoretic dual of quantum teleportation:

| Protocol | Resource Used | What's Sent | Information Transmitted |
|---|---|---|---|
| Teleportation | Bell pair + 2 classical bits | 1 qubit | 1 qubit of quantum state |
| Superdense Coding | Bell pair + 1 qubit | 1 qubit | 2 classical bits |

This protocol saturates the **Holevo bound**: the maximum classical information encodable in a single qubit (without entanglement) is 1 bit. Sharing entanglement doubles this capacity to 2 bits per qubit — a provably optimal use of the quantum channel.

Superdense coding has practical relevance for:
- **Quantum key distribution** and secure classical communication over quantum channels
- **Quantum channel capacity** theory (the "quantum channel capacity" $Q$ vs. "entanglement-assisted capacity" $C_E = 2Q$)
- **Distributed quantum protocols** where quantum bandwidth is expensive

---

## Mathematical Formulation / Deep Dive

### The Shared Resource: Bell Pairs

Alice and Bob begin by sharing the Bell state:
$$|\Phi^+\rangle_{AB} = \frac{|00\rangle + |11\rangle}{\sqrt{2}}$$

This pair can be prepared in advance by any third party (or one of them) and distributed. Alice holds qubit $A$, Bob holds qubit $B$.

### Encoding: Alice's Local Operations

Alice encodes 2 bits $\{b_0, b_1\} \in \{00, 01, 10, 11\}$ by applying one of four Pauli gates **only to her qubit $A$**. No gate touches Bob's qubit:

| Bits to Send | Gate Applied | Resulting Bell State | State |
|---|---|---|---|
| $00$ | $I$ | $\|\Phi^+\rangle$ | $(|00\rangle + |11\rangle)/\sqrt{2}$ |
| $01$ | $Z$ | $\|\Phi^-\rangle$ | $(|00\rangle - |11\rangle)/\sqrt{2}$ |
| $10$ | $X$ | $\|\Psi^+\rangle$ | $(|01\rangle + |10\rangle)/\sqrt{2}$ |
| $11$ | $iY = XZ$ | $\|\Psi^-\rangle$ | $(|01\rangle - |10\rangle)/\sqrt{2}$ |

**Why this works**: The four Bell states are **orthogonal** — they form a complete orthonormal basis for the 2-qubit Hilbert space $\mathbb{C}^4$. Since they are perfectly distinguishable by measurement, all 4 encodings carry distinct, recoverable information.

**Explicit derivation for $b_0 b_1 = 10$ (X gate)**:
$$X \otimes I \cdot |\Phi^+\rangle = X \otimes I \cdot \frac{|00\rangle + |11\rangle}{\sqrt{2}} = \frac{X|0\rangle|0\rangle + X|1\rangle|1\rangle}{\sqrt{2}} = \frac{|10\rangle + |01\rangle}{\sqrt{2}} = |\Psi^+\rangle$$

### Transmission: One Qubit

Alice sends her qubit $A$ to Bob over the quantum channel. At this point Bob holds **both qubits** of the Bell pair.

### Decoding: Bob's Bell Measurement

Bob performs a **Bell measurement** — equivalent to applying CNOT (control $A$, target $B$) followed by $H$ on qubit $A$, then measuring both in the computational basis:

| Received State | After CNOT | After $H \otimes I$ | Measurement |
|---|---|---|---|
| $\|\Phi^+\rangle$ | $(|00\rangle + |11\rangle)/\sqrt{2}$ | $|00\rangle$ | `00` |
| $\|\Phi^-\rangle$ | $(|00\rangle - |11\rangle)/\sqrt{2}$ | $|10\rangle$ | `10` → reads as `01`* |
| $\|\Psi^+\rangle$ | $(|01\rangle + |10\rangle)/\sqrt{2}$ | $|01\rangle$ | `01` → reads as `10`* |
| $\|\Psi^-\rangle$ | $(|01\rangle - |10\rangle)/\sqrt{2}$ | $|11\rangle$ | `11` |

*Bit ordering depends on qubit labeling convention; in Qiskit (little-endian), swap accordingly.

The measurement outcome directly encodes Alice's 2-bit message — a **deterministic** decoding with zero error in the ideal case.

### Information-Theoretic Perspective

Without entanglement, the **Holevo bound** limits the classical capacity of a qubit channel to:
$$\chi = S(\rho) - \sum_x p_x S(\rho_x) \leq 1 \text{ bit}$$

With a shared maximally entangled state, the **entanglement-assisted classical capacity** is:
$$C_E = \log_2 d + \chi = 2 \text{ bits per qubit}$$

where $d = 2$ is the qubit dimension. Superdense coding achieves this theoretical maximum.

---

## Step-by-Step Walkthrough / Execution

### Protocol Trace for Message `10`

**Initial state** (shared Bell pair):
$$|\Phi^+\rangle = \frac{|00\rangle + |11\rangle}{\sqrt{2}}$$

**Step 1**: Alice applies $X$ to her qubit (encoding `10`):
$$X \otimes I \cdot |\Phi^+\rangle = \frac{|10\rangle + |01\rangle}{\sqrt{2}} = |\Psi^+\rangle$$

**Step 2**: Alice sends her qubit to Bob.

**Step 3**: Bob applies CNOT (qubit $A$ = control, qubit $B$ = target) to $|\Psi^+\rangle$:
$$\text{CNOT} \cdot \frac{|10\rangle + |01\rangle}{\sqrt{2}} = \frac{|11\rangle + |01\rangle}{\sqrt{2}} = \frac{|1\rangle + |0\rangle}{\sqrt{2}} \otimes |1\rangle = |+\rangle|1\rangle$$

**Step 4**: Bob applies $H$ to qubit $A$:
$$H \otimes I \cdot |+\rangle|1\rangle = |0\rangle|1\rangle = |01\rangle$$

**Step 5**: Bob measures and reads `01` (in the order $q_A q_B$), recovering the bits `10` (first bit = $q_A$, second = $q_B$ → message is `10`).

---

## Qiskit Code Example

```python
from qiskit import QuantumCircuit, QuantumRegister, ClassicalRegister
from qiskit_aer import AerSimulator

def superdense_coding(message: str) -> QuantumCircuit:
    """
    Encodes and decodes a 2-bit message using superdense coding.
    message: one of '00', '01', '10', '11'
    Qubit layout: q0 = Alice's qubit, q1 = Bob's qubit
    """
    assert message in ('00', '01', '10', '11'), "Message must be 2 bits"

    qr = QuantumRegister(2, 'q')
    cr = ClassicalRegister(2, 'c')
    qc = QuantumCircuit(qr, cr)

    # ── Step 1: Create Bell pair (Alice=q0, Bob=q1) ──
    qc.h(qr[0])
    qc.cx(qr[0], qr[1])
    qc.barrier(label='Bell Pair Shared')

    # ── Step 2: Alice encodes her 2-bit message ──
    b1, b0 = message[0], message[1]   # b1 = first bit, b0 = second bit
    if b0 == '1':
        qc.z(qr[0])   # Z gate for second bit = 1
    if b1 == '1':
        qc.x(qr[0])   # X gate for first bit = 1
    qc.barrier(label=f'Alice Encodes {message}')

    # ── Step 3: Alice sends q0 to Bob ──
    # (transmission is implicit — no gate needed in circuit model)

    # ── Step 4: Bob performs Bell measurement ──
    qc.cx(qr[0], qr[1])   # CNOT to disentangle
    qc.h(qr[0])            # Hadamard to rotate back
    qc.barrier(label="Bob's Bell Measurement")

    # ── Step 5: Measure ──
    qc.measure(qr[0], cr[1])   # q0 → c1 (most significant bit)
    qc.measure(qr[1], cr[0])   # q1 → c0 (least significant bit)

    return qc

# ── Test all 4 messages ──
sim = AerSimulator()
messages = ['00', '01', '10', '11']

for msg in messages:
    qc = superdense_coding(msg)
    job = sim.run(qc, shots=1024)
    counts = job.result().get_counts()
    received = max(counts, key=counts.get)
    print(f"Sent: {msg} | Received: {received} | Correct: {msg == received}")

# ── Visualize one circuit ──
qc_demo = superdense_coding('10')
print(qc_demo.draw('text'))

# ── Compare with classical channel ──
print("\n--- Channel Capacity Comparison ---")
print(f"Classical qubit channel (no entanglement): 1 bit per qubit")
print(f"Entanglement-assisted channel (superdense): 2 bits per qubit")
print(f"Quantum advantage factor: 2x")
```

---

## Real-World Applications & NISQ Limitations

### Applications

**Quantum Key Distribution (QKD)**: Superdense coding can serve as a high-throughput classical channel within a QKD session, doubling the secret key bit rate over a quantum link without additional photon transmission.

**Quantum Communication Networks**: In quantum networks where qubit transmission is the bottleneck (e.g., optical fiber loss, satellite uplink constraints), superdense coding doubles the effective classical bandwidth per transmitted qubit at the cost of pre-distributed entanglement.

**Quantum Channel Capacity Research**: Superdense coding is a cornerstone result in quantum Shannon theory, proving that entanglement fundamentally changes channel capacity. It inspired the development of entanglement-assisted quantum error correcting codes (EAQECCs).

**Quantum Radar and Sensing**: Bennett and Wiesner's result motivates entanglement-assisted sensing protocols where pre-shared entanglement improves classical parameter estimation beyond classical limits.

### NISQ Limitations

**Entanglement Distribution**: The protocol requires a high-fidelity Bell pair shared between Alice and Bob *before* communication begins. Over long distances (e.g., optical fiber), entanglement distribution suffers from photon loss ($\sim 0.2\,\text{dB/km}$), limiting practical range to tens of kilometers without quantum repeaters.

**Gate Fidelity in Encoding/Decoding**: Alice's encoding gates and Bob's Bell measurement circuit must be high-fidelity. With current two-qubit gate error rates ($\sim 0.1\%$–$1\%$), decoding errors introduce a raw bit error rate in the recovered classical bits.

**Qubit Transmission Fidelity**: Transmitting Alice's physical qubit over a quantum channel introduces depolarizing, dephasing, and amplitude damping errors. Unlike classical signals, quantum states cannot be amplified — every error directly corrupts the message.

**No Advantage in Local Computing**: Superdense coding only provides its factor-of-2 advantage when the bottleneck is *qubit transmission*. For local quantum computations, it offers no speedup — the classical post-processing (measurement + decoding) is trivial.

---

## References

- Bennett, C. H., & Wiesner, S. J. (1992). Communication via One- and Two-Particle Operators on Einstein-Podolsky-Rosen States. *Physical Review Letters*, 69(20), 2881. https://doi.org/10.1103/PhysRevLett.69.2881
- [Wikipedia: Superdense Coding](https://en.wikipedia.org/wiki/Superdense_coding)
- [IBM Quantum Learning: Superdense Coding](https://learning.quantum.ibm.com/course/basics-of-quantum-information/quantum-protocols-and-algorithms)
- Wilde, M. M. (2017). *Quantum Information Theory* (2nd ed.), Ch. 7. Cambridge University Press. https://doi.org/10.1017/9781316809976
- Holevo, A. S. (1973). Bounds for the Quantity of Information Transmitted by a Quantum Communication Channel. *Problemy Peredachi Informatsii*, 9(3), 3–11.
