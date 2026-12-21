# SPDX-License-Identifier: Apache-2.0

"""Run again with current data (a NEW list named after the source plus the first free " (n)" copy suffix; the
original is untouched), the "Newer data available" marker, and the measured S3 cost of a run.

Everything runs the REAL pipeline: the real upload job + real engine over six small synthetic zarrs (five local, the
alerts store served by tests/fakes3.py through a real s3fs client), the real rerun job, the real bridge. The S3
measurement is checked against the fake server's OWN count of the requests it answered and the bytes it sent (an
independent party), never against the meter itself. Nothing here reaches AWS.

- Preview: per dataset what the original run recorded vs what is read now; changed / billed flags; estimate null
   until a run is measured.
- Refusal: BY NAME without the cost acknowledgement when a current source is billed; nothing created, nothing read.
- Rerun: creates a new list with the same locations, processed on today's sources; the original's rows, run record
   and exports are byte-identical before/after; the S3 reads are measured and costed.
- Name collision: the source name plus the first free conventional " (n)" suffix (dateless; a name compares
   trimmed and case-folded, and one trailing " (n)" continues the series).
- Marker: on/off (recorded identity vs current config; legacy uri-only records compare kind + location).
- Metering: concurrent metered jobs through the real s3fs sync path + a thread pool never cross-count.
- Cost: arithmetic from config.
"""

from __future__ import annotations
from app.results import dbconnect  # in-process opens share the app's configuration

import hashlib
import json
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from functools import lru_cache
from pathlib import Path

import duckdb
import numpy as np
import pytest
import xarray as xr
import yaml
from fastapi.testclient import TestClient

from app.config import load_config
from app.core import secretstore, sourceconfig
from tests import fakes3
from tests.fakekeys import aws_access_key_id

pytestmark = pytest.mark.register

BUCKET = "fake-gnw"
KEY_ID, SECRET = aws_access_key_id("rerun"), "rerun-secret-canary"
INT_DIST_REL = "zarrs/intdist.date_conf.v20260906.zarr"
N = 32
_DAY = (date(2026, 1, 15) - date(2014, 12, 31)).days
_VARS = {
    "pixel_area": {"band_data": ("float32", 100.0)},
    "sbtn_area": {"band_data": ("float32", 1.0)},
    "jrc_area": {"band_data": ("float32", 1.0)},
    "tcl_year": {"band_data": ("float32", 21.0)},
    "tcl_drivers": {"band_data": ("float32", 1.0)},
    "int_dist": {"alert_date": ("int32", _DAY), "confidence": ("int8", 3)},
}
LABEL = "9/25/2026"


def _write(path: Path, dvars: dict) -> None:
    x = np.arange(N, dtype="float64") + 0.5
    y = (np.arange(N, dtype="float64") + 0.5)[::-1]
    ds = xr.Dataset({k: (("y", "x"), np.full((N, N), fill, dtype=dt)) for k, (dt, fill) in dvars.items()},
                    coords={"y": y, "x": x})
    path.parent.mkdir(parents=True, exist_ok=True)
    ds.chunk({"y": 8, "x": 8}).to_zarr(str(path), mode="w", consolidated=False)


def _geojson(n: int) -> bytes:
    feats = []
    for i in range(n):
        x0 = 4 + 5 * i
        ring = [[x0, 4], [x0 + 3, 4], [x0 + 3, 7], [x0, 7], [x0, 4]]
        feats.append({"type": "Feature", "properties": {"Location_Name": f"Plot {i + 1}"},
                      "geometry": {"type": "Polygon", "coordinates": [ring]}})
    return json.dumps({"type": "FeatureCollection", "features": feats}).encode()


@pytest.fixture
def env(tmp_path, monkeypatch):
    from app.api import deps
    from app.api.main import create_app
    from app.api.routers import lists as lists_router
    import app.ingest.contract as contract_mod

    bucket = tmp_path / "bucket"
    _write(bucket / INT_DIST_REL, _VARS["int_dist"])
    # WRI's list names the edition the fixture stores, so a billed rerun's check succeeds without a move.
    (bucket / "post2020-manifest.json").write_text(json.dumps({
        "version": 1,
        "zarrs": [{"name": "int_dist_zarr", "location": f"s3://{BUCKET}/{INT_DIST_REL}"}],
    }), encoding="utf-8")
    server = fakes3.start_in_thread(bucket, BUCKET)
    root = tmp_path / "datasets"
    for key, dvars in _VARS.items():
        _write(root / f"{key}.zarr", dvars)

    monkeypatch.setenv("AWS_SHARED_CREDENTIALS_FILE", "/dev/null")
    monkeypatch.setenv("AWS_CONFIG_FILE", "/dev/null")
    payload = {
        "datasets": {
            "root": str(root),
            "uris": {k: "{root}/" + k + ".zarr" for k in _VARS},
            "storage_options": {"client_kwargs": {"endpoint_url": server.endpoint_url},
                                "config_kwargs": {"s3": {"addressing_style": "path"}}},
            "source_store_path": str(tmp_path / "source_config.json"),
            "cache_dir": str(tmp_path / "cache"),
            "upstream": {"manifest_uri": f"s3://{BUCKET}/post2020-manifest.json"},
        },
        "security": {"secret_key_file": str(tmp_path / "secret.key"), "secret_store_dir": str(tmp_path / "secrets.d"),
                     "sts_endpoint_url": server.endpoint_url, "credential_manager_pairs": {}, "probe_timeout_s": 20},
        "output": {"duckdb_path": str(tmp_path / "results.duckdb")},
        "ingest": {"upload_enabled": True,
                   "async_upload": {"enabled": True, "progress_flush_ms": 0, "max_concurrent_jobs": 2,
                                    "max_inflight_jobs": 32, "job_sweep_interval_s": 0}},
        "viz_worker": {"enabled": False, "poll_interval_s": 0},
        "runtime": {"overlay_path": str(tmp_path / "runtime-overlay.yaml")},
    }
    cfg_path = tmp_path / "prod.yaml"
    cfg_path.write_text(yaml.safe_dump(payload), encoding="utf-8")
    loader = lru_cache()(lambda: load_config(str(cfg_path)))
    monkeypatch.setattr(deps, "get_config", loader)
    cfg = loader()
    secretstore.store_credential("dataset_source_s3", SECRET, KEY_ID, cfg)
    contract_mod.reset_async_state()
    client = TestClient(create_app())
    client.app.dependency_overrides[lists_router.get_config] = loader
    yield {"cfg": cfg, "client": client, "server": server, "tmp": tmp_path, "root": root, "loader": loader}
    server.shutdown()


def _switch_alerts_to_wri(cfg) -> None:
    sourceconfig.persist_source(cfg, "int_dist", sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": f"s3://{BUCKET}/{INT_DIST_REL}", "requester_pays": True}))


def _poll(client, job_id: str, terminal=("awaiting_commit", "done", "error"), timeout_s=60.0) -> dict:
    t0 = time.time()
    body = None
    while time.time() - t0 < timeout_s:
        try:
            body = client.get(f"/api/uploads/{job_id}").json()
        except duckdb.BinderException as exc:
            # Known jobstore race: get_job opens its connection without _JOB_DB_LOCK while the
            # worker holds a read-write one -> DuckDB "Unique file handle conflict" (the CI intermittent class). Only
            # that named transient is retried; anything else fails the test.
            if "Unique file handle conflict" not in str(exc):
                raise
            time.sleep(0.1)
            continue
        if body["state"] in terminal:
            return body
        time.sleep(0.1)
    raise AssertionError(f"job {job_id} did not finish: {body}")


def _original(env, n: int = 3, name: str = "Brazil plots") -> str:
    """A list made by the normal upload pipeline on all-local sources (the 'before' vintage)."""
    client = env["client"]
    r = client.post("/api/uploads", files={"file": ("p.geojson", _geojson(n), "application/geo+json")},
                    data={"list_name": name, "commodity": "soy"})
    assert r.status_code == 202, r.text
    st = _poll(client, r.json()["job_id"])
    assert st["state"] == "awaiting_commit", st
    assert client.post(f"/api/uploads/{r.json()['job_id']}/commit").status_code == 201
    return r.json()["list_id"]


def _lists(client) -> dict:
    r = client.get("/api/lists")
    assert r.status_code == 200, r.text
    return {x["list_id"]: x for x in r.json()}


def _fingerprint(env, list_id: str) -> str:
    """Every stored byte of a list: its rows in every display table + its run record + its exports."""
    cfg, client = env["cfg"], env["client"]
    h = hashlib.sha256()
    con = dbconnect.connect(cfg.output.duckdb_path, read_only=True, retry_s=2.0)
    try:
        for table, order in (("lists", "list_id"), ("post2020_results", "location_id"),
                             ("alerts_results", "location_id"), ("alert_day_bins", "location_id, day_number"),
                             ("viz_status", "location_id")):
            rows = con.execute(f"SELECT * FROM {table} WHERE list_id = ? ORDER BY {order}", [list_id]).fetchall()
            h.update(table.encode()); h.update(repr(rows).encode())
    finally:
        con.close()
    for url in (f"/api/lists/{list_id}/export?analysis=post2020", f"/api/lists/{list_id}/export?analysis=alerts",
                f"/api/lists/{list_id}/export/data-used?analysis=post2020"):
        r = client.get(url)
        assert r.status_code == 200, (url, r.text)
        h.update(r.content)
    return h.hexdigest()


def _server_count(server, rel: str) -> tuple[int, int]:
    reqs = [r for r in server.requests if r.get("service") == "s3" and rel in urllib.parse.unquote(r["path"])]
    return len(reqs), sum(r["bytes"] for r in reqs)


# ── preview ────────────────────────────────────────────────────────────────────────────────────────────────────
def test_preview_names_what_changed_and_what_is_billed_and_estimate_is_null_before_a_measurement(env):
    lid = _original(env)
    _switch_alerts_to_wri(env["cfg"])
    r = env["client"].get(f"/api/lists/{lid}/rerun/preview", params={"date_label": LABEL})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["location_count"] == 3
    assert body["new_name"] == "Brazil plots (2)"
    by_key = {d["cfg_key"]: d for d in body["datasets"]}
    assert set(by_key) == set(_VARS)
    assert by_key["int_dist"]["changed"] is True and by_key["int_dist"]["billed"] is True
    assert by_key["int_dist"]["name"] == "Disturbance alerts"
    assert by_key["int_dist"]["original"]["kind"] == "local"
    assert by_key["int_dist"]["original"]["location"].endswith("int_dist.zarr")
    assert by_key["int_dist"]["current"] == {**by_key["int_dist"]["current"], "kind": "s3",
                                             "location": f"s3://{BUCKET}/{INT_DIST_REL}"}
    for key in set(_VARS) - {"int_dist"}:
        assert by_key[key]["changed"] is False and by_key[key]["billed"] is False, key
    assert body["estimate"] is None
    assert env["server"].requests == []  # a preview never reads S3 (no billed request, no manifest read)


# ── refusal ────────────────────────────────────────────────────────────────────────────────────────────────────
def test_rerun_is_refused_by_name_without_the_cost_acknowledgement_and_nothing_is_created(env):
    lid = _original(env)
    _switch_alerts_to_wri(env["cfg"])
    before = set(_lists(env["client"]))
    r = env["client"].post(f"/api/lists/{lid}/rerun", json={"acknowledge_cost": False, "date_label": LABEL})
    assert r.status_code == 409, r.text
    detail = r.json()["detail"]
    assert detail["code"] == "RERUN_COST_NOT_ACKNOWLEDGED"
    assert detail["billed"] == ["int_dist"]
    assert set(_lists(env["client"])) == before
    assert env["server"].requests == []


def test_control_all_local_needs_no_acknowledgement(env):
    lid = _original(env)
    r = env["client"].post(f"/api/lists/{lid}/rerun", json={"date_label": LABEL})
    assert r.status_code == 202, r.text
    assert _poll(env["client"], r.json()["job_id"], terminal=("done", "error"))["state"] == "done"


# ── rerun ──────────────────────────────────────────────────────────────────────────────────────────────────────
def test_rerun_makes_a_new_processed_list_leaves_the_original_byte_identical_and_measures_the_s3_reads(env):
    client, cfg, server = env["client"], env["cfg"], env["server"]
    lid = _original(env)
    con = duckdb.connect(cfg.output.duckdb_path)
    con.execute("UPDATE post2020_results SET annotation = 'checked 2026' WHERE list_id = ? AND location_id = 2", [lid])
    con.close()
    _switch_alerts_to_wri(cfg)
    before = _fingerprint(env, lid)

    r = client.post(f"/api/lists/{lid}/rerun", json={"acknowledge_cost": True, "date_label": LABEL})
    assert r.status_code == 202, r.text
    new_id, job_id = r.json()["list_id"], r.json()["job_id"]
    assert new_id != lid
    # the new list exists at once, in the normal processing state (F-1: nothing shown until finished)
    pending = _lists(client)[new_id]
    assert pending["name"] == "Brazil plots (2)"
    assert pending["status"] in ("INCOMPLETE", "COMPLETE")
    st = _poll(client, job_id, terminal=("done", "error"))
    assert st["state"] == "done", st

    lists = _lists(client)
    new, orig = lists[new_id], lists[lid]
    assert new["status"] == "COMPLETE" and new["location_count"] == 3 and new["commodity"] == "soy"
    con = dbconnect.connect(cfg.output.duckdb_path, read_only=True, retry_s=2.0)
    try:
        q = ("SELECT location_id, load_order, name, geometry_geojson, area_ha_target, annotation, status "
             "FROM post2020_results WHERE list_id = ? ORDER BY load_order")
        assert con.execute(q, [new_id]).fetchall() == con.execute(q, [lid]).fetchall()
    finally:
        con.close()
    # it ran on TODAY's sources: the alerts dataset was read from S3 and the run record says so
    used = {d["dataset"]: d for d in new["data_used"]["datasets"]}
    assert used["int_dist"]["source_kind"] == "s3"
    assert {d["dataset"]: d for d in orig["data_used"]["datasets"]}["int_dist"]["source_kind"] == "local"
    assert new["newer_data_available"] is False and orig["newer_data_available"] is True

    # the original: rows, run record and exports byte-identical
    assert _fingerprint(env, lid) == before

    # the measurement equals what the fake S3 itself answered and sent
    n_req, n_bytes = _server_count(server, INT_DIST_REL)
    assert n_req > 0 and n_bytes > 0
    reads = new["s3_reads"]
    assert reads["requests"] == n_req and reads["bytes"] == n_bytes
    assert [d["dataset"] for d in reads["datasets"]] == ["int_dist"]
    assert orig["s3_reads"] is None
    cm = cfg.datasets.cost_model
    ops = reads["datasets"][0]["by_op"]
    expected = ((ops.get("GET", 0) + ops.get("HEAD", 0) + ops.get("OTHER", 0)) * cm.get_per_1000 / 1000
                + ops.get("LIST", 0) * cm.list_per_1000 / 1000 + n_bytes / 1024 ** 3 * cm.transfer_per_gb)
    assert reads["cost_usd"] == pytest.approx(expected)
    assert reads["price_label"] == "AWS us-east-1 list prices"

    # the next preview has a measured basis: bytes per location x location count, labelled an estimate
    est = client.get(f"/api/lists/{lid}/rerun/preview", params={"date_label": LABEL}).json()["estimate"]
    assert est is not None
    assert est["bytes"] == pytest.approx(n_bytes / 3 * 3)
    assert est["datasets"][0]["cfg_key"] == "int_dist" and est["datasets"][0]["basis_list_id"] == new_id


def test_a_failed_rerun_removes_its_placeholder_and_never_touches_the_original(env, monkeypatch):
    import app.core.engine as engine_mod

    lid = _original(env)
    before = _fingerprint(env, lid)

    def _boom(*_a, **_k):
        raise RuntimeError("engine down")

    monkeypatch.setattr(engine_mod, "process_features", _boom)
    r = env["client"].post(f"/api/lists/{lid}/rerun", json={"date_label": LABEL})
    assert r.status_code == 202, r.text
    assert _poll(env["client"], r.json()["job_id"], terminal=("done", "error"))["state"] == "error"
    assert r.json()["list_id"] not in _lists(env["client"])
    assert _fingerprint(env, lid) == before


# ── name collision ─────────────────────────────────────────────────────────────────────────────────────────────
def test_the_new_name_takes_a_suffix_on_collision(env):
    """A copy is named "<name> (2)"/" (3)" (never a date, whatever `date_label`
    says); a legacy "<name> 2" list does not take a suffix slot."""
    client = env["client"]
    lid = _original(env, n=1, name="Farm A")
    other = _original(env, n=1, name="tmp1")
    third = _original(env, n=1, name="tmp2")
    assert client.patch(f"/api/lists/{other}", json={"name": "Farm A 2"}).status_code == 200
    # a legacy "Farm A 2" is NOT the " (2)" slot: the first free conventional tail is still " (2)"
    assert client.get(f"/api/lists/{lid}/rerun/preview", params={"date_label": LABEL}).json()["new_name"] == "Farm A (2)"
    assert client.patch(f"/api/lists/{other}", json={"name": "Farm A (2)"}).status_code == 200
    assert client.get(f"/api/lists/{lid}/rerun/preview", params={"date_label": LABEL}).json()["new_name"] == "Farm A (3)"
    assert client.patch(f"/api/lists/{third}", json={"name": "Farm A (3)"}).status_code == 200
    assert client.get(f"/api/lists/{lid}/rerun/preview", params={"date_label": LABEL}).json()["new_name"] == "Farm A (4)"


def test_a_name_ending_in_a_number_is_treated_as_a_series_suffix(env):
    """ANY trailing " (n)" is a series suffix, so a copy of a name that
    merely ends in "(n)" continues that series. Through the API: the preview of "Harvest (2025)" names its copy
    "Harvest (2)", and a real copy-of-copy ("X" -> "X (2)" -> its copy "X (3)") never yields "X (2) (2)". The
    copy of "Harvest (2025)" deliberately joins the "Harvest" series."""
    client = env["client"]
    harvest = _original(env, n=1, name="Harvest (2025)")
    assert client.get(f"/api/lists/{harvest}/rerun/preview",
                      params={"date_label": LABEL}).json()["new_name"] == "Harvest (2)"

    x = _original(env, n=1, name="X")
    assert client.get(f"/api/lists/{x}/rerun/preview", params={"date_label": LABEL}).json()["new_name"] == "X (2)"
    # a real copy through the start path: the copy is "X (2)", and ITS copy continues the series to "X (3)"
    r = client.post(f"/api/lists/{x}/rerun", json={"date_label": LABEL})
    assert r.status_code == 202, r.text
    copy_id, job_id = r.json()["list_id"], r.json()["job_id"]
    assert r.json()["name"] == "X (2)"
    assert _poll(client, job_id, terminal=("done", "error"))["state"] == "done"
    assert _lists(client)[copy_id]["name"] == "X (2)"
    assert client.get(f"/api/lists/{copy_id}/rerun/preview",
                      params={"date_label": LABEL}).json()["new_name"] == "X (3)"


# ── marker ─────────────────────────────────────────────────────────────────────────────────────────────────────
def test_marker_is_off_while_sources_match_and_on_once_a_source_differs(env):
    client, cfg = env["client"], env["cfg"]
    lid = _original(env)
    assert _lists(client)[lid]["newer_data_available"] is False          # control: nothing changed
    _switch_alerts_to_wri(cfg)
    assert _lists(client)[lid]["newer_data_available"] is True
    assert env["server"].requests == []                                  # computed locally: no billed request


def test_a_legacy_uri_only_record_compares_kind_and_location(env):
    """Runs recorded before vintage recording carry only {uri, root} (the served 'Brazil 10 plots' shape)."""
    client, cfg = env["client"], env["cfg"]
    lid = _original(env)
    root = str(env["root"])
    legacy = {k: {"uri": f"{root}/{k}.zarr", "root": root} for k in _VARS}
    con = duckdb.connect(cfg.output.duckdb_path)
    con.execute("UPDATE lists SET dataset_version = ? WHERE list_id = ?", [json.dumps(legacy), lid])
    con.close()
    assert _lists(client)[lid]["newer_data_available"] is False
    _switch_alerts_to_wri(cfg)
    assert _lists(client)[lid]["newer_data_available"] is True
    body = client.get(f"/api/lists/{lid}/rerun/preview", params={"date_label": LABEL}).json()
    changed = [d["cfg_key"] for d in body["datasets"] if d["changed"]]
    assert changed == ["int_dist"]


# ── metering ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_two_concurrent_metered_jobs_never_cross_count_through_the_real_s3fs_path(tmp_path):
    from app.core import s3meter

    bucket = tmp_path / "bucket"
    _write(bucket / "a.zarr", {"band_data": ("float32", 1.0)})
    x = np.arange(64) + 0.5
    xr.Dataset({"band_data": (("y", "x"), np.random.rand(64, 64).astype("float32"))}, coords={"y": x, "x": x}) \
        .chunk({"y": 8, "x": 8}).to_zarr(str(bucket / "b.zarr"), mode="w", consolidated=False)
    server = fakes3.start_in_thread(bucket, "bkt")
    try:
        def job(name: str) -> s3meter.Meter:
            with s3meter.metering(f"list-{name}", "analysis") as meter:
                with s3meter.dataset(name):
                    kw = s3meter.metered_open_kwargs({"consolidated": False,
                                                      "storage_options": fakes3.storage_options_for(server)})
                    ds = xr.open_zarr(f"s3://bkt/{name}.zarr", chunks={}, **kw)
                float(ds["band_data"].sum().compute(scheduler="threads"))   # reads on dask worker threads
            return meter

        with ThreadPoolExecutor(2) as pool:
            fa, fb = pool.submit(job, "a"), pool.submit(job, "b")
            ma, mb = fa.result(), fb.result()
        for meter, name in ((ma, "a"), (mb, "b")):
            n_req, n_bytes = _server_count(server, f"{name}.zarr")
            assert {r[0] for r in meter.rows()} == {name}
            assert meter.totals() == {"requests": n_req, "bytes": n_bytes}, name
        assert ma.totals()["requests"] + mb.totals()["requests"] == len(server.requests)
    finally:
        server.shutdown()


def test_control_an_unmetered_open_counts_nothing(tmp_path):
    from app.core import s3meter

    bucket = tmp_path / "bucket"
    _write(bucket / "a.zarr", {"band_data": ("float32", 1.0)})
    server = fakes3.start_in_thread(bucket, "bkt")
    try:
        with s3meter.metering("list-x", "analysis") as meter:
            pass
        ds = xr.open_zarr("s3://bkt/a.zarr", consolidated=False, storage_options=fakes3.storage_options_for(server))
        float(ds["band_data"].sum())
        assert meter.empty and len(server.requests) > 0
    finally:
        server.shutdown()


# ── cost ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_cost_is_requests_times_config_price_plus_bytes_times_config_price_per_gb():
    from app.config import CostModelConfig
    from app.results import s3cost

    default = CostModelConfig()
    assert (default.get_per_1000, default.list_per_1000, default.transfer_per_gb) == (0.0004, 0.005, 0.09)
    by_op = {"GET": 2000, "HEAD": 1000, "LIST": 1000}
    assert s3cost.cost_usd(default, by_op, 2 * 1024 ** 3) == pytest.approx(3 * 0.0004 + 0.005 + 2 * 0.09)
    custom = CostModelConfig(get_per_1000=1.0, list_per_1000=10.0, transfer_per_gb=100.0)
    assert s3cost.cost_usd(custom, {"GET": 500, "LIST": 100, "OTHER": 500}, 1024 ** 3 // 2) == pytest.approx(1.0 + 1.0 + 50.0)
    with pytest.raises(ValueError):
        CostModelConfig(transfer_per_gb=-1)


def test_friendly_dataset_names_are_the_english_ui_names():
    from app.ingest import rerun

    en = json.loads(Path("web/src/locales/en/common.json").read_text(encoding="utf-8"))["settings"]["datasetName"]
    assert rerun.FRIENDLY_NAMES == en
