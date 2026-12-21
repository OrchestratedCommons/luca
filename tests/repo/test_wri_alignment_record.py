# SPDX-License-Identifier: Apache-2.0
"""The code records when and against which commit alignment with WRI's scripts was last confirmed.

The record is `app/core/wri_alignment.py`; the departures are `docs/wri-alignment.md`. This test also holds
the copied `hash_zarr.py` to the record's hash and the README row, and requires each of the six WRI-DERIVED
files to point at the record without carrying its own copy of the date or the commit.
"""
from __future__ import annotations

import hashlib
import importlib.util
import re
from datetime import date
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[2]
RECORD_PATH = ROOT / "app" / "core" / "wri_alignment.py"
DOC_PATH = ROOT / "docs" / "wri-alignment.md"
README_PATH = ROOT / "third_party" / "gnw-self-hosted-monitoring" / "README.md"
COPY_PATH = ROOT / "third_party" / "gnw-self-hosted-monitoring" / "hash_zarr.py"

EXPECTED_REPO = "https://github.com/wri/gnw-self-hosted-monitoring"
EXPECTED_DOC = "docs/wri-alignment.md"
EXPECTED_SCRIPTS = {"post2020.py", "ghg.py", "hash_zarr.py"}
SIX_FILES = (
    "app/core/datasets.py",
    "app/core/engine.py",
    "app/core/models.py",
    "app/core/zarr_fingerprint.py",
    "app/results/alerts_dates.py",
    "app/results/ef_factors.py",
)
POINTER = "# Alignment with the upstream script: app/core/wri_alignment.py"
ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
COMMIT = re.compile(r"^[0-9a-f]{40}$")
SHA256 = re.compile(r"^[0-9a-f]{64}$")
README_ROW = re.compile(r"^\| `hash_zarr.py` \| `hash_zarr.py` \| `([0-9a-f]{64})` \|$", re.MULTILINE)


def _load_record():
    spec = importlib.util.spec_from_file_location("wri_alignment_record", RECORD_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _record(**overrides):
    values = {
        "UPSTREAM_REPO": EXPECTED_REPO,
        "CONFIRMED_ON": "2026-12-07",
        "CONFIRMED_COMMIT": "1bcad27fc1983f5dac19eb9705dddd641e737d19",
        "METHOD": "code reading, step by step (no side-by-side run on data)",
        "SCRIPT_SHA256": {
            "post2020.py": "a" * 64,
            "ghg.py": "b" * 64,
            "hash_zarr.py": "c" * 64,
        },
        "DEPARTURES_DOC": EXPECTED_DOC,
        "__doc__": (
            "alignment last confirmed by code reading on 2026-12-07 against "
            "1bcad27fc1983f5dac19eb9705dddd641e737d19; known departures: see docs/wri-alignment.md."
        ),
    }
    values.update(overrides)
    return SimpleNamespace(**values)


def _record_problems(record, doc_text: str, today: date) -> list[str]:
    problems: list[str] = []
    if getattr(record, "UPSTREAM_REPO", None) != EXPECTED_REPO:
        problems.append("UPSTREAM_REPO is not WRI's repository URL")

    confirmed_on = getattr(record, "CONFIRMED_ON", None)
    if not isinstance(confirmed_on, str) or not ISO_DATE.fullmatch(confirmed_on):
        problems.append("CONFIRMED_ON is not an ISO date")
    else:
        try:
            confirmed_day = date.fromisoformat(confirmed_on)
        except ValueError:
            problems.append("CONFIRMED_ON is not a valid ISO date")
        else:
            if confirmed_day > today:
                problems.append("CONFIRMED_ON is in the future")

    commit = getattr(record, "CONFIRMED_COMMIT", None)
    if not isinstance(commit, str) or not COMMIT.fullmatch(commit):
        problems.append("CONFIRMED_COMMIT is not a 40-hex commit")

    method = getattr(record, "METHOD", None)
    if not isinstance(method, str) or not method.strip():
        problems.append("METHOD is empty")

    script_sha256 = getattr(record, "SCRIPT_SHA256", None)
    if not isinstance(script_sha256, dict):
        problems.append("SCRIPT_SHA256 is not a mapping")
    elif set(script_sha256) != EXPECTED_SCRIPTS:
        problems.append("SCRIPT_SHA256 does not name exactly the three scripts")
    else:
        for name, value in script_sha256.items():
            if not isinstance(value, str) or not SHA256.fullmatch(value):
                problems.append(f"SCRIPT_SHA256[{name}] is not a 64-hex hash")

    if getattr(record, "DEPARTURES_DOC", None) != EXPECTED_DOC:
        problems.append("DEPARTURES_DOC does not name docs/wri-alignment.md")

    docstring = getattr(record, "__doc__", "") or ""
    if isinstance(confirmed_on, str) and confirmed_on not in docstring:
        problems.append("the module docstring does not name the confirmed date")
    if isinstance(commit, str) and commit not in docstring:
        problems.append("the module docstring does not name the confirmed commit")
    if EXPECTED_DOC not in docstring:
        problems.append("the module docstring does not name the departures file")

    if isinstance(confirmed_on, str) and confirmed_on not in doc_text:
        problems.append("the departures doc does not name the confirmed date")
    if isinstance(commit, str) and commit not in doc_text:
        problems.append("the departures doc does not name the confirmed commit")
    return problems


def _copy_problems(record, copy_bytes: bytes, readme_text: str) -> list[str]:
    problems: list[str] = []
    actual = hashlib.sha256(copy_bytes).hexdigest()
    recorded = getattr(record, "SCRIPT_SHA256", {}).get("hash_zarr.py")
    if actual != recorded:
        problems.append("the copied hash_zarr.py does not match the record")
    rows = README_ROW.findall(readme_text)
    if len(rows) != 1:
        problems.append("the README does not have exactly one hash_zarr.py row")
    elif rows[0] != recorded:
        problems.append("the README row does not match the record")
    return problems


def _pointer_problems(texts: dict[str, str], record) -> list[str]:
    problems: list[str] = []
    confirmed_on = record.CONFIRMED_ON
    commit = record.CONFIRMED_COMMIT
    for path, text in texts.items():
        if POINTER not in text:
            problems.append(f"{path}: missing the pointer to the alignment record")
        if confirmed_on in text:
            problems.append(f"{path}: carries the confirmed date")
        if commit in text:
            problems.append(f"{path}: carries the confirmed commit")
        elif commit[:7] in text:
            problems.append(f"{path}: carries the confirmed commit prefix")
    return problems


def _six_file_texts() -> dict[str, str]:
    return {path: (ROOT / path).read_text(encoding="utf-8") for path in SIX_FILES}


def test_record_and_departures_doc_are_well_formed():
    record = _load_record()
    assert _record_problems(record, DOC_PATH.read_text(encoding="utf-8"), date.today()) == []


def test_copied_hash_zarr_matches_record_and_readme_row():
    record = _load_record()
    assert _copy_problems(record, COPY_PATH.read_bytes(), README_PATH.read_text(encoding="utf-8")) == []


def test_six_derived_files_point_to_the_record():
    record = _load_record()
    assert _pointer_problems(_six_file_texts(), record) == []


def test_malformed_record_is_caught():
    today = date(2026, 12, 7)
    doc = (
        "confirmed on 2026-12-07 against "
        "1bcad27fc1983f5dac19eb9705dddd641e737d19; see docs/wri-alignment.md"
    )
    assert _record_problems(_record(), doc, today) == []

    cases = (
        (_record(CONFIRMED_ON="2999-01-01"), "in the future"),
        (_record(CONFIRMED_ON="not-a-date"), "not an ISO date"),
        (_record(CONFIRMED_COMMIT="abc"), "40-hex commit"),
        (
            _record(
                SCRIPT_SHA256={
                    "post2020.py": "a" * 64,
                    "ghg.py": "b" * 64,
                    "hash_zarr.py": "c" * 64,
                    "extra.py": "d" * 64,
                }
            ),
            "exactly the three scripts",
        ),
        (_record(SCRIPT_SHA256={"post2020.py": "z", "ghg.py": "b" * 64, "hash_zarr.py": "c" * 64}), "64-hex"),
        (_record(DEPARTURES_DOC="docs/other.md"), "docs/wri-alignment.md"),
    )
    for record, fragment in cases:
        problems = _record_problems(record, doc, today)
        assert any(fragment in problem for problem in problems), (fragment, problems)


def test_doc_must_name_the_confirmed_date_and_commit():
    problems = _record_problems(_record(), "an alignment note without identifiers", date(2026, 12, 7))
    assert any("confirmed date" in problem for problem in problems), problems
    assert any("confirmed commit" in problem for problem in problems), problems


def test_copy_and_readme_mismatches_are_caught():
    copied = b"the copied script"
    digest = hashlib.sha256(copied).hexdigest()
    record = _record(
        SCRIPT_SHA256={"post2020.py": "a" * 64, "ghg.py": "b" * 64, "hash_zarr.py": digest}
    )
    row = f"| `hash_zarr.py` | `hash_zarr.py` | `{digest}` |\n"
    assert _copy_problems(record, copied, row) == []
    assert any(
        "copied hash_zarr.py" in problem
        for problem in _copy_problems(record, b"a changed copy", row)
    )
    assert any(
        "README row" in problem
        for problem in _copy_problems(record, copied, f"| `hash_zarr.py` | `hash_zarr.py` | `{'0' * 64}` |\n")
    )


def test_missing_pointer_and_copied_identifiers_are_caught():
    record = _record()
    good = {path: f"header\n{POINTER}\nbody\n" for path in SIX_FILES}
    assert _pointer_problems(good, record) == []

    missing = dict(good)
    missing[SIX_FILES[0]] = "header\nbody\n"
    assert any("missing the pointer" in problem for problem in _pointer_problems(missing, record))

    dated = dict(good)
    dated[SIX_FILES[1]] += f"{record.CONFIRMED_ON}\n"
    assert any("confirmed date" in problem for problem in _pointer_problems(dated, record))

    committed = dict(good)
    committed[SIX_FILES[2]] += f"{record.CONFIRMED_COMMIT}\n"
    assert any("confirmed commit" in problem for problem in _pointer_problems(committed, record))

    short = dict(good)
    short[SIX_FILES[3]] += f"{record.CONFIRMED_COMMIT[:7]}\n"
    assert any("confirmed commit prefix" in problem for problem in _pointer_problems(short, record))


def test_the_alerts_epoch_date_is_not_treated_as_the_record_date():
    record = _record()
    texts = {path: f"header\n{POINTER}\nbody\n" for path in SIX_FILES}
    texts[SIX_FILES[0]] += "# alert_date is uint16 (days after 2014-12-31)\n"
    assert _pointer_problems(texts, record) == []
    assert "2014-12-31" in (ROOT / "app/core/datasets.py").read_text(encoding="utf-8")
    assert "2014-12-31" in (ROOT / "app/core/models.py").read_text(encoding="utf-8")
