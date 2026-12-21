# SPDX-License-Identifier: Apache-2.0
"""The served-build e2e runner's EXIT-CODE CONTRACT, checked with stub suites.

`tests/e2e/run.sh` returns the worst verdict across its suites, 1 > 2 > 0:
  * a suite exiting 2 is INCONCLUSIVE (it reached no verdict, e.g. the capture-readiness check refused a PDF
    export); with nothing failed, run.sh exits 2 and a deploy pipeline can record the smoke run as inconclusive
    by name instead of failing it;
  * a suite exiting 1 (or anything other than 0/2) is a FAILURE; run.sh exits 1 even when another suite was
    inconclusive.
The stubs are plain node scripts that exit with a fixed code; `E2E_SUITE_DIR` points run.sh at them, so this check
needs no browser and no served build. Skipped when node or Playwright (run.sh's own preconditions) are missing.
"""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
RUN_SH = REPO / "tests" / "e2e" / "run.sh"


def _needs_runner() -> None:
    if shutil.which("node") is None:
        pytest.skip("node is not installed")
    if not (REPO / "web" / "node_modules" / "playwright").is_dir():
        pytest.skip("web/node_modules/playwright missing (npm ci in web/)")


def _stub(dir_: Path, name: str, exit_code: int, line: str) -> None:
    (dir_ / f"{name}.e2e.mjs").write_text(f"console.log({line!r});\nprocess.exit({exit_code});\n", encoding="utf-8")


def _run(dir_: Path) -> subprocess.CompletedProcess[str]:
    env = {**os.environ, "E2E_SUITE_DIR": str(dir_), "BASE_URL": "http://127.0.0.1:1"}
    return subprocess.run(["bash", str(RUN_SH)], capture_output=True, text=True, env=env, timeout=120, check=False)


def test_run_sh_is_executable_and_declares_the_contract():
    assert os.access(RUN_SH, os.X_OK), "the deploy chain auto-detects the smoke by run.sh being executable"
    text = RUN_SH.read_text(encoding="utf-8")
    assert "E2E_SUITE_DIR" in text and "inconclusive" in text.lower()

    # The bundler-dependency preflight. The global-grid suites bundle the product decoder with
    # esbuild, which resolves the decoder's runtime dependency out of the tree's `web/node_modules`;
    # a stale install (one that was linked rather than freshly `npm ci`-ed) made those suites reach
    # NO VERDICT with `Could not resolve "fzstd"`. The runner must (a) take the missing dependency
    # OFFLINE, never a network fetch, and (b) hand its path to the loader through NODE_PATH.
    # All three parts are asserted, and a runner missing any of them is REPORTED (so the check is
    # not vacuous).
    def preflight_offenders(src: str) -> list[str]:
        out: list[str] = []
        if "web/node_modules/fzstd" not in src:
            out.append("no missing-dependency test (the preflight would run on every tree)")
        if "npm install --offline" not in src:
            out.append("no `npm install --offline` (the missing dependency would need the network)")
        if "NODE_PATH" not in src:
            out.append("no NODE_PATH export (the loader cannot see the materialised dependency)")
        return out

    assert preflight_offenders(text) == []
    # NEGATIVE CONTROL: a runner that tests nothing, installs from the network, and exports no path is reported.
    assert preflight_offenders("npm install fzstd\n") == [
        "no missing-dependency test (the preflight would run on every tree)",
        "no `npm install --offline` (the missing dependency would need the network)",
        "no NODE_PATH export (the loader cannot see the materialised dependency)",
    ]


def test_a_readiness_refusal_stub_makes_run_sh_exit_2_inconclusive(tmp_path: Path):
    _needs_runner()
    _stub(tmp_path, "presence-paint", 2, "INCONCLUSIVE P7B.8 PDF max zoom 13 - the readiness gate refused 4 times")
    _stub(tmp_path, "other-green", 0, "PASS ok")
    p = _run(tmp_path)
    assert p.returncode == 2, p.stdout + p.stderr
    assert "INCONCLUSIVE suites" in p.stderr and "presence-paint" in p.stderr


def test_a_real_failure_stub_makes_run_sh_exit_1_even_beside_an_inconclusive_one(tmp_path: Path):
    _needs_runner()
    _stub(tmp_path, "presence-paint", 2, "INCONCLUSIVE - refused")
    _stub(tmp_path, "settings", 1, "FAIL S1 something real")
    p = _run(tmp_path)
    assert p.returncode == 1, p.stdout + p.stderr
    assert "FAILED suites" in p.stderr and "settings" in p.stderr


def test_all_green_stubs_make_run_sh_exit_0(tmp_path: Path):
    _needs_runner()
    _stub(tmp_path, "a", 0, "PASS a")
    _stub(tmp_path, "b", 0, "PASS b")
    p = _run(tmp_path)
    assert p.returncode == 0, p.stdout + p.stderr


def test_an_empty_suite_directory_is_inconclusive_not_all_passed(tmp_path: Path):
    # A mistyped or empty E2E_SUITE_DIR ran nothing and must not report "all passed".
    _needs_runner()
    p = _run(tmp_path)
    assert p.returncode == 2, p.stdout + p.stderr
    assert "no *.e2e.mjs suites found" in p.stderr


def test_an_unexpected_exit_code_counts_as_a_failure(tmp_path: Path):
    # NEGATIVE CONTROL for the aggregation: only 2 is inconclusive; 3 is not a recognised verdict and must FAIL.
    _needs_runner()
    _stub(tmp_path, "weird", 3, "crashed")
    p = _run(tmp_path)
    assert p.returncode == 1, p.stdout + p.stderr
