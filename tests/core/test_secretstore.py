# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import json
import multiprocessing as mp
import os
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from cryptography.fernet import Fernet, InvalidToken

from app.config import AppConfig, DatasetConfig, SecurityConfig
from app.core import secretstore
from app.core.secretstore import SecretStoreDecryptError, SecretStoreWriteError
from tests.fakekeys import aws_access_key_id


def _cfg(tmp_path: Path) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(uris={}),
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "secret.key"),
            secret_store_dir=str(tmp_path / "secrets.d"),
            cred_resolver_cache_s=0,  # tests here swap the credential-manager stub mid-test
            cred_resolver_success_cache_s=0,  # ...so neither a hit nor a miss may outlive the swap
        ),
    )


def _proc_store(
    start_evt,
    secret_key_file: str,
    secret_store_dir: str,
    provider: str,
    api_key: str,
    username: str | None,
):
    from app.config import AppConfig, DatasetConfig, SecurityConfig
    from app.core import secretstore as ss

    cfg = AppConfig(
        datasets=DatasetConfig(uris={}),
        security=SecurityConfig(secret_key_file=secret_key_file, secret_store_dir=secret_store_dir),
    )
    start_evt.wait(5)
    ss.store_credential(provider, api_key, username, cfg)


def _force_key_creation_overlap(overlap, arrivals, hold_s: float) -> None:
    """Make the first-use race deterministic instead of hoping for it. Fernet.generate_key is called INSIDE the
    first-use critical section (after "no key yet", before the key is written), so this child-process-only patch
    parks each creator there until every creator has arrived (overlap barrier) or hold_s passes. Unguarded code: all
    creators meet inside the section, every time. Guarded code: the init lock admits one creator, so the barrier
    times out and the others adopt its key. arrivals counts creators that reached the section. Test-only: the
    patch lives in a spawned child's own Fernet class and dies with it; no production code is touched."""
    real_generate_key = Fernet.generate_key

    def generate_key() -> bytes:
        with arrivals.get_lock():
            arrivals.value += 1
        try:
            overlap.wait(hold_s)
        except threading.BrokenBarrierError:
            pass
        return real_generate_key()

    Fernet.generate_key = staticmethod(generate_key)


def _proc_naive_store(
    overlap,
    arrivals,
    key_path: str,
    store_dir: str,
    provider: str,
    api_key: str,
):
    _force_key_creation_overlap(overlap, arrivals, hold_s=30.0)
    kp = Path(key_path)
    sd = Path(store_dir)
    sd.mkdir(parents=True, exist_ok=True)

    # Intentionally racy first-use key creation (negative control).
    if kp.exists():
        key = kp.read_bytes()
    else:
        key = Fernet.generate_key()
        kp.parent.mkdir(parents=True, exist_ok=True)
        kp.write_bytes(key)

    token = Fernet(key).encrypt(api_key.encode("utf-8")).decode("utf-8")
    (sd / f"{provider}.enc.json").write_text(
        json.dumps({"api_key": token, "username": None}), encoding="utf-8"
    )


def _proc_store_forced_overlap(
    start,
    overlap,
    arrivals,
    secret_key_file: str,
    secret_store_dir: str,
    provider: str,
    api_key: str,
):
    from app.config import AppConfig, DatasetConfig, SecurityConfig
    from app.core import secretstore as ss

    # Shorter than _load_or_create_key's 5 s lock wait, so the blocked creator waits it out instead of timing out.
    _force_key_creation_overlap(overlap, arrivals, hold_s=1.5)
    cfg = AppConfig(
        datasets=DatasetConfig(uris={}),
        security=SecurityConfig(secret_key_file=secret_key_file, secret_store_dir=secret_store_dir),
    )
    start.wait(30)  # every writer is inside store_credential together
    ss.store_credential(provider, api_key, None, cfg)


def test_roundtrip_encrypt_store_decrypt(tmp_path):
    cfg = _cfg(tmp_path)
    secretstore.store_credential("planet", "APIKEY123", "user@org", cfg)
    assert secretstore.get_credential("planet", cfg) == ("APIKEY123", "user@org")


def test_ciphertext_on_disk_is_not_plaintext(tmp_path):
    cfg = _cfg(tmp_path)
    secretstore.store_credential("planet", "APIKEY123", "user@org", cfg)
    raw = (Path(cfg.security.secret_store_dir) / "planet.enc.json").read_text(encoding="utf-8")
    assert "APIKEY123" not in raw


def test_portability_no_platform_locked_backend(tmp_path):
    before = set(sys.modules)
    import app.core.secretstore as mod

    cfg = _cfg(tmp_path)
    mod.store_credential("google", "GKEY", None, cfg)
    assert mod.get_credential("google", cfg) == ("GKEY", None)

    loaded = set(sys.modules) - before
    forbidden = {"keyring", "win32crypt", "dpapi"}
    assert not (loaded & forbidden)


def test_resolver_env_wins_then_credmgr_then_store(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    cfg.security.credential_manager_names = {"planet": ["PLANET_API_KEY"]}

    secretstore.store_credential("planet", "STOREKEY", "store_user", cfg)

    monkeypatch.setattr(
        "app.core.secretstore.credmanager.resolve_named_secret",
        lambda names, *, powershell_path, timeout_s: "cm_user:CMKEY",
    )
    monkeypatch.setenv("PLANET_API_KEY", "env_user:ENVKEY")
    assert secretstore.resolve_provider_credential("planet", cfg) == ("ENVKEY", "env_user")

    monkeypatch.delenv("PLANET_API_KEY", raising=False)
    assert secretstore.resolve_provider_credential("planet", cfg) == ("CMKEY", "cm_user")

    monkeypatch.setattr(
        "app.core.secretstore.credmanager.resolve_named_secret",
        lambda names, *, powershell_path, timeout_s: None,
    )
    assert secretstore.resolve_provider_credential("planet", cfg) == ("STOREKEY", "store_user")


def test_is_configured_reflects_credmanager_when_env_absent(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    cfg.security.credential_manager_names = {"google": ["GOOGLE_MAPS_TILE_API_KEY"]}

    monkeypatch.delenv("GOOGLE_MAPS_API_KEY", raising=False)
    monkeypatch.setattr(
        "app.core.secretstore.credmanager.resolve_named_secret",
        lambda names, *, powershell_path, timeout_s: "CM-KEY",
    )
    configured, username_configured = secretstore.is_configured("google", cfg)
    assert configured is True
    assert username_configured is True


def test_store_credential_change_callback_fires_once_and_is_raise_safe(tmp_path, caplog):
    cfg = _cfg(tmp_path)
    seen: list[str] = []

    secretstore.store_credential(
        "google",
        "GKEY1",
        None,
        cfg,
        on_credential_change=lambda provider: seen.append(provider),
    )
    assert seen == ["google"]

    def boom(_provider: str) -> None:
        raise RuntimeError("boom")

    with caplog.at_level("ERROR"):
        secretstore.store_credential("google", "GKEY2", None, cfg, on_credential_change=boom)

    assert secretstore.get_credential("google", cfg) == ("GKEY2", None)
    assert any("credential change callback failed" in rec.message for rec in caplog.records)


def test_planet_env_colon_parse():
    assert secretstore._parse_planet_env("user@org:APIKEY123") == ("APIKEY123", "user@org")
    assert secretstore._parse_planet_env("APIKEY123") == ("APIKEY123", None)


def test_registry_check_refuses_missing_and_invalid_kind():
    # Kind is declared at the field, and absence fails loud. A registry copy with one
    # entry's kind removed, and one with kind="secret", both raise; the message names
    # the provider, never a value.
    missing = dict(secretstore.PROVIDER_FIELDS)
    missing["cdse"] = {k: v for k, v in missing["cdse"].items() if k != "kind"}
    with pytest.raises(RuntimeError) as excinfo:
        secretstore._check_provider_registry(missing)
    assert "cdse" in str(excinfo.value)

    invalid = dict(secretstore.PROVIDER_FIELDS)
    invalid["cdse"] = {**invalid["cdse"], "kind": "secret"}
    with pytest.raises(RuntimeError) as excinfo:
        secretstore._check_provider_registry(invalid)
    assert "cdse" in str(excinfo.value)

    # The real registry maps each provider to its expected kind.
    assert secretstore.PROVIDER_FIELDS["cdse"]["kind"] == "identifier"
    for p in ("planet", "google", "dataset_source_s3", "dataset_source_https"):
        assert secretstore.PROVIDER_FIELDS[p]["kind"] == "authenticator"


def test_describe_credential_authenticator_value_is_none_from_store(tmp_path):
    # An authenticator's value is never exposed by the descriptor, even when a real
    # secret is stored.
    cfg = _cfg(tmp_path)
    secretstore.store_credential("dataset_source_s3", "SYNTH-S3-SECRET-0001", "SYNTH-USER-0001", cfg)
    d = secretstore.describe_credential("dataset_source_s3", cfg)
    assert d.source == "store"
    assert d.value is None


def test_describe_credential_authenticator_does_not_decrypt(tmp_path, monkeypatch):
    # An authenticator's value can never be returned (the wire descriptor has no
    # `value` field), so the store branch must NOT decrypt its plaintext at all,
    # narrowing the plaintext window of a read-only status endpoint. Proved by
    # observation (spy), not by asserting the return value (None either way): the
    # authenticator store branch must not call get_credential (the decrypt seam).
    cfg = _cfg(tmp_path)
    secretstore.store_credential("dataset_source_s3", "SYNTH-S3-SECRET-0001", "SYNTH-USER-0001", cfg)

    calls = {"n": 0}

    def spy_get_credential(_provider, _cfg):
        calls["n"] += 1
        raise AssertionError("F-CS-3: authenticator path must not decrypt")

    monkeypatch.setattr("app.core.secretstore.get_credential", spy_get_credential)

    d = secretstore.describe_credential("dataset_source_s3", cfg)
    assert calls["n"] == 0
    assert d.kind == "authenticator"
    assert d.source == "store"
    assert d.value is None
    assert d.disabled_reason is None
    assert d.username_configured is True


def test_describe_credential_source_precedence_and_oracle_parity(tmp_path, monkeypatch):
    # The source facet follows env > credential_manager > store > none, and
    # describe_credential never disagrees with is_configured on the same fixture
    # (configured and username_configured).
    monkeypatch.delenv("GOOGLE_MAPS_API_KEY", raising=False)
    monkeypatch.setattr(
        "app.core.secretstore.credmanager.resolve_named_secret",
        lambda names, *, powershell_path, timeout_s: None,
    )

    def check(cfg, expected_source):
        d = secretstore.describe_credential("google", cfg)
        assert d.source == expected_source
        is_cfg, is_user = secretstore.is_configured("google", cfg)
        assert (d.source != "none") == is_cfg
        assert d.username_configured == is_user

    # (1) env only
    monkeypatch.setenv("GOOGLE_MAPS_API_KEY", "SYNTH-ENV-0001")
    check(_cfg(tmp_path / "env"), "env")
    monkeypatch.delenv("GOOGLE_MAPS_API_KEY", raising=False)

    # (2) credential manager only (env absent)
    cm_cfg = _cfg(tmp_path / "cm")
    cm_cfg.security.credential_manager_names = {"google": ["GOOGLE_MAPS_TILE_API_KEY"]}
    monkeypatch.setattr(
        "app.core.secretstore.credmanager.resolve_named_secret",
        lambda names, *, powershell_path, timeout_s: "SYNTH-CM-0001",
    )
    check(cm_cfg, "credential_manager")
    monkeypatch.setattr(
        "app.core.secretstore.credmanager.resolve_named_secret",
        lambda names, *, powershell_path, timeout_s: None,
    )

    # (3) store only
    store_cfg = _cfg(tmp_path / "store")
    secretstore.store_credential("google", "SYNTH-STORE-0001", None, store_cfg)
    check(store_cfg, "store")

    # (4) none
    check(_cfg(tmp_path / "none"), "none")


def test_describe_credential_key_unreadable_on_key_rotation(tmp_path):
    # The unreadable-key state at the store layer: kind=identifier, source=store,
    # disabled_reason="key_unreadable", value null, all three facts on one field.
    cfg = _cfg(tmp_path)
    secretstore.store_credential("cdse", "SYNTH-CDSE-INSTANCE-0001", None, cfg)
    # Overwrite the key file with a fresh valid Fernet key (rotation pattern).
    Path(cfg.security.secret_key_file).write_bytes(Fernet.generate_key())

    d = secretstore.describe_credential("cdse", cfg)
    assert d.kind == "identifier"
    assert d.source == "store"
    assert d.disabled_reason == "key_unreadable"
    assert d.value is None
    assert d.username_configured is True
    assert (d.source != "none") == secretstore.is_configured("cdse", cfg)[0]


def test_describe_credential_store_write_error_propagates(tmp_path, monkeypatch):
    # A SecretStoreWriteError (server-level fault) is
    # NOT captured into disabled_reason; it propagates exactly as from get_credential.
    cfg = _cfg(tmp_path)
    secretstore.store_credential("cdse", "SYNTH-CDSE-INSTANCE-0001", None, cfg)

    def boom(*_a, **_k):
        raise SecretStoreWriteError("master key unavailable")

    monkeypatch.setattr("app.core.secretstore._fernet", boom)
    with pytest.raises(SecretStoreWriteError):
        secretstore.describe_credential("cdse", cfg)


def test_describe_credential_repr_excludes_value(tmp_path):
    # repr() of the CredentialDescription excludes the value.
    cfg = _cfg(tmp_path)
    secretstore.store_credential("cdse", "SYNTH-CDSE-INSTANCE-REPR-0001", None, cfg)
    d = secretstore.describe_credential("cdse", cfg)
    assert d.kind == "identifier"
    assert "SYNTH-CDSE-INSTANCE-REPR-0001" not in repr(d)


def test_dataset_source_s3_roundtrip(tmp_path):
    cfg = _cfg(tmp_path)
    key_id = aws_access_key_id("roundtrip")
    secretstore.store_credential("dataset_source_s3", "SECRETKEY", key_id, cfg)
    assert secretstore.get_credential("dataset_source_s3", cfg) == ("SECRETKEY", key_id)


def test_dataset_source_s3_env_colon_parse(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    key_id = aws_access_key_id("env")
    monkeypatch.setenv("LUC_ANALYTICS_SOURCE_S3_KEY", f"{key_id}:SECRET-ENV")
    assert secretstore.resolve_provider_credential("dataset_source_s3", cfg) == ("SECRET-ENV", key_id)


def test_write_failure_leaves_provider_file_intact(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    secretstore.store_credential("planet", "FIRST", "user@org", cfg)

    original_replace = secretstore.os.replace

    def boom(*args, **kwargs):
        raise OSError("boom")

    monkeypatch.setattr(secretstore.os, "replace", boom)
    with pytest.raises(SecretStoreWriteError):
        secretstore.store_credential("planet", "SECOND", "user@org", cfg)

    monkeypatch.setattr(secretstore.os, "replace", original_replace)
    assert secretstore.get_credential("planet", cfg) == ("FIRST", "user@org")


def test_decrypt_failure_raises_typed_error(tmp_path):
    cfg_a = _cfg(tmp_path)
    secretstore.store_credential("planet", "APIKEY123", "user@org", cfg_a)

    cfg_b = AppConfig(
        datasets=DatasetConfig(uris={}),
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "other.key"),
            secret_store_dir=str(tmp_path / "secrets.d"),
        ),
    )
    Path(cfg_b.security.secret_key_file).write_bytes(Fernet.generate_key())

    with pytest.raises(SecretStoreDecryptError) as excinfo:
        secretstore.get_credential("planet", cfg_b)
    assert "APIKEY123" not in str(excinfo.value)


def test_concurrent_multi_provider_persist(tmp_path):
    cfg = _cfg(tmp_path)

    def save_planet():
        secretstore.store_credential("planet", "PKEY", "user@org", cfg)

    def save_google():
        secretstore.store_credential("google", "GKEY", None, cfg)

    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(save_planet)
        f2 = pool.submit(save_google)
        f1.result()
        f2.result()

    assert secretstore.get_credential("planet", cfg) == ("PKEY", "user@org")
    assert secretstore.get_credential("google", cfg) == ("GKEY", None)


def test_fresh_deploy_store_creates_missing_dirs(tmp_path):
    cfg = AppConfig(
        datasets=DatasetConfig(uris={}),
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "new" / "keys" / "secret.key"),
            secret_store_dir=str(tmp_path / "new" / "secrets" / "providers"),
        ),
    )

    assert not Path(cfg.security.secret_key_file).parent.exists()
    assert not Path(cfg.security.secret_store_dir).exists()

    secretstore.store_credential("google", "GKEY", None, cfg)

    # No key supplied -> one is generated under the state dir, never at the legacy keyfile path
    assert not Path(cfg.security.secret_key_file).exists()
    assert secretstore._generated_key_path(cfg).exists()
    assert Path(cfg.security.secret_store_dir).exists()
    assert secretstore.get_credential("google", cfg) == ("GKEY", None)


def test_concurrent_first_save_uses_one_master_key_real_processes(tmp_path):
    cfg = _cfg(tmp_path)
    ctx = mp.get_context("spawn")

    start_evt = ctx.Event()
    p1 = ctx.Process(
        target=_proc_store,
        args=(
            start_evt,
            cfg.security.secret_key_file,
            cfg.security.secret_store_dir,
            "planet",
            "PKEY",
            "user@org",
        ),
    )
    p2 = ctx.Process(
        target=_proc_store,
        args=(
            start_evt,
            cfg.security.secret_key_file,
            cfg.security.secret_store_dir,
            "google",
            "GKEY",
            None,
        ),
    )

    p1.start()
    p2.start()
    start_evt.set()
    p1.join(timeout=20)
    p2.join(timeout=20)

    assert p1.exitcode == 0
    assert p2.exitcode == 0

    # Both files must decrypt with the single final master key.
    # A generated key lives under the state dir; the legacy keyfile path is never created
    assert not Path(cfg.security.secret_key_file).exists()
    key = secretstore._generated_key_path(cfg).read_bytes()
    f = Fernet(key)
    for provider in ("planet", "google"):
        raw = json.loads((Path(cfg.security.secret_store_dir) / f"{provider}.enc.json").read_text("utf-8"))
        f.decrypt(raw["api_key"].encode("utf-8"))

    assert secretstore.get_credential("planet", cfg) == ("PKEY", "user@org")
    assert secretstore.get_credential("google", cfg) == ("GKEY", None)


def test_negative_control_naive_concurrent_first_use_corrupts_some_ciphertexts(tmp_path):
    ctx = mp.get_context("spawn")
    key_path = tmp_path / "naive" / "secret.key"
    store_dir = tmp_path / "naive" / "secrets.d"
    providers = ["naive0", "naive1"]

    overlap = ctx.Barrier(len(providers))
    arrivals = ctx.Value("i", 0)
    procs = [
        ctx.Process(
            target=_proc_naive_store,
            args=(overlap, arrivals, str(key_path), str(store_dir), p, f"KEY-{p}"),
        )
        for p in providers
    ]

    for proc in procs:
        proc.start()
    for proc in procs:
        proc.join(timeout=60)
        assert proc.exitcode == 0

    # Both writers were inside the unguarded first-use section together, so each minted its own key.
    assert arrivals.value == len(providers)
    final_key = key_path.read_bytes()
    f = Fernet(final_key)

    failures = 0
    for provider in providers:
        token = json.loads((store_dir / f"{provider}.enc.json").read_text("utf-8"))["api_key"]
        try:
            f.decrypt(token.encode("utf-8"))
        except InvalidToken:
            failures += 1

    assert failures > 0


def test_forced_concurrent_first_save_guarded_uses_one_master_key(tmp_path):
    # The same forced interleaving as the negative control, against the real store_credential.
    cfg = _cfg(tmp_path)
    ctx = mp.get_context("spawn")
    providers = ["planet", "google"]

    start = ctx.Barrier(len(providers))
    overlap = ctx.Barrier(len(providers))
    arrivals = ctx.Value("i", 0)
    procs = [
        ctx.Process(
            target=_proc_store_forced_overlap,
            args=(
                start,
                overlap,
                arrivals,
                cfg.security.secret_key_file,
                cfg.security.secret_store_dir,
                p,
                f"KEY-{p}",
            ),
        )
        for p in providers
    ]

    for proc in procs:
        proc.start()
    for proc in procs:
        proc.join(timeout=60)
        assert proc.exitcode == 0

    # The init lock let exactly one writer into the first-use section; the other adopted its key.
    assert arrivals.value == 1
    f = Fernet(secretstore._generated_key_path(cfg).read_bytes())
    for provider in providers:
        raw = json.loads((Path(cfg.security.secret_store_dir) / f"{provider}.enc.json").read_text("utf-8"))
        assert f.decrypt(raw["api_key"].encode("utf-8")) == f"KEY-{provider}".encode("utf-8")
        assert secretstore.get_credential(provider, cfg) == (f"KEY-{provider}", None)
