# Quantum Machine Learning (QML) Foundations

**Quantum Machine Learning (QML)** explores the intersection of quantum computing and machine learning. It aims to use quantum properties like superposition and entanglement to speed up or improve ML models.

## Key Concepts

### 1. Variational Quantum Circuits (VQC)
Also known as **Parameterized Quantum Circuits (PQC)**. These are circuits where gates have adjustable parameters (like rotation angles $\theta$). 
A classical optimizer is used to update these parameters to minimize a cost function.

### 2. Quantum Feature Maps
Data from the classical world must be "encoded" into a quantum state. Feature maps use quantum gates to map classical data $\mathbf{x}$ to a high-dimensional Hilbert space $|\psi(\mathbf{x})\rangle$.
- **Basis Encoding**: Mapping bits to states.
- **Amplitude Encoding**: Mapping data to amplitudes.
- **Angle Encoding**: Mapping data to rotation angles.

### 3. Quantum Kernels
Quantum computers can calculate inner products in extremely high-dimensional spaces that are classically intractable. This can be used in **Quantum Support Vector Machines (QSVM)**.

## Advantages and Challenges
- **Potential Speedup**: Certain kernels are proven to be hard to simulate classically.
- **Barren Plateaus**: A major challenge where gradients of the cost function vanish exponentially, making training difficult.
- **Noise**: Current NISQ (Noisy Intermediate-Scale Quantum) hardware introduces errors that can drown out the quantum advantage.

## Popular Frameworks
- **PennyLane**: A cross-platform library for differentiable quantum computing.
- **TensorFlow Quantum (TFQ)**: Integrating Keras with Cirq.
- **Qiskit Machine Learning**: IBM's module for QML.
