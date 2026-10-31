# The Qubit

The **Qubit** (Quantum Bit) is the fundamental unit of quantum information. While a classical bit is restricted to the states 0 or 1, a qubit exists in a much richer mathematical space.

## Mathematical Representation
A qubit state $|\psi\rangle$ is a unit vector in a 2D complex Hilbert space. It is represented as a linear combination (superposition) of the basis states $|0\rangle$ and $|1\rangle$:

$$|\psi\rangle = \alpha|0\rangle + \beta|1\rangle$$

where $\alpha, \beta \in \mathbb{C}$ are **probability amplitudes**.

### Normalization Condition
The total probability of measuring the qubit must be 1:
$$|\alpha|^2 + |\beta|^2 = 1$$

## The Bloch Sphere
Any pure qubit state can be visualized as a point on the surface of a unit sphere called the **Bloch Sphere**. The state is defined by two angles, $\theta$ (latitude) and $\phi$ (longitude):

$$|\psi\rangle = \cos(\theta/2)|0\rangle + e^{i\phi}\sin(\theta/2)|1\rangle$$

- The North Pole is $|0\rangle$.
- The South Pole is $|1\rangle$.
- Points on the Equator represent equal superpositions with different relative phases (e.g., $|+\rangle, |-\rangle, |i\rangle, |-i\rangle$).

## Global vs. Relative Phase
- **Global Phase**: Multiplying the entire state by $e^{i\gamma}$ (e.g., $e^{i\gamma}|\psi\rangle$) has no observable effect.
- **Relative Phase**: The phase $\phi$ between $|0\rangle$ and $|1\rangle$ is critical and determines how the qubit behaves when gates are applied.

## Physical Realizations
1. **Superconducting Transmons**: Using Cooper pairs in Josephson junctions (IBM, Google).
2. **Trapped Ions**: Using internal energy levels of ions held by EM fields (IonQ, Quantinuum).
3. **Photonic Qubits**: Using polarization or path of a photon.
4. **Spin Qubits**: Using the spin of an electron in a quantum dot (Intel).
