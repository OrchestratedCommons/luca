# SPDX-License-Identifier: Apache-2.0
"""The displayed location values must match the source document.

The field-map resolver identifies the source's name column and publishes it as
``suggested_column``. Ingest must apply it, so a committed list shows the names from
the source file (``Synthetic Plot 01, ...``) rather than the row index (``1, 2, 3 ...``).

Every test drives the real ``read_csv_features`` / ``propose_field_map`` /
``run_upload_job`` against a small synthetic CSV; nothing re-asserts a mock against itself.
``test_displayed_names_match_source_document`` is the key one: without the fix it
fails with ``['1','2','3','4','5'] != ['Synthetic Plot 01', ...]``.
"""
from __future__ import annotations

import csv
import json
from pathlib import Path

import pytest

from app.config import IngestConfig

FIXTURE = Path(__file__).resolve().parent.parent / "fixtures" / "mapped_values" / "A1_SYN_4326_XY.csv"

# The names exactly as written in the fixture.
SOURCE_NAMES = [
    "Synthetic Plot 01",
    "Synthetic Plot 02",
    "Synthetic Plot 03",
    "Synthetic Plot 04",
    "Synthetic Plot 05",
]
# (lon, lat) exactly as written in the file; the geometry pipeline must not perturb them.
SOURCE_LONLAT = [
    (67.39998674, 48.10000991),
    (67.39434423, 48.1031367),
    (67.40644755, 48.09720735),
    (67.39798893, 48.09497188),
    (67.40436966, 48.10447476),
]


def _shipped_ingest_cfg():
    """The shipped config posture, not a hand-built IngestConfig.

    ``load_config("config.yaml")`` layers the deployer's untracked local config over
    the tracked ``config.example.yaml`` defaults, which is what the deployed app
    resolves. A bare ``IngestConfig()`` would test the code default instead.
    """
    from app.config import load_config

    return load_config("config.yaml").ingest


def _rows() -> list[dict]:
    with open(FIXTURE, newline="", encoding="utf-8-sig") as fh:
        return list(csv.DictReader(fh))


def _header() -> list[str]:
    with open(FIXTURE, newline="", encoding="utf-8-sig") as fh:
        return list(csv.DictReader(fh).fieldnames or [])


def test_fixture_is_the_sample():
    """Guard the fixture itself: if it drifts, the name assertions stop meaning anything."""
    rows = _rows()
    assert _header() == ["Plot", "Lat", "Lon"]
    assert [r["Plot"] for r in rows] == SOURCE_NAMES


# ── displayed names ────────────────────────────────────────────────────────────

def test_displayed_names_match_source_document():
    """Names come from the source file, not the row index.

    Without the fix this fails with ``['1','2','3','4','5']``: the resolver knew the name
    column was 'Plot' and the reader used the row index anyway.
    """
    from app.ingest.reader import read_csv_features

    feats, _counts = read_csv_features(str(FIXTURE), _shipped_ingest_cfg())

    assert [f.name for f in feats] == SOURCE_NAMES


# ── the identified column is the applied column ────────────────────────────────

def test_identified_name_column_is_actually_applied():
    """The column the proposal shows the user is the column ingest names by.

    The proposal must report ``location_name.column == 'Plot'`` (applied), not only
    carry ``suggested_column == 'Plot'``.
    """
    from app.ingest.reader import read_csv_features
    from app.ingest.validators import propose_field_map

    cfg_ingest = _shipped_ingest_cfg()
    proposal = propose_field_map(_header(), cfg_ingest, _rows())
    by_target = {t["target"]: t for t in proposal["targets"]}
    name_target = by_target["location_name"]

    assert name_target["column"] == "Plot", (
        "the resolver identified the name column but did not publish it as APPLIED: "
        f"{name_target}"
    )
    assert name_target["suggested_column"] == "Plot", "provenance must survive the fix"

    # The real reader names by that very column.
    feats, _counts = read_csv_features(str(FIXTURE), cfg_ingest)
    assert [f.name for f in feats] == [r[name_target["column"]] for r in _rows()]


# ── the value pipeline is unchanged ────────────────────────────────────────────

def test_geometry_values_are_unchanged_by_the_fix():
    from app.ingest.reader import read_csv_features

    feats, counts = read_csv_features(str(FIXTURE), _shipped_ingest_cfg())

    assert counts.rows_in_file == 5
    assert counts.rows_parsed == 5
    for feat, (lon, lat) in zip(feats, SOURCE_LONLAT):
        assert feat.geometry is not None
        assert tuple(feat.geometry["coordinates"][:2]) == (lon, lat)


# ── the escape hatch works ─────────────────────────────────────────────────────

def test_flag_off_preserves_legacy_row_order_naming():
    """`field_map_name_auto_apply=False` keeps the row-index naming."""
    from app.ingest.reader import read_csv_features

    cfg = IngestConfig(field_map_name_auto_apply=False)
    feats, _counts = read_csv_features(str(FIXTURE), cfg)

    assert [f.name for f in feats] == ["1", "2", "3", "4", "5"]


# ── user choice beats the suggestion ───────────────────────────────────────────

def test_explicit_override_still_beats_the_suggestion():
    from app.ingest.reader import read_csv_features

    cfg_ingest = _shipped_ingest_cfg()
    feats, _counts = read_csv_features(
        str(FIXTURE), cfg_ingest, overrides={"location_name": "Lat"}
    )

    assert [f.name for f in feats] == [r["Lat"] for r in _rows()]
    assert [f.name for f in feats] != SOURCE_NAMES, "the override must not be ignored"


# ── the persisted field map survives a worker with no request scope ────────────

def test_persisted_field_map_survives_a_request_scopeless_worker(tmp_path, monkeypatch):
    """`run_upload_job` re-reads the file in a background thread, so the field map (like
    sizing) must come from the persisted job row, never from request scope.

    If the job row's ``field_map_json`` were ignored when the dispatch carries no
    request-scope closure, the worker would re-map automatically and show wrong values.
    """
    import shutil

    import duckdb

    import app.core.datasets as datasets_mod
    import app.core.engine as engine_mod
    from app.config import AppConfig, AsyncUploadConfig, DatasetConfig, OutputConfig
    from app.core.models import AlertsResult, Post2020Result
    from app.ingest import jobstore
    from app.ingest.contract import run_upload_job
    from app.results import schema as result_schema

    db = str(tmp_path / "display.duckdb")
    con = duckdb.connect(db)
    result_schema.init_db(con, [2021, 2022])
    con.close()

    cfg = AppConfig(
        datasets=DatasetConfig(
            root="/tmp/none",
            uris={
                "pixel_area": "pixel_area.zarr",
                "sbtn_area": "sbtn_area.zarr",
                "jrc_area": "jrc_area.zarr",
                "int_dist": "int_dist.zarr",
                "tcl_drivers": "tcl_drivers.zarr",
                "tcl_year": "tcl_year.zarr",
            },
        ),
        output=OutputConfig(duckdb_path=db),
        ingest=IngestConfig(
            upload_enabled=True,
            async_upload=AsyncUploadConfig(
                enabled=True,
                progress_flush_ms=0,
                max_concurrent_jobs=1,
                max_inflight_jobs=32,
                job_sweep_interval_s=0,
            ),
        ),
    )

    monkeypatch.setattr(datasets_mod, "open_datasets", lambda cfg: {})
    monkeypatch.setattr(
        datasets_mod,
        "read_dataset_meta",
        lambda ds, cfg=None: {"derived_floor": None, "derived_stamp": None},
    )

    def _fake_process(feats, datasets, cfg, window, progress_cb=None, should_halt=None):
        post = [
            Post2020Result(
                location_id=f.location_id,
                name=f.name,
                status="ok",
                geometry_geojson=f.geometry,
            )
            for f in feats
        ]
        alerts = [AlertsResult(location_id=f.location_id, name=f.name, status="ok") for f in feats]
        return post, alerts, []

    monkeypatch.setattr(engine_mod, "process_features", _fake_process)

    src = str(tmp_path / "upload.csv")
    shutil.copyfile(FIXTURE, src)

    jobstore.init_jobstore(cfg)
    jobstore.create_job(
        cfg,
        job_id="a2job",
        list_id="a2list",
        list_name="A2",
        commodity=None,
        tmp_path=src,
        # The user's confirmed map, persisted at POST time. It deliberately differs from
        # the column the resolver would auto-pick, so an automatic re-map is visible.
        field_map_json=json.dumps({"location_name": "Lat"}),
    )

    # No request-scope closure is passed: the worker must recover the map from the row.
    run_upload_job(
        src,
        cfg,
        job_id="a2job",
        list_id="a2list",
        list_name="A2",
        field_map=None,
    )

    job = jobstore.get_job(cfg, "a2job")
    assert job.state == "awaiting_commit", f"worker failed: {job.error_code} {job.error_message}"

    names = [r.name for r in jobstore.get_records(cfg, "a2job")]
    assert names == [r["Lat"] for r in _rows()], (
        "the worker ignored the PERSISTED field map and re-mapped from scratch"
    )
