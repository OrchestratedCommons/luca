# SPDX-License-Identifier: Apache-2.0

"""The secret store's master key, kept in the OS credential store (Windows Credential Manager) when reachable.

Order: env -> Docker secret -> key FILE (legacy, then generated) -> OS store -> create. A key file that coexists
with an OS-store key is migrated away only after the OS copy decrypts every saved credential; any failure leaves
the file in place (and the Settings warning with it). Key material is never logged or printed.
"""

from __future__ import annotations

import hashlib
import logging
import os
import subprocess
import time
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken

from app.core import credmanager

logger = logging.getLogger(__name__)

OS_KEY_TARGET = "luc-analytics-secret-store-master-key"  # the legacy, unscoped target: still READ, never written
OS_STORE_OFF_ENV = "LUC_ANALYTICS_MASTER_KEY_OS_STORE"  # set to "off" to keep the key in a file
_FAIL_CACHE_S = 60.0

_CRED_WRITE_SCRIPT = r"""
$ErrorActionPreference = 'Stop'
$WarningPreference = 'SilentlyContinue'
Add-Type -WarningAction SilentlyContinue -Namespace Win32 -Name CredWr -MemberDefinition @"
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct CREDENTIAL {
    public UInt32 Flags;
    public UInt32 Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public UInt32 CredentialBlobSize;
    public IntPtr CredentialBlob;
    public UInt32 Persist;
    public UInt32 AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
}

public static class Native {
    [DllImport("Advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CredWrite(ref CREDENTIAL cred, UInt32 flags);
}
"@
$value = [Console]::In.ReadToEnd().Trim()
$ptr = [Runtime.InteropServices.Marshal]::StringToCoTaskMemUni($value)
try {
    $c = New-Object Win32.CredWr+CREDENTIAL
    $c.Type = 1
    $c.TargetName = '__TARGET__'
    $c.UserName = 'luc-analytics'
    $c.Persist = 2
    $c.CredentialBlobSize = $value.Length * 2
    $c.CredentialBlob = $ptr
    if (-not [Win32.CredWr+Native]::CredWrite([ref]$c, 0)) { exit 1 }
}
finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeCoTaskMemUnicode($ptr)
}
""".strip()


class WindowsCredentialStore:
    """Read via credmanager; write via PowerShell CredWrite with the value on stdin (never on a command line)."""

    def available(self, cfg) -> bool:
        if os.environ.get(OS_STORE_OFF_ENV, "").strip().lower() in ("off", "0", "false", "no"):
            return False
        path = credmanager.resolve_powershell_path(cfg.security.powershell_path)
        return bool(path) and os.path.exists(path)

    def read(self, cfg, target: str) -> str | None:
        """None only for a definite not-found; a failed/timed-out read raises CredentialResolverUnavailable."""
        from app.core.secretstore import _cm_timeout_s  # lazy: secretstore imports this module

        return credmanager.resolve_named_secret(
            [target], powershell_path=cfg.security.powershell_path, timeout_s=_cm_timeout_s(cfg)
        )

    def write(self, cfg, value: str, target: str) -> bool:
        path = credmanager.resolve_powershell_path(cfg.security.powershell_path)
        if not path or not os.path.exists(path):
            return False
        argv = [path, "-NoProfile", "-NonInteractive", "-Command", _CRED_WRITE_SCRIPT.replace("__TARGET__", target)]
        try:
            proc = subprocess.run(argv, input=value, capture_output=True, text=True, timeout=15.0, shell=False)
        except (OSError, subprocess.SubprocessError):
            return False
        return proc.returncode == 0


_backend = WindowsCredentialStore()
_cache: dict[str, bytes] = {}  # keyed by scoped_target(cfg): one entry per state dir
_failed_at: dict[str, float] = {}  # likewise
_migration_attempted: set[str] = set()


def reset_state() -> None:
    _cache.clear()
    _failed_at.clear()
    _migration_attempted.clear()


def set_backend(backend) -> None:
    global _backend
    _backend = backend
    reset_state()


def os_store_available(cfg) -> bool:
    return _backend.available(cfg)


def os_store_detail(cfg) -> str | None:
    """WHY this host has no OS credential store (a stable token), or None when it has one.

    `disabled_by_env` when the operator turned the store off; `no_powershell` when there is no interpreter to
    ask. The Settings wording follows this capability, never a guess about the operating system."""
    if os.environ.get(OS_STORE_OFF_ENV, "").strip().lower() in ("off", "0", "false", "no"):
        return "disabled_by_env"
    if os_store_available(cfg):
        return None
    return "no_powershell"


def scoped_target(cfg) -> str:
    """One credential per state dir, so two instances on one host never share (or overwrite) a master key."""
    digest = hashlib.sha256(str(Path(cfg.security.state_dir or cfg.security.secret_store_dir).resolve()).encode("utf-8")).hexdigest()[:16]
    return f"{OS_KEY_TARGET}-{digest}"


def _valid(raw: str) -> bytes | None:
    key = raw.strip().encode("utf-8")
    try:
        Fernet(key)
    except Exception:  # noqa: BLE001 - never echo the value
        logger.warning("the OS credential store holds an invalid secret-store master key; ignoring it")
        return None
    return key


def _lookup(cfg) -> tuple[bytes | None, str]:
    """(key, state): state is 'found', 'absent' (BOTH targets definitively not found), 'invalid' (a blob exists
    but none is a valid key: safe to overwrite, there is nothing to lose) or 'unknown'.

    'unknown' = the store is unreachable or a read failed / is inside the failure-cache window. Nothing may be
    written to the OS store unless the state is 'absent' or 'invalid'.
    """
    if not _backend.available(cfg):
        return None, "unknown"
    scoped = scoped_target(cfg)
    if scoped in _cache:
        return _cache[scoped], "found"
    failed = _failed_at.get(scoped)
    if failed is not None and time.monotonic() - failed < _FAIL_CACHE_S:
        return None, "unknown"
    saw_invalid = False
    for target in (scoped, OS_KEY_TARGET):
        try:
            raw = _backend.read(cfg, target)
        except credmanager.CredentialResolverUnavailable:
            _failed_at[scoped] = time.monotonic()
            return None, "unknown"
        if raw:
            key = _valid(raw)
            if key is not None:
                _cache[scoped] = key
                return key, "found"
            saw_invalid = True
    return None, "invalid" if saw_invalid else "absent"


def _os_key(cfg) -> bytes | None:
    return _lookup(cfg)[0]


def os_state(cfg) -> str:
    return _lookup(cfg)[1]


def os_unreadable(cfg) -> bool:
    return _backend.available(cfg) and os_state(cfg) == "unknown"


def _decrypts_everything(cfg, key: bytes) -> bool:
    import json

    store = Path(cfg.security.secret_store_dir)
    fernet = Fernet(key)
    try:
        files = sorted(store.glob("*.enc.json")) if store.is_dir() else []
        for f in files:
            payload = json.loads(f.read_text(encoding="utf-8"))
            for field in ("api_key", "username"):
                token = payload.get(field)
                if token:
                    fernet.decrypt(str(token).encode("utf-8"))
    except (OSError, ValueError, InvalidToken, AttributeError):
        return False
    return True


def _store_key(cfg, key: bytes) -> bytes | None:
    """Write the key to this instance's target and read it back; None when it did not round-trip."""
    target = scoped_target(cfg)
    if not _backend.write(cfg, key.decode("utf-8"), target):
        return None
    _cache.pop(target, None)
    _failed_at.pop(target, None)
    try:
        raw = _backend.read(cfg, target)
    except credmanager.CredentialResolverUnavailable:
        return None
    back = _valid(raw) if raw else None
    if back == key:
        _cache[target] = key
    return back if back == key else None


def migrate_key_file(cfg, key_file: Path, file_key: bytes) -> bool:
    """Copy the file's key into the OS store, verify it decrypts every saved credential, then remove the file."""
    token = str(key_file)
    if token in _migration_attempted or not _backend.available(cfg):
        return False
    stored, state = _lookup(cfg)
    if state == "unknown":
        return False  # could not look: retry on a later call, never write
    _migration_attempted.add(token)
    if state in ("absent", "invalid"):
        stored = _store_key(cfg, file_key)
    if stored is None or stored != file_key or not _decrypts_everything(cfg, stored):
        logger.warning("secret-store master key not migrated to the OS credential store; the key file stays in place")
        return False
    try:
        key_file.unlink()
    except OSError:
        logger.warning("secret-store master key copied to the OS credential store but the key file could not be removed")
        return False
    logger.info("secret-store master key moved from %s into the OS credential store", key_file)
    return True


def os_key_if_no_file(cfg) -> bytes | None:
    return _os_key(cfg)


def create_in_os_store(cfg) -> bytes | None:
    """A fresh key stored ONLY in the OS store; None when there is no store or it did not round-trip."""
    if os_state(cfg) not in ("absent", "invalid"):
        return None
    key = Fernet.generate_key()
    return key if _store_key(cfg, key) is not None else None
