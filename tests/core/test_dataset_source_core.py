# SPDX-License-Identifier: Apache-2.0

"""Dataset source core, against a REAL s3fs / botocore client talking to tests/fakes3.py.

Check credentials (STS GetCallerIdentity): a good key names the principal and the account's last 4 digits only; a
   bad key id / a wrong secret name the credential cause; no request touches a bucket.
Test connection: each AWS error code maps to its named cause, the probe echoes the URI, the region and whether
   the requester-pays header was sent, and the secret appears in no response and no log line.
The WRI manifest is the source of the S3 location: config names the manifest URI and each dataset's ENTRY NAME;
   one billed GET fills every card's manifest location; switching kind costs nothing.
The currency state machine: ordered rules, MOVED before STALE, CHECK FAILED never CURRENT, an
   unlinked local folder is UNKNOWN ORIGIN.
config.example.yaml / README name s3://gnw-monitoring-data.
A region mismatch is named (both regions).
The Credential Manager read script compiles (no `using` inside Add-Type -MemberDefinition) and "not found" has its
   own exit code, distinct from a script failure.
"""

from __future__ import annotations

import json
import logging
import subprocess
from functools import lru_cache
from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient

from app.config import load_config
from app.core import credmanager, secretstore, source_download, sourceconfig
from tests import fakekeys, fakes3

pytestmark = pytest.mark.register

REPO = Path(__file__).resolve().parent.parent.parent
BUCKET = "fake-gnw"
GOOD_ID, GOOD_SECRET = fakekeys.aws_access_key_id("N2GOOD"), "good-secret-n2-canary"
BAD_ID, WRONG_SECRET_ID, DENIED_ID = (
    fakekeys.aws_access_key_id("N2BAD"), fakekeys.aws_access_key_id("N2WRONG"), fakekeys.aws_access_key_id("N2DENIED"),
)
ENTRY_FOR = {
    "pixel_area": "pixel_area_zarr",
    "sbtn_area": "sbtn_area_zarr",
    "jrc_area": "jrc_area_zarr",
    "int_dist": "int_dist_zarr",
    "tcl_drivers": "tcl_drivers_zarr",
    "tcl_year": "tcl_zarr",
}


def _store(root: Path, rel: str) -> None:
    """A REAL (tiny) zarr v3 store with the variable the nonempty assertion expects, so "ok" is a true open."""
    import numpy as np
    import xarray as xr

    var = "alert_date" if "intdist" in rel else "band_data"
    ds = xr.Dataset({var: (("y", "x"), np.ones((2, 2), dtype="float32"))}, coords={"y": [0.5, 1.5], "x": [0.5, 1.5]})
    (root / rel).parent.mkdir(parents=True, exist_ok=True)
    ds.to_zarr(root / rel, zarr_format=3, consolidated=False)


def _manifest(root: Path, *, int_dist_path: str = "zarrs/intdist.date_conf.v20260906.zarr", pixel_hash: str = "h-pixel-1",
              pixel_time: str = "2026-07-08T00:00:00Z", drop: str | None = None) -> None:
    entries = [
        ("pixel_area_zarr", "zarrs/pixel.area.v1.zarr", pixel_time, pixel_hash),
        ("tcl_zarr", "zarrs/tcl.year.v1.zarr", "2026-07-08T00:00:00Z", "h-tcl"),
        ("sbtn_area_zarr", "zarrs/sbtn.area.v1.zarr", "2026-07-08T00:00:00Z", "h-sbtn"),
        ("jrc_area_zarr", "zarrs/jrc.area.v1.zarr", "2026-07-08T00:00:00Z", "h-jrc"),
        ("int_dist_zarr", int_dist_path, "2026-09-08T17:44:42Z", "h-int"),
        ("tcl_drivers_zarr", "zarrs/tcl_drivers.categ.v1.zarr", "2026-07-08T00:00:00Z", "h-drv"),
    ]
    payload = {
        "version": 4,
        "zarrs": [
            {"name": n, "location": f"s3://{BUCKET}/{p}", "description": n, "updatetime": t, "hash": h}
            for n, p, t, h in entries
            if n != drop
        ],
    }
    (root / "post2020-manifest.json").write_text(json.dumps(payload), encoding="utf-8")


@pytest.fixture
def s3(tmp_path):
    bucket_root = tmp_path / "bucket"
    bucket_root.mkdir()
    for rel in ("zarrs/pixel.area.v1.zarr", "zarrs/intdist.date_conf.v20260906.zarr"):
        _store(bucket_root, rel)
    _manifest(bucket_root)
    server = fakes3.start_in_thread(bucket_root, BUCKET)
    server.keys = {GOOD_ID: "ok", BAD_ID: "invalid", WRONG_SECRET_ID: "bad_secret", DENIED_ID: "denied"}
    server.strict_keys = True
    server.bucket_region = "us-east-1"
    yield server, bucket_root
    server.shutdown()


def _payload(tmp_path: Path, server, *, roots: list[str] | None = None) -> dict:
    return {
        "datasets": {
            "root": "/tmp/none",
            "uris": {k: "{root}/" + k + ".zarr" for k in ENTRY_FOR},
            "storage_options": {"client_kwargs": {"endpoint_url": server.endpoint_url},
                                "config_kwargs": {"s3": {"addressing_style": "path"}}},
            "source_store_path": str(tmp_path / "source_config.json"),
            "cache_dir": str(tmp_path / "cache"),
            "download_roots": roots or [],
            "upstream": {"manifest_uri": f"s3://{BUCKET}/post2020-manifest.json"},
        },
        "analysis": {"memory_budget_gb": 1.5, "grid_max_cells": 40000, "zoom_adaptive": {"max_cells_ceiling": 200000}},
        "runtime": {"overlay_path": str((tmp_path / "runtime-overlay.yaml").resolve())},
        "security": {
            "secret_key_file": str((tmp_path / "secret.key").resolve()),
            "secret_store_dir": str((tmp_path / "secrets.d").resolve()),
            "sts_endpoint_url": server.endpoint_url,
            "credential_manager_pairs": {},
            "probe_timeout_s": 20,
        },
        "output": {"duckdb_path": str((tmp_path / "test.duckdb").resolve())},
        "ingest": {"async_upload": {"enabled": False}},
        "viz_worker": {"enabled": False, "poll_interval_s": 0},
    }


@pytest.fixture
def env(tmp_path, monkeypatch, s3):
    server, bucket_root = s3
    from app.api import deps
    from app.api.main import create_app
    from app.api.routers import lists as lists_router
    from app.api.routers import settings as settings_router

    for name in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "LUC_ANALYTICS_SOURCE_S3_KEY", "AWS_PROFILE"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("AWS_SHARED_CREDENTIALS_FILE", "/dev/null")
    monkeypatch.setenv("AWS_CONFIG_FILE", "/dev/null")
    root_dir = tmp_path / "state" / "datasets"
    root_dir.mkdir(parents=True)
    cfg_path = tmp_path / "prod.yaml"
    cfg_path.write_text(yaml.safe_dump(_payload(tmp_path, server, roots=[str(root_dir)])), encoding="utf-8")
    loader = lru_cache()(lambda: load_config(str(cfg_path)))
    monkeypatch.setattr(deps, "get_config", loader)
    cfg = loader()
    client = TestClient(create_app())
    client.app.dependency_overrides[settings_router.get_config] = loader
    client.app.dependency_overrides[lists_router.get_config] = loader
    return {"cfg": cfg, "client": client, "server": server, "bucket": bucket_root, "root": root_dir, "tmp": tmp_path}


def _form(location: str, key_id: str = GOOD_ID, secret: str = GOOD_SECRET, *, rp: bool = True) -> dict:
    return {"source_kind": "s3", "location": location, "requester_pays": rp, "username": key_id, "secret": secret}


def _bucket_requests(server) -> list[dict]:
    return [r for r in server.requests if r.get("service") == "s3"]


# ── Check credentials (STS, free, bucket-independent) ─────────────────────────────────────────────────────────────

def test_check_credentials_good_key_names_principal_and_account_last4_and_touches_no_bucket(env):
    client, server = env["client"], env["server"]
    n_bucket = len(_bucket_requests(server))
    r = client.post("/api/settings/credentials/s3/check", json={"username": GOOD_ID, "secret": GOOD_SECRET})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["valid"] is True and body["outcome"] == "ok"
    assert body["account_last4"] == "4821"
    assert body["principal"] == "user/fake-user"
    assert body["credential_origin"] == "form"
    assert "123456784821" not in r.text  # never the whole account id
    assert GOOD_SECRET not in r.text
    assert len(_bucket_requests(server)) == n_bucket  # STS only: no bucket request at all
    assert any(q.get("service") == "sts" for q in server.requests)


@pytest.mark.parametrize("key_id,code", [(BAD_ID, "InvalidClientTokenId"), (WRONG_SECRET_ID, "SignatureDoesNotMatch")])
def test_check_credentials_bad_key_or_wrong_secret_names_the_credential_cause(env, key_id, code):
    r = env["client"].post("/api/settings/credentials/s3/check", json={"username": key_id, "secret": "wrong"})
    body = r.json()
    assert body["valid"] is False and body["outcome"] == "credentials" and body["aws_error_code"] == code
    assert body["account_last4"] is None and body["principal"] is None


def test_check_credentials_uses_the_chain_when_nothing_is_typed_and_says_none_when_absent(env):
    client, cfg = env["client"], env["cfg"]
    none = client.post("/api/settings/credentials/s3/check").json()
    assert none["valid"] is False and none["outcome"] == "no_credential" and none["credential_origin"] == "none"
    secretstore.store_credential("dataset_source_s3", GOOD_SECRET, GOOD_ID, cfg)
    stored = client.post("/api/settings/credentials/s3/check").json()
    assert stored["valid"] is True and stored["credential_origin"] == "store" and stored["account_last4"] == "4821"


@pytest.mark.parametrize("tier", ["env", "store"])
def test_every_chain_tier_validates_in_the_check_response(env, monkeypatch, tier):
    """Every origin the ONE chain can return — env, docker_secret, credential_manager, store — is a member of
    S3CredentialCheckResult.credential_origin, which is the vocabulary of the sibling credential endpoints
    (/api/settings/credentials, the provider probe: `store`), not the source card's legacy `stored`. A
    stored-chain check therefore answers 200, never a response-validation 500."""
    from app.api import schemas

    allowed = set(schemas.S3CredentialCheckResult.model_fields["credential_origin"].annotation.__args__)
    assert {"env", "docker_secret", "credential_manager", "store"} <= allowed
    assert allowed == set(schemas.CredentialStatusItem.model_fields["origin"].annotation.__args__) | {"form"}
    if tier == "env":
        monkeypatch.setenv("AWS_ACCESS_KEY_ID", GOOD_ID)
        monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", GOOD_SECRET)
    else:
        secretstore.store_credential("dataset_source_s3", GOOD_SECRET, GOOD_ID, env["cfg"])
    r = env["client"].post("/api/settings/credentials/s3/check")
    assert r.status_code == 200, r.text
    assert r.json()["credential_origin"] == tier and r.json()["valid"] is True


def test_check_credentials_refuses_a_half_pair_before_any_request(env):
    server = env["server"]
    n = len(server.requests)
    r = env["client"].post("/api/settings/credentials/s3/check", json={"username": GOOD_ID})
    assert r.status_code == 422
    assert len(server.requests) == n


def test_unreachable_sts_is_named_network_not_credentials(env, monkeypatch):
    cfg = env["cfg"]
    monkeypatch.setattr(cfg.security, "sts_endpoint_url", "http://127.0.0.1:9")  # nothing listens on the discard port
    body = env["client"].post("/api/settings/credentials/s3/check", json={"username": GOOD_ID, "secret": GOOD_SECRET}).json()
    assert body["valid"] is False and body["outcome"] == "unreachable"


# ── Test connection names each cause ──────────────────────────────────────────────────────────────────────────────

def _probe(env, body: dict) -> dict:
    r = env["client"].post("/api/settings/sources/pixel_area/probe", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def test_each_aws_error_code_maps_to_its_named_cause(env, caplog):
    server = env["server"]
    good = f"s3://{BUCKET}/zarrs/pixel.area.v1.zarr"
    with caplog.at_level(logging.DEBUG):
        cases = {
            "ok": _probe(env, _form(good)),
            "invalid_id": _probe(env, _form(good, BAD_ID, "x-secret-canary")),
            "wrong_secret": _probe(env, _form(good, WRONG_SECRET_ID, "x-secret-canary")),
            "no_bucket": _probe(env, _form("s3://no-such-bucket-n2/zarrs/pixel.area.v1.zarr")),
            "no_key": _probe(env, _form(f"s3://{BUCKET}/zarrs/pixel.area.v9.zarr")),
            "denied": _probe(env, _form(good, DENIED_ID, "x-secret-canary")),
        }
        server.requester_pays_required = True
        cases["rp_off"] = _probe(env, _form(good, rp=False))
        server.requester_pays_required = False
    assert cases["ok"]["outcome"] == "ok"
    assert cases["invalid_id"]["outcome"] == "gate1_invalid_credential" and cases["invalid_id"]["aws_error_code"] == "InvalidAccessKeyId"
    assert cases["wrong_secret"]["outcome"] == "gate1_invalid_credential" and cases["wrong_secret"]["aws_error_code"] == "SignatureDoesNotMatch"
    assert cases["no_bucket"]["outcome"] == "location_not_found" and cases["no_bucket"]["aws_error_code"] == "NoSuchBucket"
    # an empty prefix is not an AWS error: the listing answered zero objects there (named, no invented AWS code)
    assert cases["no_key"]["outcome"] == "location_not_found" and cases["no_key"]["detail_code"] == "no_objects_at_prefix"
    assert cases["no_key"].get("aws_error_code") is None
    assert cases["denied"]["outcome"] == "permission_denied" and cases["denied"]["aws_error_code"] == "AccessDenied"
    assert cases["rp_off"]["outcome"] == "gate2_requester_pays_disabled"
    # every failure echoes what was probed: the URI, the region, whether the requester-pays header was sent
    for name, res in cases.items():
        assert res["probed_uri"].startswith("s3://"), name
        assert res["region"] == "us-east-1", name
    assert cases["ok"]["request_payer_sent"] is True and cases["rp_off"]["request_payer_sent"] is False
    # distinct causes -> distinct (outcome, detail) pairs: NoSuchBucket and an empty prefix share the "location" cause
    # but never one message (the detail names which)
    failures = {k: (v["outcome"], v["detail_code"]) for k, v in cases.items() if k not in ("ok", "wrong_secret")}
    assert len(set(failures.values())) == len(failures)
    dump = json.dumps(cases) + caplog.text
    assert "x-secret-canary" not in dump and GOOD_SECRET not in dump


def test_region_mismatch_is_named_with_both_regions(env):
    env["server"].bucket_region = "eu-west-1"
    res = _probe(env, _form(f"s3://{BUCKET}/zarrs/pixel.area.v1.zarr"))
    assert res["outcome"] == "region_mismatch"
    assert res["region"] == "us-east-1" and res["bucket_region"] == "eu-west-1"


def test_region_is_a_config_value_per_source_default_us_east_1(tmp_path, s3, monkeypatch):
    server, _root = s3
    payload = _payload(tmp_path, server)
    payload["datasets"]["upstream"]["regions"] = {"int_dist": "eu-west-1"}
    cfg_path = tmp_path / "r.yaml"
    cfg_path.write_text(yaml.safe_dump(payload), encoding="utf-8")
    cfg = load_config(str(cfg_path))
    assert cfg.datasets.upstream.region == "us-east-1"
    src = sourceconfig.form_source("int_dist", sourceconfig.parse_source_config({"source_kind": "s3", "location": "s3://x/y", "requester_pays": True}))
    opts = sourceconfig.explicit_s3_storage_options(cfg, src, "id", "secret")
    assert opts["client_kwargs"]["region_name"] == "eu-west-1"
    src2 = sourceconfig.form_source("pixel_area", sourceconfig.parse_source_config({"source_kind": "s3", "location": "s3://x/y", "requester_pays": True}))
    assert sourceconfig.explicit_s3_storage_options(cfg, src2, "id", "secret")["client_kwargs"]["region_name"] == "us-east-1"
    # the config's own storage_options are never mutated by the per-source region
    assert "region_name" not in cfg.datasets.storage_options["client_kwargs"]


# ── the manifest resolves locations; one billed GET; entry NAMES in config ────────────────────────────────────────

def test_config_names_the_manifest_and_entry_names_never_a_path():
    from app.config import UpstreamConfig

    up = UpstreamConfig()
    assert up.manifest_uri == "s3://gnw-monitoring-data/post2020-manifest.json"
    assert up.region == "us-east-1"
    assert up.entries == ENTRY_FOR


def test_one_billed_get_fills_every_cards_manifest_location(env):
    client, server = env["client"], env["server"]
    refused = client.post("/api/settings/upstream/manifest", json={"acknowledge_requester_pays": False, "username": GOOD_ID, "secret": GOOD_SECRET})
    assert refused.status_code == 422 and refused.json()["detail"] == "requester_pays_not_acknowledged"
    n = len(_bucket_requests(server))
    r = client.post("/api/settings/upstream/manifest", json={"acknowledge_requester_pays": True, "username": GOOD_ID, "secret": GOOD_SECRET})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True and body["version"] == 4
    got = {e["cfg_key"]: e for e in body["entries"]}
    assert got["tcl_year"]["entry_name"] == "tcl_zarr"
    assert got["int_dist"]["location"] == f"s3://{BUCKET}/zarrs/intdist.date_conf.v20260906.zarr"
    new = _bucket_requests(server)[n:]
    assert len(new) == 1 and new[0]["method"] == "GET" and new[0]["request_payer"] == "requester"
    # the cards now carry the manifest location (prefill) — and listing the cards costs nothing
    n2 = len(server.requests)
    items = {s["cfg_key"]: s for s in client.get("/api/settings/sources").json()["sources"]}
    assert len(server.requests) == n2
    assert items["pixel_area"]["manifest_location"] == f"s3://{BUCKET}/zarrs/pixel.area.v1.zarr"
    assert items["pixel_area"]["manifest_entry_name"] == "pixel_area_zarr"
    assert GOOD_SECRET not in r.text


def test_manifest_read_failure_is_named_and_recorded_never_a_location(env):
    sourceconfig.persist_source(env["cfg"], "pixel_area", sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": f"s3://{BUCKET}/zarrs/pixel.area.v1.zarr", "requester_pays": True}))
    body = env["client"].post("/api/settings/upstream/manifest", json={"acknowledge_requester_pays": True, "username": BAD_ID, "secret": "s"}).json()
    assert body["ok"] is False and body["cause"] == "credentials" and body["aws_error_code"] == "InvalidAccessKeyId"
    items = {s["cfg_key"]: s for s in env["client"].get("/api/settings/sources").json()["sources"]}
    assert items["pixel_area"].get("manifest_location") is None
    assert items["pixel_area"]["upstream"]["state"] == "check_failed"


# ── the ordered currency state machine ────────────────────────────────────────────────────────────────────────────

def _read_manifest(env) -> None:
    r = env["client"].post("/api/settings/upstream/manifest", json={"acknowledge_requester_pays": True, "username": GOOD_ID, "secret": GOOD_SECRET})
    assert r.json()["ok"] is True, r.text


def _state(env, cfg_key: str = "pixel_area") -> dict:
    items = {s["cfg_key"]: s for s in env["client"].get("/api/settings/sources").json()["sources"]}
    return items[cfg_key]["upstream"]


def _download_pixel(env) -> None:
    cfg = env["cfg"]
    secretstore.store_credential("dataset_source_s3", GOOD_SECRET, GOOD_ID, cfg)
    sourceconfig.persist_source(cfg, "pixel_area", sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": f"s3://{BUCKET}/zarrs/pixel.area.v1.zarr", "requester_pays": True}))
    r = env["client"].post("/api/settings/sources/pixel_area/download", json={"destination": str(env["root"] / "gnw"), "acknowledge_cost": True})
    assert r.status_code == 200, r.text
    source_download.run_download_pass(cfg)
    assert sourceconfig.effective_source(cfg, "pixel_area").source_kind == "local"


def test_unlinked_local_folder_is_unknown_origin_and_s3_is_not_checked_before_any_read(env):
    cfg = env["cfg"]
    sourceconfig.persist_source(cfg, "sbtn_area", sourceconfig.parse_source_config({"source_kind": "local", "location": "/mnt/d/datasets/sbtn.zarr"}))
    sourceconfig.persist_source(cfg, "pixel_area", sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": f"s3://{BUCKET}/zarrs/pixel.area.v1.zarr", "requester_pays": True}))
    assert _state(env, "sbtn_area")["state"] == "unknown_origin"
    assert _state(env, "pixel_area")["state"] == "not_checked"
    _read_manifest(env)
    assert _state(env, "sbtn_area")["state"] == "unknown_origin"  # a read never links an unlinked folder
    assert _state(env, "pixel_area")["state"] == "current"


def test_s3_card_reading_an_old_path_is_moved(env):
    cfg = env["cfg"]
    sourceconfig.persist_source(cfg, "int_dist", sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": f"s3://{BUCKET}/zarrs/intdist.date_conf.v20260807.zarr", "requester_pays": True}))
    _read_manifest(env)
    up = _state(env, "int_dist")
    assert up["state"] == "moved" and up["entry_location"].endswith("intdist.date_conf.v20260906.zarr")


def test_precedence_moved_before_stale_then_stale_then_current(env):
    _read_manifest(env)
    _download_pixel(env)  # the copy records the manifest entry it copied (location + hash + updatetime)
    assert _state(env)["state"] == "current"
    bucket = env["bucket"]
    # (b) same location, new hash -> STALE
    _manifest(bucket, pixel_hash="h-pixel-2", pixel_time="2026-09-20T00:00:00Z")
    _read_manifest(env)
    assert _state(env)["state"] == "stale"
    # (a) location AND hash differ -> MOVED, never STALE (location is decided first)
    payload = json.loads((bucket / "post2020-manifest.json").read_text())
    for z in payload["zarrs"]:
        if z["name"] == "pixel_area_zarr":
            z["location"] = f"s3://{BUCKET}/zarrs/pixel.area.v2.zarr"
    (bucket / "post2020-manifest.json").write_text(json.dumps(payload))
    _read_manifest(env)
    up = _state(env)
    assert up["state"] == "moved" and up["entry_location"].endswith("pixel.area.v2.zarr")
    # (c) everything identical again -> CURRENT
    _manifest(bucket)
    _read_manifest(env)
    assert _state(env)["state"] == "current"


def test_a_comparison_that_cannot_complete_is_check_failed_with_its_cause_never_current(env):
    _read_manifest(env)
    _download_pixel(env)
    assert _state(env)["state"] == "current"
    # credential refused
    env["client"].post("/api/settings/upstream/manifest", json={"acknowledge_requester_pays": True, "username": BAD_ID, "secret": "s"})
    up = _state(env)
    assert up["state"] == "check_failed" and up["failure_cause"] == "credentials"
    # the entry name is absent from the manifest
    _manifest(env["bucket"], drop="pixel_area_zarr")
    _read_manifest(env)
    up = _state(env)
    assert up["state"] == "check_failed" and up["failure_cause"] == "entry_absent"
    # manifest unreadable (not JSON)
    (env["bucket"] / "post2020-manifest.json").write_text("<html>nope</html>")
    env["client"].post("/api/settings/upstream/manifest", json={"acknowledge_requester_pays": True, "username": GOOD_ID, "secret": GOOD_SECRET})
    up = _state(env)
    assert up["state"] == "check_failed" and up["failure_cause"] == "manifest_unreadable"


def test_an_unreadable_stored_credential_is_named_decrypt_failed_not_an_aws_error(env, monkeypatch):
    """A stored credential the active key cannot decrypt is its own cause, end to end."""
    sourceconfig.persist_source(env["cfg"], "pixel_area", sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": f"s3://{BUCKET}/zarrs/pixel.area.v1.zarr", "requester_pays": True}))

    def _undecryptable(provider, cfg):
        raise secretstore.SecretStoreDecryptError("stored credential is unreadable")

    n = len(env["server"].requests)
    with monkeypatch.context() as m:  # only the manifest read meets the unreadable credential
        m.setattr(secretstore, "resolve_credential", _undecryptable)
        body = env["client"].post("/api/settings/upstream/manifest", json={"acknowledge_requester_pays": True}).json()
    assert body["ok"] is False and body["cause"] == "decrypt_failed"
    assert len(env["server"].requests) == n  # nothing was sent
    up = _state(env)
    assert up["state"] == "check_failed" and up["failure_cause"] == "decrypt_failed"


def test_update_check_compares_the_manifest_entry_not_the_path(env):
    """The same path with new content upstream is STALE (the file listing of the old path would say unchanged)."""
    _read_manifest(env)
    _download_pixel(env)
    _manifest(env["bucket"], pixel_hash="h-pixel-2", pixel_time="2026-09-20T00:00:00Z")
    res = env["client"].get("/api/settings/sources/updates", params={"check": "1", "s3": "1"}).json()
    entry = next(d for d in res["datasets"] if d["cfg_key"] == "pixel_area")
    assert entry["state"] == "stale" and entry["changed"] is True
    assert entry["entry_updatetime"] == "2026-09-20T00:00:00Z"
    assert not (env["root"] / "gnw" / "pixel.area.v1.zarr" / "c" / "0" / "1").exists()  # nothing downloaded by itself


def test_currency_rules_are_ordered_unit():
    from app.core import upstream

    snap = {"read_at": "2026-09-24T00:00:00Z", "last_attempt": {"ok": True, "at": "2026-09-24T00:00:00Z"},
            "zarrs": [{"name": "e", "location": "s3://b/new.zarr", "hash": "h2", "updatetime": "t2"}]}
    copy = {"upstream_entry": {"name": "e", "location": "s3://b/old.zarr", "hash": "h1", "updatetime": "t1"}}
    decide = upstream.decide_currency
    assert decide(kind="local", location="/c", entry_name="e", copy=copy, snapshot=snap)["state"] == "moved"
    same_path = {"upstream_entry": {"name": "e", "location": "s3://b/new.zarr", "hash": "h1", "updatetime": "t2"}}
    assert decide(kind="local", location="/c", entry_name="e", copy=same_path, snapshot=snap)["state"] == "stale"
    fresh = {"upstream_entry": {"name": "e", "location": "s3://b/new.zarr", "hash": "h2", "updatetime": "t2"}}
    assert decide(kind="local", location="/c", entry_name="e", copy=fresh, snapshot=snap)["state"] == "current"
    failed = {**snap, "last_attempt": {"ok": False, "cause": "network", "at": "x"}}
    assert decide(kind="local", location="/c", entry_name="e", copy=fresh, snapshot=failed)["state"] == "check_failed"
    assert decide(kind="local", location="/c", entry_name="e", copy=None, snapshot=snap)["state"] == "unknown_origin"
    assert decide(kind="local", location="/c", entry_name="e", copy=fresh, snapshot=None)["state"] == "not_checked"
    legacy = {"source_uri": "s3://b/new.zarr"}  # a copy made before versions were recorded
    got = decide(kind="local", location="/c", entry_name="e", copy=legacy, snapshot=snap)
    assert got["state"] == "check_failed" and got["failure_cause"] == "copy_version_unrecorded"
    assert decide(kind="s3", location="s3://b/new.zarr", entry_name="e", copy=None, snapshot=snap)["state"] == "current"
    assert decide(kind="s3", location="s3://b/old.zarr", entry_name="e", copy=None, snapshot=snap)["state"] == "moved"


# ── the WRI bucket is the documented default ──────────────────────────────────────────────────────────────────────


def test_example_config_and_readme_name_the_wri_bucket():
    example = (REPO / "config.example.yaml").read_text(encoding="utf-8")
    readme = (REPO / "README.md").read_text(encoding="utf-8")
    assert "s3://gnw-monitoring-data" in example and "post2020-manifest.json" in example
    assert "s3://gnw-monitoring-data" in readme


# ── the Credential Manager read script ────────────────────────────────────────────────────────────────────────────

def test_credread_member_definition_has_no_using_directive():
    """Add-Type -MemberDefinition wraps its text in a class: a `using` line there is a C# compile error, which
    PowerShell reported as exit 1 — the same code as "not found", so the tier silently never worked."""
    script = credmanager._CRED_READ_SCRIPT
    member = script.split('@"', 1)[1].split('"@', 1)[0]
    assert "using " not in member


# the two BEHAVIOUR checks of the read script live in tests/core/test_credmanager.py (conftest stubs the resolver everywhere else)
