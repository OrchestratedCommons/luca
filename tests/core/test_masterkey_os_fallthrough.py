# SPDX-License-Identifier: Apache-2.0

"""Tests that an invalid scoped key blob is not terminal, the key cache is per state dir, and a corrupt key file is not reported healthy."""

from __future__ import annotations

import pytest
from cryptography.fernet import Fernet

from app.core import masterkey_os, secretstore
from tests.core.test_masterkey_os_safety import TargetStore


def test_invalid_scoped_blob_falls_through_to_valid_legacy_key(tmp_path, masterkey_cfg):
    cfg = masterkey_cfg(tmp_path)
    held = Fernet.generate_key()
    fake = TargetStore({masterkey_os.scoped_target(cfg): "not-a-key", masterkey_os.OS_KEY_TARGET: held.decode()})
    masterkey_os.set_backend(fake)
    assert masterkey_os.os_state(cfg) == "found"
    secretstore.store_credential("google", "g-secret", None, cfg)
    assert secretstore.get_credential("google", cfg) == ("g-secret", None)
    assert fake.writes == []


def test_invalid_blob_with_nothing_usable_is_overwritten_not_stuck(tmp_path, masterkey_cfg):
    cfg = masterkey_cfg(tmp_path)
    fake = TargetStore({masterkey_os.scoped_target(cfg): "not-a-key"})
    masterkey_os.set_backend(fake)
    assert masterkey_os.os_state(cfg) == "invalid"
    secretstore.store_credential("google", "g-secret", None, cfg)
    assert secretstore.get_credential("google", cfg) == ("g-secret", None)
    Fernet(fake.blobs[masterkey_os.scoped_target(cfg)].encode())
    assert not secretstore._generated_key_path(cfg).exists()


def test_cache_is_scoped_per_state_dir(tmp_path, masterkey_cfg):
    a, b = masterkey_cfg(tmp_path / "a"), masterkey_cfg(tmp_path / "b")
    ka, kb = Fernet.generate_key(), Fernet.generate_key()
    fake = TargetStore({masterkey_os.scoped_target(a): ka.decode(), masterkey_os.scoped_target(b): kb.decode()})
    masterkey_os.set_backend(fake)
    assert masterkey_os._lookup(a)[0] == ka
    assert masterkey_os._lookup(b)[0] == kb


def test_describe_master_key_reports_invalid_key_file_as_status(tmp_path, masterkey_cfg):
    cfg = masterkey_cfg(tmp_path)
    masterkey_os.set_backend(TargetStore())
    secretstore._generated_key_path(cfg).parent.mkdir(parents=True, exist_ok=True)
    secretstore._generated_key_path(cfg).write_bytes(b"garbage")
    status = secretstore.describe_master_key(cfg)
    assert status.origin == "invalid" and status.path == str(secretstore._generated_key_path(cfg))
