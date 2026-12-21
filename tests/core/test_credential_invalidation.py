# SPDX-License-Identifier: Apache-2.0
"""ONE invalidate-on-credential-error helper at EVERY S3 credential consumer, and a
cached credential-manager read is served only under the ACTIVE ttl for its kind.

Every S3 credential consumer must drop the cached credential-manager read when AWS rejects the credential:
``datasets.open_datasets``, ``hydrate._open_layer_store``, the Settings source probe (BOTH legs),
``awscheck.check_credentials`` (STS), the CLI ``check-store`` open, ``upstream.read_manifest`` (which already
routes its failures through ``awscheck.classify``) and the ``source_download`` remote fs calls (``_remote_fs``,
``remote_listing``, ``_copy_one``). Otherwise they keep serving and reporting a rejected key for the full success
TTL (6 h) after a key was rotated in Windows Credential Manager.

``secretstore._credential_manager_lookup`` serves an unexpired ``_CM_CACHE`` entry only when the ACTIVE ttl > 0, so
``cred_resolver_cache_s`` / ``cred_resolver_success_cache_s`` = 0 means "read every time": an entry planted
under an earlier positive TTL is not returned.

``check_location`` classifies a credential refusal into a RETURNED dict, so the caller's ``except`` around it
never fires; the classified path itself routes through the one shared helper. The location-leg test drives the
REAL ``check_location`` (a stub ``fsspec`` filesystem whose ``call_s3`` raises the botocore-shaped error); the
open-leg test stubs ``check_location`` to ok so it stays hermetic. ``tests/conftest.py``'s
``_no_real_aws_location_leg`` autouse fixture also stubs ``check_location``, so this module captures the real
function at import time (fixtures run after collection) and restores it in the location-leg test.

Each test primes the credential-manager hit, drives the consumer with a stub filesystem that raises the
botocore-shaped refusal, and asserts the NEXT resolve invokes the resolver again; an ``AccessDenied`` control
keeps the cache primed. No AWS call is made.
"""
from __future__ import annotations

from pathlib import Path

import click
import pytest

from app.config import AppConfig, DatasetConfig, DatasetSourceS3, SecurityConfig
from app.core import awscheck, datasets, hydrate, secretstore, source_download, upstream
from tests.api.test_api_settings import settings_client_with_sources  # noqa: F401  (fixture, imported for pytest)

ID_NAMES = ("AWS_ACCESS_KEY_ID",)
SECRET_NAMES = ("AWS_SECRET_ACCESS_KEY",)
ID = "t1b-v39c-id"
SECRET = "t1b-v39c-secret"

# The real ``awscheck.check_location``, captured before any fixture runs: tests/conftest.py's
# ``_no_real_aws_location_leg`` autouse fixture replaces the module attribute with an "ok" stub for every test
# in this module, and the location-leg test must drive the REAL instrument.
_REAL_CHECK_LOCATION = awscheck.check_location


def _ok_location(location, storage_options):
    """An "ok" location-leg answer, so the probe reaches the zarr open without a request."""
    return {
        "ok": True,
        "outcome": "ok",
        "detail_code": "ok",
        "aws_error_code": None,
        "bucket_region": None,
        "request_payer_sent": False,
    }


class _RefusingFs:
    """The s3fs-shaped filesystem ``check_location`` builds: its one ListObjectsV2 raises the AWS refusal."""

    req_kw: dict = {}

    def __init__(self, exc: BaseException):
        self._exc = exc

    def call_s3(self, operation: str, **kwargs):
        raise self._exc


class _AwsError(Exception):
    """A botocore-shaped failure: ``awscheck.classify`` reads ``response["Error"]["Code"]``."""

    def __init__(self, code: str):
        super().__init__(code)
        self.response = {"Error": {"Code": code}}


def _cfg(tmp_path: Path, *, miss_ttl: float = 30.0, success_ttl: float = 21600.0) -> AppConfig:
    uris = {cfg_key: "{root}/t1b-v39c.zarr" for cfg_key in datasets._DATASET_KEYS}
    sources = {
        cfg_key: DatasetSourceS3(source_kind="s3", location=f"s3://t1b-v39c-bucket/{cfg_key}.zarr", requester_pays=True)
        for cfg_key in datasets._DATASET_KEYS
    }
    return AppConfig(
        datasets=DatasetConfig(
            root="s3://t1b-v39c-bucket/prefix",
            uris=uris,
            sources=sources,
            source_store_path=str(tmp_path / "state" / "source_config.json"),
        ),
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "secret.key"),
            secret_store_dir=str(tmp_path / "state" / "secrets.d"),
            state_dir=str(tmp_path / "state"),
            cred_resolver_cache_s=miss_ttl,
            cred_resolver_success_cache_s=success_ttl,
        ),
    )


def _pair_stub(calls: list[tuple[str, ...]]):
    def _resolve(names, *, powershell_path=None, timeout_s=5.0):
        calls.append(tuple(names))
        return {"AWS_ACCESS_KEY_ID": ID, "AWS_SECRET_ACCESS_KEY": SECRET}.get(names[0])

    return _resolve


def _prime(cfg: AppConfig, calls: list[tuple[str, ...]]) -> None:
    """One credential-manager HIT in the cache (and one resolver call)."""
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(ID_NAMES) == 1


def _assert_cache_was_dropped(cfg: AppConfig, calls: list[tuple[str, ...]], expected: int) -> None:
    """The next resolve must invoke the resolver again — the cached read is gone."""
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(ID_NAMES) == expected


# ── hydrate._open_layer_store ────────────────────────────────────────────────────────────────────────────────────


def test_hydrate_open_layer_store_auth_error_invalidates_the_cache(tmp_path, monkeypatch):
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _pair_stub(calls))
    cfg = _cfg(tmp_path)
    _prime(cfg, calls)

    monkeypatch.setattr(hydrate.xr, "open_zarr", lambda uri, **kw: (_ for _ in ()).throw(_AwsError("InvalidAccessKeyId")))
    with pytest.raises(_AwsError):
        hydrate._open_layer_store(cfg, "pixel_area_zarr")
    _assert_cache_was_dropped(cfg, calls, 2)


def test_hydrate_access_denied_control_keeps_the_cache(tmp_path, monkeypatch):
    # positive control: AccessDenied is not a credential error, so the cached read stays.
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _pair_stub(calls))
    cfg = _cfg(tmp_path)
    _prime(cfg, calls)

    monkeypatch.setattr(hydrate.xr, "open_zarr", lambda uri, **kw: (_ for _ in ()).throw(_AwsError("AccessDenied")))
    with pytest.raises(_AwsError):
        hydrate._open_layer_store(cfg, "pixel_area_zarr")
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(ID_NAMES) == 1  # still served from the cache


# ── the Settings source probe (both legs) ────────────────────────────────────────────────────────────────────────


def _s3_source_client(settings_client_with_sources, monkeypatch, calls):
    client, cfg = settings_client_with_sources
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _pair_stub(calls))
    put = client.put(
        "/api/settings/sources/pixel_area",
        json={"source_kind": "s3", "location": "s3://t1b-v39c-bucket/pixel_area.zarr", "requester_pays": False},
    )
    assert put.status_code == 200, put.text
    _prime(cfg, calls)
    return client, cfg


def test_settings_probe_open_leg_auth_error_invalidates_the_cache(settings_client_with_sources, monkeypatch):
    # the location leg is answered from a STUB, so this test never reaches the live location instrument;
    # the zarr open is then the failing leg, which must drop the cached credential-manager read.
    import fsspec.core

    calls: list[tuple[str, ...]] = []
    client, cfg = _s3_source_client(settings_client_with_sources, monkeypatch, calls)

    def _tripwire(*args, **kwargs):
        raise AssertionError("the live location instrument was reached")

    monkeypatch.setattr(fsspec.core, "url_to_fs", _tripwire)  # no live ListObjectsV2, ever
    monkeypatch.setattr(awscheck, "check_location", _ok_location)
    monkeypatch.setattr("xarray.open_zarr", lambda uri, **kw: (_ for _ in ()).throw(_AwsError("InvalidAccessKeyId")))
    resp = client.post("/api/settings/sources/pixel_area/probe")
    assert resp.status_code == 200, resp.text
    _assert_cache_was_dropped(cfg, calls, 2)


def test_settings_probe_location_leg_auth_error_invalidates_the_cache(settings_client_with_sources, monkeypatch):
    # The location leg runs BEFORE the zarr open and short-circuits it. Drive the REAL
    # check_location through a stub fsspec filesystem whose call_s3 raises the botocore-shaped refusal: that is
    # the production path, where check_location CLASSIFIES the failure into a returned dict and never raises it.
    import fsspec.core

    calls: list[tuple[str, ...]] = []
    client, cfg = _s3_source_client(settings_client_with_sources, monkeypatch, calls)

    monkeypatch.setattr(awscheck, "check_location", _REAL_CHECK_LOCATION)
    monkeypatch.setattr(
        fsspec.core,
        "url_to_fs",
        lambda location, **kwargs: (_RefusingFs(_AwsError("InvalidAccessKeyId")), "t1b-v39c-bucket/pixel_area.zarr"),
    )
    resp = client.post("/api/settings/sources/pixel_area/probe")
    assert resp.status_code == 200, resp.text
    assert resp.json()["outcome"] == "gate1_invalid_credential"
    _assert_cache_was_dropped(cfg, calls, 2)


def test_settings_probe_location_leg_access_denied_control_keeps_the_cache(settings_client_with_sources, monkeypatch):
    # positive control: AccessDenied is a permission refusal, not a credential one, so the cached read stays.
    import fsspec.core

    calls: list[tuple[str, ...]] = []
    client, cfg = _s3_source_client(settings_client_with_sources, monkeypatch, calls)

    monkeypatch.setattr(awscheck, "check_location", _REAL_CHECK_LOCATION)
    monkeypatch.setattr(
        fsspec.core,
        "url_to_fs",
        lambda location, **kwargs: (_RefusingFs(_AwsError("AccessDenied")), "t1b-v39c-bucket/pixel_area.zarr"),
    )
    resp = client.post("/api/settings/sources/pixel_area/probe")
    assert resp.status_code == 200, resp.text
    assert resp.json()["outcome"] in ("permission_denied", "gate2_requester_pays_disabled")
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(ID_NAMES) == 1  # still served from the cache


# ── awscheck.check_credentials (STS) ─────────────────────────────────────────────────────────────────────────────


class _Sts:
    def __init__(self, exc: BaseException):
        self._exc = exc

    def get_caller_identity(self):
        raise self._exc


def test_check_credentials_auth_error_invalidates_the_cache(tmp_path, monkeypatch):
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _pair_stub(calls))
    cfg = _cfg(tmp_path)
    _prime(cfg, calls)

    monkeypatch.setattr(awscheck, "_sts_client", lambda *a, **k: _Sts(_AwsError("InvalidClientTokenId")))
    body = awscheck.check_credentials(cfg, username=ID, secret=SECRET)
    assert body["valid"] is False and body["outcome"] == "credentials"
    _assert_cache_was_dropped(cfg, calls, 2)


def test_check_credentials_network_failure_control_keeps_the_cache(tmp_path, monkeypatch):
    # positive control: an unreachable STS is not a credential error, so the cached read stays.
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _pair_stub(calls))
    cfg = _cfg(tmp_path)
    _prime(cfg, calls)

    monkeypatch.setattr(awscheck, "_sts_client", lambda *a, **k: _Sts(ConnectionError("connection refused")))
    body = awscheck.check_credentials(cfg, username=ID, secret=SECRET)
    assert body["valid"] is False and body["outcome"] == "unreachable"
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(ID_NAMES) == 1  # still served from the cache


# ── the CLI `check-store` open ───────────────────────────────────────────────────────────────────────────────────


def test_cli_check_store_auth_error_invalidates_the_cache(tmp_path, monkeypatch):
    from app.cli import _doctor_check_store

    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _pair_stub(calls))
    cfg = _cfg(tmp_path)
    monkeypatch.setattr("app.config.load_config", lambda path: cfg)  # _doctor_check_store re-loads by path
    _prime(cfg, calls)

    monkeypatch.setattr("xarray.open_zarr", lambda uri, **kw: (_ for _ in ()).throw(_AwsError("InvalidAccessKeyId")))
    with pytest.raises(click.ClickException) as excinfo:
        _doctor_check_store("unused.yaml")
    assert "InvalidAccessKeyId" in str(excinfo.value)
    _assert_cache_was_dropped(cfg, calls, 2)


# ── ttl 0 means "read every time", never "serve what an earlier config cached" ───────────────────────────────────


def test_zero_ttl_never_serves_an_entry_cached_under_an_earlier_positive_ttl(tmp_path, monkeypatch):
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _pair_stub(calls))

    warm = _cfg(tmp_path, miss_ttl=60.0, success_ttl=60.0)
    _prime(warm, calls)

    off = _cfg(tmp_path, miss_ttl=0.0, success_ttl=0.0)
    _assert_cache_was_dropped(off, calls, 2)

    # the not-found half: an entry planted under a positive miss ttl is likewise not served under ttl 0.
    secretstore.invalidate_credential_cache()
    misses: list[tuple[str, ...]] = []

    def _miss(names, *, powershell_path=None, timeout_s=5.0):
        misses.append(tuple(names))
        return None

    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _miss)
    warm_miss = _cfg(tmp_path, miss_ttl=30.0, success_ttl=0.0)
    assert secretstore.resolve_credential("dataset_source_s3", warm_miss).origin in ("store", "none")
    assert misses.count(ID_NAMES) == 1
    off_miss = _cfg(tmp_path, miss_ttl=0.0, success_ttl=0.0)
    assert secretstore.resolve_credential("dataset_source_s3", off_miss).origin in ("store", "none")
    assert misses.count(ID_NAMES) == 2  # read again, the earlier miss is not served


def test_cred_resolver_cache_s_gets_the_same_finite_check_as_the_success_ttl():
    # the not-found ttl is validated exactly as the success ttl is.
    for bad in (-1.0, float("nan"), float("inf")):
        with pytest.raises(ValueError, match="security.cred_resolver_cache_s"):
            SecurityConfig(cred_resolver_cache_s=bad)
    assert SecurityConfig(cred_resolver_cache_s=0).cred_resolver_cache_s == 0


# ── the remaining S3 credential consumers ────────────────────────────────────────────────────────────────────────


class _FailingFs:
    """An fsspec-shaped filesystem whose remote call raises the AWS refusal. One class serves the
    three consumers under test: ``cat_file`` (read_manifest), ``find`` (remote_listing) and ``get_file`` (the
    copy). ``invalidate_cache`` is a no-op, exactly as a real filesystem's is not the failing call."""

    req_kw: dict = {}

    def __init__(self, exc: BaseException):
        self._exc = exc

    def invalidate_cache(self) -> None:
        pass

    def find(self, root, detail=True):
        raise self._exc

    def cat_file(self, path, start=None, end=None):
        raise self._exc

    def get_file(self, remote_path, local_path):
        raise self._exc


def test_read_manifest_auth_error_invalidates_the_cache(tmp_path, monkeypatch):
    # `Check upstream` is an S3 credential consumer: read_manifest already classifies the failure, and
    # must also drop the cached credential-manager read so the next press re-reads a rotated key.
    import fsspec.core

    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _pair_stub(calls))
    cfg = _cfg(tmp_path)
    _prime(cfg, calls)

    monkeypatch.setattr(
        fsspec.core,
        "url_to_fs",
        lambda location, **kwargs: (_FailingFs(_AwsError("InvalidAccessKeyId")), "t1b-v39c-bucket/post2020-manifest.json"),
    )
    with pytest.raises(upstream.UpstreamReadFailed):
        upstream.read_manifest(cfg)
    _assert_cache_was_dropped(cfg, calls, 2)


def test_read_manifest_access_denied_control_keeps_the_cache(tmp_path, monkeypatch):
    # positive control: AccessDenied is a permission refusal, not a credential one, so the cached read stays.
    import fsspec.core

    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _pair_stub(calls))
    cfg = _cfg(tmp_path)
    _prime(cfg, calls)

    monkeypatch.setattr(
        fsspec.core,
        "url_to_fs",
        lambda location, **kwargs: (_FailingFs(_AwsError("AccessDenied")), "t1b-v39c-bucket/post2020-manifest.json"),
    )
    with pytest.raises(upstream.UpstreamReadFailed):
        upstream.read_manifest(cfg)
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(ID_NAMES) == 1  # still served from the cache


def test_remote_listing_auth_error_invalidates_the_cache(tmp_path, monkeypatch):
    # the source size / listing leg is an S3 credential consumer too.
    import fsspec.core

    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _pair_stub(calls))
    cfg = _cfg(tmp_path)
    _prime(cfg, calls)

    monkeypatch.setattr(
        fsspec.core,
        "url_to_fs",
        lambda location, **kwargs: (_FailingFs(_AwsError("InvalidAccessKeyId")), "t1b-v39c-bucket/pixel_area.zarr"),
    )
    with pytest.raises(_AwsError):
        source_download.remote_listing(cfg, "pixel_area")
    _assert_cache_was_dropped(cfg, calls, 2)


def test_remote_listing_access_denied_control_keeps_the_cache(tmp_path, monkeypatch):
    # positive control: AccessDenied leaves the cached read primed.
    import fsspec.core

    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _pair_stub(calls))
    cfg = _cfg(tmp_path)
    _prime(cfg, calls)

    monkeypatch.setattr(
        fsspec.core,
        "url_to_fs",
        lambda location, **kwargs: (_FailingFs(_AwsError("AccessDenied")), "t1b-v39c-bucket/pixel_area.zarr"),
    )
    with pytest.raises(_AwsError):
        source_download.remote_listing(cfg, "pixel_area")
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(ID_NAMES) == 1  # still served from the cache


def test_source_download_copy_auth_error_invalidates_the_cache(tmp_path, monkeypatch):
    # the download's copy leg is an S3 credential consumer too.
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _pair_stub(calls))
    cfg = _cfg(tmp_path)
    _prime(cfg, calls)

    with pytest.raises(_AwsError):
        source_download._copy_one(
            _FailingFs(_AwsError("InvalidAccessKeyId")), "t1b-v39c-bucket/pixel_area.zarr/key", tmp_path / "copy" / "key"
        )
    _assert_cache_was_dropped(cfg, calls, 2)


def test_source_download_copy_access_denied_control_keeps_the_cache(tmp_path, monkeypatch):
    # positive control: AccessDenied leaves the cached read primed.
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _pair_stub(calls))
    cfg = _cfg(tmp_path)
    _prime(cfg, calls)

    with pytest.raises(_AwsError):
        source_download._copy_one(
            _FailingFs(_AwsError("AccessDenied")), "t1b-v39c-bucket/pixel_area.zarr/key", tmp_path / "copy" / "key"
        )
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(ID_NAMES) == 1  # still served from the cache
