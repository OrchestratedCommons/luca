# SPDX-License-Identifier: Apache-2.0
"""The user's field-map override wins, and wins LITERALLY.

A confident fuzzy match the user disagrees with must be correctable. An override naming a
column that is not in the header RAISES: it must never silently fall back to the fuzzy
result. The assertions are deliberately two-sided.
"""
from __future__ import annotations

import json

import pytest

from app.config import IngestConfig

# 'Lat'/'Long' resolve CONFIDENTLY through the synonym table. The user wants the
# other pair: a disagreement with a confident auto-map.
_CSV = (
    "Plot,Lat,Long,survey_y,survey_x\n"
    "A,1.0,10.0,5.5,50.5\n"
    "B,2.0,20.0,6.5,60.5\n"
)


def _write_csv(tmp_path, text: str = _CSV) -> str:
    p = tmp_path / "plots.csv"
    p.write_text(text, encoding="utf-8")
    return str(p)


def test_override_beats_confident_fuzzy_match(tmp_path):
    from app.ingest.reader import read_csv_features

    path = _write_csv(tmp_path)
    cfg = IngestConfig()

    # Baseline (two-sided): with NO override the fuzzy match confidently wins.
    auto, _ = read_csv_features(path, cfg)
    assert auto[0].geometry["coordinates"] == (10.0, 1.0)

    overrides = {"latitude": "survey_y", "longitude": "survey_x"}
    feats, _ = read_csv_features(path, cfg, overrides=overrides)

    assert feats[0].geometry["coordinates"] == (50.5, 5.5)
    assert feats[1].geometry["coordinates"] == (60.5, 6.5)

    notes = feats[0].attrs.get("_validation_warnings") or []
    overridden = [n for n in notes if n["code"] == "FIELD_MAP_OVERRIDDEN"]
    assert overridden, "the artifact must record that the USER chose the mapping"
    assert overridden[0]["severity"] == "info"
    assert "latitude←'survey_y' (override)" in overridden[0]["suggestion"]
    assert "longitude←'survey_x' (override)" in overridden[0]["suggestion"]

    # Record-1-only attach discipline preserved (5000x store-bloat fix, do not regress).
    assert all("_validation_warnings" not in f.attrs for f in feats[1:])


def test_override_is_exact_and_case_sensitive_never_fuzzed(tmp_path):
    """'SURVEY_Y' is a normalization/synonym hop away from 'survey_y' — and must
    STILL raise. The user named a column; honour it literally or fail loudly."""
    from app.ingest.contract import FieldMapInvalidError
    from app.ingest.reader import read_csv_features

    path = _write_csv(tmp_path)
    with pytest.raises(FieldMapInvalidError):
        read_csv_features(path, IngestConfig(), overrides={"latitude": "SURVEY_Y"})


def test_override_naming_absent_column_raises_not_fuzzes(tmp_path):
    from app.ingest.contract import FieldMapInvalidError
    from app.ingest.reader import read_csv_features

    path = _write_csv(tmp_path)
    cfg = IngestConfig()

    with pytest.raises(FieldMapInvalidError) as exc:
        read_csv_features(path, cfg, overrides={"latitude": "does_not_exist"})

    err = exc.value
    assert err.code == "FIELD_MAP_INVALID"
    assert err.http_status == 422
    assert err.detail["columns"] == ["Lat", "Long", "Plot", "survey_x", "survey_y"]
    assert err.detail["target"] == "latitude"
    assert err.detail["column"] == "does_not_exist"

    # Two-sided: the fuzzy result EXISTS for this header and was deliberately NOT used.
    auto, _ = read_csv_features(path, cfg)
    assert auto[0].geometry["coordinates"] == (10.0, 1.0)


def test_unknown_override_target_is_rejected(tmp_path):
    from app.ingest.contract import FieldMapInvalidError
    from app.ingest.reader import read_csv_features

    path = _write_csv(tmp_path)
    with pytest.raises(FieldMapInvalidError):
        read_csv_features(path, IngestConfig(), overrides={"nonsense_target": "Lat"})


def test_location_name_override_is_effective(tmp_path):
    """The mapping table is useless for naming unless the name override is
    EFFECTIVE. With field_map_name_auto_apply at its default (True), the auto
    path applies the resolver-identified name column ("Plot" -> [A, B]) instead of
    row indices; the override must still demonstrably OVERRIDE that default, so this NC
    overrides to a DIFFERENT column (survey_y) whose values auto would never produce."""
    from app.ingest.reader import read_csv_features

    path = _write_csv(tmp_path)
    cfg = IngestConfig()

    # Default: auto applies the identified name column "Plot" -> the source names.
    auto, _ = read_csv_features(path, cfg)
    assert [f.name for f in auto] == ["A", "B"], "D-1: auto applies the identified name column (source names, not row indices)"

    # Non-vacuous negative control: override to a column auto does NOT pick, so the result
    # DIFFERS from the auto default and proves the override wins. If the override path were
    # broken/ignored, this would yield the auto ["A", "B"] != ["5.5", "6.5"] and FAIL.
    named, _ = read_csv_features(path, cfg, overrides={"location_name": "survey_y"})
    assert [f.name for f in named] == ["5.5", "6.5"]


def test_jobstore_field_map_json_round_trips(tmp_path):
    """Guard: a shifted positional index in _row_to_job is a SILENT field-shift,
    not a crash. Assert the value read back equals the value written."""
    from app.config import AppConfig, DatasetConfig, OutputConfig
    from app.ingest import jobstore

    cfg = AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path=str(tmp_path / "d.duckdb")),
    )
    jobstore.init_jobstore(cfg)
    payload = json.dumps({"latitude": "survey_y", "longitude": "survey_x"})
    jobstore.create_job(
        cfg,
        job_id="j1",
        list_id="l1",
        list_name="n",
        commodity=None,
        tmp_path="/tmp/x.csv",
        field_map_json=payload,
    )

    job = jobstore.get_job(cfg, "j1")
    assert job.field_map_json == payload
    # Every other positional field must still land where it belongs.
    assert (job.job_id, job.list_id, job.list_name, job.tmp_path, job.state) == (
        "j1",
        "l1",
        "n",
        "/tmp/x.csv",
        "queued",
    )
