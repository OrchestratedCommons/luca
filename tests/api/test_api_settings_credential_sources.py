# SPDX-License-Identifier: Apache-2.0
"""The Settings credential SOURCE surface: every source's state, the user's pin, the lookup names, and the two
delete operations with their guards.

Idea source: original to LUC Analytics (the HTTP
API half of the source design; the backend it drives is `app/core/credsources.py`).

Every synthetic value here is impossible as a real credential, and no test reads the host's real Credential
Manager: the resolver is stubbed per test (tests/conftest.py also isolates env, the Docker secret dir and the
store). The config is a real file behind an `lru_cache`-wrapped `load_config`, so a PUT's overlay write is proven
live — the next request loads the file the PUT wrote, exactly as a deployed app would.
"""
from __future__ import annotations

import logging
from functools import lru_cache
from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient

from app.config import load_config
from app.core import credmanager, secretstore
from tests.fakekeys import aws_access_key_id, aws_secret_access_key

CREDENTIAL = "dataset_source_s3"
AWS_ID = aws_access_key_id("n1-sources-store")
AWS_SECRET = aws_secret_access_key("n1-sources-store")
CM_ID = "n1-cm-key-id"
CM_SECRET = "n1-cm-secret-value"
GOOGLE_CM = "GOOGLE_MAPS_API_KEY"
GOOGLE_EDITED = "N1-Other-App-Google-Key"
GOOGLE_STORED = "n1-store-google-key"

S3_PAIR_TARGETS = {"AWS_ACCESS_KEY_ID": CM_ID, "AWS_SECRET_ACCESS_KEY": CM_SECRET}


def _config_payload(tmp_path: Path, *, security: dict | None = None) -> dict:
    payload = {
        "datasets": {"uris": {}},
        "runtime": {"overlay_path": str((tmp_path / "runtime-overlay.yaml").resolve())},
        "security": {
            "secret_key_file": str((tmp_path / "state" / "secret.key").resolve()),
            "secret_store_dir": str((tmp_path / "state" / "secrets.d").resolve()),
            "state_dir": str((tmp_path / "state").resolve()),
            "docker_secrets_dir": str((tmp_path / "run-secrets").resolve()),  # absent on purpose
            "cred_resolver_cache_s": 0,
            "cred_resolver_success_cache_s": 0,
            "credential_manager_pairs": {
                CREDENTIAL: {"id": ["AWS_ACCESS_KEY_ID"], "secret": ["AWS_SECRET_ACCESS_KEY"]}
            },
            "credential_manager_names": {"google": [GOOGLE_CM], "cdse": ["CDSE_INSTANCE_ID"]},
        },
        "output": {"duckdb_path": str((tmp_path / "test.duckdb").resolve())},
        "ingest": {"async_upload": {"enabled": False}},
        "viz_worker": {"enabled": False, "poll_interval_s": 0},
    }
    payload["security"].update(security or {})
    return payload


def _loader(tmp_path: Path, monkeypatch, *, security: dict | None = None):
    """A TestClient over a REAL config file, with `get_config` an lru_cache-wrapped load_config so the routes'
    `cache_clear()` actually re-reads the overlay the PUT wrote."""
    from app.api import deps
    from app.api.main import create_app
    from app.api.routers import lists as lists_router
    from app.api.routers import settings as settings_router

    # a host that HAS a PowerShell to ask (the resolver itself is stubbed), so the credential-manager source is
    # available here and its "set"/"could_not_look" answers are the thing under test
    pwsh = tmp_path / "pwsh"
    pwsh.write_text("#!/bin/sh\n", encoding="utf-8")
    payload = _config_payload(tmp_path, security={"powershell_path": str(pwsh), **(security or {})})
    cfg_path = tmp_path / "config.yaml"
    cfg_path.write_text(yaml.safe_dump(payload), encoding="utf-8")

    cfg_path_str = str(cfg_path)
    loader = lru_cache()(lambda: load_config(cfg_path_str))
    monkeypatch.setattr(deps, "get_config", loader)
    client = TestClient(create_app())
    client.app.dependency_overrides[settings_router.get_config] = loader
    client.app.dependency_overrides[lists_router.get_config] = loader
    return client, cfg_path, tmp_path / "runtime-overlay.yaml"


@pytest.fixture
def sources_client(tmp_path, monkeypatch):
    client, cfg_path, overlay = _loader(tmp_path, monkeypatch)
    return client, cfg_path, overlay


@pytest.fixture
def locked_client(tmp_path, monkeypatch):
    """The deployer's lock in config.yaml: this credential may only ever resolve from the environment."""
    client, cfg_path, overlay = _loader(
        tmp_path, monkeypatch, security={"credential_source_lock": {CREDENTIAL: "env"}}
    )
    return client, cfg_path, overlay


def _cm(values: dict[str, str], calls: list[tuple[str, ...]] | None = None):
    def _resolve(names, *, powershell_path=None, timeout_s=5.0):
        if calls is not None:
            calls.append(tuple(names))
        for name in names:
            if name in values:
                return values[name]
        return None

    return _resolve


def _cm_unavailable(*_a, **_k):
    raise credmanager.CredentialResolverUnavailable("interop hiccup")


def _row(client, credential: str = CREDENTIAL) -> dict:
    listing = client.get("/api/settings/credentials")
    assert listing.status_code == 200, listing.text
    return next(c for c in listing.json()["credentials"] if c["credential"] == credential)


def _source(row: dict, source_id: str) -> dict:
    return next(s for s in row["sources"] if s["id"] == source_id)


def _cfg(cfg_path: Path):
    return load_config(str(cfg_path))


def _stored_path(cfg, credential: str = CREDENTIAL) -> Path:
    return Path(cfg.security.secret_store_dir) / f"{credential}.enc.json"


def _store_pair(cfg, credential: str = CREDENTIAL, username: str = AWS_ID, secret: str = AWS_SECRET) -> None:
    secretstore.store_credential(credential, secret, username, cfg)


# ── GET: every source, its state, the mode and the resolution ─────────────────────────────────


def test_get_lists_every_source_with_its_state_the_mode_and_the_resolution(sources_client, monkeypatch):
    client, cfg_path, _overlay = sources_client
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm({}))
    cfg = _cfg(cfg_path)
    _store_pair(cfg)

    row = _row(client)
    assert row["mode"] == "auto"
    assert row["pinned_source"] is None and row["locked_source"] is None
    assert row["effective_source"] == "store"
    assert row["resolution"] == "ok" and row["resolution_token"] is None
    assert row["skipped"] == []
    # one row per registered source, in Automatic (precedence) order, each with a label key for the page
    assert [s["id"] for s in row["sources"]] == ["env", "docker_secret", "credential_manager", "store"]
    assert all(s["label_key"].startswith("settings.source.") for s in row["sources"])
    env = _source(row, "env")
    assert env["state"] == "not_set" and env["applies"] is True
    assert env["writable"] is False
    # the names a source looks for are NAMES, never values
    assert env["names"] == [
        "AWS_ACCESS_KEY_ID",
        "AWS_SECRET_ACCESS_KEY",
        "AWS_SESSION_TOKEN",
        "LUC_ANALYTICS_SOURCE_S3_KEY",
    ]
    assert _source(row, "docker_secret")["detail"] == "no_secrets_dir"
    store = _source(row, "store")
    assert (store["state"], store["writable"], store["in_use"]) == ("set", True, True)
    # exactly one row is in use, and it is the one that resolves
    assert [s["id"] for s in row["sources"] if s["in_use"]] == ["store"]
    # a source that cannot answer for this credential is listed and says so, never silently dropped
    planet = _row(client, "planet")
    assert _source(planet, "credential_manager")["applies"] is False
    assert _source(planet, "credential_manager")["detail"] == "not_applicable"
    # the deprecated fields still answer what they always answered
    assert row["origin"] == "store" and row["store_present"] is True and row["store_shadowed"] is False


def test_the_master_key_line_reports_the_host_capability(sources_client, monkeypatch):
    client, _cfg_path, _overlay = sources_client
    monkeypatch.delenv("LUC_ANALYTICS_MASTER_KEY_OS_STORE", raising=False)
    monkeypatch.setattr(credmanager, "resolve_powershell_path", lambda configured: None)

    listing = client.get("/api/settings/credentials").json()
    assert listing["master_key"]["os_store_available"] is False
    assert listing["master_key"]["os_store_detail"] == "no_powershell"
    # and the same host fact shows on the source row: "does not exist here", never "not set"
    row = next(c for c in listing["credentials"] if c["credential"] == CREDENTIAL)
    cm = _source(row, "credential_manager")
    assert (cm["state"], cm["detail"]) == ("unavailable", "no_powershell")


# ── PUT .../source: the user's pin ────────────────────────────────────────────────────────────


def test_pinning_a_source_switches_the_credential_and_offers_the_stored_copy(sources_client, monkeypatch):
    client, cfg_path, overlay = sources_client
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm(S3_PAIR_TARGETS))
    cfg = _cfg(cfg_path)
    _store_pair(cfg)
    stored = _stored_path(cfg)
    assert stored.exists()

    resp = client.put(f"/api/settings/credentials/{CREDENTIAL}/source", json={"mode": "pinned", "source": "credential_manager"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["mode"] == "pinned" and body["pinned_source"] == "credential_manager"
    assert body["effective_source"] == "credential_manager"
    assert _source(body, "credential_manager")["in_use"] is True
    assert _source(body, "store")["in_use"] is False
    # the offer, not an action: the copy is still there and the user decides
    assert body["store_copy_deletable"] is True
    assert stored.exists()
    # the pin is in the runtime overlay (never in a secret store) and is live on the next load
    assert yaml.safe_load(overlay.read_text(encoding="utf-8"))["security"]["credential_source_pins"] == {
        CREDENTIAL: "credential_manager"
    }
    resolved = secretstore.resolve_credential(CREDENTIAL, _cfg(cfg_path))
    assert (resolved.origin, resolved.username, resolved.secret) == ("credential_manager", CM_ID, CM_SECRET)
    # the page's own read agrees with the value path
    assert _row(client)["effective_source"] == "credential_manager"


def test_use_automatic_order_clears_the_pin(sources_client, monkeypatch):
    client, cfg_path, overlay = sources_client
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm(S3_PAIR_TARGETS))
    cfg = _cfg(cfg_path)
    _store_pair(cfg)
    assert client.put(
        f"/api/settings/credentials/{CREDENTIAL}/source", json={"mode": "pinned", "source": "credential_manager"}
    ).status_code == 200

    resp = client.put(f"/api/settings/credentials/{CREDENTIAL}/source", json={"mode": "auto"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["mode"] == "auto" and resp.json()["pinned_source"] is None
    assert resp.json()["effective_source"] == "credential_manager"  # Automatic: the first source set wins
    written = yaml.safe_load(overlay.read_text(encoding="utf-8"))
    assert "credential_source_pins" not in (written.get("security") or {})  # the empty shell is gone too


def test_pinning_an_unset_or_unavailable_source_is_refused_and_writes_nothing(sources_client, monkeypatch):
    client, cfg_path, overlay = sources_client
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm({}))
    _store_pair(_cfg(cfg_path))

    unset = client.put(f"/api/settings/credentials/{CREDENTIAL}/source", json={"mode": "pinned", "source": "env"})
    assert unset.status_code == 409
    assert unset.json()["detail"] == "source_not_set"
    # the Docker secret directory does not exist on this host: pinning it is refused by name
    unavailable = client.put(
        f"/api/settings/credentials/{CREDENTIAL}/source", json={"mode": "pinned", "source": "docker_secret"}
    )
    assert unavailable.status_code == 409
    assert unavailable.json()["detail"] == "source_unavailable"
    # a source that does not apply to this credential, and an id this build does not register
    planet = client.put(
        "/api/settings/credentials/planet/source", json={"mode": "pinned", "source": "credential_manager"}
    )
    assert planet.status_code == 409 and planet.json()["detail"] == "not_applicable"
    unknown = client.put(
        f"/api/settings/credentials/{CREDENTIAL}/source", json={"mode": "pinned", "source": "macos_keychain"}
    )
    assert unknown.status_code == 422 and unknown.json()["detail"] == "unknown_source"
    missing = client.put(f"/api/settings/credentials/{CREDENTIAL}/source", json={"mode": "pinned"})
    assert missing.status_code == 422 and missing.json()["detail"] == "source_required"
    # nothing was written by any refusal
    assert not overlay.exists() or "credential_source_pins" not in (yaml.safe_load(overlay.read_text(encoding="utf-8")).get("security") or {})
    assert _row(client)["mode"] == "auto"


def test_a_pin_to_a_source_that_has_no_value_blocks_instead_of_falling_back(sources_client, monkeypatch):
    """The read endpoint reports the pin honestly: pinned to a source that is now empty, the credential is
    BLOCKED — the stored copy is shown, is NOT in use, and no fallback happens."""
    client, cfg_path, overlay = sources_client
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", CM_ID)
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", CM_SECRET)
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm({}))
    cfg = _cfg(cfg_path)
    _store_pair(cfg)
    # pinned to the environment while it was set (the API's own path), then the environment is cleared
    assert client.put(
        f"/api/settings/credentials/{CREDENTIAL}/source", json={"mode": "pinned", "source": "env"}
    ).status_code == 200
    monkeypatch.delenv("AWS_ACCESS_KEY_ID")
    monkeypatch.delenv("AWS_SECRET_ACCESS_KEY")

    row = _row(client)
    assert row["mode"] == "pinned" and row["pinned_source"] == "env"
    assert row["resolution"] == "blocked"
    assert row["resolution_token"] == "pinned_source_not_set"
    assert row["effective_source"] == "none"
    assert [s["id"] for s in row["sources"] if s["in_use"]] == []
    # the stored copy exists and is deliberately NOT the one in use: the pin is the user's answer
    assert _source(row, "store")["state"] == "set" and _source(row, "store")["in_use"] is False
    with pytest.raises(secretstore.CredentialSourceBlocked) as excinfo:
        secretstore.resolve_credential(CREDENTIAL, _cfg(cfg_path))
    assert excinfo.value.token == "pinned_source_not_set"
    assert yaml.safe_load(overlay.read_text(encoding="utf-8"))["security"]["credential_source_pins"] == {
        CREDENTIAL: "env"
    }


def test_the_deployer_lock_refuses_a_pin_and_a_name_edit(locked_client, monkeypatch):
    client, cfg_path, overlay = locked_client
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm(S3_PAIR_TARGETS))
    _store_pair(_cfg(cfg_path))

    pin = client.put(f"/api/settings/credentials/{CREDENTIAL}/source", json={"mode": "pinned", "source": "store"})
    assert pin.status_code == 409 and pin.json()["detail"] == "locked"
    auto = client.put(f"/api/settings/credentials/{CREDENTIAL}/source", json={"mode": "auto"})
    assert auto.status_code == 409 and auto.json()["detail"] == "locked"
    names = client.put(
        f"/api/settings/credentials/{CREDENTIAL}/names/credential_manager",
        json={"names": {"id": ["N1_AWS_ID"], "secret": ["N1_AWS_SECRET"]}},
    )
    assert names.status_code == 409 and names.json()["detail"] == "locked"
    assert client.delete(f"/api/settings/credentials/{CREDENTIAL}/names/credential_manager").status_code == 409
    assert not overlay.exists()
    # the lock is reported, and the credential resolves from the locked source only
    row = _row(client)
    assert row["mode"] == "locked" and row["locked_source"] == "env"
    assert all(s["can_use"] is False for s in row["sources"])


# ── the editable lookup names ────────────────────────────────────────────────────────────────


def test_lookup_names_can_be_edited_and_reset_to_the_default(sources_client, monkeypatch):
    client, cfg_path, overlay = sources_client
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm({GOOGLE_EDITED: GOOGLE_STORED}))

    # the defaults are on the wire, so the page can offer "Reset to default"
    google = _row(client, "google")
    cm = _source(google, "credential_manager")
    assert cm["names"] == [GOOGLE_CM]
    assert cm["name_slots"] == [
        {"slot": "single", "names": [GOOGLE_CM], "defaults": [GOOGLE_CM], "editable": True}
    ]
    # environment names are the deployer's surface: shown, never editable
    assert _source(google, "env")["name_slots"] == [
        {"slot": "single", "names": [GOOGLE_CM], "defaults": [GOOGLE_CM], "editable": False}
    ]

    resp = client.put(
        "/api/settings/credentials/google/names/credential_manager",
        json={"names": {"single": [GOOGLE_EDITED]}},
    )
    assert resp.status_code == 200, resp.text
    assert _source(resp.json(), "credential_manager")["names"] == [GOOGLE_EDITED]
    assert yaml.safe_load(overlay.read_text(encoding="utf-8"))["security"]["credential_names"] == {
        "google": {"credential_manager": {"single": [GOOGLE_EDITED]}}
    }
    # the edited name is the name actually READ (one rule: Settings accepts what the resolver reads)
    resolved = secretstore.resolve_credential("google", _cfg(cfg_path))
    assert (resolved.origin, resolved.secret) == ("credential_manager", GOOGLE_STORED)

    reset = client.delete("/api/settings/credentials/google/names/credential_manager")
    assert reset.status_code == 200, reset.text
    assert _source(reset.json(), "credential_manager")["names"] == [GOOGLE_CM]
    assert "credential_names" not in (yaml.safe_load(overlay.read_text(encoding="utf-8")).get("security") or {})
    assert secretstore.resolve_credential("google", _cfg(cfg_path)).origin == "none"


def test_an_invalid_lookup_name_is_refused_by_token_and_nothing_is_written(sources_client, monkeypatch):
    client, cfg_path, overlay = sources_client
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm({}))

    def _put(names: dict):
        return client.put(
            "/api/settings/credentials/google/names/credential_manager", json={"names": names}
        )

    invalid = _put({"single": ["has a space"]})
    assert invalid.status_code == 422 and invalid.json()["detail"] == "invalid_name"
    assert "has a space" not in invalid.text  # the refused value is never echoed
    assert _put({}).status_code == 422
    assert _put({"nope": ["X"]}).json()["detail"] == "unknown_slot"
    # a pair credential's set must name both halves: an override replaces the whole set
    partial = client.put(
        f"/api/settings/credentials/{CREDENTIAL}/names/credential_manager",
        json={"names": {"id": ["N1_AWS_ID"]}},
    )
    assert partial.status_code == 422 and partial.json()["detail"] == "missing_slot"
    # env / Docker secret names are not editable, and an unregistered source is not a name set at all
    env = client.put("/api/settings/credentials/google/names/env", json={"names": {"single": ["X"]}})
    assert env.status_code == 409 and env.json()["detail"] == "not_editable"
    unknown = client.put("/api/settings/credentials/google/names/macos_keychain", json={"names": {"single": ["X"]}})
    assert unknown.status_code == 404 and unknown.json()["detail"] == "unknown source"
    assert not overlay.exists()


def test_a_credential_with_no_shipped_names_still_offers_editable_slots(sources_client, monkeypatch):
    """The lookup names are the USER's and a shipped default is optional. Planet has no Credential
    Manager default, so its row offers the empty slot to fill; a saved name is the name the resolver reads,
    and Reset to "no default" clears it again."""
    client, cfg_path, overlay = sources_client
    planet_target = "N1-Planet-API-Key"
    planet_secret = "n1-cm-planet-fixture"
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm({planet_target: planet_secret}))

    # nothing is configured yet: the row says it does not apply, and still offers the slot
    cm = _source(_row(client, "planet"), "credential_manager")
    assert cm["applies"] is False and cm["names"] == []
    assert cm["name_slots"] == [
        {"slot": "single", "names": [], "defaults": [], "editable": True}
    ]

    # the name is validated on its stripped value and STORED stripped too (no stray spaces persisted)
    saved = client.put(
        "/api/settings/credentials/planet/names/credential_manager",
        json={"names": {"single": [f"  {planet_target}  "]}},
    )
    assert saved.status_code == 200, saved.text
    cm = _source(saved.json(), "credential_manager")
    assert cm["names"] == [planet_target]
    assert cm["name_slots"] == [
        {"slot": "single", "names": [planet_target], "defaults": [], "editable": True}
    ]
    assert cm["applies"] is True  # a configured name is what makes the source apply
    assert yaml.safe_load(overlay.read_text(encoding="utf-8"))["security"]["credential_names"] == {
        "planet": {"credential_manager": {"single": [planet_target]}}
    }
    # the saved name is the name actually READ
    resolved = secretstore.resolve_credential("planet", _cfg(cfg_path))
    assert (resolved.origin, resolved.secret) == ("credential_manager", planet_secret)

    reset = client.delete("/api/settings/credentials/planet/names/credential_manager")
    assert reset.status_code == 200, reset.text
    cm = _source(reset.json(), "credential_manager")
    assert cm["names"] == [] and cm["applies"] is False
    assert cm["name_slots"] == [
        {"slot": "single", "names": [], "defaults": [], "editable": True}
    ]
    assert "credential_names" not in (yaml.safe_load(overlay.read_text(encoding="utf-8")).get("security") or {})
    assert secretstore.resolve_credential("planet", _cfg(cfg_path)).origin != "credential_manager"


# ── DELETE stored copy: the in-use guard ─────────────────────────────────────────────────────


def test_delete_stored_copy_is_refused_while_it_is_in_use(sources_client, monkeypatch):
    client, cfg_path, _overlay = sources_client
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm({}))
    cfg = _cfg(cfg_path)
    _store_pair(cfg)
    stored = _stored_path(cfg)
    before = stored.stat()

    # Automatic, and nothing higher holds it: the store IS the source in use
    resp = client.delete(f"/api/settings/credentials/{CREDENTIAL}")
    assert resp.status_code == 409 and resp.json()["detail"] == "in_use"
    assert stored.exists() and stored.stat().st_mtime_ns == before.st_mtime_ns

    # and the same while the user has pinned the store explicitly
    assert client.put(
        f"/api/settings/credentials/{CREDENTIAL}/source", json={"mode": "pinned", "source": "store"}
    ).status_code == 200
    pinned = client.delete(f"/api/settings/credentials/{CREDENTIAL}")
    assert pinned.status_code == 409 and pinned.json()["detail"] == "in_use"
    assert stored.exists()


def test_delete_is_refused_when_the_source_that_would_take_over_could_not_be_checked(sources_client, monkeypatch):
    client, cfg_path, _overlay = sources_client
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm_unavailable)
    cfg = _cfg(cfg_path)
    _store_pair(cfg)
    stored = _stored_path(cfg)

    resp = client.delete(f"/api/settings/credentials/{CREDENTIAL}")
    assert resp.status_code == 409
    assert resp.json()["detail"] == "cannot_confirm_other_source"
    assert stored.exists()


def test_delete_succeeds_after_a_switch_and_names_what_resolves_now(sources_client, monkeypatch):
    client, cfg_path, _overlay = sources_client
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm(S3_PAIR_TARGETS))
    cfg = _cfg(cfg_path)
    _store_pair(cfg)
    stored = _stored_path(cfg)
    assert client.put(
        f"/api/settings/credentials/{CREDENTIAL}/source", json={"mode": "pinned", "source": "credential_manager"}
    ).status_code == 200

    resp = client.delete(f"/api/settings/credentials/{CREDENTIAL}")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["store_present"] is False
    assert body["effective_source"] == "credential_manager"  # the pin, not a fallback
    assert body["resolution"] == "ok"
    assert not stored.exists()
    # the credential still resolves, from the source the user chose
    assert secretstore.resolve_credential(CREDENTIAL, _cfg(cfg_path)).origin == "credential_manager"


# ── "Remove credential": the separate, confirmed operation ───────────────────────────────────


def test_remove_credential_requires_a_confirmation_that_names_it(sources_client, monkeypatch):
    client, cfg_path, _overlay = sources_client
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm({}))
    cfg = _cfg(cfg_path)
    _store_pair(cfg)
    stored = _stored_path(cfg)

    for body in ({"confirm": "google"}, {"confirm": ""}, {"confirm": "Dataset_Source_S3"}):
        resp = client.post(f"/api/settings/credentials/{CREDENTIAL}/remove", json=body)
        assert resp.status_code == 422, body
        assert resp.json()["detail"] == "confirm_mismatch"
        assert body["confirm"] not in resp.text or body["confirm"] == ""  # never echoed
    assert stored.exists()
    # the confirm field is required, and only the credential's own name satisfies it
    assert client.post(f"/api/settings/credentials/{CREDENTIAL}/remove", json={}).status_code == 422
    assert client.post("/api/settings/credentials/not-a-credential/remove", json={"confirm": "not-a-credential"}).status_code == 404
    assert client.post(
        "/api/settings/credentials/planet/remove", json={"confirm": "planet"}
    ).status_code == 404  # nothing stored
    assert stored.exists()


def test_remove_credential_drops_the_copy_that_is_in_use_and_the_last_one_set(sources_client, monkeypatch):
    client, cfg_path, _overlay = sources_client
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm({}))
    cfg = _cfg(cfg_path)
    _store_pair(cfg)
    stored = _stored_path(cfg)
    assert _row(client)["effective_source"] == "store"

    resp = client.post(f"/api/settings/credentials/{CREDENTIAL}/remove", json={"confirm": CREDENTIAL})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["removed"] is True
    assert body["store_present"] is False
    # the answer states what resolves the credential now: nothing, so it is unset
    assert body["effective_source"] == "none" and body["resolution"] == "ok"
    assert not stored.exists()
    assert secretstore.resolve_credential(CREDENTIAL, _cfg(cfg_path)).origin == "none"
    # ... and a second remove has nothing to remove
    assert client.post(f"/api/settings/credentials/{CREDENTIAL}/remove", json={"confirm": CREDENTIAL}).status_code == 404


# ── no secret ever reaches the wire or a log record ──────────────────────────────────────────


def test_no_secret_value_appears_in_any_response_or_log_record(sources_client, monkeypatch, caplog):
    client, cfg_path, _overlay = sources_client
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm(S3_PAIR_TARGETS))
    cfg = _cfg(cfg_path)
    _store_pair(cfg)
    secretstore.store_credential("google", GOOGLE_STORED, None, cfg)
    secrets = [AWS_SECRET, CM_SECRET, GOOGLE_STORED]

    with caplog.at_level(logging.DEBUG):
        responses = [
            client.get("/api/settings/credentials"),
            client.put(f"/api/settings/credentials/{CREDENTIAL}/source", json={"mode": "pinned", "source": "credential_manager"}),
            client.put("/api/settings/credentials/google/names/credential_manager", json={"names": {"single": [GOOGLE_CM]}}),
            client.delete("/api/settings/credentials/google/names/credential_manager"),
            client.delete(f"/api/settings/credentials/{CREDENTIAL}"),
            client.post("/api/settings/credentials/google/remove", json={"confirm": "google"}),
            client.get("/api/settings/credentials"),
        ]
        logging.getLogger("app.api.routers.settings_credentials").debug("SYNTH-DEBUG-CANARY-0002")
    # every route in the surface answered for real (a 404/405 body would carry no secret trivially)
    assert [r.status_code for r in responses] == [200] * len(responses), [r.status_code for r in responses]
    bodies = [r.text for r in responses]
    for body in bodies:
        for secret in secrets:
            assert secret not in body
    assert any("SYNTH-DEBUG-CANARY-0002" in record.message for record in caplog.records)  # capture reached DEBUG
    for record in caplog.records:
        for secret in secrets:
            assert secret not in record.getMessage()
    # the stored identifier of the shared AWS credential is an identifier and stays on the wire (the AWS card seed)
    assert AWS_ID in bodies[0]


# ── the S3 check answers the blocked token ───────────────────────────────────────────────────


def test_s3_check_reports_the_blocked_token_instead_of_a_generic_failure(sources_client, monkeypatch):
    client, cfg_path, overlay = sources_client
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm({}))
    cfg = _cfg(cfg_path)
    _store_pair(cfg)
    # a pin left in the overlay naming a source this build does not register
    overlay.write_text(
        yaml.safe_dump({"security": {"credential_source_pins": {CREDENTIAL: "macos_keychain"}}}), encoding="utf-8"
    )

    resp = client.post("/api/settings/credentials/s3/check")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["valid"] is False
    assert body["outcome"] == "pinned_source_unknown"
    assert body["detail_code"] == "pinned_source_unknown"
    assert body["credential_origin"] == "none"
    for secret in (AWS_SECRET, CM_SECRET):
        assert secret not in resp.text


# ── the mutation check: the guard, not something else, is what refuses ───────────────────────


def test_the_delete_guard_is_what_refuses_the_in_use_copy(sources_client, monkeypatch):
    """T14's API half. With the guard MUTATED AWAY the same DELETE removes the in-use copy — so the 409 the
    test above asserts is produced by the guard and by nothing else (a refusal that came from an unrelated
    check would still be there, and this test would fail)."""
    from app.api.routers import settings_credential_sources

    client, cfg_path, _overlay = sources_client
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm({}))
    cfg = _cfg(cfg_path)
    _store_pair(cfg)
    stored = _stored_path(cfg)
    assert client.delete(f"/api/settings/credentials/{CREDENTIAL}").status_code == 409  # the guard holds
    assert stored.exists()

    monkeypatch.setattr(settings_credential_sources, "_store_in_use_refusal", lambda credential, cfg: None)
    mutated = client.delete(f"/api/settings/credentials/{CREDENTIAL}")
    assert mutated.status_code == 200
    assert not stored.exists()  # the in-use copy went: the guard was the only thing stopping it


# ── a server-level store fault degrades ONE row, never the listing ───────────────────────────


def test_a_store_fault_degrades_that_credential_to_a_named_token(sources_client, monkeypatch):
    """An unreadable master key is a server-level fault. The row must still render: the store holds the
    ciphertext, it cannot be read, and the token says so — the listing and its neighbours survive."""
    client, cfg_path, _overlay = sources_client
    monkeypatch.setattr(credmanager, "resolve_named_secret", _cm({}))
    cfg = _cfg(cfg_path)
    secretstore.store_credential("cdse", "n1-cdse-instance-id", None, cfg)

    def boom(*_a, **_k):
        raise secretstore.SecretStoreWriteError("master key unavailable")

    monkeypatch.setattr(secretstore, "_fernet", boom)
    resp = client.get("/api/settings/credentials")
    assert resp.status_code == 200, resp.text
    row = next(c for c in resp.json()["credentials"] if c["credential"] == "cdse")
    assert row["store_present"] is True
    assert row["origin"] == "store" and row["store_shadowed"] is False
    assert (row["resolution"], row["resolution_token"]) == ("blocked", "key_unreadable")
    # its neighbours are untouched
    assert _row(client, "google")["resolution"] == "ok"
