# Linear Algebra for Quantum Computing

Quantum mechanics is formulated in the language of linear algebra. In the quantum world, physical states are vectors and physical operations (gates) are matrices.

## Vectors and Dirac Notation
We use **Dirac notation** (bra-ket) to represent quantum states:
- **Ket** $|\psi\rangle$: A column vector representing a quantum state.
  $$|0\rangle = \begin{pmatrix} 1 \\ 0 \end{pmatrix}, \quad |1\rangle = \begin{pmatrix} 0 \\ 1 \end{pmatrix}$$
- **Bra** $\langle\psi|$: The conjugate transpose of a ket, represented as a row vector.
  $$\langle 0| = \begin{pmatrix} 1 & 0 \end{pmatrix}, \quad \langle 1| = \begin{pmatrix} 0 & 1 \end{pmatrix}$$

## Matrices and Operators
Quantum gates are represented by **Unitary Matrices**. 
A matrix $U$ is unitary if $U^\dagger U = I$ (where $U^\dagger$ is the conjugate transpose).
- **Preservation of Norm**: Unitary operations preserve the length of vectors, ensuring that total probability remains 1.
- **Reversibility**: All quantum gates (except measurement) are reversible. $U^{-1} = U^\dagger$.

## Inner and Outer Products
- **Inner Product** $\langle\phi|\psi\rangle$: Results in a complex number. It represents the "overlap" or probability amplitude between two states.
- **Outer Product** $|\phi\rangle\langle\psi|$: Results in a matrix. Useful for defining operators and projectors (e.g., $P_0 = |0\rangle\langle 0|$).

## Eigenvalues and Eigenvectors
For an operator $A$, if $A|v\rangle = \lambda|v\rangle$, then $|v\rangle$ is an **eigenvector** and $\lambda$ is its **eigenvalue**.
- In quantum mechanics, the only possible results of measuring a physical property (observable) are its eigenvalues.
- After measurement, the state collapses into the corresponding eigenvector.

## Tensor Products ($\otimes$)
The tensor product is used to describe the state of multiple qubits. It combines two vector spaces into a larger one.
- A 2-qubit system lives in a 4D space.
- An $n$-qubit system lives in a $2^n$-dimensional space.
