# SPDX-License-Identifier: Apache-2.0
"""tests.importgraph: import-graph primitives for dependency-boundary tests.

Checks a dependency boundary in IMPORT-GRAPH form rather than by grepping source: import the
module under test in a CLEAN subprocess interpreter and inspect sys.modules. Because
sys.modules records the RESULT of every dynamic import form (importlib.import_module,
__import__, string-split concatenation), a single sys.modules assertion catches all of
them, something a source grep is structurally blind to.
"""
from __future__ import annotations
import json
import os
import pathlib
import subprocess
import sys

REPO_ROOT = pathlib.Path(__file__).resolve().parents[1]


def modules_after_import(module_name: str, timeout: float = 60.0) -> list[str]:
    """Import `module_name` in a fresh interpreter (cwd=repo root, repo root on PYTHONPATH);
    return sorted sys.modules keys. Raises RuntimeError with captured stderr on import failure
    (a failed import must be a LOUD test error, never a silent pass)."""
    code = (
        "import sys, json; "
        f"import {module_name}; "
        "print(json.dumps(sorted(sys.modules.keys())))"
    )
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join(
        [str(REPO_ROOT)] + ([env["PYTHONPATH"]] if env.get("PYTHONPATH") else [])
    )
    r = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(REPO_ROOT), env=env,
        capture_output=True, text=True, timeout=timeout,
    )
    if r.returncode != 0:
        raise RuntimeError(f"clean import of {module_name!r} failed:\n{r.stderr}")
    return json.loads(r.stdout.strip())


def forbidden_hits(modules: list[str], forbidden_prefixes: list[str]) -> list[str]:
    """Subset of `modules` matching any forbidden prefix by exact or dotted-child match
    (so `app.core` matches `app.core` and `app.core.engine` but NOT `app.core_utils`)."""
    return sorted(
        m for m in modules
        for p in forbidden_prefixes
        if m == p or m.startswith(p + ".")
    )
