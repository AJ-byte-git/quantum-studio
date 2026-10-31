# Shor's Factoring Algorithm

Shor's algorithm is one of the most famous quantum algorithms, as it can factor large integers exponentially faster than any known classical algorithm.

### Impact on Cryptography
Most modern secure communication (RSA) relies on the difficulty of factoring large numbers. Shor's algorithm could potentially break this encryption.

### Core Idea
The problem of factoring an integer $N$ is reduced to the problem of **Period Finding** for a function $f(x) = a^x \pmod N$.

### The Process
1. **Classical Setup**: Choose a random $a < N$ and check $\gcd(a, N)$.
2. **Order Finding (Quantum)**:
   - Use superposition to evaluate $f(x)$ for many $x$.
   - Use **Quantum Phase Estimation** (which includes the QFT) to find the period $r$ of the function.
3. **Classical Post-processing**: Use the period $r$ to find factors of $N$ using $\gcd(a^{r/2} \pm 1, N)$.

**Reference**: [Wikipedia: Shor's Algorithm](https://en.wikipedia.org/wiki/Shor%27s_algorithm)
