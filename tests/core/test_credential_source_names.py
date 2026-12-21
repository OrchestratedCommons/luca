# SPDX-License-Identifier: Apache-2.0
"""Per-credential lookup NAMES and the runtime-overlay keys the user's source choice lives in.

Idea source: original to LUC Analytics (the name ruling of the source design).

The shipped config values are the defaults; the user's override lives in the runtime overlay
(`security.credential_names`) and is merged at load, so it is live with no restart. Changing a name never
writes to the external store: it only changes which entry the app reads. Environment variable names and
Docker secret names are NOT editable (they are the deployer's surface).
"""
from __future__ import annotations

import hashlib
from pathlib import Path

import pytest
import yaml

from app.config import AppConfig, DatasetConfig, SecurityConfig, load_config
from app.core import credmanager, credsources, secretstore
from app.runtime_settings import RuntimeOverlay

GOOGLE_CM = "GOOGLE_MAPS_API_KEY"
GOOGLE_EDITED = "N1-Other-App-Google-Key"


def _cfg(tmp_path: Path, **security) -> AppConfig:
    from app.core.datasets import _DATASET_KEYS

    sec = {
        "secret_key_file": str(tmp_path / "legacy" / "secret.key"),
        "secret_store_dir": str(tmp_path / "state" / "secrets.d"),
        "docker_secrets_dir": str(tmp_path / "run-secrets"),
        "state_dir": str(tmp_path / "state"),
        "cred_resolver_cache_s": 0,
        "cred_resolver_success_cache_s": 0,
        "credential_manager_names": {"google": [GOOGLE_CM]},
    }
    sec.update(security)
    return AppConfig(
        datasets=DatasetConfig(
            root="s3://n1-bucket/prefix",
            uris={key: "{root}/n1.zarr" for key in _DATASET_KEYS},
            source_store_path=str(tmp_path / "state" / "source_config.json"),
        ),
        security=SecurityConfig(**sec),
    )


def _cm_values(values: dict[str, str], calls: list[tuple[str, ...]]):
    def _resolve(names, *, powershell_path=None, timeout_s=5.0):
        calls.append(tuple(names))
        for name in names:
            if name in values:
                return values[name]
        return None

    return _resolve


# ── defaults, the override, and "Reset to default" ─────────────────────────────────────────


def test_the_config_names_are_the_defaults_and_the_override_wins(tmp_path):
    cfg = _cfg(tmp_path)
    assert credsources.credential_names_default("google", "credential_manager", cfg) == {"single": [GOOGLE_CM]}
    assert credsources.credential_names("google", "credential_manager", cfg) == {"single": [GOOGLE_CM]}

    override = {"single": [GOOGLE_EDITED]}
    edited = _cfg(tmp_path / "edited", credential_names={"google": {"credential_manager": override}})
    assert credsources.credential_names("google", "credential_manager", edited) == override
    # the default is still reported, which is what "Reset to default" restores
    assert credsources.credential_names_default("google", "credential_manager", edited) == {"single": [GOOGLE_CM]}
    reset = _cfg(tmp_path / "reset")  # the overlay key removed
    assert credsources.credential_names("google", "credential_manager", reset) == {"single": [GOOGLE_CM]}


def test_an_edited_credential_manager_name_is_the_name_read(tmp_path, monkeypatch):
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm_values({GOOGLE_EDITED: "n1-google-key"}, calls))
    cfg = _cfg(
        tmp_path,
        credential_names={"google": {"credential_manager": {"single": [GOOGLE_EDITED]}}},
    )
    resolved = secretstore.resolve_credential("google", cfg)
    assert (resolved.origin, resolved.secret) == ("credential_manager", "n1-google-key")
    assert (GOOGLE_EDITED,) in calls
    assert (GOOGLE_CM,) not in calls  # the shipped name was not read at all

    # the row shows the names it will read, so the user can see what an edit did
    survey = credsources.survey_credential("google", cfg)
    assert survey.row("credential_manager").names == (GOOGLE_EDITED,)


def test_a_pair_credential_keeps_its_two_target_slots_editable(tmp_path, monkeypatch):
    cfg = _cfg(
        tmp_path,
        credential_names={
            "dataset_source_s3": {
                "credential_manager": {"id": ["N1_AWS_ID"], "secret": ["N1_AWS_SECRET"]}
            }
        },
    )
    names = credsources.credential_names("dataset_source_s3", "credential_manager", cfg)
    assert names == {"id": ["N1_AWS_ID"], "secret": ["N1_AWS_SECRET"]}
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(
        credmanager,
        "resolve_named_secret",
        _cm_values({"N1_AWS_ID": "n1-id", "N1_AWS_SECRET": "n1-secret"}, calls),
    )
    resolved = secretstore.resolve_credential("dataset_source_s3", cfg)
    assert (resolved.origin, resolved.username, resolved.secret) == ("credential_manager", "n1-id", "n1-secret")
    assert calls == [("N1_AWS_ID",), ("N1_AWS_SECRET",)]


def test_environment_and_docker_secret_names_are_not_editable(tmp_path):
    cfg = _cfg(
        tmp_path,
        credential_names={"google": {"env": {"single": ["N1_MY_GOOGLE_KEY"]}}},
    )
    assert credsources.credential_names_editable("env") is False
    assert credsources.credential_names_editable("docker_secret") is False
    assert credsources.credential_names_editable("credential_manager") is True
    assert credsources.credential_names_editable("store") is False
    # an override aimed at a non-editable source is refused and never applied
    assert (
        credsources.validate_credential_names("google", "env", {"single": ["N1_MY_GOOGLE_KEY"]}, cfg)
        == "not_editable"
    )
    assert credsources.credential_names("google", "env", cfg) == {"single": ["GOOGLE_MAPS_API_KEY"]}


def test_a_name_the_plugin_rejects_is_refused_by_token(tmp_path):
    cfg = _cfg(tmp_path)
    ok = {"single": ["a-name.with_all.allowed-chars_09"]}
    assert credsources.validate_credential_names("google", "credential_manager", ok, cfg) is None
    for bad in ("has a space", "semi;colon", "quote'", "back\\slash", ""):
        assert (
            credsources.validate_credential_names(
                "google", "credential_manager", {"single": [bad]}, cfg
            )
            == "invalid_name"
        ), bad
    assert credsources.validate_credential_names("google", "credential_manager", {}, cfg) == "empty"
    assert (
        credsources.validate_credential_names("google", "credential_manager", {"single": []}, cfg)
        == "empty"
    )
    assert (
        credsources.validate_credential_names("google", "credential_manager", {"nope": ["x"]}, cfg)
        == "unknown_slot"
    )
    assert credsources.validate_credential_names("google", "macos_keychain", ok, cfg) == "unknown_source"


def test_the_credential_manager_name_rule_is_the_one_the_reader_uses():
    # ONE rule: what Settings accepts is exactly what the resolver will read (credmanager.is_valid_target_name)
    assert credmanager.is_valid_target_name("AWS_ACCESS_KEY_ID") is True
    assert credmanager.is_valid_target_name("a.b-c_1") is True
    assert credmanager.is_valid_target_name("no spaces") is False


# ── the overlay keys ───────────────────────────────────────────────────────────────────────


def test_the_overlay_accepts_the_users_pins_and_names_but_never_the_deployer_lock():
    document = {
        "security": {
            "credential_source_pins": {"google": "credential_manager"},
            "credential_names": {"google": {"credential_manager": {"single": ["N1_OTHER"]}}},
        }
    }
    overlay = RuntimeOverlay.model_validate(document)
    assert overlay.security is not None
    assert overlay.security.credential_source_pins == {"google": "credential_manager"}

    with pytest.raises(Exception):  # extra="forbid": the lock is config.yaml, never the overlay
        RuntimeOverlay.model_validate({"security": {"credential_source_lock": {"google": "env"}}})


def _load_with_overlay(tmp_path: Path, overlay_document: dict) -> AppConfig:
    """A real config.yaml (the shipped example, with scratch paths) plus a runtime overlay."""
    document = yaml.safe_load(Path("config.example.yaml").read_text(encoding="utf-8"))
    document["security"].update(
        {
            "state_dir": str(tmp_path / "state"),
            "secret_store_dir": str(tmp_path / "state" / "secrets.d"),
            "secret_key_file": str(tmp_path / "state" / "secret.key"),
            "docker_secrets_dir": str(tmp_path / "run-secrets"),
            "cred_resolver_cache_s": 0,
            "cred_resolver_success_cache_s": 0,
        }
    )
    document.setdefault("runtime", {})["overlay_path"] = str(tmp_path / "overlay.yaml")
    (tmp_path / "state").mkdir(parents=True, exist_ok=True)
    config_path = tmp_path / "config.yaml"
    config_path.write_text(yaml.safe_dump(document), encoding="utf-8")
    (tmp_path / "overlay.yaml").write_text(yaml.safe_dump(overlay_document), encoding="utf-8")
    return load_config(str(config_path))


def _tree_hash(root: Path) -> str:
    h = hashlib.sha256()
    for path in sorted(root.rglob("*")):
        if path.is_file():
            h.update(path.relative_to(root).as_posix().encode())
            h.update(path.read_bytes())
    return h.hexdigest()


def test_a_pin_in_the_overlay_is_live_and_writes_nothing_into_the_secret_store(tmp_path, monkeypatch):
    overlay = {
        "analysis": {"memory_budget_gb": 4.0},
        "security": {
            "credential_source_pins": {"dataset_source_s3": "env"},
            "credential_names": {"google": {"credential_manager": {"single": [GOOGLE_EDITED]}}},
        },
    }
    cfg = _load_with_overlay(tmp_path, overlay)
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "n1-env-key-id")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "n1-env-secret-value")
    monkeypatch.setattr(
        credmanager,
        "resolve_named_secret",
        _cm_values({"AWS_ACCESS_KEY_ID": "n1-cm-key-id", "AWS_SECRET_ACCESS_KEY": "n1-cm-secret"}, []),
    )

    # the memory setting in the same overlay still loads, and the pin is in force
    assert cfg.analysis.memory_budget_gb == 4.0
    assert cfg.security.credential_source_pins == {"dataset_source_s3": "env"}
    store_dir = Path(cfg.security.secret_store_dir)
    before = _tree_hash(store_dir) if store_dir.exists() else None
    resolved = secretstore.resolve_credential("dataset_source_s3", cfg)
    assert (resolved.origin, resolved.username) == ("env", "n1-env-key-id")

    # the pin is NOT a secret-store write: nothing under secret_store_dir was created or changed
    after = _tree_hash(store_dir) if store_dir.exists() else None
    assert after == before


def test_an_unknown_pin_blocks_only_its_own_credential(tmp_path):
    overlay = {
        "analysis": {"memory_budget_gb": 4.0},
        "security": {"credential_source_pins": {"google": "macos_keychain"}},
    }
    cfg = _load_with_overlay(tmp_path, overlay)

    # the memory setting still loads: an unregistered pin never rejects the whole overlay
    assert cfg.analysis.memory_budget_gb == 4.0
    with pytest.raises(secretstore.CredentialSourceBlocked) as excinfo:
        secretstore.resolve_credential("google", cfg)
    assert excinfo.value.token == "pinned_source_unknown"
    # ... and it blocks ONLY google: another credential resolves normally
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "none"


def test_the_deployer_lock_is_read_from_config_yaml_and_beats_the_overlay_pin(tmp_path, monkeypatch):
    overlay = {"security": {"credential_source_pins": {"dataset_source_s3": "store"}}}
    cfg = _load_with_overlay(tmp_path, overlay)
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "n1-env-key-id")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "n1-env-secret-value")
    # the overlay pin is in force first (it names the empty store, so it is a loud refusal, not a fallback)
    assert credsources.source_plan("dataset_source_s3", cfg).pinned_source == "store"
    with pytest.raises(secretstore.CredentialSourceBlocked) as pinned:
        secretstore.resolve_credential("dataset_source_s3", cfg)
    assert pinned.value.token == "pinned_source_not_set"

    # a lock in the CONFIG file wins, and a pin cannot override it
    document = yaml.safe_load(Path(tmp_path / "config.yaml").read_text(encoding="utf-8"))
    document["security"]["credential_source_lock"] = {"dataset_source_s3": "env"}
    (tmp_path / "config.yaml").write_text(yaml.safe_dump(document), encoding="utf-8")
    locked = load_config(str(tmp_path / "config.yaml"))
    assert locked.security.credential_source_lock == {"dataset_source_s3": "env"}
    survey = credsources.survey_credential("dataset_source_s3", locked)
    assert (survey.mode, survey.locked_source, survey.pinned_source) == ("locked", "env", "store")
    assert secretstore.resolve_credential("dataset_source_s3", locked).origin == "env"
