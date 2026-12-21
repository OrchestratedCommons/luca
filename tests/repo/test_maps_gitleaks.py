# SPDX-License-Identifier: Apache-2.0
import os
import shutil
import subprocess

import pytest

from tests.fakekeys import aws_access_key_id, google_api_key

pytestmark = pytest.mark.register

_needs_gitleaks = pytest.mark.skipif(shutil.which("gitleaks") is None, reason="gitleaks not installed")


def _scan(directory) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["gitleaks", "detect", "--no-git", "--source", str(directory),
         "--config", os.path.abspath(".gitleaks.toml"), "--no-banner"],
        capture_output=True, text=True)


@_needs_gitleaks
def test_gitleaks_catches_committed_maps_key(tmp_path):
    # Negative control: the key is built at run time, so no key-shaped literal sits in this source file.
    (tmp_path / "leak.txt").write_text(google_api_key("gitleaks"))
    assert _scan(tmp_path).returncode != 0         # gitleaks exits non-zero when it finds a leak


@_needs_gitleaks
def test_gitleaks_catches_committed_aws_key_id(tmp_path):
    (tmp_path / "leak.txt").write_text(f"id = {aws_access_key_id('gitleaks')}\n")
    assert _scan(tmp_path).returncode != 0


@_needs_gitleaks
def test_gitleaks_passes_a_clean_directory(tmp_path):
    (tmp_path / "clean.txt").write_text("api_key = <your-google-maps-api-key>\n")
    assert _scan(tmp_path).returncode == 0
