# SPDX-License-Identifier: Apache-2.0
"""Compiled-bundle key-literal absence.

A source scan of googleMaps.ts proves the SOURCE is clean; this scans the EMITTED artifact (web/dist) for a Maps
key literal. A negative control plants a fake key built at run time and proves the scanner fires on it.
Does not invoke npm from pytest: it scans a pre-built dist or skips.
"""
import pathlib

import pytest

from tests.fakekeys import GOOGLE_KEY_RE, google_api_key

pytestmark = pytest.mark.register

REPO = pathlib.Path(__file__).resolve().parents[2]
DIST = REPO / "web" / "dist"
# Scan emitted JS, source maps, and inlined HTML.
_SCAN_GLOBS = ("assets/*.js", "**/*.js", "**/*.map", "*.html")
# The google-maps-api-key rule shape from .gitleaks.toml (see tests/fakekeys.py).
_MAPS_KEY_RE = GOOGLE_KEY_RE


def _dist_files():
    seen = set()
    for pat in _SCAN_GLOBS:
        for p in DIST.glob(pat):
            if p.is_file():
                seen.add(p)
    return sorted(seen)


@pytest.mark.skipif(not DIST.is_dir(), reason="web/dist not built")
def test_bundle_has_no_maps_key_literal():
    files = _dist_files()
    if not files:
        pytest.skip("web/dist present but empty")
    hits = []
    for f in files:
        text = f.read_text(encoding="utf-8", errors="ignore")
        m = _MAPS_KEY_RE.search(text)
        if m:
            hits.append(f)
    assert not hits, f"Maps key literal found in {len(hits)} bundle file(s): {[h.name for h in hits]}"


def test_bundle_scan_negative_control(tmp_path):
    """Negative control: the scanner must fire on a planted Maps-key-shaped value."""
    synthetic = tmp_path / "leaky.js"
    fake = google_api_key("bundle")
    synthetic.write_text(f'const k="{fake}";export default k;\n')
    assert _MAPS_KEY_RE.search(synthetic.read_text()), \
        "negative control failed: scanner did not fire on a real key literal"
