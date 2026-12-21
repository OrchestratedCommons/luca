# SPDX-License-Identifier: Apache-2.0
"""The secret scan has no line-level escape hatch."""
from __future__ import annotations

import shutil
import subprocess
import tomllib
from pathlib import Path

import pytest

from tests.fakekeys import aws_access_key_id, google_api_key

ROOT = Path(__file__).resolve().parents[2]
CONFIG = ROOT / ".gitleaks.toml"

_needs_gitleaks = pytest.mark.skipif(shutil.which("gitleaks") is None, reason="gitleaks not installed")


def _scan(source: Path) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["gitleaks", "detect", "--no-git", "--source", str(source), "--config", str(CONFIG), "--no-banner", "--redact"],
        capture_output=True, text=True,
    )


def test_config_has_no_line_regex_allowlist():
    data = tomllib.loads(CONFIG.read_text())
    allow = data.get("allowlist", {})
    assert not allow.get("regexes"), "a line regex lets a placeholder on the same line hide a real key"
    assert allow.get("regexTarget") != "line"


@_needs_gitleaks
@pytest.mark.parametrize("placeholder", ["<REDACTED>", "YOUR_API_KEY", "${GOOGLE_KEY}"])
def test_a_placeholder_on_the_same_line_does_not_hide_a_key(tmp_path, placeholder):
    (tmp_path / "leak.txt").write_text(f"{google_api_key('allowlist')}  # {placeholder}\n")
    (tmp_path / "leak2.txt").write_text(f"id = {aws_access_key_id('allowlist')}  # {placeholder}\n")
    assert _scan(tmp_path).returncode != 0


@_needs_gitleaks
def test_the_tree_scans_clean_without_an_allowlist():
    result = _scan(ROOT)
    assert result.returncode == 0, result.stdout[-2000:] + result.stderr[-2000:]
