# Phase Kickback

**Phase Kickback** is one of the most important and non-intuitive phenomena in quantum computing. It occurs when a controlled operation is applied, and the "target" qubit's phase is "kicked back" to the "control" qubit.

## How it Works
Suppose we have a control qubit in state $|+\rangle = \frac{1}{\sqrt{2}}(|0\rangle + |1\rangle)$ and a target qubit in an eigenstate $|u\rangle$ of a unitary operator $U$, such that $U|u\rangle = e^{i\phi}|u\rangle$.

When we apply a **Controlled-U** gate:
1. If control is $|0\rangle$, nothing happens to the target.
2. If control is $|1\rangle$, $U$ is applied to the target, resulting in $e^{i\phi}|u\rangle$.

The total state becomes:
$$\frac{1}{\sqrt{2}}(|0\rangle|u\rangle + |1\rangle e^{i\phi}|u\rangle) = \frac{1}{\sqrt{2}}(|0\rangle + e^{i\phi}|1\rangle)|u\rangle$$

Notice that the target qubit state $|u\rangle$ remains unchanged, but the control qubit has acquired a phase $e^{i\phi}$!

## Example: CX gate and |-\u27e9 state
If the target is in the state $|-\rangle$ (an eigenstate of $X$ with eigenvalue -1), applying a CX gate kicks back a phase of $\pi$ ($e^{i\pi} = -1$) to the control qubit. 
- Input: $|+\rangle_c |-\rangle_t$
- Output: $|-\rangle_c |-\rangle_t$

## Why is it important?
Phase kickback is the engine behind:
- **Deutsch-Jozsa Algorithm**
- **Quantum Phase Estimation (QPE)**
- **Shor's Algorithm**
- **Grover's Algorithm**
