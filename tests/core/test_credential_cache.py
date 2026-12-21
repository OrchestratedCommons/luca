# SPDX-License-Identifier: Apache-2.0
"""A credential-manager HIT is cached for hours; a resolver FAILURE is never cached.

Covers the CredentialResolverUnavailable error, invalidate_credential_cache and the
cred_resolver_success_cache_s setting. Nothing here calls AWS.
"""
from __future__ import annotations

from pathlib import Path

import pytest

from app.config import AppConfig, DatasetConfig, DatasetSourceS3, SecurityConfig
from app.core import credmanager, datasets, secretstore

ID_NAMES = ("AWS_ACCESS_KEY_ID",)
SECRET_NAMES = ("AWS_SECRET_ACCESS_KEY",)
ID = "t1b-id"
SECRET = "t1b-secret"


@pytest.fixture(autouse=True)
def _reset_credential_manager_cache():
    """Module-level isolation: ``secretstore._CM_CACHE`` is process-global, so reset it (and the
    generation counter) around every test here, independent of ``tests/conftest.py``. The conftest autouse
    fixture already does this per test; keeping it local makes the call-count assertions
    below self-contained."""

    def _reset() -> None:
        with secretstore._CM_CACHE_LOCK:
            secretstore._CM_CACHE.clear()
            secretstore._CM_CACHE_GENERATION += 1

    _reset()
    yield
    _reset()


def _cfg(tmp_path: Path, *, miss_ttl: float = 0.0, success_ttl: float = 21600.0) -> AppConfig:
    uris = {cfg_key: "{root}/t1b.zarr" for cfg_key in datasets._DATASET_KEYS}
    sources = {
        cfg_key: DatasetSourceS3(source_kind="s3", location=f"s3://t1b-bucket/{cfg_key}.zarr", requester_pays=True)
        for cfg_key in datasets._DATASET_KEYS
    }
    return AppConfig(
        datasets=DatasetConfig(
            root="s3://t1b-bucket/prefix",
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


def _pair_stub(calls, *, fail_first: bool = False):
    def _resolve(names, *, powershell_path=None, timeout_s=5.0):
        calls.append(tuple(names))
        if fail_first and len(calls) == 1:
            raise credmanager.CredentialResolverUnavailable("WSL interop is down")
        return {"AWS_ACCESS_KEY_ID": ID, "AWS_SECRET_ACCESS_KEY": SECRET}.get(names[0])

    return _resolve


def test_timeout_then_success_resolves(tmp_path, monkeypatch):
    # One failed read does not poison later lookups. The failure is VISIBLE (a blocked credential naming
    # could_not_look) instead of reading as "not set" — and it is still not cached, so the next call re-reads.
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _pair_stub(calls, fail_first=True))
    cfg = _cfg(tmp_path, miss_ttl=30.0)

    with pytest.raises(secretstore.CredentialSourceBlocked) as blocked:
        secretstore.resolve_credential("dataset_source_s3", cfg)
    assert blocked.value.token == "could_not_look"
    second = secretstore.resolve_credential("dataset_source_s3", cfg)  # no clock advance
    assert second.origin == "credential_manager"
    assert (second.username, second.secret) == (ID, SECRET)
    assert calls.count(ID_NAMES) == 2


def test_success_served_from_cache(tmp_path, monkeypatch):
    # A hit is reused without running the resolver, even with the not-found TTL off.
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _pair_stub(calls))
    cfg = _cfg(tmp_path, miss_ttl=0.0, success_ttl=21600.0)

    for _ in range(5):
        assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(ID_NAMES) == 1
    assert calls.count(SECRET_NAMES) == 1


def test_failure_never_cached(tmp_path, monkeypatch):
    # Failures are retried every call and are never cached; each call reports the refusal by token.
    calls: list[tuple[str, ...]] = []

    def _always_fail(names, *, powershell_path=None, timeout_s=5.0):
        calls.append(tuple(names))
        raise credmanager.CredentialResolverUnavailable("WSL interop is down")

    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _always_fail)
    cfg = _cfg(tmp_path, miss_ttl=30.0)

    for _ in range(3):
        with pytest.raises(secretstore.CredentialSourceBlocked) as blocked:
            secretstore.resolve_credential("dataset_source_s3", cfg)
        assert blocked.value.token == "could_not_look"
    assert calls.count(ID_NAMES) == 3


def test_ttl_expiry_rereads(tmp_path, monkeypatch):
    # Hits expire at the success TTL; not-founds at cred_resolver_cache_s.
    clock = {"t": 1000.0}
    monkeypatch.setattr(secretstore.time, "monotonic", lambda: clock["t"])
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _pair_stub(calls))
    cfg = _cfg(tmp_path, miss_ttl=30.0, success_ttl=21600.0)

    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(ID_NAMES) == 1
    clock["t"] = 1000.0 + 21600.0 - 1  # t0 + ttl - 1: still cached
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(ID_NAMES) == 1
    clock["t"] = 1000.0 + 21600.0 + 1  # t0 + ttl + 1: re-read
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(ID_NAMES) == 2

    # not-found: cached for cred_resolver_cache_s only, re-read at t0+31 s
    secretstore.invalidate_credential_cache()
    misses: list[tuple[str, ...]] = []

    def _miss(names, *, powershell_path=None, timeout_s=5.0):
        misses.append(tuple(names))
        return None

    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _miss)
    clock["t"] = 5000.0
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin in ("store", "none")
    assert misses.count(ID_NAMES) == 1
    clock["t"] = 5000.0 + 29
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin in ("store", "none")
    assert misses.count(ID_NAMES) == 1
    clock["t"] = 5000.0 + 31
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin in ("store", "none")
    assert misses.count(ID_NAMES) == 2


class _AwsError(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.response = {"Error": {"Code": code}}


def test_auth_error_and_store_writes_invalidate(tmp_path, monkeypatch):
    # An auth error, a Settings write, and a racing invalidation all leave no stale credential.
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _pair_stub(calls))
    cfg = _cfg(tmp_path, miss_ttl=30.0)

    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(ID_NAMES) == 1

    monkeypatch.setattr(datasets.xr, "open_zarr", lambda uri, **kw: (_ for _ in ()).throw(_AwsError("InvalidAccessKeyId")))
    with pytest.raises(_AwsError):
        datasets.open_datasets(cfg)
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(ID_NAMES) == 2  # the auth error dropped the cached read

    # control: AccessDenied is not a credential error and leaves the cache primed
    monkeypatch.setattr(datasets.xr, "open_zarr", lambda uri, **kw: (_ for _ in ()).throw(_AwsError("AccessDenied")))
    with pytest.raises(_AwsError):
        datasets.open_datasets(cfg)
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(ID_NAMES) == 2  # still served from cache

    # a successful store_credential write empties it (every caller, not just on_credential_change)
    secretstore.store_credential("google", "t1b-store-google", None, cfg)
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(ID_NAMES) == 3

    # a successful delete_credential removal empties it
    secretstore.store_credential("dataset_source_s3", "t1b-store-s3", ID, cfg)
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(ID_NAMES) == 4
    assert secretstore.delete_credential("dataset_source_s3", cfg) is True
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(ID_NAMES) == 5

    # a stub that invalidates during its own read returns a success value but is never re-planted
    secretstore.invalidate_credential_cache()
    racing: list[tuple[str, ...]] = []

    def _racing(names, *, powershell_path=None, timeout_s=5.0):
        racing.append(tuple(names))
        secretstore.invalidate_credential_cache()
        return {"AWS_ACCESS_KEY_ID": ID, "AWS_SECRET_ACCESS_KEY": SECRET}.get(names[0])

    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _racing)
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert racing.count(ID_NAMES) == 2  # the racing read was not cached


def test_success_ttl_config_validation():
    # The success-TTL key is validated config with a documented default.
    assert SecurityConfig().cred_resolver_success_cache_s == 21600.0
    for bad in (-1.0, float("nan"), float("inf")):
        with pytest.raises(ValueError, match="cred_resolver_success_cache_s"):
            SecurityConfig(cred_resolver_success_cache_s=bad)
    assert SecurityConfig(cred_resolver_success_cache_s=0).cred_resolver_success_cache_s == 0

    lines = Path("config.example.yaml").read_text(encoding="utf-8").splitlines()
    miss = next(i for i, line in enumerate(lines) if line.strip().startswith("cred_resolver_cache_s:"))
    assert "not-found" in "\n".join(lines[miss - 2:miss]).lower()
    hit = next(i for i, line in enumerate(lines) if line.strip().startswith("cred_resolver_success_cache_s:"))
    assert "hit" in "\n".join(lines[hit - 2:hit]).lower()
