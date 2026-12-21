# SPDX-License-Identifier: Apache-2.0
"""The credential SOURCE registry: the four read states, Automatic fall-through, pins and the deployer lock.

Idea source: original to LUC Analytics (the source plug-ins are the tiers that used to be a tuple inside
secretstore._resolve_external).

Every synthetic value here is impossible as a real credential, and no test reads the host's real Credential
Manager: the resolver is stubbed (tests/conftest.py also isolates env, the Docker secret dir and the store).
"""
from __future__ import annotations

import pickle
import shutil
from pathlib import Path

import pytest
from cryptography.fernet import Fernet

from app.config import AppConfig, DatasetConfig, SecurityConfig
from app.core import credmanager, credsources, secretstore, sourceconfig

ID, SECRET = "n1-env-key-id", "n1-env-secret-value"
DOCKER_ID, DOCKER_SECRET = "n1-docker-key-id", "n1-docker-secret-value"
CM_ID, CM_SECRET = "n1-credman-key-id", "n1-credman-secret-value"
STORE_ID, STORE_SECRET = "n1-store-key-id", "n1-store-secret-value"


def _dataset_uris() -> dict[str, str]:
    from app.core.datasets import _DATASET_KEYS

    return {cfg_key: f"{{root}}/{cfg_key}.zarr" for cfg_key in _DATASET_KEYS}


def _cfg(tmp_path: Path, *, storage_options: dict | None = None, **security) -> AppConfig:
    sec = {
        "secret_key_file": str(tmp_path / "legacy" / "secret.key"),
        "secret_store_dir": str(tmp_path / "state" / "secrets.d"),
        "docker_secrets_dir": str(tmp_path / "run-secrets"),
        "state_dir": str(tmp_path / "state"),
        "cred_resolver_cache_s": 0,  # every test swaps a source; the cache has its own suites
        "cred_resolver_success_cache_s": 0,
        # the shipped AWS pair target names, so a test that exercises the credential manager reads them
        "credential_manager_pairs": {
            "dataset_source_s3": {"id": ["AWS_ACCESS_KEY_ID"], "secret": ["AWS_SECRET_ACCESS_KEY"]}
        },
    }
    sec.update(security)
    return AppConfig(
        datasets=DatasetConfig(
            root="s3://n1-bucket/prefix",
            uris=_dataset_uris(),
            storage_options=storage_options or {},
            source_store_path=str(tmp_path / "state" / "source_config.json"),
        ),
        security=SecurityConfig(**sec),
    )


def _fake_cm(values: dict[str, str], calls: list[tuple[str, ...]] | None = None):
    def _resolve(names, *, powershell_path=None, timeout_s=5.0):
        if calls is not None:
            calls.append(tuple(names))
        for name in names:
            if name in values:
                return values[name]
        return None

    return _resolve


def _cm_raises(message: str = "PowerShell CredRead timed out"):
    def _resolve(names, *, powershell_path=None, timeout_s=5.0):
        raise credmanager.CredentialResolverUnavailable(message)

    return _resolve


def _docker(cfg: AppConfig, name: str, value: str) -> None:
    d = Path(cfg.security.docker_secrets_dir)
    d.mkdir(parents=True, exist_ok=True)
    (d / name).write_text(value + "\n", encoding="utf-8")


def _enc_path(cfg: AppConfig, provider: str = "dataset_source_s3") -> Path:
    return Path(cfg.security.secret_store_dir) / f"{provider}.enc.json"


def _pinned(source: str, provider: str = "dataset_source_s3") -> dict:
    return {provider: source}


# ── the plug-in contract ────────────────────────────────────────────────────────────────────


class _StandIn:
    """A minimal source object: register_source reads only id / precedence / writable."""

    label_key = "settings.source.env"
    names_editable = False

    def __init__(self, source_id: str, precedence: int, *, writable: bool = False) -> None:
        self.id = source_id
        self.precedence = precedence
        self.writable = writable


def test_the_four_plug_ins_are_registered_in_automatic_order():
    assert [plugin.id for plugin in credsources.ordered_sources()] == [
        "env",
        "docker_secret",
        "credential_manager",
        "store",
    ]
    assert [plugin.precedence for plugin in credsources.ordered_sources()] == [100, 200, 300, 900]
    assert [plugin.id for plugin in credsources.ordered_sources() if plugin.writable] == ["store"]
    assert credsources.SOURCES["credential_manager"].names_editable is True
    assert credsources.SOURCES["env"].names_editable is False


def test_register_source_refuses_a_second_source_with_the_same_identity(monkeypatch):
    with pytest.raises(ValueError, match="duplicate credential source id"):
        credsources.register_source(_StandIn("env", 500))
    with pytest.raises(ValueError, match="not in the CredentialSource vocabulary"):
        credsources.register_source(_StandIn("macos_keychain", 500))
    # with the env plug-in gone, its id is free: a writable non-store plug-in and a reused precedence are
    # each still refused (the vocabulary is closed, so this is the only way a fresh id can appear today)
    monkeypatch.delitem(credsources.SOURCES, "env")
    with pytest.raises(ValueError, match="may not be writable"):
        credsources.register_source(_StandIn("env", 500, writable=True))
    with pytest.raises(ValueError, match="reuses precedence"):
        credsources.register_source(_StandIn("env", 900))
    # nothing above was registered
    assert set(credsources.SOURCES) == {"docker_secret", "credential_manager", "store"}


def test_every_plug_in_answers_all_four_states(tmp_path, monkeypatch):
    """Each source can say set / not_set / could_not_look / unavailable, and the two middle answers are
    never merged: a read that could not RUN is not a miss."""
    meta = secretstore.PROVIDER_FIELDS["dataset_source_s3"]
    cfg = _cfg(tmp_path)

    # env: set, not_set, and a half pair
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", ID)
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", SECRET)
    assert credsources.SOURCES["env"].read("dataset_source_s3", meta, cfg).state == "set"
    monkeypatch.delenv("AWS_SECRET_ACCESS_KEY")
    monkeypatch.delenv("AWS_ACCESS_KEY_ID")
    assert credsources.SOURCES["env"].read("dataset_source_s3", meta, cfg) == credsources.SourceRead(
        "not_set", None
    )
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", ID)
    assert credsources.SOURCES["env"].read("dataset_source_s3", meta, cfg).detail == "incomplete"
    monkeypatch.delenv("AWS_ACCESS_KEY_ID")

    # docker secret: unavailable (no secrets dir), set, not_set, could_not_look (unreadable file)
    assert credsources.SOURCES["docker_secret"].availability(cfg) == (False, "no_secrets_dir")
    assert credsources.SOURCES["docker_secret"].read("dataset_source_s3", meta, cfg) == credsources.SourceRead(
        "unavailable", "no_secrets_dir"
    )
    _docker(cfg, "AWS_ACCESS_KEY_ID", DOCKER_ID)
    _docker(cfg, "AWS_SECRET_ACCESS_KEY", DOCKER_SECRET)
    assert credsources.SOURCES["docker_secret"].read("dataset_source_s3", meta, cfg).state == "set"
    shutil.rmtree(cfg.security.docker_secrets_dir)
    Path(cfg.security.docker_secrets_dir).mkdir(parents=True)
    (Path(cfg.security.docker_secrets_dir) / "AWS_ACCESS_KEY_ID").mkdir()  # a directory where a file belongs
    read = credsources.SOURCES["docker_secret"].read("dataset_source_s3", meta, cfg)
    assert (read.state, read.detail) == ("not_set", None)  # IsADirectoryError is "absent", not a fault

    # credential manager: unavailable (no PowerShell), not_set, set, could_not_look
    monkeypatch.setattr(credmanager, "resolve_powershell_path", lambda configured: None)
    assert credsources.SOURCES["credential_manager"].read("dataset_source_s3", meta, cfg) == (
        credsources.SourceRead("unavailable", "no_powershell")
    )
    monkeypatch.setattr(credmanager, "resolve_powershell_path", lambda configured: "/bin/true")
    monkeypatch.setattr(credmanager, "resolve_named_secret", _fake_cm({}))
    assert credsources.SOURCES["credential_manager"].read("dataset_source_s3", meta, cfg).state == "not_set"
    monkeypatch.setattr(
        credmanager,
        "resolve_named_secret",
        _fake_cm({"AWS_ACCESS_KEY_ID": CM_ID, "AWS_SECRET_ACCESS_KEY": CM_SECRET}),
    )
    assert credsources.SOURCES["credential_manager"].read("dataset_source_s3", meta, cfg).state == "set"
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm_raises())
    read = credsources.SOURCES["credential_manager"].read("dataset_source_s3", meta, cfg)
    assert (read.state, read.detail) == ("could_not_look", "timed_out")

    # store: not_set, set, could_not_look (a key the active key cannot read)
    assert credsources.SOURCES["store"].read("dataset_source_s3", meta, cfg).state == "not_set"
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, cfg)
    assert credsources.SOURCES["store"].read("dataset_source_s3", meta, cfg).state == "set"
    (Path(cfg.security.state_dir) / "secret.key").write_bytes(Fernet.generate_key())
    read = credsources.SOURCES["store"].read("dataset_source_s3", meta, cfg)
    assert (read.state, read.detail) == ("could_not_look", "key_unreadable")


# ── Automatic: the truth table ──────────────────────────────────────────────────────────────


def test_automatic_walks_env_docker_credential_manager_store(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, cfg)
    monkeypatch.setattr(
        credmanager,
        "resolve_named_secret",
        _fake_cm({"AWS_ACCESS_KEY_ID": CM_ID, "AWS_SECRET_ACCESS_KEY": CM_SECRET}),
    )
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "credential_manager"
    monkeypatch.setattr(credmanager, "resolve_named_secret", _fake_cm({}))
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "store"
    _docker(cfg, "AWS_ACCESS_KEY_ID", DOCKER_ID)
    _docker(cfg, "AWS_SECRET_ACCESS_KEY", DOCKER_SECRET)
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "docker_secret"
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", ID)
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", SECRET)
    resolved = secretstore.resolve_credential("dataset_source_s3", cfg)
    assert (resolved.origin, resolved.username, resolved.secret) == ("env", ID, SECRET)
    assert resolved.skipped == ()  # a clean walk carries no warning


def test_automatic_falls_through_a_could_not_look_source_with_a_warning(tmp_path, monkeypatch):
    """The operator ruling: in Automatic, use the next source that resolves, and SAY that a higher one
    could not be checked (never silently)."""
    cfg = _cfg(tmp_path)
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, cfg)
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm_raises())

    resolved = secretstore.resolve_credential("dataset_source_s3", cfg)
    assert (resolved.origin, resolved.username) == ("store", STORE_ID)
    assert resolved.skipped == (("credential_manager", "timed_out"),)

    survey = credsources.survey_credential("dataset_source_s3", cfg)
    assert survey.resolution == "warning"
    assert survey.effective_source == "store"
    assert survey.skipped == (("credential_manager", "timed_out"),)
    assert survey.row("credential_manager").state == "could_not_look"
    assert survey.row("store").in_use is True


def test_automatic_with_nothing_set_and_a_could_not_look_is_blocked_not_none(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm_raises())
    with pytest.raises(secretstore.CredentialSourceBlocked) as excinfo:
        secretstore.resolve_credential("dataset_source_s3", cfg)
    assert (excinfo.value.token, excinfo.value.source) == ("could_not_look", "credential_manager")
    assert excinfo.value.skipped == (("credential_manager", "timed_out"),)
    assert credsources.survey_credential("dataset_source_s3", cfg).resolution == "blocked"


def test_automatic_with_nothing_anywhere_is_origin_none(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    monkeypatch.setattr(credmanager, "resolve_named_secret", _fake_cm({}))
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "none"
    survey = credsources.survey_credential("dataset_source_s3", cfg)
    assert (survey.resolution, survey.effective_source) == ("ok", "none")


def test_automatic_ignores_an_unavailable_source(tmp_path, monkeypatch):
    """A source that does not exist on this host is walked past silently (looked and absent)."""
    cfg = _cfg(tmp_path, docker_secrets_dir=str(tmp_path / "no-such-dir"))
    monkeypatch.setattr(credmanager, "resolve_powershell_path", lambda configured: None)
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, cfg)
    resolved = secretstore.resolve_credential("dataset_source_s3", cfg)
    assert (resolved.origin, resolved.skipped) == ("store", ())


# ── Pinned: exactly one source, or a loud refusal ───────────────────────────────────────────


def test_pinned_to_credential_manager_that_could_not_look_never_returns_the_store_value(
    tmp_path, monkeypatch
):
    """NEGATIVE CONTROL: the store holds a valid value, the pin names the credential manager, and the
    manager cannot be read. The answer must be a refusal — and the store must not even be READ."""
    cfg = _cfg(tmp_path, credential_source_pins=_pinned("credential_manager"))
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, cfg)
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm_raises())

    store_plugin = credsources.SOURCES["store"]
    reads: list[str] = []
    monkeypatch.setattr(store_plugin, "read", lambda *a, **k: reads.append("read") or credsources.SourceRead("set"))

    with pytest.raises(secretstore.CredentialSourceBlocked) as excinfo:
        secretstore.resolve_credential("dataset_source_s3", cfg)
    assert (excinfo.value.token, excinfo.value.source) == (
        "pinned_source_unreadable",
        "credential_manager",
    )
    assert reads == []  # the value path never touched a source the pin did not name


def test_pinned_and_blocked_never_reaches_the_legacy_pair_or_the_ambient_chain(tmp_path, monkeypatch):
    """NEGATIVE CONTROL for the S3 consumer: a pinned, blocked credential raises out of the options
    builder, so a plaintext pair left in the config is NOT used and the origin is neither config nor
    ambient."""
    cfg = _cfg(
        tmp_path,
        storage_options={"key": "n1-legacy-key-id", "secret": "n1-legacy-secret", "profile": "n1-ambient"},
        credential_source_pins=_pinned("credential_manager"),
    )
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm_raises())

    with pytest.raises(secretstore.CredentialSourceBlocked) as excinfo:
        sourceconfig.effective_storage_options(cfg, "pixel_area")
    assert excinfo.value.token == "pinned_source_unreadable"

    options = {"key": "n1-legacy-key-id", "secret": "n1-legacy-secret"}
    with pytest.raises(secretstore.CredentialSourceBlocked):
        sourceconfig._s3_options_and_origin(cfg, options)
    assert options == {"key": "n1-legacy-key-id", "secret": "n1-legacy-secret"}  # nothing was consumed


def test_pinned_to_env_that_is_unset_is_blocked_by_name(tmp_path):
    cfg = _cfg(tmp_path, credential_source_pins=_pinned("env"))
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, cfg)  # present, but not allowed
    with pytest.raises(secretstore.CredentialSourceBlocked) as excinfo:
        secretstore.resolve_credential("dataset_source_s3", cfg)
    assert excinfo.value.token == "pinned_source_not_set"


def test_pinned_to_a_half_pair_reports_incomplete(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path, credential_source_pins=_pinned("env"))
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", ID)  # the secret half is missing
    with pytest.raises(secretstore.CredentialSourceBlocked) as excinfo:
        secretstore.resolve_credential("dataset_source_s3", cfg)
    assert excinfo.value.token == "pinned_source_incomplete"


def test_pinned_to_a_source_this_build_no_longer_registers_is_blocked_by_name(tmp_path):
    cfg = _cfg(tmp_path, credential_source_pins=_pinned("macos_keychain"))
    with pytest.raises(secretstore.CredentialSourceBlocked) as excinfo:
        secretstore.resolve_credential("dataset_source_s3", cfg)
    assert excinfo.value.token == "pinned_source_unknown"


# ── the deployer lock ──────────────────────────────────────────────────────────────────────


def test_the_lock_beats_the_user_pin(tmp_path, monkeypatch):
    cfg = _cfg(
        tmp_path,
        credential_source_pins=_pinned("store"),
        credential_source_lock={"dataset_source_s3": "env"},
    )
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, cfg)
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", ID)
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", SECRET)

    resolved = secretstore.resolve_credential("dataset_source_s3", cfg)
    assert (resolved.origin, resolved.username) == ("env", ID)
    survey = credsources.survey_credential("dataset_source_s3", cfg)
    assert (survey.mode, survey.locked_source, survey.pinned_source) == ("locked", "env", "store")
    assert survey.row("store").can_use is False  # the UI offers no switch under a lock


def test_a_lock_to_auto_ignores_every_pin(tmp_path, monkeypatch):
    cfg = _cfg(
        tmp_path,
        credential_source_pins=_pinned("store"),
        credential_source_lock={"*": "auto"},
    )
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, cfg)
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", ID)
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", SECRET)
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "env"
    survey = credsources.survey_credential("dataset_source_s3", cfg)
    assert (survey.mode, survey.locked_source, survey.target_source) == ("locked", "auto", None)
    assert all(row.can_use is False for row in survey.rows)


def test_the_lock_refuses_an_unknown_credential_or_source_at_load():
    with pytest.raises(ValueError, match="unregistered credential"):
        SecurityConfig(credential_source_lock={"not-a-credential": "env"})
    with pytest.raises(ValueError, match="unregistered credential source"):
        SecurityConfig(credential_source_lock={"dataset_source_s3": "macos_keychain"})


def test_the_shipped_default_carries_no_lock(tmp_path):
    """The operator ruling: not automatic for the Docker image — no lock ships anywhere."""
    import yaml

    assert SecurityConfig().credential_source_lock == {}
    document = yaml.safe_load(Path("config.example.yaml").read_text(encoding="utf-8"))
    assert document["security"]["credential_source_lock"] == {}
    assert document["security"]["credential_source_pins"] == {}


# ── Docker / no-PowerShell host ────────────────────────────────────────────────────────────


def test_a_host_without_powershell_reports_unavailable_never_not_set(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    monkeypatch.setattr(credmanager, "resolve_powershell_path", lambda configured: None)

    meta = secretstore.PROVIDER_FIELDS["dataset_source_s3"]
    assert credsources.SOURCES["credential_manager"].availability(cfg) == (False, "no_powershell")
    read = credsources.SOURCES["credential_manager"].read("dataset_source_s3", meta, cfg)
    assert (read.state, read.detail) == ("unavailable", "no_powershell")

    survey = credsources.survey_credential("dataset_source_s3", cfg)
    row = survey.row("credential_manager")
    assert (row.state, row.detail) == ("unavailable", "no_powershell")
    assert row.state != "not_set"
    # pinning it is refused: you cannot pin into a state that cannot hold a value
    pinned = _cfg(tmp_path / "pinned", credential_source_pins=_pinned("credential_manager"))
    with pytest.raises(secretstore.CredentialSourceBlocked) as excinfo:
        secretstore.resolve_credential("dataset_source_s3", pinned)
    assert excinfo.value.token == "pinned_source_unavailable"
    # ... and the master key has no OS store to promise either
    from app.core import masterkey_os

    assert masterkey_os.os_store_available(cfg) is False


# ── the encrypted store's own could-not-look ──────────────────────────────────────────────


def test_an_unreadable_store_is_a_named_could_not_look_and_is_never_silently_none(tmp_path, monkeypatch):
    # the VALUE path: the ciphertext is there and the active key cannot read it, so the store answers
    # "could not look" (its own typed error) — never "nothing set", which would let a caller fall through
    cfg = _cfg(tmp_path)
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, cfg)
    secretstore.store_credential("cdse", "n1-cdse-instance-id", None, cfg)
    (Path(cfg.security.state_dir) / "secret.key").write_bytes(Fernet.generate_key())  # a key rotation
    monkeypatch.setattr(credmanager, "resolve_named_secret", _fake_cm({}))

    with pytest.raises(secretstore.SecretStoreDecryptError):
        secretstore.resolve_credential("dataset_source_s3", cfg)

    # the DISPLAY path of an IDENTIFIER decrypts it (it is shown anyway), so the row says key_unreadable
    # and the resolution is blocked. An authenticator's stored plaintext is never materialised for display,
    # so its row stays "set" until the value path runs (the design's own limit, asserted below).
    survey = credsources.survey_credential("cdse", cfg)
    row = survey.row("store")
    assert (row.state, row.detail) == ("could_not_look", "key_unreadable")
    assert (survey.resolution, survey.resolution_token) == ("blocked", "could_not_look")
    described = secretstore.describe_credential("cdse", cfg)
    assert (described.source, described.disabled_reason) == ("store", "key_unreadable")
    assert secretstore.is_configured("cdse", cfg)[0] is True
    # an authenticator: presence only, no decrypt (so no key_unreadable claim on a read-only listing)
    assert credsources.survey_credential("dataset_source_s3", cfg).row("store").state == "set"


def test_pinned_to_an_unreadable_store_is_blocked(tmp_path):
    cfg = _cfg(tmp_path, credential_source_pins=_pinned("store", "cdse"))
    secretstore.store_credential("cdse", "n1-cdse-instance-id", None, cfg)
    (Path(cfg.security.state_dir) / "secret.key").write_bytes(Fernet.generate_key())
    with pytest.raises(secretstore.SecretStoreDecryptError):
        secretstore.resolve_credential("cdse", cfg)
    survey = credsources.survey_credential("cdse", cfg)
    assert (survey.resolution, survey.resolution_token) == ("blocked", "pinned_source_unreadable")


# ── the mutation check: the negative controls above really do discriminate ─────────────────


def test_a_pinned_path_that_fell_through_to_automatic_would_fail_the_negative_control(tmp_path, monkeypatch):
    """Prove-it: with the pinned path mutated to Automatic, the T3/T4 refusal disappears (the store value
    comes back), so those tests would fail. Nothing in production is mutated: this test only shows the
    assertions have teeth."""
    cfg = _cfg(tmp_path, credential_source_pins=_pinned("credential_manager"))
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, cfg)
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm_raises())

    monkeypatch.setattr(
        credsources,
        "source_plan",
        lambda provider, cfg: credsources.SourcePlan("auto", None, None, None),
    )
    resolved = secretstore.resolve_credential("dataset_source_s3", cfg)
    assert (resolved.origin, resolved.username) == ("store", STORE_ID)
    assert resolved.skipped == (("credential_manager", "timed_out"),)


# ── Remove credential: the copy goes even when it is in use and last ──────────────────────


def test_remove_credential_drops_the_stored_copy_even_when_it_is_the_source_in_use(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    monkeypatch.setattr(credmanager, "resolve_named_secret", _fake_cm({}))
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, cfg)
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "store"
    before = _enc_path(cfg)
    assert before.is_file()

    assert secretstore.remove_credential("dataset_source_s3", cfg) is True
    assert not before.exists()
    # the credential is now unset; nothing was switched to and no other source was written
    assert secretstore.resolve_credential("dataset_source_s3", cfg).origin == "none"
    assert secretstore.remove_credential("dataset_source_s3", cfg) is False


def test_remove_credential_is_allowed_under_a_pin_to_the_store(tmp_path):
    cfg = _cfg(tmp_path, credential_source_pins=_pinned("store"))
    secretstore.store_credential("dataset_source_s3", STORE_SECRET, STORE_ID, cfg)
    assert secretstore.remove_credential("dataset_source_s3", cfg) is True
    assert not _enc_path(cfg).exists()


def test_credential_source_blocked_round_trips_through_pickle():
    original = credsources.CredentialSourceBlocked(
        "p", "credential_manager", credsources.TOKEN_COULD_NOT_LOOK, skipped=(("x", None),),
    )
    restored = pickle.loads(pickle.dumps(original))
    assert type(restored) is type(original)
    assert (restored.provider, restored.source, restored.token, restored.skipped) == (
        original.provider, original.source, original.token, original.skipped,
    )
    assert str(restored) == str(original)
