# Complex Numbers & The Bloch Sphere

## Why Complex Numbers?
Quantum mechanics requires complex numbers to describe **interference**. While probabilities are always real and positive, the underlying **amplitudes** can be negative or imaginary, allowing them to cancel each other out (destructive interference).

A quantum state is $|\psi\rangle = \alpha|0\rangle + \beta|1\rangle$, where $\alpha, \beta \in \mathbb{C}$.
- **Euler's Formula**: $e^{i\phi} = \cos\phi + i\sin\phi$. This is how we represent rotations and phases.

## The Bloch Sphere
The Bloch Sphere is a powerful tool for visualizing the state of a single qubit. Since $|\alpha|^2 + |\beta|^2 = 1$, and global phase is unobservable, any pure state can be mapped to a point $(\theta, \phi)$ on a unit sphere.

### Mathematical Definition
$$|\psi\rangle = \cos(\theta/2)|0\rangle + e^{i\phi}\sin(\theta/2)|1\rangle$$
- $\theta \in [0, \pi]$: Determines the probability of measuring 0 or 1.
- $\phi \in [0, 2\pi]$: Determines the **relative phase**.

### Key Points on the Sphere
- **North Pole** ($\theta=0$): The state $|0\rangle$.
- **South Pole** ($\theta=\pi$): The state $|1\rangle$.
- **X-axis**: $|+\rangle = \frac{|0\rangle+|1\rangle}{\sqrt{2}}$ at $\phi=0$, and $|-\rangle = \frac{|0\rangle-|1\rangle}{\sqrt{2}}$ at $\phi=\pi$.
- **Y-axis**: $|i\rangle = \frac{|0\rangle+i|1\rangle}{\sqrt{2}}$ at $\phi=\pi/2$, and $|-i\rangle = \frac{|0\rangle-i|1\rangle}{\sqrt{2}}$ at $\phi=3\pi/2$.

## Relative Phase and Interference
The angle $\phi$ is what we manipulate with gates like $Z, S, T,$ and $RZ$. While it doesn't change the outcome of a measurement in the $Z$-basis, it completely changes how the qubit interacts with other gates (like $H$ or $CX$), making it the most important part of "quantum logic".
