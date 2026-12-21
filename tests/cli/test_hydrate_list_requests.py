# SPDX-License-Identifier: Apache-2.0

"""`luc-analytics hydrate --list-id` builds one window request per render layer for every list geometry."""

from types import SimpleNamespace

from app import cli
from app.core.datasets import RENDER_LAYER_DEFS


def test_list_hydrate_requests_cover_every_render_layer(demo_db):
    cfg = SimpleNamespace(output=SimpleNamespace(duckdb_path=demo_db))
    requests = cli._build_hydrate_requests(cfg, None, "demo-001")
    keys = {r["ds_key"] for r in requests}
    assert keys == {entry[2] for entry in RENDER_LAYER_DEFS}
    assert len(requests) % len(RENDER_LAYER_DEFS) == 0 and requests
