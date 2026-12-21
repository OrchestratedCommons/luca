# SPDX-License-Identifier: Apache-2.0

"""Master-key OS store safety: a failed read is never a not-found, status reads are read-only, targets are scoped."""

from __future__ import annotations

from pathlib import Path

import pytest
from cryptography.fernet import Fernet

from app.core import credmanager, masterkey_os, secretstore


class TargetStore:
    def __init__(self, blobs=None, *, read_fails=0):
        self.blobs, self.read_fails, self.writes = dict(blobs or {}), read_fails, []

    def available(self, cfg):
        return True

    def read(self, cfg, target):
        if self.read_fails:
            self.read_fails -= 1
            raise credmanager.CredentialResolverUnavailable("timeout")
        return self.blobs.get(target)

    def write(self, cfg, value, target):
        self.writes.append(target)
        self.blobs[target] = value
        return True


def _file_key(cfg):
    masterkey_os.set_backend(type("Off", (), {"available": lambda s, c: False})())
    secretstore.store_credential("google", "g-secret", None, cfg)
    key = secretstore._generated_key_path(cfg).read_bytes()
    masterkey_os.reset_state()
    return key


def test_unavailable_read_with_key_file_does_not_write_and_uses_file_key(tmp_path, masterkey_cfg):
    cfg = masterkey_cfg(tmp_path)
    key = _file_key(cfg)
    fake = TargetStore(read_fails=1)
    masterkey_os.set_backend(fake)
    assert secretstore.get_credential("google", cfg) == ("g-secret", None)
    assert fake.writes == [] and secretstore._generated_key_path(cfg).read_bytes() == key


def test_unavailable_read_while_os_holds_key_is_not_overwritten(tmp_path, masterkey_cfg):
    cfg = masterkey_cfg(tmp_path)
    held = Fernet.generate_key().decode()
    legacy = {masterkey_os.OS_KEY_TARGET: held}
    fake = TargetStore(legacy, read_fails=1)
    masterkey_os.set_backend(fake)
    with pytest.raises(secretstore.SecretStoreWriteError):
        secretstore.store_credential("google", "g-secret", None, cfg)
    assert fake.writes == [] and fake.blobs == legacy


def test_read_back_succeeds_after_a_prior_failed_read(tmp_path, masterkey_cfg):
    cfg = masterkey_cfg(tmp_path)
    fake = TargetStore(read_fails=1)
    masterkey_os.set_backend(fake)
    assert masterkey_os.os_state(cfg) == "unknown"
    key = Fernet.generate_key()
    assert masterkey_os._store_key(cfg, key) == key


def test_two_state_dirs_use_two_targets(tmp_path, masterkey_cfg):
    a, b = masterkey_cfg(tmp_path / "a"), masterkey_cfg(tmp_path / "b")
    assert masterkey_os.scoped_target(a) != masterkey_os.scoped_target(b)
    assert masterkey_os.scoped_target(a) != masterkey_os.OS_KEY_TARGET


def test_legacy_unscoped_blob_is_still_found(tmp_path, masterkey_cfg):
    cfg = masterkey_cfg(tmp_path)
    held = Fernet.generate_key()
    fake = TargetStore({masterkey_os.OS_KEY_TARGET: held.decode()})
    masterkey_os.set_backend(fake)
    secretstore.store_credential("google", "g-secret", None, cfg)
    assert secretstore.get_credential("google", cfg) == ("g-secret", None)
    assert fake.writes == []


def test_describe_master_key_is_read_only(tmp_path, masterkey_cfg):
    cfg = masterkey_cfg(tmp_path)
    key = _file_key(cfg)
    fake = TargetStore()
    masterkey_os.set_backend(fake)
    status = secretstore.describe_master_key(cfg)
    assert status.origin == "generated"
    assert fake.writes == [] and secretstore._generated_key_path(cfg).read_bytes() == key
