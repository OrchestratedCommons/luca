# SPDX-License-Identifier: Apache-2.0

"""The image's stage 1 runs `npm run build` (`tsc -b && vite build`), and tsc reads every file under web/src,
test files included. A relative import that leaves web/ (e.g. `../../../tests/fixtures/...`) must therefore be
COPYed into stage 1 at the same place relative to /web, or the image build fails. Only stage 1 may copy such a
file: the runtime stage never carries tests/.
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest

pytestmark = pytest.mark.register

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / "web"
DOCKERFILE = ROOT / "Dockerfile"

# `from '...'`, `import '...'`, `import('...')` (multi-line imports end in a `from '...'` line)
_SPECIFIER = re.compile(r"""(?:\bfrom|\bimport)\s*\(?\s*['"](\.[^'"]*)['"]""")


def _repo_level_imports() -> set[str]:
    """Repo-relative paths of every relative import under web/src that resolves outside web/."""
    out: set[str] = set()
    for f in (WEB / "src").rglob("*"):
        if f.suffix not in {".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs"} or not f.is_file():
            continue
        for spec in _SPECIFIER.findall(f.read_text(encoding="utf-8")):
            target = (f.parent / spec).resolve()
            if not target.is_relative_to(WEB):
                out.add(target.relative_to(ROOT).as_posix())
    return out


def _stages(dockerfile: str) -> list[list[str]]:
    """The non-comment lines of each build stage, in order."""
    stages: list[list[str]] = []
    for line in dockerfile.splitlines():
        if line.strip().startswith("#"):
            continue
        if line.split()[:1] == ["FROM"]:
            stages.append([])
        if stages:
            stages[-1].append(line)
    return stages


def _context_copies(lines: list[str]) -> set[tuple[str, str]]:
    """(source, destination) of each context COPY (one source per pair; `--from=` copies are skipped)."""
    pairs: set[tuple[str, str]] = set()
    for line in lines:
        parts = line.split()
        if parts[:1] != ["COPY"] or any(p.startswith("--from") for p in parts):
            continue
        args = [p for p in parts[1:] if not p.startswith("--")]
        pairs.update((src.removeprefix("./").strip("/"), args[-1]) for src in args[:-1])
    return pairs


def _missing_from_stage1(dockerfile: str, imports: set[str]) -> list[str]:
    stage1 = _context_copies(_stages(dockerfile)[0])
    # stage 1 works in /web, so repo path `tests/x` must land at `/tests/x`
    return sorted(p for p in imports if (p, "/" + p) not in stage1)


def test_scan_finds_the_known_repo_level_imports():
    # not vacuous: the scan sees the two files the web tests import today
    assert {"tests/fixtures/vizgrid_wire_v1.json", "tests/e2e/vizgridWire.mjs"} <= _repo_level_imports()


def test_every_repo_level_import_is_copied_into_stage1():
    imports = _repo_level_imports()
    assert all((ROOT / p).is_file() for p in imports)
    assert _missing_from_stage1(DOCKERFILE.read_text(), imports) == []


def test_negative_control_the_old_dockerfile_misses_them():
    old = "\n".join(ln for ln in DOCKERFILE.read_text().splitlines() if not ln.startswith("COPY tests/"))
    assert _missing_from_stage1(old, _repo_level_imports()) == [
        "tests/e2e/vizgridWire.mjs",
        "tests/fixtures/vizgrid_wire_v1.json",
        "tests/fixtures/vizgrid_wire_year_v1.json",
    ]


def test_runtime_stages_copy_no_tests():
    stages = _stages(DOCKERFILE.read_text())
    assert len(stages) >= 2 and "AS web" in stages[0][0]
    for lines in stages[1:]:
        assert not [s for s, _d in _context_copies(lines) if s == "tests" or s.startswith("tests/")]


def _platform_problems(dockerfile: str) -> list[str]:
    """The web stage builds on the build platform; the runtime stage is per target and takes only /web/dist."""
    stages = _stages(dockerfile)
    problems = []
    if "--platform=$BUILDPLATFORM" not in stages[0][0].split():
        problems.append("web stage FROM lacks --platform=$BUILDPLATFORM")
    if "--platform" in stages[-1][0]:
        problems.append("runtime stage FROM carries a --platform flag")
    srcs = {p.split()[-2] for p in stages[-1] if p.split()[:1] == ["COPY"] and "--from=web" in p}
    if srcs != {"/web/dist"}:
        problems.append(f"runtime stage takes {sorted(srcs)} from web, not only /web/dist")
    return problems


def test_web_stage_builds_on_build_platform_and_runtime_takes_only_dist():
    assert _platform_problems(DOCKERFILE.read_text()) == []


def test_negative_control_platform_flag_on_runtime_from_fails():
    txt = DOCKERFILE.read_text()
    first, runtime = txt.index("FROM --platform=$BUILDPLATFORM node"), txt.rindex("\nFROM ") + 1
    mutant = txt.replace("--platform=$BUILDPLATFORM ", "", 1)
    mutant = mutant[: runtime - len("--platform=$BUILDPLATFORM ")] + "FROM --platform=$BUILDPLATFORM " + mutant[runtime - len("--platform=$BUILDPLATFORM ") + 5 :]
    assert first < runtime and len(_platform_problems(mutant)) == 2
