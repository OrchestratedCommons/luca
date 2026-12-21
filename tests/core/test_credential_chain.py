# SPDX-License-Identifier: Apache-2.0
"""Tests for the credential resolution chain, the master-key sources and delete-credential.

A credential resolves from the environment first, then a Docker secret, then the OS credential manager, then
the encrypted store, and every hit names its origin. The master key can come from the environment or a Docker
secret; with no key supplied, a fresh install writes the key only under the state directory (never beside
config.yaml or inside the application tree). Deleting a credential removes only the named encrypted-store entry.

Every synthetic value here is impossible as a real key: lowercase and '-' (AWS key ids are [A-Z0-9]{20}).
"""
from __future__ import annotations

import hashlib
import shutil
from pathlib import Path

import pytest
from cryptography.fernet import Fernet

from app.api import deps
from app.api.routers import settings as settings_router
from app.config import AppConfig, DatasetConfig, OutputConfig, SecurityConfig
from app.core import secretstore, sourceconfig
from app.core.secretstore import SecretStoreWriteError

ENV_ID, ENV_SECRET = "n1-env-key-id", "n1-env-secret-value"
DOCKER_ID, DOCKER_SECRET = "n1-docker-key-id", "n1-docker-secret-value"
CM_ID, CM_SECRET = "n1-credman-key-id", "n1-credman-secret-value"
STORE_ID, STORE_SECRET = "n1-store-key-id", "n1-store-secret-value"


def _dataset_uris() -> dict[str, str]:
    from app.core.datasets import _DATASET_KEYS

    return {cfg_key: f"{{root}}/{cfg_key}.zarr" for cfg_key in _DATASET_KEYS}


def _cfg(tmp_path: Path, **security) -> AppConfig:
    sec = {
        "secret_key_file": str(tmp_path / "legacy" / "secret.key"),
        "secret_store_dir": str(tmp_path / "state" / "secrets.d"),
        "docker_secrets_dir": str(tmp_path / "run-secrets"),
        "state_dir": str(tmp_path / "state"),
        "cred_resolver_cache_s": 0,  # each step below changes a tier; the cache has its own test
        "cred_resolver_success_cache_s": 0,  # ...so neither a hit nor a miss may outlive the swap
    }
    sec.update(security)
    return AppConfig(
        datasets=DatasetConfig(
            root="s3://n1-bucket/prefix",
            uris=_dataset_uris(),
            source_store_path=str(tmp_path / "state" / "source_config.json"),
        ),
        security=SecurityConfig(**sec),
    )


def _fake_credman(values: dict[str, str]):
    def _resolve(names, *, powershell_path=None, timeout_s=5.0):
        for name in names:
            if name in values:
                return values[name]
        return None

    return _resolve


def _docker(cfg: AppConfig, name: str, value: str) -> None:
    d = Path(cfg.security.docker_secrets_dir)
    d.mkdir(parents=True, exist_ok=True)
    (d / name).write_text(value + "\n", encoding="utf-8")


# ── Chain order, S3 shared credential ──────────────────────────────────────────────────────


def test_s3_chain_env_then_docker_then_credman_then_store(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, cfg)
    monkeypatch.setattr(
        "app.core.secretstore.credmanager.resolve_named_secret",
        _fake_credman({"AWS_ACCESS_KEY_ID": CM_ID, "AWS_SECRET_ACCESS_KEY": CM_SECRET}),
    )
    _docker(cfg, "AWS_ACCESS_KEY_ID", DOCKER_ID)
    _docker(cfg, "AWS_SECRET_ACCESS_KEY", DOCKER_SECRET)
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", ENV_ID)
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", ENV_SECRET)

    r = secretstore.resolve_credential("dataset_source_s3", cfg)
    assert (r.origin, r.username, r.secret) == ("env", ENV_ID, ENV_SECRET)

    monkeypatch.delenv("AWS_ACCESS_KEY_ID")
    monkeypatch.delenv("AWS_SECRET_ACCESS_KEY")
    r = secretstore.resolve_credential("dataset_source_s3", cfg)
    assert (r.origin, r.username, r.secret) == ("docker_secret", DOCKER_ID, DOCKER_SECRET)

    shutil.rmtree(cfg.security.docker_secrets_dir)
    r = secretstore.resolve_credential("dataset_source_s3", cfg)
    assert (r.origin, r.username, r.secret) == ("credential_manager", CM_ID, CM_SECRET)

    monkeypatch.setattr("app.core.secretstore.credmanager.resolve_named_secret", _fake_credman({}))
    r = secretstore.resolve_credential("dataset_source_s3", cfg)
    assert (r.origin, r.username, r.secret) == ("store", STORE_ID, STORE_SECRET)


def test_s3_storage_options_report_each_origin_by_name(tmp_path, monkeypatch):
    # the same chain drives the open call: every dataset source reads the one shared credential
    cfg = _cfg(tmp_path)
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, cfg)
    opts, origin = sourceconfig.effective_storage_options(cfg, "pixel_area")
    assert (origin, opts["key"], opts["secret"]) == ("stored", STORE_ID, STORE_SECRET)

    monkeypatch.setattr(
        "app.core.secretstore.credmanager.resolve_named_secret",
        _fake_credman({"AWS_ACCESS_KEY_ID": CM_ID, "AWS_SECRET_ACCESS_KEY": CM_SECRET}),
    )
    opts, origin = sourceconfig.effective_storage_options(cfg, "pixel_area")
    assert (origin, opts["key"]) == ("credential_manager", CM_ID)

    _docker(cfg, "AWS_ACCESS_KEY_ID", DOCKER_ID)
    _docker(cfg, "AWS_SECRET_ACCESS_KEY", DOCKER_SECRET)
    opts, origin = sourceconfig.effective_storage_options(cfg, "tcl_year")
    assert (origin, opts["key"]) == ("docker_secret", DOCKER_ID)

    monkeypatch.setenv("AWS_ACCESS_KEY_ID", ENV_ID)
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", ENV_SECRET)
    opts, origin = sourceconfig.effective_storage_options(cfg, "pixel_area")
    assert (origin, opts["key"], opts["secret"]) == ("env", ENV_ID, ENV_SECRET)


def test_half_pair_is_not_a_hit(tmp_path, monkeypatch):
    # an access key id without its secret (or the reverse) never wins a tier: it falls through, never half-used
    cfg = _cfg(tmp_path)
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, cfg)
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", ENV_ID)
    _docker(cfg, "AWS_SECRET_ACCESS_KEY", DOCKER_SECRET)
    r = secretstore.resolve_credential("dataset_source_s3", cfg)
    assert r.origin == "store"
    assert r.username == STORE_ID


def test_env_session_token_rides_with_the_env_pair(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", ENV_ID)
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", ENV_SECRET)
    monkeypatch.setenv("AWS_SESSION_TOKEN", "n1-session-token")
    opts, origin = sourceconfig.effective_storage_options(cfg, "pixel_area")
    assert origin == "env"
    assert opts["token"] == "n1-session-token"


def test_basemap_chain_google_and_planet(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path, credential_manager_names={"google": ["GOOGLE_MAPS_API_KEY"], "planet": ["PLANET_API_KEY"]})
    secretstore.store_credential("google", "n1-store-google", None, cfg)
    secretstore.store_credential("planet", "n1-store-planet", "n1-store-user", cfg)
    monkeypatch.setattr(
        "app.core.secretstore.credmanager.resolve_named_secret",
        _fake_credman({"GOOGLE_MAPS_API_KEY": "n1-cm-google", "PLANET_API_KEY": "n1-cm-user:n1-cm-planet"}),
    )
    assert secretstore.resolve_credential("google", cfg).origin == "credential_manager"
    _docker(cfg, "GOOGLE_MAPS_API_KEY", "n1-docker-google")
    _docker(cfg, "PLANET_API_KEY", "n1-docker-user:n1-docker-planet")
    g = secretstore.resolve_credential("google", cfg)
    p = secretstore.resolve_credential("planet", cfg)
    assert (g.origin, g.secret) == ("docker_secret", "n1-docker-google")
    assert (p.origin, p.secret, p.username) == ("docker_secret", "n1-docker-planet", "n1-docker-user")
    monkeypatch.setenv("GOOGLE_MAPS_API_KEY", "n1-env-google")
    g = secretstore.resolve_credential("google", cfg)
    assert (g.origin, g.secret) == ("env", "n1-env-google")
    # the legacy tuple API and the read-only descriptor agree with the chain
    assert secretstore.resolve_provider_credential("google", cfg) == ("n1-env-google", None)
    assert secretstore.describe_credential("google", cfg).source == "env"
    assert secretstore.describe_credential("planet", cfg).source == "docker_secret"


def test_credential_manager_reads_are_reused_for_the_cache_window(tmp_path, monkeypatch):
    # one Settings listing resolves several credentials; each credential-manager read is a PowerShell process
    calls: list[tuple[str, ...]] = []

    def _counting(names, *, powershell_path=None, timeout_s=5.0):
        calls.append(tuple(names))
        return {"AWS_ACCESS_KEY_ID": CM_ID, "AWS_SECRET_ACCESS_KEY": CM_SECRET}.get(names[0])

    monkeypatch.setattr("app.core.secretstore.credmanager.resolve_named_secret", _counting)
    cfg = _cfg(tmp_path, cred_resolver_cache_s=60, cred_resolver_success_cache_s=60)
    for _ in range(3):
        assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    assert calls.count(("AWS_ACCESS_KEY_ID",)) == 1
    assert calls.count(("AWS_SECRET_ACCESS_KEY",)) == 1


def test_describe_does_not_decrypt_an_authenticator_from_the_store(tmp_path, monkeypatch):
    # the read-only descriptor never materialises a stored authenticator
    cfg = _cfg(tmp_path)
    secretstore.store_credential("google", "n1-store-google", None, cfg)
    calls = []
    real = secretstore.get_credential
    monkeypatch.setattr(secretstore, "get_credential", lambda *a, **k: calls.append(a) or real(*a, **k))
    assert secretstore.describe_credential("google", cfg).source == "store"
    assert calls == []


# ── The master key ─────────────────────────────────────────────────────────────────────────


def test_master_key_from_env_then_docker_secret_decrypts_and_writes_no_keyfile(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    key = Fernet.generate_key().decode()
    monkeypatch.setenv("LUC_ANALYTICS_SECRET_KEY", key)
    secretstore.store_credential("google", "n1-store-google", None, cfg)
    assert secretstore.describe_master_key(cfg).origin == "env"

    monkeypatch.delenv("LUC_ANALYTICS_SECRET_KEY")
    _docker(cfg, "LUC_ANALYTICS_SECRET_KEY", key)
    assert secretstore.describe_master_key(cfg).origin == "docker_secret"
    assert secretstore.get_credential("google", cfg) == ("n1-store-google", None)

    # neither the legacy keyfile nor a generated one was written
    assert not Path(cfg.security.secret_key_file).exists()
    assert not (Path(cfg.security.state_dir) / "secret.key").exists()


def test_fresh_install_without_a_key_writes_it_only_under_the_state_dir(tmp_path):
    cfg = _cfg(tmp_path)
    assert secretstore.describe_master_key(cfg).origin == "none"
    secretstore.store_credential("google", "n1-store-google", None, cfg)
    generated = Path(cfg.security.state_dir) / "secret.key"
    assert generated.is_file()
    assert not Path(cfg.security.secret_key_file).exists()  # the legacy path beside config.yaml: never created
    status = secretstore.describe_master_key(cfg)
    assert status.origin == "generated"
    assert status.path == str(generated)
    assert status.beside_data is True  # state/secret.key sits beside state/secrets.d
    assert secretstore.get_credential("google", cfg) == ("n1-store-google", None)


def test_refuses_to_generate_inside_the_application_tree(tmp_path):
    app_tree = Path(secretstore.__file__).resolve().parents[2]
    cfg = _cfg(tmp_path, state_dir=str(app_tree / "n1-must-not-exist"))
    with pytest.raises(SecretStoreWriteError, match="application tree"):
        secretstore.store_credential("google", "n1-store-google", None, cfg)
    assert not (app_tree / "n1-must-not-exist").exists()


def test_legacy_keyfile_still_decrypts_and_is_reported_beside_the_data(tmp_path):
    legacy = tmp_path / "state" / "secret.key"
    legacy.parent.mkdir(parents=True)
    key = Fernet.generate_key()
    legacy.write_bytes(key)
    cfg = _cfg(tmp_path, secret_key_file=str(legacy), state_dir=str(tmp_path / "elsewhere"))
    secretstore.store_credential("google", "n1-store-google", None, cfg)
    assert Fernet(key).decrypt(
        __import__("json").loads((Path(cfg.security.secret_store_dir) / "google.enc.json").read_text())["api_key"].encode()
    ) == b"n1-store-google"
    status = secretstore.describe_master_key(cfg)
    assert (status.origin, status.path, status.beside_data) == ("keyfile", str(legacy), True)
    assert not (tmp_path / "elsewhere").exists()


def test_invalid_env_key_is_refused_without_echo(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    monkeypatch.setenv("LUC_ANALYTICS_SECRET_KEY", "n1-not-a-fernet-key")
    with pytest.raises(SecretStoreWriteError) as exc:
        secretstore.store_credential("google", "n1-store-google", None, cfg)
    assert "n1-not-a-fernet-key" not in str(exc.value)
    assert "LUC_ANALYTICS_SECRET_KEY" in str(exc.value)


def test_generated_key_elsewhere_is_not_beside_the_data(tmp_path):
    cfg = _cfg(tmp_path, state_dir=str(tmp_path / "keys" / "luc-analytics"), secret_store_dir=str(tmp_path / "vol" / "secrets.d"))
    secretstore.store_credential("google", "n1-store-google", None, cfg)
    status = secretstore.describe_master_key(cfg)
    assert status.origin == "generated"
    assert status.beside_data is False


def test_overlay_path_may_not_point_at_the_generated_key(tmp_path):
    import yaml

    from app.config import load_config

    doc = yaml.safe_load(Path("config.example.yaml").read_text())
    doc["security"]["state_dir"] = str(tmp_path / "state")
    doc.setdefault("runtime", {})["overlay_path"] = str(tmp_path / "state" / "secret.key")
    (tmp_path / "state").mkdir()
    p = tmp_path / "config.n1.yaml"
    p.write_text(yaml.safe_dump(doc))
    with pytest.raises(ValueError, match="security.state_dir key"):
        load_config(str(p))


# ── delete-credential on a scratch copy ────────────────────────────────────────────────────


def _tree_hash(root: Path) -> str:
    h = hashlib.sha256()
    for p in sorted(root.rglob("*")):
        if p.is_file():
            h.update(p.relative_to(root).as_posix().encode())
            h.update(p.read_bytes())
    return h.hexdigest()


def test_delete_removes_only_the_named_entry_on_a_scratch_copy(tmp_path):
    original = _cfg(tmp_path / "orig")
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, original)
    secretstore.store_credential("google", "n1-store-google", None, original)
    orig_root = Path(original.security.state_dir)
    before = _tree_hash(orig_root)

    scratch_root = tmp_path / "scratch" / "state"
    shutil.copytree(orig_root, scratch_root)
    scratch = _cfg(tmp_path / "scratch")
    assert secretstore.get_credential("dataset_source_s3", scratch) == (STORE_SECRET, STORE_ID)

    assert secretstore.delete_credential("dataset_source_s3", scratch) is True
    assert secretstore.get_credential("dataset_source_s3", scratch) == (None, None)
    assert secretstore.get_credential("google", scratch) == ("n1-store-google", None)
    assert secretstore.delete_credential("dataset_source_s3", scratch) is False  # already gone
    with pytest.raises(KeyError):
        secretstore.delete_credential("../secret", scratch)
    assert _tree_hash(orig_root) == before


# ── API: GET /api/settings/credentials + DELETE, never a secret on the wire ────────────────


@pytest.fixture
def n1_client(client, tmp_path, demo_db):
    cfg = _cfg(tmp_path)
    cfg = cfg.model_copy(update={"output": OutputConfig(duckdb_path=demo_db)})

    def override() -> AppConfig:
        return cfg

    client.app.dependency_overrides[settings_router.get_config] = override
    client.app.dependency_overrides[deps.get_config] = override
    try:
        yield client, cfg
    finally:
        client.app.dependency_overrides.clear()


def test_api_credentials_lists_origin_per_credential_and_never_a_secret(n1_client, monkeypatch):
    client, cfg = n1_client
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, cfg)
    secretstore.store_credential("planet", "n1-store-planet", "n1-store-user", cfg)
    _docker(cfg, "GOOGLE_MAPS_API_KEY", "n1-docker-google")
    monkeypatch.setenv("CDSE_INSTANCE_ID", "n1-env-instance-id")
    r = client.get("/api/settings/credentials")
    assert r.status_code == 200
    body = r.json()
    rows = {c["credential"]: c for c in body["credentials"]}
    assert set(rows) >= {"dataset_source_s3", "planet", "google", "cdse"}
    assert rows["dataset_source_s3"]["origin"] == "store"
    assert rows["dataset_source_s3"]["store_present"] is True
    assert rows["planet"]["origin"] == "store"
    assert rows["google"]["origin"] == "docker_secret"
    assert rows["google"]["store_present"] is False
    assert rows["cdse"]["origin"] == "env"
    assert body["master_key"]["origin"] == "generated"
    for secret in (STORE_SECRET, "n1-store-planet", "n1-docker-google"):
        assert secret not in r.text


def test_api_credentials_shadowed_store_entry_is_named(n1_client, monkeypatch):
    client, cfg = n1_client
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, cfg)
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", ENV_ID)
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", ENV_SECRET)
    row = next(c for c in client.get("/api/settings/credentials").json()["credentials"] if c["credential"] == "dataset_source_s3")
    assert (row["origin"], row["store_present"], row["store_shadowed"]) == ("env", True, True)


def test_api_delete_credential(n1_client):
    """The stored copy IS the source in use here, so "Delete stored copy" refuses it (409 in_use) and the file
    survives; the separate "Remove credential" action, which names the credential in its confirmation, is the
    one that removes it — even in use and even when it is the last source set."""
    client, cfg = n1_client
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, cfg)
    stored = Path(cfg.security.secret_store_dir) / "dataset_source_s3.enc.json"
    assert stored.exists()

    refused = client.delete("/api/settings/credentials/dataset_source_s3")
    assert refused.status_code == 409
    assert refused.json()["detail"] == "in_use"
    assert stored.exists()

    mismatch = client.post("/api/settings/credentials/dataset_source_s3/remove", json={"confirm": "google"})
    assert mismatch.status_code == 422
    assert stored.exists()

    r = client.post("/api/settings/credentials/dataset_source_s3/remove", json={"confirm": "dataset_source_s3"})
    assert r.status_code == 200
    assert r.json()["credential"] == "dataset_source_s3"
    assert r.json()["removed"] is True
    assert r.json()["store_present"] is False
    assert r.json()["effective_source"] == "none"  # unset: nothing else holds it
    assert not stored.exists()
    assert client.delete("/api/settings/credentials/dataset_source_s3").status_code == 404
    assert client.delete("/api/settings/credentials/not-a-credential").status_code == 404
