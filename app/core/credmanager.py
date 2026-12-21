# SPDX-License-Identifier: Apache-2.0

"""Windows Credential Manager reads through PowerShell (native Windows or WSL interop)."""

from __future__ import annotations

import logging
import os
import re
import subprocess
import sys
from collections.abc import Iterable

logger = logging.getLogger(__name__)

_CRED_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]+$")
_NATIVE_POWERSHELL_PATH = r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"
_WSL_INTEROP_POWERSHELL_PATH = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"

# "Target not found" has its OWN exit code. Any other non-zero exit (a PowerShell or Add-Type
# failure exits 1) is a resolver failure and is reported, never read as a miss. The script must not carry `using`
# lines inside -MemberDefinition: Add-Type wraps that text in a class and already imports System and
# System.Runtime.InteropServices, so they are a C# compile error that exits 1 on every host.
# Warnings are silenced: Add-Type's "defines no public methods" warning lands on stdout, ahead of the value.
CRED_NOT_FOUND_EXIT = 3

_CRED_READ_SCRIPT = r"""
$ErrorActionPreference = 'Stop'
$WarningPreference = 'SilentlyContinue'
Add-Type -WarningAction SilentlyContinue -Namespace Win32 -Name CredMan -MemberDefinition @"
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
    [DllImport("Advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CredRead(string target, int type, int reservedFlag, out IntPtr credentialPtr);

    [DllImport("Advapi32.dll", EntryPoint = "CredFree", SetLastError = true)]
    public static extern void CredFree(IntPtr cred);
}
"@

$credPtr = [IntPtr]::Zero
$ok = [Win32.CredMan+Native]::CredRead('__TARGET__', 1, 0, [ref]$credPtr)
if (-not $ok) {
    exit 3
}

try {
    $cred = [Runtime.InteropServices.Marshal]::PtrToStructure($credPtr, [type]'Win32.CredMan+CREDENTIAL')
    if ($cred.CredentialBlobSize -le 0 -or $cred.CredentialBlob -eq [IntPtr]::Zero) {
        exit 3
    }

    $bytes = New-Object byte[] $cred.CredentialBlobSize
    [Runtime.InteropServices.Marshal]::Copy($cred.CredentialBlob, $bytes, 0, $cred.CredentialBlobSize)

    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    [Console]::Write([Text.Encoding]::Unicode.GetString($bytes).TrimEnd([char]0))
}
finally {
    if ($credPtr -ne [IntPtr]::Zero) {
        [Win32.CredMan+Native]::CredFree($credPtr)
    }
}
""".strip()


class CredentialResolverUnavailable(Exception):
    """The credential-manager resolver could not be RUN at all.

    Distinct from a genuine not-found (which is None): a timeout, an exec/OS error or any non-zero exit other
    than CRED_NOT_FOUND_EXIT means the resolver never answered. Callers must NOT cache this as "no credential"
    — one WSL->Windows interop hiccup would otherwise hide a working key for the whole cache window.
    """


_warned_invalid_name: set[str] = set()
_warned_runtime_failure: bool = False


def is_valid_target_name(name: str) -> bool:
    """Whether `name` is a legal Credential Manager target name.

    ONE place states the shape: the read below skips a name that fails it, and the source plug-in
    validates a name the user typed in Settings with the same rule, so what Settings accepts is exactly
    what the resolver will read.
    """
    return bool(_CRED_NAME_RE.fullmatch((name or "").strip()))


def _warn_invalid_name_once(name: str) -> None:
    if name in _warned_invalid_name:
        return
    _warned_invalid_name.add(name)
    logger.warning("Skipping invalid Credential Manager target name: %r", name)


def _warn_runtime_failure_once(message: str) -> None:
    global _warned_runtime_failure
    if _warned_runtime_failure:
        return
    _warned_runtime_failure = True
    logger.warning("Credential Manager resolver unavailable: %s", message)


def resolve_powershell_path(configured_path: str | None) -> str | None:
    configured = (configured_path or "").strip()
    if configured:
        return configured

    if sys.platform == "win32":
        if os.path.exists(_NATIVE_POWERSHELL_PATH):
            return _NATIVE_POWERSHELL_PATH
        return None

    if os.path.exists(_WSL_INTEROP_POWERSHELL_PATH):
        return _WSL_INTEROP_POWERSHELL_PATH

    return None


def resolve_named_secret(
    names: Iterable[str],
    *,
    powershell_path: str | None,
    timeout_s: float = 5.0,
) -> str | None:
    """Resolve first non-empty Credential Manager secret by name.

    Windows-only convenience path. Returns None ONLY for a genuine not-found (the target answered exit
    CRED_NOT_FOUND_EXIT, or every name yielded an empty value). A resolver FAILURE (TimeoutExpired,
    OSError, or any other non-zero exit) raises CredentialResolverUnavailable so the caller can tell
    "no key" from "could not look".

    A host with no PowerShell at all is a THIRD answer, and this function cannot express it (it returns
    None, exactly as a not-found does). The credential-source plug-in therefore asks availability()
    first and reports `unavailable/no_powershell`; a caller that skips that check inherits this
    ambiguity deliberately (masterkey_os does, and treats it as "no key in the OS store").
    """
    command_path = resolve_powershell_path(powershell_path)
    if not command_path:
        return None
    if not os.path.exists(command_path):
        return None

    for raw_name in names:
        name = (raw_name or "").strip()
        if not name:
            continue
        if not is_valid_target_name(name):
            _warn_invalid_name_once(name)
            continue

        command = _CRED_READ_SCRIPT.replace("__TARGET__", name)
        argv = [command_path, "-NoProfile", "-NonInteractive", "-Command", command]
        try:
            proc = subprocess.run(
                argv,
                shell=False,
                capture_output=True,
                text=True,
                timeout=timeout_s,
                encoding="utf-8",
                errors="replace",
            )
        except FileNotFoundError:
            # The executable vanished between the exists() check and the exec (or is otherwise not runnable):
            # that is "no PowerShell on this host", a genuine not-found, never a resolver failure.
            return None
        except subprocess.TimeoutExpired as exc:
            _warn_runtime_failure_once("PowerShell CredRead timed out")
            raise CredentialResolverUnavailable("PowerShell CredRead timed out") from exc
        except OSError as exc:
            _warn_runtime_failure_once(str(exc))
            raise CredentialResolverUnavailable(str(exc)) from exc

        if proc.returncode == 0:
            value = proc.stdout.rstrip("\r\n")
            if value:
                logger.debug("Resolved credential from Credential Manager target %s", name)
                return value
            continue
        if proc.returncode == CRED_NOT_FOUND_EXIT:
            continue

        # never the stderr text (it is PowerShell's, but a failing script line could quote a value)
        _warn_runtime_failure_once(f"PowerShell CredRead failed with exit code {proc.returncode}")
        raise CredentialResolverUnavailable(f"PowerShell CredRead failed with exit code {proc.returncode}")

    return None
