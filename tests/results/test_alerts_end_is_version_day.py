# SPDX-License-Identifier: Apache-2.0
"""The alerts end of a list is the last available day of the int_dist version the run used, never the run date.

The publisher keeps only recent daily versions, so an older pinned version stops answering; the end is then the date
in the version name (every version the publisher still describes declares that same day). A run that stored the run
date as its end, before this rule, reads as the last day of the version it recorded. Counts do not change.
Offline: the publisher reader is injected; no test touches the network.
"""
from __future__ import annotations

import json

import duckdb
import numpy as np
import pytest
import xarray as xr

from app.config import AnalysisConfig, AppConfig, DatasetConfig, resolve_alerts_window
from app.core import publisher_dates
from app.core.datasets import read_dataset_meta
from app.results import queries, window
from app.results.schema import init_db

pytestmark = pytest.mark.register

OLD_URI = "s3://gnw-monitoring-data/zarrs/intdist.date_conf.v20261004.zarr"
NEW_URI = "s3://gnw-monitoring-data/zarrs/intdist.date_conf.v20261206.zarr"
RUN_DATE = "2026-12-16"


def _cfg(tmp_path, uri: str | None) -> AppConfig:
    uris = {"int_dist": uri} if uri is not None else {"int_dist": "{root}/v3/intdist_date_conf.zarr"}
    return AppConfig(datasets=DatasetConfig(
        root=str(tmp_path / "data"),
        uris=uris,
        source_store_path=str(tmp_path / "source_config.json"),
        cache_dir=str(tmp_path / "cache"),
    ), analysis=AnalysisConfig())


def _publisher(monkeypatch, *, answers: dict | None = None):
    """The publisher reader: a token in `answers` answers with that date; any other token fails as the live API does for
    a version it no longer serves."""
    calls: list[str] = []

    def _read(cfg, token):
        calls.append(token)
        if answers and token in answers:
            return answers[token]
        raise publisher_dates.PublisherReadFailed("version_not_served")

    monkeypatch.setattr(publisher_dates, "read_content_end_date", _read)
    return calls


def _no_attrs_store() -> xr.Dataset:
    return xr.Dataset({"alert_date": (("y", "x"), np.array([[0, 10]], dtype="int32"))})


# ── (1) the version-name date when the publisher cannot answer ──────────────────────────────────────────────────

def test_owner_case_v20261004_unanswered_ends_2026_10_04_never_the_run_date(tmp_path, monkeypatch):
    _publisher(monkeypatch)
    cfg = _cfg(tmp_path, OLD_URI)
    with pytest.warns(RuntimeWarning, match="version_not_served"):
        meta = read_dataset_meta({"int_dist_zarr": _no_attrs_store()}, cfg=cfg)
    assert meta["derived_stamp"] == "2026-10-04"
    w = resolve_alerts_window(cfg.analysis, meta["derived_floor"], meta["derived_stamp"], today=RUN_DATE)
    assert (w["end_date"], w["end_mode"]) == ("2026-10-04", "open")


def test_owner_case_list_without_results_ends_2026_10_04_never_the_run_date(tmp_path, monkeypatch):
    _publisher(monkeypatch)
    monkeypatch.setattr(window, "_run_date_iso", lambda: RUN_DATE)
    cfg = _cfg(tmp_path, OLD_URI)
    conn = duckdb.connect(str(tmp_path / "pending.duckdb"))
    init_db(conn)
    try:
        with pytest.warns(RuntimeWarning):
            got = window.resolve_list_window(conn, cfg, "no-results")
    finally:
        conn.close()
    assert got.stamp == "2026-10-04"
    assert got.stamp != RUN_DATE


def test_v20261206_gives_2026_12_06_answered_or_not(tmp_path, monkeypatch):
    _publisher(monkeypatch, answers={"v20261206": "2026-12-06"})
    assert publisher_dates.declared_end_date(_cfg(tmp_path, NEW_URI), NEW_URI) == "2026-12-06"
    _publisher(monkeypatch)
    with pytest.warns(RuntimeWarning):
        assert publisher_dates.declared_end_date(_cfg(tmp_path / "b", NEW_URI), NEW_URI) == "2026-12-06"


def test_a_publisher_answer_wins_over_the_name_date(tmp_path, monkeypatch):
    calls = _publisher(monkeypatch, answers={"v20261206": "2026-12-05"})
    cfg = _cfg(tmp_path, NEW_URI)
    assert publisher_dates.declared_end_date(cfg, NEW_URI) == "2026-12-05"
    assert calls == ["v20261206"]


def test_the_name_date_is_never_cached_so_a_later_answer_wins(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path, NEW_URI)
    _publisher(monkeypatch)
    with pytest.warns(RuntimeWarning):
        assert publisher_dates.declared_end_date(cfg, NEW_URI) == "2026-12-06"
    assert publisher_dates._load_cache(cfg) == {}
    _publisher(monkeypatch, answers={"v20261206": "2026-12-05"})
    assert publisher_dates.declared_end_date(cfg, NEW_URI) == "2026-12-05"


def test_a_uri_with_no_version_token_still_falls_to_the_run_date(tmp_path, monkeypatch):
    """The known gap (backlog): a source with no version in its path keeps the run-date fallback."""
    calls = _publisher(monkeypatch)
    assert publisher_dates.declared_end_date(_cfg(tmp_path, None), "/mnt/e/datasets/v3/intdist_date_conf.zarr") is None
    assert calls == []


# ── (2) an already-stored run-date end reads as the recorded version's last day ─────────────────────────────────

def _seed(tmp_path, *, recorded_uri: str | None, mode: str = "open_run_date", end: str = RUN_DATE):
    conn = duckdb.connect(str(tmp_path / "stored.duckdb"))
    init_db(conn)
    record = {"int_dist": {"uri": recorded_uri, "source_kind": "s3"}} if recorded_uri else {}
    conn.execute(
        "INSERT INTO lists (list_id, name, location_count, analyses, processed_date, dataset_version) "
        "VALUES ('L1', 'List 1', 2, ['alerts'], ?, ?)",
        [RUN_DATE, json.dumps(record)],
    )
    for loc, area in ((1, 1.25), (2, 0.5)):
        conn.execute(
            """
            INSERT INTO alerts_results (
                list_id, location_id, load_order, name, status,
                total_area_ha, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha,
                window_start, window_start_mode, window_end, window_end_mode
            ) VALUES ('L1', ?, ?, ?, 'ok', 10.0, ?, 0.0, 0.0, '2026-01-01', 'auto', CAST(? AS DATE), ?)
            """,
            [loc, loc, f"Loc {loc}", area, end, mode],
        )
    return conn


def test_a_stored_run_date_end_is_corrected_on_every_read(tmp_path, monkeypatch):
    _publisher(monkeypatch)
    cfg = _cfg(tmp_path, OLD_URI)
    conn = _seed(tmp_path, recorded_uri=OLD_URI)
    try:
        lw = window.resolve_list_window(conn, cfg, "L1")
        rw = window.resolve_window(conn, cfg, "L1")
        data = queries.get_alerts_results(conn, "L1", cfg)
        detail = queries.get_location_detail(conn, "L1", 1, [2021], cfg)
    finally:
        conn.close()
    assert lw.stamp == "2026-10-04" and rw.end == "2026-10-04"
    assert rw.stamp_source == "declared"                       # equals the coverage of the version in use
    ends = {r["location_id"]: str(r["window_end"]) for r in data["rows"]}
    assert ends == {1: "2026-10-04", 2: "2026-10-04"}
    assert detail["window_end"] == "2026-10-04"
    areas = {r["location_id"]: r["alert_area_ha"] for r in data["rows"]}
    assert areas == {1: 1.25, 2: 0.5}                          # counts unchanged
    assert detail["alert_area_ha"] == 1.25


def test_a_stored_open_end_is_not_changed(tmp_path, monkeypatch):
    calls = _publisher(monkeypatch)
    cfg = _cfg(tmp_path, OLD_URI)
    conn = _seed(tmp_path, recorded_uri=OLD_URI, mode="open", end="2026-10-01")
    try:
        data = queries.get_alerts_results(conn, "L1", cfg)
    finally:
        conn.close()
    assert {str(r["window_end"]) for r in data["rows"]} == {"2026-10-01"}
    assert calls == []                                          # no lookup without a run-date row


def test_a_run_that_recorded_no_version_keeps_its_stored_end(tmp_path, monkeypatch):
    """The known gap (backlog): no recorded version token, nothing to correct with."""
    _publisher(monkeypatch)
    monkeypatch.setattr(window, "publisher_stamp", lambda cfg: None)
    cfg = _cfg(tmp_path, None)
    conn = _seed(tmp_path, recorded_uri="/mnt/e/datasets/v3/intdist_date_conf.zarr")
    try:
        lw = window.resolve_list_window(conn, cfg, "L1")
        rw = window.resolve_window(conn, cfg, "L1")
    finally:
        conn.close()
    assert lw.stamp == RUN_DATE
    assert rw.stamp_source == "config"                          # still captioned as a non-data bound


# ── (3) reading an already-run list never asks the publisher ────────────────────────────────────────────────────

def test_reading_an_already_run_list_never_asks_the_publisher(tmp_path, monkeypatch):
    calls: list[str] = []

    def _fail(cfg, token):
        calls.append(token)
        raise publisher_dates.PublisherReadFailed("version_not_served")

    monkeypatch.setattr(publisher_dates, "read_content_end_date", _fail)
    cfg = _cfg(tmp_path, OLD_URI)
    conn = _seed(tmp_path, recorded_uri=OLD_URI)
    try:
        data = queries.get_alerts_results(conn, "L1", cfg)
        details = [queries.get_location_detail(conn, "L1", 1, [2021], cfg) for _ in range(10)]
    finally:
        conn.close()
    assert calls == []
    assert {str(r["window_end"]) for r in data["rows"]} == {"2026-10-04"}
    assert {d["window_end"] for d in details} == {"2026-10-04"}


def test_a_cached_publisher_answer_wins_on_display(tmp_path, monkeypatch):
    calls: list[str] = []

    def _fail(cfg, token):
        calls.append(token)
        raise publisher_dates.PublisherReadFailed("version_not_served")

    monkeypatch.setattr(publisher_dates, "read_content_end_date", _fail)
    cfg = _cfg(tmp_path, OLD_URI)
    publisher_dates._write_cache(cfg, {
        "v20261004": {"end_date": "2026-10-03", "read_at": "2026-12-01T00:00:00Z", "url": "u"},
    })
    conn = _seed(tmp_path, recorded_uri=OLD_URI)
    try:
        data = queries.get_alerts_results(conn, "L1", cfg)
        detail = queries.get_location_detail(conn, "L1", 1, [2021], cfg)
    finally:
        conn.close()
    assert calls == []
    assert {str(r["window_end"]) for r in data["rows"]} == {"2026-10-03"}
    assert detail["window_end"] == "2026-10-03"
