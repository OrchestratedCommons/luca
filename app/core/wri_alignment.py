# SPDX-License-Identifier: Apache-2.0
"""alignment last confirmed by code reading on 2026-12-07 against
1bcad27fc1983f5dac19eb9705dddd641e737d19; known departures: see docs/wri-alignment.md.

This module holds the record only. Nothing in the analysis path imports it.
"""

UPSTREAM_REPO = "https://github.com/wri/gnw-self-hosted-monitoring"
CONFIRMED_ON = "2026-12-07"
CONFIRMED_COMMIT = "1bcad27fc1983f5dac19eb9705dddd641e737d19"
METHOD = "code reading, step by step (no side-by-side run on data)"
SCRIPT_SHA256 = {
    "post2020.py": "2d483210570b669c47dafb5fd4157be91cbfe7d92c56027b2686a24ae56fdc6c",
    "ghg.py": "f4310754bf8ff781ac305b3ca173126518c9b4675ea99e759a886acab7085e45",
    "hash_zarr.py": "c424668fd04f1569fe70ac1d22544b4ec712f116ad59fe1225f9ebc85929838f",
}
DEPARTURES_DOC = "docs/wri-alignment.md"
