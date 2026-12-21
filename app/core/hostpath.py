# SPDX-License-Identifier: Apache-2.0

"""Windows drive paths: a folder typed or pasted as a Windows drive path (`D:\\data\\...`, `D:/data/...`).

The server runs on a POSIX host (WSL) where drive E: is mounted at `<mount root>/e`. One function reads what the user
typed: a drive path becomes `<mount root>/<letter>/<rest>` when that mount exists, and is refused BY NAME
(`windows_drive_not_mounted`) when it does not. Anything else — a POSIX path, a relative path, an s3:// URI — is
returned as typed (trimmed). On a Windows server a drive path is already native and is returned as typed.
"""

from __future__ import annotations

import os
import re
from pathlib import Path

_DRIVE = re.compile(r"^([A-Za-z]):(?:[\\/]+(.*))?$")


class DriveNotMounted(ValueError):
    """The drive the path names has no mount on this server (refusal by name)."""

    code = "windows_drive_not_mounted"

    def __init__(self) -> None:
        super().__init__(self.code)


def posix_folder(raw: str | None, mount_root: str = "/mnt") -> str:
    text = (raw or "").strip()
    match = _DRIVE.match(text)
    if match is None or os.name != "posix":
        return text
    mount = Path(mount_root) / match.group(1).lower()
    if not mount.is_dir():
        raise DriveNotMounted()
    rest = [part for part in re.split(r"[\\/]+", match.group(2) or "") if part]
    return str(mount.joinpath(*rest))


def mount_root(cfg) -> str:
    """The configured automount root (`datasets.windows_drive_mount_root`, default /mnt)."""
    return str(getattr(getattr(cfg, "datasets", None), "windows_drive_mount_root", None) or "/mnt")


def windows_display(path: str, mount_root: str = "/mnt") -> str | None:
    """A server folder as a Windows user would type it, for DISPLAY only: `<mount root>/<letter>/<rest>` is
    `<LETTER>:\\<rest>`; any other folder of a WSL host is its `\\\\wsl.localhost\\<distro>` share. None when
    the server cannot tell (not POSIX, or neither form applies)."""
    if os.name != "posix":
        return None
    parts = Path(path).parts
    root = Path(mount_root).parts
    if len(parts) > len(root) and parts[: len(root)] == root and re.fullmatch(r"[a-z]", parts[len(root)]):
        return f"{parts[len(root)].upper()}:\\" + "\\".join(parts[len(root) + 1:])
    distro = os.environ.get("WSL_DISTRO_NAME", "").strip()
    if distro and Path(path).is_absolute():
        return "\\\\wsl.localhost\\" + distro + "\\" + "\\".join(parts[1:])
    return None

