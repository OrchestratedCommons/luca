# SPDX-License-Identifier: Apache-2.0
"""Fail-loud sync-check for pyproject dependencies vs the two lock files.

The thin Docker image installs dependencies from requirements.lock and then runs
`pip install --no-deps -e .`, so pyproject dependency edits are not automatically
resolved at image-build time. This guard fails when they diverge.

- requirements.lock is the RUNTIME lock: it must cover and satisfy [project].dependencies, and it may contain
  transitive packages. It must not contain test-only packages (those belong to requirements-test.lock).
- requirements-test.lock is the TEST lock: it must cover the test extra. It pulls the runtime lock in with
  `-r requirements.lock`, so it lists only the packages the runtime lock does not already pin.
- For the repository's own lock files every pin must carry a --hash (pip then installs in hash-checking mode).
"""
from __future__ import annotations

import pathlib
import re
import sys
from typing import NamedTuple

try:  # py3.11+
    import tomllib  # type: ignore[attr-defined]
except ModuleNotFoundError:  # py3.10 fallback
    import tomli as tomllib  # type: ignore[no-redef]

try:
    from packaging.requirements import Requirement
    from packaging.version import InvalidVersion, Version
except ModuleNotFoundError:  # pragma: no cover - fallback for minimal Python envs
    from pip._vendor.packaging.requirements import Requirement  # type: ignore[no-redef]
    from pip._vendor.packaging.version import InvalidVersion, Version  # type: ignore[no-redef]

_REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent


class _LockRecord(NamedTuple):
    raw: str
    version: str | None


def _normalize(name: str) -> str:
    """PEP 503 canonical name: lowercase + collapse runs of -_. to '-'"""
    return re.sub(r"[-_.]+", "-", name).strip().lower()


def _dep_name(requirement: str) -> str:
    """Canonical package name parsed from a dependency requirement string.

    Handles version specifiers, extras, direct @ references, and markers.
    """
    req = requirement.split("@", 1)[0]
    req = req.split(";", 1)[0]
    req = re.split(r"[<>=!~\[\(]", req, 1)[0]
    return _normalize(req)


def _pyproject_deps(pyproject_text: str) -> list[str]:
    data = tomllib.loads(pyproject_text)
    return list(data.get("project", {}).get("dependencies", []))


def _lock_records(lock_text: str) -> dict[str, _LockRecord]:
    records: dict[str, _LockRecord] = {}
    for raw in lock_text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or line.startswith("-"):
            continue
        line = line.split("#", 1)[0].strip().rstrip("\\").strip()  # a hashed pin continues on the next lines
        if not line:
            continue

        at_head = line.split("@", 1)[0].strip()
        at_head = at_head.split(";", 1)[0].strip()
        name = re.split(r"[<>=!~\[\(]", at_head, 1)[0].strip()
        if not name:
            continue

        canonical = _normalize(name)
        version: str | None = None
        m = re.match(r"^[A-Za-z0-9_.-]+\s*==\s*([^\s;]+)$", line)
        if m:
            version = m.group(1).strip()

        records[canonical] = _LockRecord(raw=line, version=version)
    return records


def _lock_names(lock_text: str) -> set[str]:
    return set(_lock_records(lock_text).keys())


def _declared_requirements(pyproject_text: str) -> list[Requirement]:
    reqs: list[Requirement] = []
    for dep in _pyproject_deps(pyproject_text):
        reqs.append(Requirement(dep))
    return reqs


def _test_requirements(pyproject_text: str) -> list[Requirement]:
    data = tomllib.loads(pyproject_text)
    extras = data.get("project", {}).get("optional-dependencies", {})
    return [Requirement(dep) for dep in extras.get("test", [])]


def _unhashed_pins(lock_text: str) -> list[str]:
    """Names of pinned packages that have no `--hash=` on their entry (the entry runs until the next pin)."""
    unhashed: list[str] = []
    current: str | None = None
    hashed = False
    for raw in lock_text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or line.startswith("-r") or line.startswith("-c"):
            continue
        if line.startswith("--hash="):
            hashed = True
            continue
        if current is not None and not hashed:
            unhashed.append(current)
        current = _normalize(_dep_name(line.rstrip("\\").strip()))
        hashed = False
    if current is not None and not hashed:
        unhashed.append(current)
    return unhashed


def _coverage_problems(declared: list[Requirement], lock: dict[str, _LockRecord]) -> tuple[list[str], list[str]]:
    missing: list[str] = []
    version_drift: list[str] = []
    for req in declared:
        name = _normalize(req.name)
        record = lock.get(name)
        if record is None:
            missing.append(name)
            continue

        # Name-presence alone is insufficient; when a version
        # specifier is declared in pyproject, the locked pin must satisfy it.
        if req.specifier:
            if record.version is None:
                version_drift.append(
                    f"{name}: lock entry is not pinned with '==', cannot verify against {req.specifier}"
                )
                continue
            try:
                locked_version = Version(record.version)
            except InvalidVersion:
                version_drift.append(f"{name}: lock has invalid version {record.version!r}")
                continue
            if not req.specifier.contains(locked_version, prereleases=True):
                version_drift.append(
                    f"{name}: lock version {record.version} does not satisfy pyproject specifier {req.specifier}"
                )
    return missing, version_drift


def main(
    pyproject_path: pathlib.Path | None = None,
    lock_path: pathlib.Path | None = None,
    test_lock_path: pathlib.Path | None = None,
    require_hashes: bool | None = None,
) -> int:
    """0 when the lock files are in step with pyproject.toml, else 1.

    With no arguments this checks the repository's own files and requires hashes. With explicit paths the test lock
    is checked only when it exists (next to the runtime lock unless `test_lock_path` is given) and hashes are not
    required unless asked for.
    """
    default_run = lock_path is None
    pyproject_path = pyproject_path or (_REPO_ROOT / "pyproject.toml")
    lock_path = lock_path or (_REPO_ROOT / "requirements.lock")
    test_lock_path = test_lock_path or (lock_path.parent / "requirements-test.lock")
    if require_hashes is None:
        require_hashes = default_run

    pyproject_text = pyproject_path.read_text(encoding="utf-8")
    lock_text = lock_path.read_text(encoding="utf-8")

    declared = _declared_requirements(pyproject_text)
    lock = _lock_records(lock_text)
    missing, version_drift = _coverage_problems(declared, lock)
    problems: list[str] = []

    test_declared = _test_requirements(pyproject_text)
    if test_lock_path.exists():
        test_text = test_lock_path.read_text(encoding="utf-8")
        test_lock = _lock_records(test_text)
        t_missing, t_drift = _coverage_problems(test_declared, {**lock, **test_lock})
        missing += [f"{n} (test lock)" for n in t_missing]
        version_drift += [f"{m} (test lock)" for m in t_drift]
        leaked = sorted(set(test_lock) & set(lock))
        if leaked:
            problems.append(
                "packages pinned in both lock files (test-only pins belong in requirements-test.lock only): "
                + ", ".join(leaked)
            )
        if require_hashes:
            problems += [f"no --hash for {n} in {test_lock_path.name}" for n in _unhashed_pins(test_text)]
    elif test_declared:
        missing += [f"{_normalize(r.name)} (no {test_lock_path.name})" for r in test_declared if _normalize(r.name) not in lock]
    if require_hashes:
        problems += [f"no --hash for {n} in {lock_path.name}" for n in _unhashed_pins(lock_text)]

    if missing or version_drift or problems:
        print("FAIL: the lock files are out of sync with pyproject.toml")
        if missing:
            print("- Missing in lock:")
            for name in sorted(missing):
                print(f"    - {name}")
        if version_drift:
            print("- Version drift:")
            for msg in sorted(version_drift):
                print(f"    - {msg}")
        if problems:
            print("- Other:")
            for msg in problems:
                print(f"    - {msg}")
        print("Regenerate the lock files (see the header of requirements.lock).")
        return 1

    print(
        f"OK: all {len(declared)} pyproject deps are covered by {lock_path.name}"
        + (f" and the test extra by {test_lock_path.name}" if test_lock_path.exists() else "")
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
