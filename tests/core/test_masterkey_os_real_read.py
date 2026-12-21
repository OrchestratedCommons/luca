# SPDX-License-Identifier: Apache-2.0

"""The REAL OS credential-store read path, end to end: `masterkey_os` -> `WindowsCredentialStore.read` ->
`credmanager.resolve_named_secret` -> the PowerShell process. Only the process itself is replaced (by a stub
that answers like CredRead), so every line of the app's read path runs. The conftest leaves
`credmanager.resolve_named_secret` real for this module."""

from __future__ import annotations

import subprocess

import pytest
from cryptography.fernet import Fernet

from app.core import credmanager, masterkey_os


@pytest.fixture
def powershell(tmp_path, monkeypatch):
    """A PowerShell 'executable' that exists, and a recorder for the CredRead calls made to it."""
    exe = tmp_path / "powershell.exe"
    exe.write_text("")
    calls: list[dict] = []
    answers: dict[str, tuple[int, str]] = {}

    def run(argv, **kwargs):
        calls.append({"argv": argv, "timeout": kwargs.get("timeout")})
        target = next((t for t in answers if t in argv[-1]), None)
        code, out = answers.get(target, (credmanager.CRED_NOT_FOUND_EXIT, ""))
        return subprocess.CompletedProcess(argv, code, stdout=out, stderr="")

    monkeypatch.setattr(credmanager.subprocess, "run", run)
    monkeypatch.setattr(masterkey_os.WindowsCredentialStore, "available", lambda self, cfg: True)
    return str(exe), calls, answers


def _deadline_ok(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0


def test_real_read_returns_the_stored_key_through_credmanager(tmp_path, masterkey_cfg, powershell):
    exe, calls, answers = powershell
    cfg = masterkey_cfg(tmp_path)
    cfg.security.powershell_path = exe
    key = Fernet.generate_key().decode()
    answers[masterkey_os.scoped_target(cfg)] = (0, key + "\r\n")
    masterkey_os.set_backend(masterkey_os.WindowsCredentialStore())
    masterkey_os.reset_state()
    assert masterkey_os.WindowsCredentialStore().read(cfg, masterkey_os.scoped_target(cfg)) == key
    assert calls and calls[0]["argv"][0] == exe
    assert all(_deadline_ok(c["timeout"]) for c in calls)
    assert masterkey_os.os_state(cfg) != "unknown"


def test_real_read_not_found_is_none(tmp_path, masterkey_cfg, powershell):
    exe, calls, _answers = powershell
    cfg = masterkey_cfg(tmp_path)
    cfg.security.powershell_path = exe
    assert masterkey_os.WindowsCredentialStore().read(cfg, "luc-target") is None
    assert len(calls) == 1 and _deadline_ok(calls[0]["timeout"])


def test_unreachable_resolver_reads_unknown_through_the_real_backend(tmp_path, masterkey_cfg, powershell, monkeypatch):
    exe, _calls, _answers = powershell
    cfg = masterkey_cfg(tmp_path)
    cfg.security.powershell_path = exe

    def timed_out(argv, **kwargs):
        raise subprocess.TimeoutExpired(argv, kwargs.get("timeout"))

    monkeypatch.setattr(credmanager.subprocess, "run", timed_out)
    masterkey_os.set_backend(masterkey_os.WindowsCredentialStore())
    masterkey_os.reset_state()
    assert masterkey_os.os_state(cfg) == "unknown"
