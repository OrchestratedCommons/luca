# SPDX-License-Identifier: Apache-2.0
"""ONE field-map resolver, proven.

The mapping SHOWN to the user (``propose_field_map``) and the mapping APPLIED at
ingest (``read_csv_features`` -> ``resolve_csv_columns``) must be the same function
call on the same inputs; there must be no second resolver.

These tests drive the REAL code path. The
proposal is checked against the geometry the real reader actually built — not against
a re-assertion of the proposal's own fixture.
"""
from __future__ import annotations

import ast
import re
from pathlib import Path

import pytest

from app.config import IngestConfig

REPO_ROOT = Path(__file__).resolve().parents[2]

# Header deliberately uses names NO configured default matches exactly:
#   'Lat'/'Long' resolve only through the synonym table, 'Plot' only through id synonyms.
_CSV = "Plot,Lat,Long,notes\nA,1.5,10.25,x\nB,-2.5,-20.5,y\n"


def _write_csv(tmp_path, text: str = _CSV) -> str:
    p = tmp_path / "plots.csv"
    p.write_text(text, encoding="utf-8")
    return str(p)


def _sample_rows(path: str, limit: int = 50) -> list[dict]:
    import csv

    with open(path, newline="", encoding="utf-8-sig") as fh:
        return [row for _i, row in zip(range(limit), csv.DictReader(fh))]


def test_proposal_equals_applied_resolution(tmp_path):
    """The proposed lat/lon columns are the columns the REAL reader read from."""
    from app.ingest.reader import read_csv_features
    from app.ingest.validators import propose_field_map

    path = _write_csv(tmp_path)
    cfg = IngestConfig()
    header = ["Plot", "Lat", "Long", "notes"]

    proposal = propose_field_map(header, cfg, _sample_rows(path))
    by_target = {t["target"]: t for t in proposal["targets"]}

    assert proposal["header"] == header
    lat_col = by_target["latitude"]["column"]
    lon_col = by_target["longitude"]["column"]
    assert lat_col and lon_col, "resolver must map lat/lon on this header"

    # GROUND TRUTH: what the real reader actually produced.
    feats, _counts = read_csv_features(path, cfg)
    rows = _sample_rows(path)
    assert len(feats) == len(rows)

    for feat, row in zip(feats, rows):
        assert feat.geometry is not None
        lon, lat = feat.geometry["coordinates"][:2]
        # The proposal names the columns whose VALUES the reader turned into geometry.
        assert lat == pytest.approx(float(row[lat_col]))
        assert lon == pytest.approx(float(row[lon_col]))

    # And the artifact records the same mapping the proposal reported.
    notes = feats[0].attrs.get("_validation_warnings") or []
    applied = [n for n in notes if n["code"] == "FIELD_MAP_APPLIED"]
    assert applied, "record-1 must carry the FIELD_MAP_APPLIED artifact"
    assert f"latitude←'{lat_col}'" in applied[0]["suggestion"]
    assert f"longitude←'{lon_col}'" in applied[0]["suggestion"]

    # Every target reported carries sample values from the file.
    assert by_target["latitude"]["sample_values"] == ["1.5", "-2.5"]


def test_proposal_reports_unmapped_targets_honestly(tmp_path):
    """Two honest states only: a target the resolver could not map reports
    method 'none' and column None — never a fabricated guess."""
    from app.ingest.validators import propose_field_map

    path = _write_csv(tmp_path, "alpha,beta\n1,2\n")
    proposal = propose_field_map(["alpha", "beta"], IngestConfig(), _sample_rows(path))
    by_target = {t["target"]: t for t in proposal["targets"]}

    assert by_target["latitude"] == {
        "target": "latitude",
        "column": None,
        "method": "none",
        "sample_values": [],
        "suggested_column": None,
    }
    assert {t["method"] for t in proposal["targets"]} <= {
        "exact",
        "normalized",
        "synonym",
        "override",
        "none",
    }, "the deferred 'suggested' band must be ABSENT, not stubbed"


# ── the anti-drift guard ───────────────────────────────────────────────────────

_RESOLVER_SYMBOLS = {
    "_DEFAULT_SYNONYMS",
    "_normalize_token",
    "_normalized_synonyms_for",
    "_resolve_one",
    "_validate_overrides",
}
_OWNER = REPO_ROOT / "app" / "ingest" / "validators.py"
_MATCHER_DEF = re.compile(r"\bdef\s+\w*(synonym|fuzz|normali[sz]e_token)\w*\s*\(", re.I)


def _python_sources() -> list[Path]:
    return sorted(p for p in (REPO_ROOT / "app").rglob("*.py"))


def test_no_second_resolver_symbol():
    """No field-matching logic may exist outside app/ingest/validators.py."""
    offenders: list[str] = []
    for path in _python_sources():
        if path == _OWNER:
            continue
        src = path.read_text(encoding="utf-8")
        tree = ast.parse(src)
        for node in ast.walk(tree):
            if isinstance(node, ast.Name) and node.id in _RESOLVER_SYMBOLS:
                offenders.append(f"{path.relative_to(REPO_ROOT)}: {node.id}")
            if isinstance(node, ast.Attribute) and node.attr in _RESOLVER_SYMBOLS:
                offenders.append(f"{path.relative_to(REPO_ROOT)}: .{node.attr}")
        if _MATCHER_DEF.search(src):
            offenders.append(f"{path.relative_to(REPO_ROOT)}: defines a matcher function")

    assert offenders == [], f"second resolver detected: {offenders}"


def test_frontend_owns_no_synonym_table():
    """The mapping UI renders what the backend resolved; it never matches names itself."""
    web_src = REPO_ROOT / "web" / "src"
    offenders: list[str] = []
    needle = re.compile(r"(SYNONYM|synonyms\s*[:=]|fuzzyFieldSynonyms|normalizeToken)")
    for path in sorted(list(web_src.rglob("*.ts")) + list(web_src.rglob("*.tsx"))):
        # `rglob` yields DIRECTORIES as well as files, and vitest browser mode creates
        # `__screenshots__/<name>.test.tsx/` — a directory whose name ends in `.tsx`. Censusing it
        # raises IsADirectoryError. A SOURCE CENSUS MUST CENSUS FILES.
        if not path.is_file():
            continue
        if needle.search(path.read_text(encoding="utf-8")):
            offenders.append(str(path.relative_to(REPO_ROOT)))
    assert offenders == [], f"frontend reimplements field matching: {offenders}"
