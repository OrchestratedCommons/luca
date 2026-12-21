# SPDX-License-Identifier: Apache-2.0
"""The installer checksums printed in README.md, the install chapters and CHANGELOG.md match the committed scripts.

Every 64-hex value on a line that names `install-luca.sh` or `install-luca.ps1` is compared with
`hashlib.sha256` of that script as committed in the same tree. The README is checked as a whole, as is each
install chapter in its five language editions; the changelog is checked in its newest release section only, so
an older release entry keeps its historical values, and only when that section names an install script (it has
no entries before the first public release). README.md, every install chapter, and a changelog section that
names a script, must name both scripts and print a value for each. The negative control runs the same checker
on a copy of the README text and of one install chapter with one hex digit changed, so a wrong printed hash
cannot pass.
"""
from __future__ import annotations

import hashlib
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT_NAMES = ("install-luca.sh", "install-luca.ps1")
HEX_VALUE = re.compile(r"\b[0-9a-f]{64}\b")
RELEASE_HEADING = re.compile(r"^## \[", re.MULTILINE)
CHAPTER_PATHS = (
    ROOT / "docs/user-guide/01-install-and-start.md",
    ROOT / "docs/user-guide/es/01-install-and-start.md",
    ROOT / "docs/user-guide/fr/01-install-and-start.md",
    ROOT / "docs/user-guide/id/01-install-and-start.md",
    ROOT / "docs/user-guide/pt/01-install-and-start.md",
)


def _script_bytes(name: str) -> bytes:
    """Bytes of the script as committed, so a CRLF working-tree checkout cannot change the hash."""
    result = subprocess.run(
        ["git", "-C", str(ROOT), "show", f"HEAD:scripts/{name}"],
        capture_output=True,
    )
    if result.returncode == 0:
        return result.stdout
    return (ROOT / "scripts" / name).read_bytes()


def _actual_hashes() -> dict[str, str]:
    return {
        name: hashlib.sha256(_script_bytes(name)).hexdigest() for name in SCRIPT_NAMES
    }


def _latest_release_section(text: str) -> str:
    headings = list(RELEASE_HEADING.finditer(text))
    if not headings:
        return text
    start = headings[0].start()
    end = headings[1].start() if len(headings) > 1 else len(text)
    return text[start:end]


def _printed_hashes(text: str) -> dict[str, list[str]]:
    found: dict[str, list[str]] = {name: [] for name in SCRIPT_NAMES}
    for line in text.splitlines():
        values = HEX_VALUE.findall(line)
        if not values:
            continue
        for name in SCRIPT_NAMES:
            if name in line:
                found[name].extend(values)
    return found


def check_text(text: str, actual: dict[str, str]) -> list[str]:
    """Return every mismatch or missing value between printed installer hashes and the scripts."""
    problems: list[str] = []
    found = _printed_hashes(text)
    for name in SCRIPT_NAMES:
        if name not in text:
            problems.append(f"does not name {name}")
        if not found[name]:
            problems.append(f"prints no SHA-256 value next to {name}")
        for value in found[name]:
            if value != actual[name]:
                problems.append(f"{name}: printed {value}, actual {actual[name]}")
    return problems


def test_readme_and_changelog_print_the_committed_installer_hashes() -> None:
    actual = _actual_hashes()
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    assert check_text(readme, actual) == [], "README.md"
    changelog = _latest_release_section(
        (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    )
    if any(name in changelog for name in SCRIPT_NAMES):
        assert check_text(changelog, actual) == [], "CHANGELOG.md newest release"


def test_install_chapters_print_the_committed_installer_hashes() -> None:
    actual = _actual_hashes()
    for path in CHAPTER_PATHS:
        text = path.read_text(encoding="utf-8")
        assert check_text(text, actual) == [], str(path)


def test_a_wrong_printed_hash_is_reported() -> None:
    actual = _actual_hashes()
    text = (ROOT / "README.md").read_text(encoding="utf-8")
    correct = actual["install-luca.sh"]
    wrong = correct[:-1] + ("0" if correct[-1] != "0" else "1")
    assert wrong != correct
    mutated = text.replace(correct, wrong, 1)
    problems = check_text(mutated, actual)
    assert any("install-luca.sh" in problem for problem in problems), problems
    chapter = CHAPTER_PATHS[0].read_text(encoding="utf-8")
    mutated_chapter = chapter.replace(correct, wrong, 1)
    chapter_problems = check_text(mutated_chapter, actual)
    assert any("install-luca.sh" in problem for problem in chapter_problems), chapter_problems
