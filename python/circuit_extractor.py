#!/usr/bin/env python3
"""
Quantum Circuit Extractor for Quantum Studio
====================================================

This script is spawned by CircuitExtractorService.ts as a child process.

Workflow
--------
1. Read the user's Python source code from **stdin**.
2. Execute the code in an isolated namespace (no side-effects on the extension
   host process).
3. Scan the namespace for every ``QuantumCircuit`` object.
4. Convert each circuit to OpenQASM 2.0 via ``qiskit.qasm2.dumps``.
5. Emit a single JSON document to **stdout** and exit.

Exit codes
----------
* ``0`` — at least one circuit was extracted successfully.
* ``1`` — no circuits found or a fatal error occurred.

Output schema
-------------
::

    {
        "success": bool,
        "circuits": [
            {
                "name":       str,   # Python variable name
                "qasm":       str,   # OpenQASM 2.0 source
                "num_qubits": int,
                "num_gates":  int,   # excludes measure & barrier
                "framework":  "qiskit"
            },
            ...
        ],
        "error": str | null
    }

Author: Quantum Studio
"""

import sys
import json
from io import StringIO
from contextlib import redirect_stdout, redirect_stderr


# ---------------------------------------------------------------------------
# Core extraction logic
# ---------------------------------------------------------------------------

def extract_circuits(code: str) -> dict:
    """
    Execute *code* in an isolated namespace and collect every
    ``QuantumCircuit`` instance it defines.

    Parameters
    ----------
    code : str
        Raw Python source to execute.

    Returns
    -------
    dict
        Always contains ``success``, ``circuits``, and ``error`` keys
        (see module docstring for the full schema).
    """
    # Guard: require Qiskit before doing anything else so we can return a
    # clean error message instead of an ugly traceback.
    try:
        from qiskit import QuantumCircuit  # type: ignore[import-untyped]  # noqa: F401
        from qiskit.qasm2 import dumps as qasm2_dumps  # type: ignore[import-untyped]
    except ImportError as exc:
        return {
            "success": False,
            "circuits": [],
            "error": f"Qiskit not installed: {exc}",
        }

    # ── Execute the user code in a sandboxed namespace ─────────────────────
    namespace: dict = {}
    stdout_buf = StringIO()
    stderr_buf = StringIO()

    try:
        with redirect_stdout(stdout_buf), redirect_stderr(stderr_buf):
            exec(code, namespace)  # noqa: S102
    except Exception as exc:
        return {
            "success": False,
            "circuits": [],
            "error": f"Execution error: {type(exc).__name__}: {exc}",
        }

    # ── Scan namespace for QuantumCircuit objects ───────────────────────────
    circuits = []
    for var_name, var_value in namespace.items():
        # Skip private/dunder names and anything that isn't a QuantumCircuit
        if var_name.startswith("_"):
            continue
        if not isinstance(var_value, QuantumCircuit):
            continue

        try:
            qasm_str = qasm2_dumps(var_value)
        except Exception:
            # Non-exportable circuit (e.g. contains parametrised gates) — skip.
            continue

        # Count gate operations only (exclude measure & barrier from the total)
        gate_count = sum(
            1
            for instruction in var_value.data
            if instruction.operation.name not in ("measure", "barrier", "reset")
        )

        circuits.append(
            {
                "name": var_name,
                "qasm": qasm_str,
                "num_qubits": var_value.num_qubits,
                "num_gates": gate_count,
                "framework": "qiskit",
            }
        )

    if not circuits:
        return {
            "success": False,
            "circuits": [],
            "error": "No QuantumCircuit objects found in code.",
        }

    return {"success": True, "circuits": circuits, "error": None}


# ---------------------------------------------------------------------------
# Future hook: Cirq support (not implemented in MVP)
# ---------------------------------------------------------------------------

def extract_cirq_circuits(code: str) -> dict:
    """
    Placeholder for Cirq circuit extraction.

    Returns the same schema as :func:`extract_circuits` but with
    ``framework: "cirq"`` entries.  Not implemented — reserved for a future
    release so callers can already handle the structure.
    """
    # TODO: implement in a future version
    return {"success": False, "circuits": [], "error": "Cirq support not yet implemented."}


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    # Read the entire Python source from stdin (piped by CircuitExtractorService)
    source_code = sys.stdin.read()

    result = extract_circuits(source_code)

    # Print compact JSON — the TypeScript side will JSON.parse() it.
    print(json.dumps(result))

    sys.exit(0 if result["success"] else 1)
