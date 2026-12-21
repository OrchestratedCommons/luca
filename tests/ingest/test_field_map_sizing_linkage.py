# SPDX-License-Identifier: Apache-2.0
"""No rival sizing object: the size surface routes to the one ``SizingSpec``.

``app/ingest/geometry_build.py`` is the SINGLE owner of ``SizingSpec``,
``radius_m_from_size``, ``build_aoi`` and ``GET /api/geometry/size-readback``. This module
is the mechanical guard: if anyone invents a second sizing object or a second unit
conversion, these fail.
"""
from __future__ import annotations

import ast
import re
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]

# The four field names the size control writes VERBATIM (see SizingSpec).
_SIZING_FIELDS = {"size_source", "size_value", "size_column", "size_unit"}
# SizingSpec lives in app/ingest/geometry_build.py and is re-exported from the
# app.ingest package. The invariant this file guards: exactly ONE owner.
_SIZING_OWNER = REPO_ROOT / "app" / "ingest" / "geometry_build.py"


def _sizingspec():
    import app.ingest as ingest

    return getattr(ingest, "SizingSpec", None)


def test_size_fields_route_to_the_sizing_spec():
    """The size fields MUST deserialize into the one SizingSpec class, not a local substitute.

    The class is reachable through the public ingest package, it accepts the four fields
    the size control writes verbatim, and the entry surface is consequently enabled. It is
    never satisfied by a locally-invented substitute; test_no_rival_sizing_object below
    forbids that.
    """
    from app.config import IngestConfig

    spec_cls = _sizingspec()
    assert spec_cls is not None, (
        "#157's SizingSpec must be reachable through the app.ingest seam — #158's size "
        "control routes its four fields there and authors no sizing class of its own."
    )

    submitted = {
        "size_source": "manual",
        "size_value": 3.92,
        "size_column": None,
        "size_unit": "ha",
    }
    spec = spec_cls(**submitted)
    assert spec.size_source == "manual"
    assert spec.size_unit == "ha"

    # The entry flag was off only while there was no readback endpoint to call; the
    # endpoint exists, so the surface must now be enabled.
    assert IngestConfig().field_map_size_entry_enabled is True, (
        "#157 is merged and supplies GET /api/geometry/size-readback — the Area/Radius "
        "entry surface must no longer ship dark (SPEC §4 / O-158-1)."
    )


def test_no_rival_sizing_object():
    """No module under app/ may define a second class carrying size_unit."""
    offenders: list[str] = []
    for path in sorted((REPO_ROOT / "app").rglob("*.py")):
        if path == _SIZING_OWNER:
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if not isinstance(node, ast.ClassDef):
                continue
            names = {
                t.target.id
                for t in node.body
                if isinstance(t, ast.AnnAssign) and isinstance(t.target, ast.Name)
            }
            if names & _SIZING_FIELDS:
                offenders.append(f"{path.relative_to(REPO_ROOT)}:{node.name}")
    assert offenders == [], f"rival sizing object(s): {offenders}"


# ha -> m^2 (10000) combined with a circle-area inversion is the formula shape.
_SIZE_FORMULA = re.compile(r"(Math\.sqrt\s*\([^)]*Math\.PI|10000\s*/\s*Math\.PI|/\s*Math\.PI)")
# The bare `/ Math.PI` arm also matches RADIANS -> DEGREES conversions (`(rad * 180) / Math.PI`
# in MapView.tsx tile latitudes, palette.ts toDeg, snapshotViewport.ts), which are not a size formula. That one shape
# is removed before the census; every other arm, including a bare `/ Math.PI` anywhere else, still fires.
_DEGREES_CONVERSION = re.compile(r"180\s*\)?\s*/\s*Math\.PI")


def _carries_size_formula(text: str) -> bool:
    return bool(_SIZE_FORMULA.search(_DEGREES_CONVERSION.sub("", text)))


def test_size_formula_needle_controls():
    """The census's controls: it fires on the area/radius shapes and ignores only the degree conversion."""
    for leak in (
        "const r = Math.sqrt(areaHa * 10000 / Math.PI);",
        "const r = Math.sqrt(area / Math.PI);",
        "const k = 10000 / Math.PI;",
        "const r2 = areaM2 / Math.PI;",
        "const bad = (x * 180) / Math.PI; const r = Math.sqrt(a / Math.PI);",
    ):
        assert _carries_size_formula(leak), leak
    for benign in (
        "const toDeg = (radians: number): number => (radians * 180) / Math.PI;",
        "const north = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;",
        "const d = angle * 180 / Math.PI;",
    ):
        assert not _carries_size_formula(benign), benign


def test_frontend_owns_no_size_formula():
    """The frontend must not contain the radius/area conversion."""
    web_src = REPO_ROOT / "web" / "src"
    offenders: list[str] = []
    for path in sorted(list(web_src.rglob("*.ts")) + list(web_src.rglob("*.tsx"))):
        # `rglob` yields DIRECTORIES as well as files, and vitest browser mode creates
        # `__screenshots__/<name>.test.tsx/` — a directory whose name ends in `.tsx`. Censusing it
        # raises IsADirectoryError. A SOURCE CENSUS MUST CENSUS FILES.
        if not path.is_file():
            continue
        if _carries_size_formula(path.read_text(encoding="utf-8")):
            offenders.append(str(path.relative_to(REPO_ROOT)))
    assert offenders == [], f"frontend owns a sizing formula: {offenders}"


def test_field_map_authors_no_geometry_symbols():
    """The size control must not define the geometry-build symbols anywhere."""
    forbidden = {"radius_m_from_size", "build_aoi", "derive_readback"}
    src_by_symbol: dict[str, list[str]] = {s: [] for s in forbidden}
    for path in sorted((REPO_ROOT / "app").rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.FunctionDef) and node.name in forbidden:
                src_by_symbol[node.name].append(str(path.relative_to(REPO_ROOT)))

    # At most one definition, and it must be in ingest.
    for symbol, where in src_by_symbol.items():
        assert len(where) <= 1, f"{symbol} defined more than once: {where}"
        if where:
            assert where[0].startswith("app/ingest/"), f"{symbol} defined outside ingest: {where}"
