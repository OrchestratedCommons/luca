# SPDX-License-Identifier: Apache-2.0

"""Distribution artifact download and safe archive extraction.

Owns the bounded artifact download, integrity checks, safe tar member
extraction and cleanup helpers. ``distribution.py`` re-exports these names.
"""

from __future__ import annotations

import hashlib
import os
import shutil
import stat
import tarfile
import urllib.error
import urllib.request
from pathlib import Path, PurePosixPath

from app.core.distribution_manifest import (
    contract_runtime_error,
    contract_value_error,
    enforce_redirect_policy,
    validate_artifact_url,
)


def _rmtree_readonly(path: Path) -> None:
    if not path.exists():
        return

    def _onerror(func, p, exc_info):
        _ = exc_info
        path_obj = Path(p)
        try:
            try:
                parent_mode = path_obj.parent.stat().st_mode
                os.chmod(path_obj.parent, parent_mode | stat.S_IWUSR | stat.S_IXUSR)
            except OSError:
                pass
            mode = os.stat(path_obj).st_mode
            os.chmod(path_obj, mode | stat.S_IWUSR)
            func(p)
            return
        except Exception as exc:  # noqa: BLE001
            raise RuntimeError(f"failed to remove read-only path during cleanup: {p}") from exc

    shutil.rmtree(path, onerror=_onerror)


def _check_disk_space(dest_parent: Path, size_bytes: int, extracted_size_bytes: int, margin: float, *, name: str) -> None:
    need = int((size_bytes + extracted_size_bytes) * (1.0 + margin))
    free = shutil.disk_usage(dest_parent).free
    if free < need:
        raise RuntimeError(
            f"insufficient disk for {name}: need ~{need} bytes, have {free} free"
        )


def _download_to_temp(
    url: str,
    temp_dir: Path,
    *,
    timeout: int,
    allow_file: bool,
    allow_insecure_http: bool,
    chunk_bytes: int,
    expected_size: int,
    max_bytes: int,
) -> tuple[Path, str, int]:
    scheme = validate_artifact_url(url)
    if scheme == "file" and not allow_file:
        raise contract_value_error(
            "UMH-009",
            f"file:// artifact urls are not allowed from a remotely-fetched manifest: {url!r}",
        )
    if scheme == "http" and not allow_insecure_http:
        raise contract_value_error(
            "UMH-009",
            f"http artifact urls are not allowed from a remotely-fetched manifest: {url!r}",
        )

    if expected_size > max_bytes:
        raise contract_runtime_error(
            "UMH-007",
            "manifest size_bytes exceeds configured artifact_max_bytes: "
            f"size_bytes={expected_size} artifact_max_bytes={max_bytes}",
        )

    download_cap = min(expected_size, max_bytes)

    archive = temp_dir / "archive"
    hasher = hashlib.sha256()
    total = 0
    try:
        with urllib.request.urlopen(url, timeout=timeout) as response, open(archive, "wb") as out:
            resolved_url = response.geturl() if hasattr(response, "geturl") else url
            resolved_scheme = enforce_redirect_policy(url, resolved_url, context="distribution artifact")
            if resolved_scheme == "file" and not allow_file:
                raise contract_value_error(
                    "UMH-009",
                    "file:// artifact redirects are not allowed from a remotely-fetched manifest: "
                    f"{resolved_url!r}",
                )
            if resolved_scheme == "http" and not allow_insecure_http:
                raise contract_value_error(
                    "UMH-009",
                    "http artifact redirects are not allowed from a remotely-fetched manifest: "
                    f"{resolved_url!r}",
                )

            while True:
                chunk = response.read(chunk_bytes)
                if not chunk:
                    break
                out.write(chunk)
                hasher.update(chunk)
                total += len(chunk)
                if total > download_cap:
                    raise contract_runtime_error(
                        "UMH-010",
                        "download exceeded configured size cap before integrity check: "
                        f"{total} > {download_cap} for {url!r}",
                    )
    except (urllib.error.URLError, urllib.error.HTTPError) as exc:
        raise RuntimeError(f"download failed for {url}: {exc}") from exc

    return archive, hasher.hexdigest(), total


def _verify_sha256_and_size(
    got_sha: str,
    got_size: int,
    want_sha: str,
    want_size: int,
    name: str,
) -> None:
    if got_sha != want_sha:
        raise RuntimeError(f"sha256 mismatch for {name}: manifest {want_sha} got {got_sha}")
    if got_size != want_size:
        raise RuntimeError(f"size mismatch for {name}: manifest {want_size} got {got_size}")


def _safe_extract_member(member: tarfile.TarInfo) -> None:
    path = PurePosixPath(member.name)
    if not member.name or path in (PurePosixPath("."), PurePosixPath("/")):
        raise contract_runtime_error("UMH-011", f"unsafe tar member path rejected: {member.name!r}")
    if path.is_absolute() or ".." in path.parts:
        raise contract_runtime_error("UMH-011", f"unsafe tar member path rejected: {member.name!r}")
    if "\\" in member.name:
        raise contract_runtime_error("UMH-011", f"unsafe tar member path rejected: {member.name!r}")
    if member.issym() or member.islnk() or member.isdev() or member.isfifo():
        raise contract_runtime_error("UMH-011", f"unsafe tar member type rejected: {member.name!r}")
    if not (member.isdir() or member.isfile()):
        raise contract_runtime_error("UMH-011", f"unsafe tar member type rejected: {member.name!r}")


def _resolve_extract_output_path(extract_dir: Path, member_name: str, *, name: str) -> Path:
    root_resolved = extract_dir.resolve()
    candidate = extract_dir / member_name
    resolved = candidate.resolve()
    if resolved == root_resolved or root_resolved not in resolved.parents:
        raise contract_runtime_error(
            "UMH-011",
            f"unsafe tar member path rejected for {name}: {member_name!r}",
        )

    cursor = extract_dir
    for part in PurePosixPath(member_name).parts[:-1]:
        cursor = cursor / part
        if cursor.exists() and cursor.is_symlink():
            raise contract_runtime_error(
                "UMH-011",
                f"unsafe tar member path rejected for {name}: {member_name!r}",
            )
    return candidate


def _extract_member_checked(tf: tarfile.TarFile, member: tarfile.TarInfo, extract_dir: Path, *, name: str) -> None:
    out_path = _resolve_extract_output_path(extract_dir, member.name, name=name)
    if out_path.exists() and out_path.is_symlink():
        raise contract_runtime_error(
            "UMH-011",
            f"unsafe tar member path rejected for {name}: {member.name!r}",
        )

    if member.isdir():
        out_path.mkdir(parents=True, exist_ok=True)
        return

    out_path.parent.mkdir(parents=True, exist_ok=True)
    src = tf.extractfile(member)
    if src is None:
        raise contract_runtime_error(
            "UMH-011",
            f"tar member payload missing for {name}: {member.name!r}",
        )

    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW

    try:
        fd = os.open(out_path, flags, 0o644)
    except OSError as exc:
        src.close()
        raise contract_runtime_error(
            "UMH-011",
            f"refused unsafe tar member write path for {name}: {member.name!r}",
        ) from exc

    try:
        with src, os.fdopen(fd, "wb") as dst:
            shutil.copyfileobj(src, dst, length=1024 * 1024)
    except Exception:
        try:
            out_path.unlink(missing_ok=True)
        except Exception:  # noqa: BLE001
            pass
        raise


def _sole_store_dir(staged: Path, *, name: str) -> Path:
    if not staged.exists():
        raise contract_runtime_error(
            "UMH-018",
            f"expected one top-level store dir in archive for {name}, found 0",
        )

    entries = list(staged.iterdir())
    dirs = [p for p in entries if p.is_dir()]
    if len(entries) != 1 or len(dirs) != 1:
        raise contract_runtime_error(
            "UMH-018",
            "archive must materialize exactly one top-level store dir for "
            f"{name}, found entries={len(entries)} dirs={len(dirs)}",
        )
    return dirs[0]


def _assert_extracted_nonempty(store_dir: Path, *, name: str) -> None:
    if not store_dir.exists():
        raise RuntimeError(f"extracted store missing for {name}")
    if not any(store_dir.rglob("*")):
        raise RuntimeError(f"extracted store empty for {name}")


def _tree_size(root: Path) -> int:
    total = 0
    for path in root.rglob("*"):
        if path.is_file():
            total += path.stat().st_size
    return total
