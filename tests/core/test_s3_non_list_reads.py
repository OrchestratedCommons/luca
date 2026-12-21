# SPDX-License-Identifier: Apache-2.0
# ruff: noqa: F811
"""The billed reads that belong to no list (manifest, probe, size check, download) are metered
through s3meter and stored with list_id NULL and a named phase; the per-list reads are unchanged."""
from __future__ import annotations

import json
import os

from app.core import source_download, upstream
from app.results import dbconnect, s3cost
from tests.core.test_source_download import env, s3  # noqa: F401  (fixtures)


def _non_list(cfg):
    con = dbconnect.connect(cfg.output.duckdb_path, read_only=True, retry_s=2.0)
    try:
        rows = con.execute("SELECT phase, dataset, op, requests, bytes, cost_usd, list_id FROM s3_metering "
                           "WHERE list_id IS NULL").fetchall()
        return rows, s3cost.list_reads(con, cfg.datasets.cost_model)
    finally:
        con.close()


def _phases(rows):
    return {r[0] for r in rows}


def test_the_manifest_get_is_one_metered_row_with_a_null_list(env, s3):  # noqa: F811
    cfg, (_server, bucket) = env["cfg"], s3
    (bucket / "m.json").write_text(json.dumps({"version": "v1", "zarrs": []}))
    cfg.datasets.upstream.manifest_uri = "s3://fake-gnw/m.json"
    upstream.read_manifest(cfg)
    rows, reads = _non_list(cfg)
    assert _phases(rows) == {"manifest"} and sum(r[3] for r in rows) >= 1 and all(r[5] > 0 for r in rows if r[4])
    assert reads == {}


def test_a_size_listing_is_metered_as_size_check(env):
    cfg = env["cfg"]
    source_download.dataset_size(cfg, "pixel_area", allow_listing=True)
    rows, reads = _non_list(cfg)
    assert _phases(rows) == {"size_check"} and {r[1] for r in rows} == {"pixel_area"} and reads == {}


def test_a_source_probe_is_metered_as_probe(env):
    cfg = env["cfg"]
    env["client"].post("/api/settings/sources/pixel_area/probe")
    rows, reads = _non_list(cfg)
    assert _phases(rows) == {"probe"} and sum(r[3] for r in rows) >= 1 and reads == {}


def test_a_download_is_one_metered_job_including_its_listing(env):
    cfg, client, root = env["cfg"], env["client"], env["root"]
    client.post("/api/settings/sources/pixel_area/download", json={"destination": str(root / "gnw"), "acknowledge_cost": True})
    assert source_download.run_download_pass(cfg) is not None
    rows, reads = _non_list(cfg)
    assert _phases(rows) == {"download"}                         # the nested listing joins the job's meter
    assert sum(r[4] for r in rows if r[2] == "GET") >= 4 * 3000 and reads == {}


def _list_requests(rows):
    return sum(r[3] for r in rows if r[2] == "LIST")


def test_every_probe_records_the_same_list_count_even_when_a_filesystem_was_cached(env):
    """The billed location LIST goes through a fresh metered filesystem, never a cached unmetered one."""
    cfg, client = env["cfg"], env["client"]
    client.post("/api/settings/sources/pixel_area/probe")
    first = _list_requests(_non_list(cfg)[0])
    assert first >= 1
    client.post("/api/settings/sources/pixel_area/probe")
    assert _list_requests(_non_list(cfg)[0]) == 2 * first


def test_a_failed_probe_still_records_its_list_rows(env):
    from app.core import sourceconfig

    cfg, client = env["cfg"], env["client"]
    sourceconfig.persist_source(cfg, "pixel_area", sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": "s3://no-such-bucket/pixel.zarr", "requester_pays": True}))
    client.post("/api/settings/sources/pixel_area/probe")
    first = _list_requests(_non_list(cfg)[0])
    assert first >= 1
    client.post("/api/settings/sources/pixel_area/probe")
    rows, _ = _non_list(cfg)
    assert _phases(rows) == {"probe"} and _list_requests(rows) == 2 * first


def test_the_location_list_is_handed_fresh_metered_storage_options(env, monkeypatch):
    """The billed LIST must never be served by a cached, unmetered filesystem: its options force a fresh instance."""
    from app.core import awscheck

    seen = []
    real = awscheck.check_location
    monkeypatch.setattr(awscheck, "check_location", lambda loc, opts: (seen.append(dict(opts)), real(loc, opts))[1])
    env["client"].post("/api/settings/sources/pixel_area/probe")
    assert seen and all(o.get("skip_instance_cache") is True for o in seen)


def test_a_public_s3_manifest_with_empty_options_is_still_metered(env, s3, monkeypatch):  # noqa: F811
    cfg, (_server, bucket) = env["cfg"], s3
    (bucket / "m.json").write_text(json.dumps({"version": "v1", "zarrs": []}))
    cfg.datasets.upstream.manifest_uri = "s3://fake-gnw/m.json"
    monkeypatch.setattr(upstream, "_manifest_options", lambda *a, **k: {})
    assert upstream._manifest_options(cfg, None) == {}   # the precondition: no options at all
    monkeypatch.setenv("AWS_ENDPOINT_URL", _server.endpoint_url)   # ambient config reaches the fake, as a public bucket would
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "k")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "s")
    monkeypatch.setenv("AWS_DEFAULT_REGION", "us-east-1")
    import fsspec
    fsspec.filesystem("s3")   # an unmetered, cached instance for the very same (empty) options: the trap
    upstream.read_manifest(cfg)
    rows, _reads = _non_list(cfg)
    assert _phases(rows) == {"manifest"} and any(r[2] == "GET" and r[3] >= 1 for r in rows)


def _refresh_env(env, monkeypatch, *, outer: bool):
    from app.core import refresh, s3meter

    def fake_open(cfg):
        meter = s3meter.active()
        for key in ("pixel_area", "sbtn_loss"):
            with s3meter.dataset(key):
                meter.add(key, "GET", 1000)
        return {}

    monkeypatch.setattr(refresh, "open_datasets", fake_open)
    monkeypatch.setattr(refresh, "read_dataset_meta", lambda *a, **k: {"derived_floor": None, "derived_stamp": None})
    monkeypatch.setattr(refresh, "resolve_alerts_window", lambda *a, **k: None)
    monkeypatch.setattr(refresh, "process_features", lambda *a, **k: ([], [], []))
    return refresh, s3meter


def test_a_refresh_is_metered_as_a_list_read_attributed_to_datasets(env, monkeypatch):
    cfg = env["cfg"]
    refresh, _s3meter = _refresh_env(env, monkeypatch, outer=False)
    refresh._recompute_list_tables(cfg, "LIST-L", [object()], None, None, "v1", refresh.RefreshReport("v1"), datasets=None)
    con = dbconnect.connect(cfg.output.duckdb_path, read_only=True, retry_s=2.0)
    try:
        rows = con.execute("SELECT list_id, phase, dataset FROM s3_metering").fetchall()
        reads = s3cost.list_reads(con, cfg.datasets.cost_model)
    finally:
        con.close()
    assert {r[0] for r in rows} == {"LIST-L"} and {r[1] for r in rows} == {"refresh"}
    assert {r[2] for r in rows} == {"pixel_area", "sbtn_loss"} and "LIST-L" in reads


def test_a_refresh_inside_an_open_meter_joins_it_and_writes_nothing(env, monkeypatch):
    cfg = env["cfg"]
    refresh, s3meter = _refresh_env(env, monkeypatch, outer=True)
    with s3meter.metering("OUTER", "analysis") as outer:
        refresh._recompute_list_tables(cfg, "LIST-L", [object()], None, None, "v1", refresh.RefreshReport("v1"),
                                       datasets=None)
        assert outer.totals()["requests"] == 2
    if not os.path.exists(cfg.output.duckdb_path):
        return   # nothing written at all
    con = dbconnect.connect(cfg.output.duckdb_path, read_only=True, retry_s=2.0)
    try:
        has = con.execute("SELECT count(*) FROM duckdb_tables() WHERE table_name = 's3_metering'").fetchone()[0]
        n = con.execute("SELECT count(*) FROM s3_metering WHERE phase = 'refresh'").fetchone()[0] if has else 0
    finally:
        con.close()
    assert n == 0
