# SPDX-License-Identifier: Apache-2.0
"""The core never imports the API layer, and the pieces the API shares live in the core."""

from __future__ import annotations

import ast
from pathlib import Path

from app.core import datasets, models, refresh

CORE = Path(__file__).resolve().parents[2] / "app" / "core"


def _api_imports(path: Path) -> list[str]:
    found = []
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            found += [a.name for a in node.names if a.name == "app.api" or a.name.startswith("app.api.")]
        elif isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            if node.level == 0 and (mod == "app.api" or mod.startswith("app.api.")):
                found.append(mod)
            elif node.level == 0 and mod == "app" and any(a.name == "api" for a in node.names):
                found.append("app.api")
    return found


def test_core_has_no_import_of_the_api_layer():
    offenders = {p.name: _api_imports(p) for p in sorted(CORE.glob("*.py"))}
    assert {k: v for k, v in offenders.items() if v} == {}


def test_grid_cell_is_one_class_shared_by_core_and_api():
    from app.api import schemas, schemas_grid
    from app.core import gridcells

    assert models.GridCell is schemas.GridCell is schemas_grid.GridCell is gridcells.GridCell


def test_refresh_resolves_the_grid_dataset_keys_from_the_core_table():
    assert refresh._grid_ds_keys() == [row[2] for row in datasets.RENDER_LAYER_DEFS]


def test_core_models_stays_pure_data():
    """The API schemas and the lists router reach `app.core.models`, which the import-graph fence sanctions only
    because it imports nothing from the app."""
    import ast
    from pathlib import Path

    tree = ast.parse((Path(__file__).resolve().parents[2] / "app" / "core" / "models.py").read_text(encoding="utf-8"))
    imported = [n.module or "" for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)]
    imported += [a.name for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names]
    assert not [m for m in imported if m == "app" or m.startswith("app.")]
