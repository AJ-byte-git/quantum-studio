# Measurement & Wavefunction Collapse

Measurement is the bridge between the quantum world of superpositions and the classical world of bits. It is the process by which we extract information from a quantum system.

## Born's Rule
Given a quantum state $|\psi\rangle = \alpha|0\rangle + \beta|1\rangle$, Born's Rule states that the probability of measuring the state and obtaining the result $i$ (where $i \in \{0, 1\}$) is:

$$P(i) = |\langle i|\psi\rangle|^2$$

This means:
- Probability of measuring 0: $P(0) = |\alpha|^2$
- Probability of measuring 1: $P(1) = |\beta|^2$
- Since probabilities must sum to 1: $|\alpha|^2 + |\beta|^2 = 1$ (Normalization).

## Wavefunction Collapse
Before measurement, the qubit can be in a superposition. At the moment of measurement, the state **collapses** instantaneously into one of the basis states.
- If you measure 0, the state becomes $|0\rangle$.
- If you measure 1, the state becomes $|1\rangle$.
- **Crucial Note**: Any immediate subsequent measurement will yield the same result with 100% probability. The original superposition is destroyed.

## Non-Computational Basis Measurement
Usually, measurements are performed in the **Z-basis** (Computational basis: $|0\rangle, |1\rangle$). However, we can measure in other bases by performing a transformation (change of basis) before the measurement.

### Measuring in the X-basis
To measure in the X-basis ($|+\rangle, |-\rangle$), we apply a Hadamard gate (H) before the standard measurement.
- If the state was $|+\rangle$, $H|+\rangle = |0\rangle \to$ Measure 0.
- If the state was $|-\rangle$, $H|-\rangle = |1\rangle \to$ Measure 1.

## The Role of the Observer
Measurement is not just a "look"; it is an interaction that entangles the quantum system with a large, classical measuring apparatus, leading to decoherence and the selection of a single outcome.
