# SPDX-License-Identifier: Apache-2.0
"""eftcl cells chunks carry year_raster (u8, gated to positive wire states); other layers and base calls do not."""
from __future__ import annotations

import base64
from types import SimpleNamespace

import numpy as np

from app.api.routers import render
from app.core import vizgrid
from app.core import vizgrid_cellstate as cs
from app.core import vizgrid_coarse as vc
from app.core import vizgrid_coarse_store
from app.core.vizgrid_store import CHUNK
from tests.api.test_vizgrid_eftcl_routes import _setup, _with_calculable_ef, BBOX
from tests.vizgrid_routes_support import (  # noqa: F401
    LIST_ID, _cells, _clear_module_state, _client, _single_process,
)

YEARS = list(range(2006, 2026))


def _tile(factor, code=15):
    layout = vc.lane_layout("eftcl", tcl_last_code=25)
    lanes = np.zeros((CHUNK, CHUNK, len(layout.names)), dtype=np.int64)
    lanes[..., 0] = factor * factor
    lanes[0, 0, 1] = 1 << (code - 1)
    return vc.CoarseTile(factor, 0, 0, lanes, layout)


def _patch_coarse(monkeypatch, failed=False):
    real = vizgrid_coarse_store.read_coarse

    def read(cfg, layer, edition, factor, R, C):
        return _tile(factor) if layer == "eftcl" else real(cfg, layer, edition, factor, R, C)

    monkeypatch.setattr(vizgrid_coarse_store, "read_coarse", read)
    if failed:
        real_cp = cs.check_provenance

        def cp(cfg, layer, *a, **k):
            if layer == "eftcl":
                return SimpleNamespace(failed_cells=lambda: np.ones((CHUNK, CHUNK), dtype=bool))
            return real_cp(cfg, layer, *a, **k)

        monkeypatch.setattr(cs, "check_provenance", cp)
        monkeypatch.setattr(vizgrid, "queue_repair", lambda *a, **k: None)


def _decomp(raw: bytes) -> bytes:
    import zstandard
    return zstandard.ZstdDecompressor().decompress(raw, max_output_size=1 << 24)


def _get(tmp_path, monkeypatch, *, years=True, failed=False):
    cfg = _setup(tmp_path, monkeypatch)
    _with_calculable_ef(monkeypatch)
    _patch_coarse(monkeypatch, failed)
    with _client(cfg, monkeypatch) as client:
        kw = {"ef_tcl_years": YEARS} if years else {}
        return _cells(client, LIST_ID, BBOX, factor=8, **kw)


def test_eftcl_chunks_carry_year_raster_others_do_not(tmp_path, monkeypatch):
    status, body = _get(tmp_path, monkeypatch)
    assert status == 200
    saw = False
    for layer in body["layers"]:
        for ch in layer["chunks"]:
            if layer["id"] == "eftcl":
                y = np.frombuffer(_decomp(base64.b64decode(ch["year_raster"])), dtype=np.uint8)
                words = np.frombuffer(_decomp(base64.b64decode(ch["raster"])), dtype="<u2")
                assert y.size == ch["h"] * ch["w"] == words.size
                state = vizgrid.decode_wire(words.reshape(ch["h"], ch["w"]), ch["factor"]).state
                ys = y.reshape(ch["h"], ch["w"])
                assert not ys[(state < 3) | (state > 5)].any()
                saw = saw or bool(ys.any())
            else:
                assert ch.get("year_raster") is None
    assert saw


def test_response_without_ef_years_has_no_year_raster(tmp_path, monkeypatch):
    status, body = _get(tmp_path, monkeypatch, years=False)
    assert status == 200
    assert all(ch.get("year_raster") is None for lyr in body["layers"] for ch in lyr["chunks"])


def test_provenance_failed_coarse_chunk_year_all_zero(tmp_path, monkeypatch):
    status, body = _get(tmp_path, monkeypatch, failed=True)
    ef = [lyr for lyr in body["layers"] if lyr["id"] == "eftcl"][0]
    assert ef["chunks"]
    for ch in ef["chunks"]:
        assert not np.frombuffer(_decomp(base64.b64decode(ch["year_raster"])), dtype=np.uint8).any()


def test_job_tile_chunk_codes_from_job_tile(monkeypatch):
    tile = _tile(8, code=12)
    monkeypatch.setattr(cs, "_layout_for", lambda *a, **k: tile.layout)
    monkeypatch.setattr(cs, "_decode_coarse_chunk", lambda payload, layout: tile.lanes)
    ex = SimpleNamespace(mask=lambda f, R, C: np.ones((CHUNK, CHUNK), dtype=bool))
    from tests.core.test_vizgrid_eftcl_year import _plain_cfg, SEL, ED
    st = cs.cell_state(
        _plain_cfg(), "eftcl", ED, 8, 0, 0, SEL, ex, j_tiles={("eftcl", ED, 8, 0, 0): b"x"}
    )
    assert st.year_codes[0, 0] == 12 and int(np.count_nonzero(st.year_codes)) == 1
