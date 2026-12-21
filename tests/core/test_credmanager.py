# SPDX-License-Identifier: Apache-2.0
"""Tests for the Windows Credential Manager resolver in `app.core.credmanager`.

The resolver runs a PowerShell script through a subprocess; these tests replace the subprocess
with fakes and check name validation, argv construction, exit-code handling and that secret values
are never logged or persisted. Two tests exercise a real PowerShell when the host has one.
"""
from __future__ import annotations

import logging
import subprocess

import pytest

from app.core import credmanager


def test_invalid_credential_name_is_rejected_without_subprocess(monkeypatch):
    calls = {"n": 0}

    def _run(*args, **kwargs):
        calls["n"] += 1
        raise AssertionError("subprocess should not be called")

    monkeypatch.setattr(credmanager.os.path, "exists", lambda p: True)
    monkeypatch.setattr(credmanager.subprocess, "run", _run)

    assert credmanager.resolve_named_secret(
        ["K; rm -rf /", "$(id)", "bad name"],
        powershell_path="/bin/pwsh",
        timeout_s=1.0,
    ) is None
    assert calls["n"] == 0


def test_credread_uses_argv_not_shell(monkeypatch):
    seen: dict[str, object] = {}

    def _run(argv, **kwargs):
        seen["argv"] = argv
        seen["kwargs"] = kwargs
        return subprocess.CompletedProcess(argv, 0, stdout="SECRET\n", stderr="")

    monkeypatch.setattr(credmanager.os.path, "exists", lambda p: True)
    monkeypatch.setattr(credmanager.subprocess, "run", _run)

    value = credmanager.resolve_named_secret(["GOOGLE_MAPS_TILE_API_KEY"], powershell_path="C:/pwsh.exe")
    assert value == "SECRET"
    assert isinstance(seen["argv"], list)
    assert seen["argv"][:3] == ["C:/pwsh.exe", "-NoProfile", "-NonInteractive"]
    assert seen["kwargs"]["shell"] is False


def test_default_powershell_path_host_correct_native_windows(monkeypatch):
    monkeypatch.setattr(credmanager.sys, "platform", "win32")
    monkeypatch.setattr(
        credmanager.os.path,
        "exists",
        lambda p: p == r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
    )

    assert credmanager.resolve_powershell_path(None) == r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"


def test_default_powershell_path_host_correct_wsl(monkeypatch):
    monkeypatch.setattr(credmanager.sys, "platform", "linux")
    monkeypatch.setattr(
        credmanager.os.path,
        "exists",
        lambda p: p == "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
    )

    assert credmanager.resolve_powershell_path(None) == "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"


def test_credential_manager_tier_availability_follows_the_real_presence_check(tmp_path):
    # Nothing patched: the real resolve_powershell_path and the real os.path.exists decide (this module is exempt
    # from the conftest stand-in). A configured path keeps the check host-independent.
    from types import SimpleNamespace

    from app.core import credsources

    exe = tmp_path / "powershell.exe"
    cfg = SimpleNamespace(security=SimpleNamespace(powershell_path=str(exe)))
    tier = credsources.SOURCES["credential_manager"]

    assert tier.availability(cfg) == (False, "no_powershell")  # absent -> unavailable
    exe.write_bytes(b"")
    assert tier.availability(cfg) == (True, None)  # present -> available


def test_non_windows_without_powershell_is_clean_noop(monkeypatch):
    calls = {"n": 0}

    def _run(*args, **kwargs):
        calls["n"] += 1
        raise AssertionError("subprocess should not be called")

    monkeypatch.setattr(credmanager.sys, "platform", "linux")
    monkeypatch.setattr(credmanager.os.path, "exists", lambda p: False)
    monkeypatch.setattr(credmanager.subprocess, "run", _run)

    assert credmanager.resolve_named_secret(["GOOGLE_MAPS_TILE_API_KEY"], powershell_path=None) is None
    assert calls["n"] == 0


def test_timeout_and_error_raise_resolver_unavailable(monkeypatch):
    # A resolver failure is a distinct raised type, never a cached-looking None: None means only
    # "the target genuinely has no such credential".
    monkeypatch.setattr(credmanager.os.path, "exists", lambda p: True)

    def _timeout(*args, **kwargs):
        raise subprocess.TimeoutExpired(cmd=args[0], timeout=kwargs.get("timeout", 0))

    monkeypatch.setattr(credmanager.subprocess, "run", _timeout)
    with pytest.raises(credmanager.CredentialResolverUnavailable):
        credmanager.resolve_named_secret(["GOOGLE_MAPS_TILE_API_KEY"], powershell_path="C:/pwsh.exe")

    def _oserror(*args, **kwargs):
        raise OSError("WSL interop is down")

    monkeypatch.setattr(credmanager.subprocess, "run", _oserror)
    with pytest.raises(credmanager.CredentialResolverUnavailable):
        credmanager.resolve_named_secret(["GOOGLE_MAPS_TILE_API_KEY"], powershell_path="C:/pwsh.exe")

    def _exit_one(argv, **kwargs):
        return subprocess.CompletedProcess(argv, 1, stdout="", stderr="Add-Type : compile error")

    monkeypatch.setattr(credmanager.subprocess, "run", _exit_one)
    with pytest.raises(credmanager.CredentialResolverUnavailable):
        credmanager.resolve_named_secret(["GOOGLE_MAPS_TILE_API_KEY"], powershell_path="C:/pwsh.exe")


def test_exit_three_and_empty_value_are_genuine_not_found(monkeypatch):
    # Exit CRED_NOT_FOUND_EXIT for every name, and a zero exit with an empty value, are not-founds
    # (None), not resolver failures.
    monkeypatch.setattr(credmanager.os.path, "exists", lambda p: True)

    def _not_found(argv, **kwargs):
        return subprocess.CompletedProcess(argv, credmanager.CRED_NOT_FOUND_EXIT, stdout="", stderr="")

    monkeypatch.setattr(credmanager.subprocess, "run", _not_found)
    assert credmanager.resolve_named_secret(["FIRST", "SECOND"], powershell_path="C:/pwsh.exe") is None

    def _empty(argv, **kwargs):
        return subprocess.CompletedProcess(argv, 0, stdout="\n", stderr="")

    monkeypatch.setattr(credmanager.subprocess, "run", _empty)
    assert credmanager.resolve_named_secret(["FIRST"], powershell_path="C:/pwsh.exe") is None


def test_missing_executable_is_a_genuine_not_found(monkeypatch):
    # FileNotFoundError is an OSError, but a PowerShell executable that is not there means
    # "no PowerShell on this host" (None), never a resolver failure. The exists() pre-check covers
    # the common case and this carve-out covers the race after it.
    monkeypatch.setattr(credmanager.os.path, "exists", lambda p: True)

    def _gone(*args, **kwargs):
        raise FileNotFoundError("no such file: powershell.exe")

    monkeypatch.setattr(credmanager.subprocess, "run", _gone)
    assert credmanager.resolve_named_secret(["GOOGLE_MAPS_TILE_API_KEY"], powershell_path="C:/pwsh.exe") is None


def test_not_found_exit_tries_next_name(monkeypatch):
    # "Not found" is its own exit code (exit 1 is a script failure, which is reported).
    monkeypatch.setattr(credmanager.os.path, "exists", lambda p: True)
    seen: list[str] = []

    def _run(argv, **kwargs):
        command = argv[-1]
        if "FIRST" in command:
            seen.append("FIRST")
            return subprocess.CompletedProcess(argv, credmanager.CRED_NOT_FOUND_EXIT, stdout="", stderr="")
        seen.append("SECOND")
        return subprocess.CompletedProcess(argv, 0, stdout="VALUE2\n", stderr="")

    monkeypatch.setattr(credmanager.subprocess, "run", _run)
    assert (
        credmanager.resolve_named_secret(["FIRST", "SECOND"], powershell_path="C:/pwsh.exe")
        == "VALUE2"
    )
    assert seen == ["FIRST", "SECOND"]


def test_secret_value_never_logged(monkeypatch, caplog):
    monkeypatch.setattr(credmanager.os.path, "exists", lambda p: True)

    def _run(argv, **kwargs):
        return subprocess.CompletedProcess(argv, 0, stdout="SUPERSECRET\n", stderr="")

    monkeypatch.setattr(credmanager.subprocess, "run", _run)

    with caplog.at_level("DEBUG"):
        value = credmanager.resolve_named_secret(["GOOD"], powershell_path="C:/pwsh.exe")
    assert value == "SUPERSECRET"
    assert "SUPERSECRET" not in caplog.text


def test_optional_live_windows_credread_smoke_skips_cleanly():
    powershell_path = credmanager.resolve_powershell_path(None)
    if not powershell_path:
        pytest.skip("PowerShell unavailable on this host")
    name = "GOOGLE_MAPS_TILE_API_KEY"
    try:
        value = credmanager.resolve_named_secret([name], powershell_path=None)
    except credmanager.CredentialResolverUnavailable as exc:
        pytest.skip(f"Credential Manager resolver unavailable on this host: {exc}")
    if value is None:
        pytest.skip("Credential Manager target not present on this host")
    assert isinstance(value, str)
    assert value


def test_cache_path_never_logs_or_persists_the_secret(monkeypatch, caplog, tmp_path):
    # The real resolve_named_secret (conftest leaves this module unpatched) runs on every scripted
    # answer, with the secret in stderr, at DEBUG: no log line and no file under the state or
    # secret-store dirs may ever carry it. A success is cached in memory (success TTL), so each
    # scripted answer is preceded by an invalidation to force the resolver to run.
    from app.config import AppConfig, DatasetConfig, SecurityConfig
    from app.core import secretstore

    secret = "X9Q-V39B-NEVER-LOGGED-OR-STORED"
    monkeypatch.setattr(credmanager.os.path, "exists", lambda p: True)
    monkeypatch.setattr(credmanager, "_warned_runtime_failure", False)
    credmanager._warned_invalid_name.clear()

    answers: list = [
        subprocess.CompletedProcess([], 0, stdout=secret + "\n", stderr=secret),
        subprocess.CompletedProcess([], credmanager.CRED_NOT_FOUND_EXIT, stdout="", stderr=secret),
        subprocess.TimeoutExpired(cmd=[], timeout=1.0, stderr=secret),
        subprocess.CompletedProcess([], 1, stdout="", stderr=secret),
    ]

    def _run(*args, **kwargs):
        answer = answers.pop(0)
        if isinstance(answer, BaseException):
            raise answer
        return subprocess.CompletedProcess(args[0], answer.returncode, stdout=answer.stdout, stderr=answer.stderr)

    monkeypatch.setattr(credmanager.subprocess, "run", _run)
    cfg = AppConfig(
        datasets=DatasetConfig(uris={}),
        security=SecurityConfig(
            state_dir=str(tmp_path / "state"),
            secret_store_dir=str(tmp_path / "state" / "secrets.d"),
            secret_key_file=str(tmp_path / "state" / "secret.key"),
            credential_manager_names={"google": ["GOOGLE_MAPS_TILE_API_KEY"]},
            cred_resolver_cache_s=30.0,
            cred_resolver_success_cache_s=21600.0,
        ),
    )

    with caplog.at_level(logging.DEBUG):
        for _ in range(4):
            secretstore.invalidate_credential_cache()
            try:
                secretstore.resolve_credential("google", cfg)
            except secretstore.CredentialSourceBlocked as exc:
                # A read that could not RUN is now a visible refusal, never a silent "not set" (the store
                # holds nothing here): the point of this test — no secret in any log or file — is unchanged.
                assert exc.token == "could_not_look"

    assert secret not in caplog.text
    for record in caplog.records:
        assert secret not in record.getMessage()
    for root in (tmp_path / "state", tmp_path / "state" / "secrets.d"):
        if root.exists():
            assert list(root.rglob("*")) == []


# ── not-found has its own exit code; the real script compiles and prints nothing else ──

def test_not_found_has_its_own_exit_code_and_a_script_failure_is_reported(monkeypatch, caplog):
    monkeypatch.setattr(credmanager.os.path, "exists", lambda p: True)
    monkeypatch.setattr(credmanager, "_warned_runtime_failure", False)
    seen = []

    def _run(argv, **kwargs):
        seen.append(argv[-1])
        if "MISSING" in argv[-1]:
            return subprocess.CompletedProcess(argv, credmanager.CRED_NOT_FOUND_EXIT, stdout="", stderr="")
        return subprocess.CompletedProcess(argv, 1, stdout="", stderr="Add-Type : compile error")

    monkeypatch.setattr(credmanager.subprocess, "run", _run)
    with caplog.at_level(logging.WARNING), pytest.raises(credmanager.CredentialResolverUnavailable):
        credmanager.resolve_named_secret(["MISSING", "BROKEN"], powershell_path="C:/pwsh.exe")
    assert len(seen) == 2  # not-found moved on to the next name
    assert "Credential Manager resolver unavailable" in caplog.text  # the script failure is NOT a silent miss


def test_live_credread_of_a_missing_target_exits_not_found():
    """On a host with PowerShell (WSL interop / Windows), the real script compiles and a missing target answers the
    not-found code (a script that fails to compile would answer 1 instead)."""
    ps = credmanager.resolve_powershell_path(None)
    if not ps:
        pytest.skip("PowerShell unavailable on this host")
    script = credmanager._CRED_READ_SCRIPT.replace("__TARGET__", "LUC_ANALYTICS_N2_NO_SUCH_TARGET")
    proc = subprocess.run([ps, "-NoProfile", "-NonInteractive", "-Command", script], capture_output=True, text=True, timeout=60)
    if proc.returncode != credmanager.CRED_NOT_FOUND_EXIT and "UtilAcceptVsock" in (proc.stderr or ""):
        # The host's WSL->Windows interop could not launch PowerShell at all (for example
        # "UtilAcceptVsock:271: accept4 failed 110"). The script never ran, so the not-found premise
        # is unmet: skip exactly as when no PowerShell path exists, never assert against a launch failure.
        pytest.skip(f"WSL->Windows interop cannot launch PowerShell on this host: {proc.stderr.strip()[:120]}")
    assert proc.returncode == credmanager.CRED_NOT_FOUND_EXIT, proc.stderr[:300]
    # nothing but the value may ever reach stdout (Add-Type's "no public methods" WARNING once did, ahead of it)
    assert proc.stdout.strip() == "", proc.stdout[:200]
