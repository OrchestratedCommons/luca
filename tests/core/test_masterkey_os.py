# SPDX-License-Identifier: Apache-2.0

"""The secret store's master key in the OS credential store (fakes only; no real keyring is touched)."""

from __future__ import annotations

from pathlib import Path

from cryptography.fernet import Fernet

from app.config import AppConfig, DatasetConfig, SecurityConfig
from app.core import masterkey_os, secretstore


class FakeOsStore:
    def __init__(self, *, available=True, value=None, write_ok=True, corrupt_on_write=False):
        self._available, self.value, self.write_ok, self.corrupt = available, value, write_ok, corrupt_on_write

    def available(self, cfg):
        return self._available

    def read(self, cfg, target=None):
        return self.value

    def write(self, cfg, value, target=None):
        if not self.write_ok:
            return False
        self.value = Fernet.generate_key().decode() if self.corrupt else value
        return True


def test_os_store_available_keeps_key_out_of_files_and_clears_the_warning(tmp_path, masterkey_cfg):
    cfg = masterkey_cfg(tmp_path)
    fake = FakeOsStore()
    masterkey_os.set_backend(fake)
    secretstore.store_credential("google", "g-secret", None, cfg)
    assert fake.value
    assert not secretstore._generated_key_path(cfg).exists()
    status = secretstore.describe_master_key(cfg)
    assert (status.origin, status.beside_data) == ("os_store", False)
    assert secretstore.get_credential("google", cfg) == ("g-secret", None)


def test_os_store_unavailable_falls_back_to_the_file_and_warns(tmp_path, masterkey_cfg):
    cfg = masterkey_cfg(tmp_path)
    masterkey_os.set_backend(FakeOsStore(available=False))
    secretstore.store_credential("google", "g-secret", None, cfg)
    assert secretstore._generated_key_path(cfg).is_file()
    status = secretstore.describe_master_key(cfg)
    assert (status.origin, status.path, status.beside_data) == ("generated", str(secretstore._generated_key_path(cfg)), True)


def test_os_store_write_failure_falls_back_to_the_file(tmp_path, masterkey_cfg):
    cfg = masterkey_cfg(tmp_path)
    masterkey_os.set_backend(FakeOsStore(write_ok=False))
    secretstore.store_credential("google", "g-secret", None, cfg)
    assert secretstore._generated_key_path(cfg).is_file()


def _seed_file_key(cfg, tmp_path):
    masterkey_os.set_backend(FakeOsStore(available=False))
    secretstore.store_credential("google", "g-secret", None, cfg)
    key = secretstore._generated_key_path(cfg).read_bytes()
    masterkey_os.reset_state()
    return key


def test_migration_success_moves_the_key_and_removes_the_file(tmp_path, masterkey_cfg):
    cfg = masterkey_cfg(tmp_path)
    key = _seed_file_key(cfg, tmp_path)
    fake = FakeOsStore()
    masterkey_os.set_backend(fake)
    assert secretstore.get_credential("google", cfg) == ("g-secret", None)  # a write/decrypt path migrates
    status = secretstore.describe_master_key(cfg)
    assert not secretstore._generated_key_path(cfg).exists()
    assert fake.value.encode() == key
    assert (status.origin, status.beside_data) == ("os_store", False)
    assert secretstore.get_credential("google", cfg) == ("g-secret", None)


def test_migration_verify_failure_keeps_the_file_and_the_warning(tmp_path, masterkey_cfg):
    cfg = masterkey_cfg(tmp_path)
    _seed_file_key(cfg, tmp_path)
    masterkey_os.set_backend(FakeOsStore(corrupt_on_write=True))
    secretstore.get_credential("google", cfg)
    status = secretstore.describe_master_key(cfg)
    assert secretstore._generated_key_path(cfg).is_file()
    assert (status.origin, status.beside_data) == ("generated", True)
    assert secretstore.get_credential("google", cfg) == ("g-secret", None)


def test_migration_keeps_the_file_when_a_saved_credential_does_not_decrypt(tmp_path, masterkey_cfg):
    cfg = masterkey_cfg(tmp_path)
    _seed_file_key(cfg, tmp_path)
    broken = Path(cfg.security.secret_store_dir) / "planet.enc.json"
    broken.write_text('{"api_key": "not-a-token", "username": null}', encoding="utf-8")
    masterkey_os.set_backend(FakeOsStore())
    secretstore.get_credential("google", cfg)
    assert secretstore._generated_key_path(cfg).is_file()
