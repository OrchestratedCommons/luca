# SPDX-License-Identifier: Apache-2.0
"""The COLD first CredRead.

When the backend has just started, the first credential-manager read pays the cold WSL->Windows interop +
PowerShell start, which exceeds ``security.cred_resolver_timeout_s`` (measured 5.0), so the first job after
every start would fail ``NoCredentialsError`` and need a manual retry. The process therefore starts COLD and uses
``security.cred_resolver_cold_timeout_s`` until the first read ends ``hit`` or ``not_found``; a background
warm-up (``security.cred_resolver_warmup``) resolves every configured provider through the ONE chain so the
first job finds a warm cache.

Every synthetic value is named ``synthetic-<what>-fixture``. No test here spawns a real PowerShell
(``resolve_named_secret`` is stubbed) and no test makes an AWS call.
"""
from __future__ import annotations

import logging
import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api import deps
from app.api.main import create_app
from app.config import AppConfig, DatasetConfig, OutputConfig, SecurityConfig
from app.core import credmanager, secretstore

ID_NAMES = ("AWS_ACCESS_KEY_ID",)
SECRET_NAMES = ("AWS_SECRET_ACCESS_KEY",)
ID = "synthetic-id-fixture"
SECRET = "synthetic-secret-fixture"

COLD_TIMEOUT = 30.0
NORMAL_TIMEOUT = 5.0


def _resolve_blocked(provider: str, cfg) -> secretstore.CredentialSourceBlocked:
    """Resolve a credential whose only answer is "could not look": it is BLOCKED, by token.

    A read that could not RUN is no longer read as a miss, so a credential with nothing else set answers
    "unknown" instead of "not set".
    """
    with pytest.raises(secretstore.CredentialSourceBlocked) as excinfo:
        secretstore.resolve_credential(provider, cfg)
    assert excinfo.value.token == "could_not_look"
    return excinfo.value
# Positive, shipped-style TTLs for the legs that assert on _CM_CACHE: a 0 ttl disables the cache
# entirely, so "a failure is not cached" would hold even if a failure were cached.
SUCCESS_TTL = 21600.0
MISS_TTL = 30.0


@pytest.fixture(autouse=True)
def _fresh_process_state():
    """``_CM_WARM`` / ``_CM_CACHE`` / ``_CM_INFLIGHT`` are process-global: every test here starts COLD with no
    cached and no in-flight credential-manager read. Written against the base primitives only, so the tests fail
    for the BEHAVIOUR they assert and not because a helper is missing."""
    _reset_state()
    yield
    _reset_state()


def _reset_state() -> None:
    """COLD reset (no dependency on any warm-up helper)."""
    with secretstore._CM_CACHE_LOCK:
        secretstore._CM_CACHE.clear()
        secretstore._CM_CACHE_GENERATION += 1
    setattr(secretstore, "_CM_WARM", False)
    inflight = getattr(secretstore, "_CM_INFLIGHT", None)
    if inflight is not None:
        inflight.clear()


def _cfg(
    tmp_path: Path,
    *,
    cold_timeout: float = COLD_TIMEOUT,
    timeout: float = NORMAL_TIMEOUT,
    warmup: bool = True,
    success_ttl: float = 0.0,
    miss_ttl: float = 0.0,
    names: dict[str, list[str]] | None = None,
    pairs: dict[str, dict[str, list[str]]] | None = None,
) -> AppConfig:
    security = dict(
        secret_key_file=str(tmp_path / "secret.key"),
        secret_store_dir=str(tmp_path / "state" / "secrets.d"),
        state_dir=str(tmp_path / "state"),
        cred_resolver_timeout_s=timeout,
        cred_resolver_cold_timeout_s=cold_timeout,
        cred_resolver_warmup=warmup,
        cred_resolver_cache_s=miss_ttl,
        cred_resolver_success_cache_s=success_ttl,
    )
    if names is not None:
        security["credential_manager_names"] = names
    if pairs is not None:
        security["credential_manager_pairs"] = pairs
    return AppConfig(
        datasets=DatasetConfig(uris={}),
        security=SecurityConfig(**security),
    )


def _app_cfg(tmp_path: Path, demo_db: str, **kwargs) -> AppConfig:
    cfg = _cfg(tmp_path, **kwargs)
    return cfg.model_copy(update={"output": OutputConfig(duckdb_path=demo_db)})


def _recording_resolver(seen: list[tuple[tuple[str, ...], float]], answers: dict[str, object]):
    """A resolver that records every (names, timeout_s) it is given.

    ``answers[name]`` is a value, ``None`` (a genuine not-found) or ``("raise", message)`` (a resolver failure).
    """

    def _resolve(names, *, powershell_path=None, timeout_s=5.0):
        seen.append((tuple(names), timeout_s))
        answer = answers.get(names[0])
        if isinstance(answer, tuple):
            raise credmanager.CredentialResolverUnavailable(answer[1])
        return answer

    return _resolve


# ── the two new knobs ────────────────────────────────────────────────────────────────────────────────────────


def test_cold_timeout_and_warmup_config():
    defaults = SecurityConfig()
    assert defaults.cred_resolver_cold_timeout_s == 30.0
    assert defaults.cred_resolver_warmup is True

    for bad in (0, -1, float("inf"), float("nan")):
        with pytest.raises(ValueError, match="security.cred_resolver_cold_timeout_s"):
            SecurityConfig(cred_resolver_cold_timeout_s=bad)

    lines = Path("config.example.yaml").read_text(encoding="utf-8").splitlines()
    cold = next(i for i, line in enumerate(lines) if line.strip().startswith("cred_resolver_cold_timeout_s:"))
    assert "cold" in "\n".join(lines[max(0, cold - 4):cold]).lower()
    warm = next(i for i, line in enumerate(lines) if line.strip().startswith("cred_resolver_warmup:"))
    assert "warm" in "\n".join(lines[max(0, warm - 4):warm]).lower()


# ── the cold timeout lasts until the first hit / not_found ───────────────────────────────────────────────────


def test_first_read_uses_cold_timeout(tmp_path, monkeypatch):
    cfg = _cfg(
        tmp_path,
        names={"google": ["GOOGLE_MAPS_API_KEY"], "planet": ["PLANET_API_KEY"]},
        pairs={},
    )
    seen: list[tuple[tuple[str, ...], float]] = []
    answers: dict[str, object] = {}
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _recording_resolver(seen, answers))

    # hit -> WARM: the next read of an UNCACHED target uses the normal timeout
    answers.update({"GOOGLE_MAPS_API_KEY": "synthetic-google-fixture", "PLANET_API_KEY": "synthetic-planet-fixture"})
    assert secretstore.resolve_credential("google", cfg).origin == "credential_manager"
    assert seen[-1][1] == COLD_TIMEOUT
    assert secretstore.resolve_credential("planet", cfg).origin == "credential_manager"
    assert seen[-1][1] == NORMAL_TIMEOUT

    # not_found -> WARM: same rule
    _reset_state()
    seen.clear()
    answers.update({"GOOGLE_MAPS_API_KEY": None, "PLANET_API_KEY": None})
    assert secretstore.resolve_credential("google", cfg).origin in ("store", "none")
    assert seen[-1][1] == COLD_TIMEOUT
    assert secretstore.resolve_credential("planet", cfg).origin in ("store", "none")
    assert seen[-1][1] == NORMAL_TIMEOUT

    # WARM, then a timed_out read: the latch is ONE WAY, so the NEXT read still uses the NORMAL timeout
    _reset_state()
    seen.clear()
    answers["GOOGLE_MAPS_API_KEY"] = "synthetic-google-fixture"
    assert secretstore.resolve_credential("google", cfg).origin == "credential_manager"  # WARM
    assert seen[-1][1] == COLD_TIMEOUT
    answers["PLANET_API_KEY"] = ("raise", "PowerShell CredRead timed out")
    _resolve_blocked("planet", cfg)
    assert seen[-1][1] == NORMAL_TIMEOUT
    _resolve_blocked("planet", cfg)
    assert seen[-1][1] == NORMAL_TIMEOUT  # a timed_out read does NOT return a WARM process to COLD

    # timed_out -> still COLD, and (not cached) the SAME target is re-read under the cold timeout
    _reset_state()
    seen.clear()
    answers["GOOGLE_MAPS_API_KEY"] = ("raise", "PowerShell CredRead timed out")
    _resolve_blocked("google", cfg)
    assert seen[-1][1] == COLD_TIMEOUT
    _resolve_blocked("google", cfg)
    assert seen[-1][1] == COLD_TIMEOUT

    # failed (non-zero exit) -> still COLD
    _reset_state()
    seen.clear()
    answers["GOOGLE_MAPS_API_KEY"] = ("raise", "PowerShell CredRead failed with exit code 1")
    _resolve_blocked("google", cfg)
    assert seen[-1][1] == COLD_TIMEOUT
    _resolve_blocked("google", cfg)
    assert seen[-1][1] == COLD_TIMEOUT


# ── a failure is never cached, warm-up included ──────────────────────────────────────────────────────────────


def test_failures_never_cached_including_warmup(tmp_path, monkeypatch, demo_db):
    # POSITIVE CONTROL: under these SAME positive TTLs an answered not_found IS planted and then served from
    # cache, so the absence asserted in the failure loop below is a real observation and not an artefact of a
    # 0 ttl that would disable the cache entirely.
    _reset_state()
    control_calls: list[tuple[tuple[str, ...], float]] = []

    def _not_found(names, *, powershell_path=None, timeout_s=5.0):
        control_calls.append((tuple(names), timeout_s))
        return None

    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _not_found)
    control_cfg = _app_cfg(tmp_path / "control", demo_db, success_ttl=SUCCESS_TTL, miss_ttl=MISS_TTL)
    control_app = _app_with_cfg(monkeypatch, control_cfg)
    with TestClient(control_app) as _client:
        control_warm = control_app.state.cred_warmup_thread
        assert control_warm is not None
        control_warm.join(timeout=10)
        assert not control_warm.is_alive()
    assert ID_NAMES in secretstore._CM_CACHE  # the positive miss ttl plants a not_found under the job's key
    before_control = len(control_calls)
    assert secretstore.resolve_credential("dataset_source_s3", control_cfg).origin in ("store", "none")
    assert len(control_calls) == before_control  # ... and the planted not_found is then served from cache

    for i, message in enumerate(("PowerShell CredRead timed out", "PowerShell CredRead failed with exit code 1")):
        _reset_state()
        calls: list[tuple[tuple[str, ...], float]] = []

        def _fail(names, *, powershell_path=None, timeout_s=5.0):
            calls.append((tuple(names), timeout_s))
            raise credmanager.CredentialResolverUnavailable(message)

        monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _fail)
        cfg = _app_cfg(tmp_path / str(i), demo_db, success_ttl=SUCCESS_TTL, miss_ttl=MISS_TTL)

        # STARTUP COMPLETES and the failing warm-up caches nothing. With the SAME positive ttl the control above
        # plants a not_found, so a timed_out/failed read cached as not_found WOULD show up here.
        app = _app_with_cfg(monkeypatch, cfg)
        with TestClient(app) as _client:
            warm = app.state.cred_warmup_thread
            assert warm is not None
            warm.join(timeout=10)
            assert not warm.is_alive()
        assert ID_NAMES not in secretstore._CM_CACHE
        assert SECRET_NAMES not in secretstore._CM_CACHE

        # the next JOB-path resolution performs a fresh read (a cached failure would have been served), still
        # under the cold timeout
        before = len(calls)
        _resolve_blocked("dataset_source_s3", cfg)
        assert len(calls) > before
        assert calls[-1][1] == COLD_TIMEOUT
        assert ID_NAMES not in secretstore._CM_CACHE


# ── a warm-up hit fills the success cache under the job's key ────────────────────────────────────────────────


def _app_with_cfg(monkeypatch, cfg: AppConfig):
    monkeypatch.setattr(deps, "get_config", lambda: cfg)  # /api/health reads the config through deps
    return create_app()


def test_warmup_hit_fills_success_cache(tmp_path, monkeypatch, demo_db):
    calls: list[tuple[str, ...]] = []

    def _hit(names, *, powershell_path=None, timeout_s=5.0):
        calls.append(tuple(names))
        return {"AWS_ACCESS_KEY_ID": ID, "AWS_SECRET_ACCESS_KEY": SECRET}.get(names[0])

    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _hit)
    # a SECOND provider (cdse) sorts after dataset_source_s3, so calls[0] really proves the S3 pair is warmed
    # FIRST rather than merely being the only configured provider.
    cfg = _app_cfg(tmp_path, demo_db, success_ttl=SUCCESS_TTL, names={"cdse": ["CDSE_INSTANCE_ID"]})

    app = _app_with_cfg(monkeypatch, cfg)
    with TestClient(app) as _client:
        warm = app.state.cred_warmup_thread
        assert warm is not None
        warm.join(timeout=10)
        assert not warm.is_alive()
        assert calls.count(ID_NAMES) == 1
        assert calls.count(SECRET_NAMES) == 1
        assert calls[0] == ID_NAMES  # dataset_source_s3 (the shared S3 credential) is warmed first
        assert calls[1] == SECRET_NAMES
        assert calls[2] == ("CDSE_INSTANCE_ID",)  # ... and only then the remaining providers, by name

        # the JOB path: the warm-up's hit is under the exact key the job reads, so ZERO further resolver calls
        before = len(calls)
        resolved = secretstore.resolve_credential("dataset_source_s3", cfg)
        assert resolved.origin == "credential_manager"
        assert (resolved.username, resolved.secret) == (ID, SECRET)
        assert len(calls) == before

    # warm-up OFF: app startup makes ZERO resolver calls
    _reset_state()
    calls.clear()
    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _hit)
    cfg_off = _app_cfg(tmp_path / "off", demo_db, warmup=False)
    app_off = _app_with_cfg(monkeypatch, cfg_off)
    with TestClient(app_off) as _client:
        assert app_off.state.cred_warmup_thread is None
    assert calls == []

    # a HIGHER TIER (env) holds the AWS pair: the warm-up makes ZERO resolver calls for dataset_source_s3
    _reset_state()
    calls.clear()
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", ID)
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", SECRET)
    cfg_env = _app_cfg(tmp_path / "env", demo_db)
    app_env = _app_with_cfg(monkeypatch, cfg_env)
    with TestClient(app_env) as _client:
        warm_env = app_env.state.cred_warmup_thread
        assert warm_env is not None
        warm_env.join(timeout=10)
        assert not warm_env.is_alive()
    assert calls == []


# ── the warm-up never blocks or fails startup ────────────────────────────────────────────────────────────────


def test_warmup_does_not_block_or_fail_startup(tmp_path, monkeypatch, demo_db):
    # a warm-up BLOCKED on an event: the lifespan completes and a request returns while it is still in flight
    started = threading.Event()
    release = threading.Event()

    def _blocked(names, *, powershell_path=None, timeout_s=5.0):
        started.set()
        release.wait(timeout=10)
        return None

    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _blocked)
    cfg = _app_cfg(tmp_path, demo_db)
    app = _app_with_cfg(monkeypatch, cfg)
    with TestClient(app) as client:
        assert started.wait(timeout=5)
        warm = app.state.cred_warmup_thread
        assert warm is not None and warm.is_alive()
        resp = client.get("/api/health")
        assert resp.status_code == 200
        release.set()
        warm.join(timeout=10)
        assert not warm.is_alive()

    # a warm-up whose resolver raises an UNEXPECTED exception: startup still completes and requests are served
    _reset_state()

    def _boom(names, *, powershell_path=None, timeout_s=5.0):
        raise RuntimeError("unexpected warm-up fault")

    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _boom)
    cfg_boom = _app_cfg(tmp_path / "boom", demo_db)
    app_boom = _app_with_cfg(monkeypatch, cfg_boom)
    with TestClient(app_boom) as client:
        warm_boom = app_boom.state.cred_warmup_thread
        assert warm_boom is not None
        warm_boom.join(timeout=10)
        assert not warm_boom.is_alive()
        resp = client.get("/api/health")
        assert resp.status_code == 200


# ── concurrent cold callers share ONE in-flight read ─────────────────────────────────────────────────────────


def _start_warmup_and_jobs(cfg: AppConfig, resolver, monkeypatch, *, block_secret: bool = False):
    """Start the warm-up, block its id read, then 8 OS-thread job callers; return the 8 job results.

    ``block_secret`` also parks the secret read until every job caller has joined the shared in-flight read, so
    the test observes real concurrency rather than a race won by a read that finished instantly.
    Each job signals ``joined`` from inside the single-flight function while the leader's read is still parked,
    so ``calls.count(...) == 1`` locks the single-flight criterion instead of depending on thread timing;
    the resolver is installed via ``monkeypatch`` so the original is always restored.
    """
    id_started = threading.Event()
    secret_started = threading.Event()
    release_id = threading.Event()
    release_secret = threading.Event()

    def _wrapped(names, *, powershell_path=None, timeout_s=5.0):
        if names[0] == "AWS_ACCESS_KEY_ID":
            id_started.set()
            release_id.wait(timeout=10)
        elif block_secret:
            secret_started.set()
            release_secret.wait(timeout=10)
        return resolver(names, powershell_path=powershell_path, timeout_s=timeout_s)

    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _wrapped)

    # A joiner is a caller that finds the target already in flight. The leader's read is parked on release_id
    # for the whole time the jobs start, so `key in _CM_INFLIGHT` is a stable, deterministic joiner test.
    joined = threading.Semaphore(0)
    original_single_flight = secretstore._single_flight_credential_manager_read

    def _observed_single_flight(names, cfg_):
        with secretstore._CM_INFLIGHT_LOCK:
            is_joiner = tuple(names) in secretstore._CM_INFLIGHT
        if is_joiner:
            joined.release()
        return original_single_flight(names, cfg_)

    monkeypatch.setattr(secretstore, "_single_flight_credential_manager_read", _observed_single_flight)

    warm = threading.Thread(target=secretstore.warmup_credential_manager, args=(cfg,), daemon=True)
    warm.start()
    assert id_started.wait(timeout=5)

    results: list[object] = []

    def _job():
        try:
            results.append(secretstore.resolve_credential("dataset_source_s3", cfg))
        except secretstore.CredentialSourceBlocked as exc:  # a read that could not RUN: the job records the refusal
            results.append(exc)

    jobs = [threading.Thread(target=_job) for _ in range(8)]
    for job in jobs:
        job.start()
    # every job has OBSERVED the shared in-flight id read before it is released: a job that had not reached the
    # credential manager would leave this acquire unsatisfied instead of silently starting a second read.
    for _ in range(8):
        assert joined.acquire(timeout=10)
    release_id.set()
    if block_secret:
        assert secret_started.wait(timeout=5)
        for _ in range(8):  # the id read answered; every job must now join the shared secret read
            assert joined.acquire(timeout=10)
        release_secret.set()
    for job in jobs:
        job.join(timeout=10)
    warm.join(timeout=10)
    assert all(not job.is_alive() for job in jobs)
    assert not warm.is_alive()
    return results


def test_concurrent_cold_reads_single_flight(tmp_path, monkeypatch):
    calls: list[tuple[str, ...]] = []
    lock = threading.Lock()

    def _counting_hit(names, *, powershell_path=None, timeout_s=5.0):
        with lock:
            calls.append(tuple(names))
        return {"AWS_ACCESS_KEY_ID": ID, "AWS_SECRET_ACCESS_KEY": SECRET}.get(names[0])

    cfg = _cfg(tmp_path, cold_timeout=COLD_TIMEOUT, success_ttl=SUCCESS_TTL, miss_ttl=MISS_TTL)
    results = _start_warmup_and_jobs(cfg, _counting_hit, monkeypatch, block_secret=True)

    assert calls.count(ID_NAMES) == 1  # one shared read per target, warm-up + 8 jobs
    assert calls.count(SECRET_NAMES) == 1
    assert len(results) == 8
    assert all((r.origin, r.username, r.secret) == ("credential_manager", ID, SECRET) for r in results)
    # NO-INVALIDATION PLANTED CONTROL: with a positive success ttl and no racing invalidation the shared read's
    # values ARE planted under the job keys, so the absence asserted in the invalidation leg below is meaningful.
    assert ID_NAMES in secretstore._CM_CACHE
    assert SECRET_NAMES in secretstore._CM_CACHE

    # a SHARED timed_out read: all 8 receive absent and NOTHING is cached. The miss ttl is positive, so a
    # timed_out read cached as a not_found WOULD be visible in _CM_CACHE here.
    _reset_state()
    calls.clear()

    def _counting_timeout(names, *, powershell_path=None, timeout_s=5.0):
        with lock:
            calls.append(tuple(names))
        raise credmanager.CredentialResolverUnavailable("PowerShell CredRead timed out")

    results = _start_warmup_and_jobs(cfg, _counting_timeout, monkeypatch)
    assert calls.count(ID_NAMES) == 1
    assert calls.count(SECRET_NAMES) == 0  # the id read failed, so the secret target is never attempted
    assert len(results) == 8
    assert all(
        isinstance(r, secretstore.CredentialSourceBlocked) and r.token == "could_not_look" for r in results
    )
    assert secretstore._CM_CACHE == {}
    assert ID_NAMES not in secretstore._CM_CACHE

    # an invalidate_credential_cache() DURING the shared read leaves the id value UNPLANTED
    _reset_state()
    calls.clear()

    def _counting_racing(names, *, powershell_path=None, timeout_s=5.0):
        with lock:
            calls.append(tuple(names))
        if names[0] == "AWS_ACCESS_KEY_ID":
            secretstore.invalidate_credential_cache()
            return ID
        return SECRET

    results = _start_warmup_and_jobs(cfg, _counting_racing, monkeypatch)
    assert calls.count(ID_NAMES) == 1
    # would be planted (see the control above) without the generation check
    assert ID_NAMES not in secretstore._CM_CACHE
    assert len(results) == 8
    assert all(r.origin == "credential_manager" and r.username == ID for r in results)


# ── no credential value ever reaches the logs ────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("outcome", ["hit", "not_found", "timed_out", "failed"])
def test_no_secret_in_logs(tmp_path, monkeypatch, caplog, outcome):
    def _resolve(names, *, powershell_path=None, timeout_s=5.0):
        if outcome == "hit":
            return {"AWS_ACCESS_KEY_ID": ID, "AWS_SECRET_ACCESS_KEY": SECRET}.get(names[0])
        if outcome == "not_found":
            return None
        if outcome == "timed_out":
            raise credmanager.CredentialResolverUnavailable("PowerShell CredRead timed out")
        raise credmanager.CredentialResolverUnavailable("PowerShell CredRead failed with exit code 1")

    monkeypatch.setattr(secretstore.credmanager, "resolve_named_secret", _resolve)
    cfg = _cfg(tmp_path)

    with caplog.at_level(logging.DEBUG):
        secretstore.warmup_credential_manager(cfg)  # the warm-up path
        _reset_state()
        try:
            secretstore.resolve_credential("dataset_source_s3", cfg)  # the job path
        except secretstore.CredentialSourceBlocked:
            pass  # a timed_out/failed read is a refusal now; this test asserts only what reaches the logs

    assert SECRET not in caplog.text
    assert ID not in caplog.text
    for record in caplog.records:
        assert SECRET not in record.getMessage()
        assert ID not in record.getMessage()
