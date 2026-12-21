# SPDX-License-Identifier: Apache-2.0
"""The release version is stated in five places and they must agree (docs/release.md, "Bump the version").

pyproject.toml and app/version.py use the PEP 440 spelling (`0.9.0b0`); web/package.json and its lock use the
npm semver spelling (`0.9.0-beta.0`). PEP 440 normalisation maps the npm spelling onto the same version, so the
comparison is on `packaging.version.Version`, never on the raw strings. CHANGELOG.md's newest entry names it too,
unless that entry is the `## [Unreleased]` heading (no entries before the first public release).
"""
from __future__ import annotations

import json
import re
import tomllib
from pathlib import Path

from packaging.version import InvalidVersion, Version

ROOT = Path(__file__).resolve().parents[2]


def _pyproject() -> str:
    return tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"]["version"]


def _app_version() -> str:
    match = re.search(r'^__version__ = "([^"]+)"$', (ROOT / "app" / "version.py").read_text(encoding="utf-8"), re.M)
    assert match, "app/version.py has no __version__ line"
    return match.group(1)


def _web() -> dict[str, str]:
    package = json.loads((ROOT / "web" / "package.json").read_text(encoding="utf-8"))
    lock = json.loads((ROOT / "web" / "package-lock.json").read_text(encoding="utf-8"))
    return {
        "web/package.json": package["version"],
        "web/package-lock.json": lock["version"],
        "web/package-lock.json packages['']": lock["packages"][""]["version"],
    }


def _changelog_newest() -> str:
    match = re.search(r"^## \[([^\]]+)\]", (ROOT / "CHANGELOG.md").read_text(encoding="utf-8"), re.M)
    assert match, "CHANGELOG.md has no '## [<version>]' entry"
    return match.group(1)


def _same(a: str, b: str) -> bool:
    try:
        return Version(a) == Version(b)
    except InvalidVersion:
        return False


def test_every_stated_version_is_the_same_release():
    expected = _pyproject()
    stated = {"app/version.py": _app_version(), **_web()}
    if _changelog_newest() != "Unreleased":
        stated["CHANGELOG.md newest entry"] = _changelog_newest()
    assert {where: v for where, v in stated.items() if not _same(v, expected)} == {}, expected


def test_python_spellings_are_byte_equal():
    # The FastAPI title page and `pip show` print these two; one spelling avoids two strings for one release.
    assert _app_version() == _pyproject()


def test_a_different_prerelease_is_caught_negative_control():
    assert _same("0.9.0-beta.0", "0.9.0b0")
    assert not _same("0.9.0-beta.1", "0.9.0b0")
    assert not _same("0.9.0", "0.9.0b0")
    assert not _same("not a version", "0.9.0b0")
    assert not _same("Unreleased", "0.9.0b0")  # so only the exact `Unreleased` heading is let through
