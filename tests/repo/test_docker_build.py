# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import shutil
import subprocess
import textwrap
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
_docker = shutil.which("docker")


def _daemon_up() -> bool:
    """A docker CLI on PATH is not enough: the daemon must answer."""
    if _docker is None:
        return False
    try:
        return subprocess.run([_docker, "info"], capture_output=True, timeout=30).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


pytestmark = [
    pytest.mark.smoke,
    pytest.mark.skipif(not _daemon_up(), reason="Docker daemon not available"),
]

IMAGE_TAG = "luc-analytics:pytest-smoke"
CEILING_MB = 3500

SS2B_LAND_WATER_PROBE = textwrap.dedent(
    """
    from pathlib import Path

    from app.ingest.validators import check_land_water, load_land_index

    asset = Path("/app/app/ingest/assets/ne_10m_land.geojson")
    assert asset.exists(), f"missing in-image dataset: {asset}"

    land_index = load_land_index(str(asset))
    assert land_index is not None, "load_land_index returned None in-image"

    water = check_land_water({"type": "Point", "coordinates": [-140.0, 0.0]}, land_index)
    land = check_land_water({"type": "Point", "coordinates": [10.0, 50.0]}, land_index)

    assert any(w.get("code") == "IN_WATER" for w in water), (
        f"expected water warning for known water point, got: {water}"
    )
    assert not any(w.get("code") == "IN_WATER" for w in land), (
        f"unexpected water warning for known land point, got: {land}"
    )
    """
).strip()


@pytest.fixture(scope="module")
def built_image():
    subprocess.run(
        [_docker, "build", "-t", IMAGE_TAG, "."],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    yield IMAGE_TAG
    subprocess.run([_docker, "image", "rm", "-f", IMAGE_TAG], capture_output=True, text=True)


def test_image_under_size_ceiling(built_image):
    out = subprocess.run(
        [_docker, "image", "inspect", built_image, "--format", "{{.Size}}"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    size_mb = int(out) // (1024 * 1024)
    assert size_mb <= CEILING_MB, f"{size_mb}MB > {CEILING_MB}MB"


def test_image_runs_non_root(built_image):
    out = subprocess.run(
        [_docker, "run", "--rm", "--entrypoint", "id", built_image, "-u"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    assert out != "0", "image runs as root"


def test_doctor_check_store_liveness_without_data(built_image):
    r = subprocess.run(
        [_docker, "run", "--rm", "--entrypoint", "luc-analytics", built_image, "doctor", "--check-store"],
        capture_output=True,
        text=True,
    )
    assert r.returncode == 0, r.stderr


def test_no_curl_in_image(built_image):
    r = subprocess.run(
        [_docker, "run", "--rm", "--entrypoint", "sh", built_image, "-c", "command -v curl || echo NO_CURL"],
        capture_output=True,
        text=True,
    )
    assert "NO_CURL" in r.stdout


def test_land_water_in_image(built_image):
    r = subprocess.run(
        [_docker, "run", "--rm", "--entrypoint", "python", built_image, "-c", SS2B_LAND_WATER_PROBE],
        capture_output=True,
        text=True,
    )
    assert r.returncode == 0, f"{r.stdout}\n{r.stderr}"


