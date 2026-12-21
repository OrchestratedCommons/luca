# SPDX-License-Identifier: Apache-2.0

"""Host memory-limit probe: reads the cgroup v2/v1 memory limit of the running container or host.

Moved out of runtime_settings.py, which re-exports every name here.
"""
from __future__ import annotations

from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict


class HostLimitResolution(BaseModel):
    model_config = ConfigDict(extra="forbid")

    state: Literal["detected", "cannot_determine"]
    value_gb: float | None
    probe: Literal["cgroup_v2", "cgroup_v1"] | None
    source_path: str | None


_V1_UNLIMITED_SENTINEL_THRESHOLD = 2**63 - 4096


def _parse_unified_cgroup_path(proc_self_cgroup_path: Path) -> str | None:
    try:
        lines = proc_self_cgroup_path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return None
    for line in lines:
        if not line.startswith("0::"):
            continue
        parts = line.split("::", 1)
        if len(parts) != 2:
            return None
        suffix = parts[1].strip()
        return suffix or "/"
    return None


def _iter_ancestor_dirs(start: Path, root: Path) -> list[Path]:
    out: list[Path] = []
    cur = start
    while True:
        out.append(cur)
        if cur == root:
            break
        if root not in cur.parents:
            break
        parent = cur.parent
        if parent == cur:
            break
        cur = parent
    return out


def probe_host_memory_limit(
    *,
    cgroup_root: Path = Path("/sys/fs/cgroup"),
    proc_self_cgroup_path: Path = Path("/proc/self/cgroup"),
) -> HostLimitResolution:
    root = cgroup_root.resolve()
    suffix = _parse_unified_cgroup_path(proc_self_cgroup_path)
    v2_candidates: list[tuple[int, Path]] = []

    if suffix is not None:
        start = (root / suffix.lstrip("/")).resolve()
        for directory in _iter_ancestor_dirs(start, root):
            candidate = directory / "memory.max"
            try:
                raw = candidate.read_text(encoding="utf-8").strip()
            except OSError:
                continue
            if raw == "max":
                continue
            try:
                parsed = int(raw)
            except ValueError:
                continue
            if parsed <= 0:
                continue
            v2_candidates.append((parsed, candidate))

    if v2_candidates:
        tightest, source = min(v2_candidates, key=lambda item: item[0])
        return HostLimitResolution(
            state="detected",
            value_gb=float(tightest) / float(1024**3),
            probe="cgroup_v2",
            source_path=str(source.resolve()),
        )

    v1_path = root / "memory" / "memory.limit_in_bytes"
    try:
        raw_v1 = v1_path.read_text(encoding="utf-8").strip()
        parsed_v1 = int(raw_v1)
    except (OSError, ValueError):
        return HostLimitResolution(
            state="cannot_determine",
            value_gb=None,
            probe=None,
            source_path=None,
        )

    if parsed_v1 <= 0 or parsed_v1 >= _V1_UNLIMITED_SENTINEL_THRESHOLD:
        return HostLimitResolution(
            state="cannot_determine",
            value_gb=None,
            probe=None,
            source_path=None,
        )

    return HostLimitResolution(
        state="detected",
        value_gb=float(parsed_v1) / float(1024**3),
        probe="cgroup_v1",
        source_path=str(v1_path.resolve()),
    )
