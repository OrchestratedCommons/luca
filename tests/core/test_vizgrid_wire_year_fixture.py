# SPDX-License-Identifier: Apache-2.0

"""The shared eftcl year_raster wire fixture.

`tests/fixtures/vizgrid_wire_year_v1.json` is WRITTEN here from the render.py year_raster encoding
(`_viz_tile_compress` over the u8 codes, base64, exactly as the cells route builds it) and read by
`web/src/lib/vizgridWire.year.test.ts`. This pytest proves the committed file still equals what the producer
emits; the TS suite proves the client decoder equals the file. `vizgrid_wire_v1.json` is not touched.

The third chunk is a COARSE eftcl window that also carries the share rasters (`share_raster`, `share_years`,
`year_share_raster`), encoded as the cells route builds them; `web/src/lib/vizgridWire.share.test.ts` reads it.

Rewriting: `VIZGRID_WIRE_YEAR_FIXTURE_WRITE=1 python -m pytest tests/core/test_vizgrid_wire_year_fixture.py`.
"""

from __future__ import annotations

import base64
import json
import os
from pathlib import Path

import numpy as np
import zstandard

from app.api.routers.render import _viz_tile_compress

_FIXTURE_PATH = Path(__file__).resolve().parent.parent / "fixtures" / "vizgrid_wire_year_v1.json"

# 2x2 eftcl window: loss years 2006 and 2025 (codes 6, 25) and one cell with no loss (0).
_EFTCL_CODES = np.array([6, 25, 0, 25], dtype=np.uint8)


# 2x2 coarse eftcl window (factor 8). Cell 0: widespread 2010 loss with a speck of 2023; cell 1: a quarter of the
# cell lost in 2024; cell 2: calculated, no loss; cell 3: a speck of 2010 loss.
_COARSE_WORDS = np.array([5 | (100 << 4), 4 | (100 << 4), 2 | (100 << 4), 3 | (100 << 4)], dtype="<u2")
_COARSE_CODES = np.array([23, 24, 0, 10], dtype=np.uint8)
_COARSE_SHARES = np.array([196, 64, 0, 4], dtype=np.uint8)
_COARSE_SHARE_YEARS = [2010, 2023, 2024]
_COARSE_YEAR_SHARES = np.array([[192, 4, 0], [0, 0, 64], [0, 0, 0], [4, 0, 0]], dtype=np.uint8)


def _b64(arr: np.ndarray, dtype) -> str:
    return base64.b64encode(_viz_tile_compress(np.ascontiguousarray(arr, dtype=dtype).tobytes())).decode("ascii")


def _coarse_chunk() -> dict:
    return {
        "layer": "eftcl", "factor": 8, "R": 1, "C": 1, "row0": 512, "col0": 512, "h": 2, "w": 2,
        "raster": _b64(_COARSE_WORDS, "<u2"),
        "year_raster": _b64(_COARSE_CODES, np.uint8),
        "codes": [int(x) for x in _COARSE_CODES],
        "share_raster": _b64(_COARSE_SHARES, np.uint8),
        "shares": [int(x) for x in _COARSE_SHARES],
        "share_years": list(_COARSE_SHARE_YEARS),
        "year_share_raster": _b64(_COARSE_YEAR_SHARES, np.uint8),
        "year_shares": [int(x) for x in _COARSE_YEAR_SHARES.reshape(-1)],
    }


def _chunk(layer: str, codes: np.ndarray | None) -> dict:
    chunk: dict = {"layer": layer, "factor": 1, "R": 1, "C": 1, "row0": 512, "col0": 512, "h": 2, "w": 2}
    # eftcl words: state 4 (positive) on every cell, native tier, no highest bit.
    chunk["raster"] = base64.b64encode(
        _viz_tile_compress(np.full(4, 4, dtype="<u2").tobytes())
    ).decode("ascii")
    if codes is None:
        chunk["year_raster"] = None
        chunk["codes"] = None
    else:
        chunk["year_raster"] = base64.b64encode(
            _viz_tile_compress(np.ascontiguousarray(codes, dtype=np.uint8).tobytes())
        ).decode("ascii")
        chunk["codes"] = [int(x) for x in codes]
    # a native chunk carries no share rasters
    chunk.update({"share_raster": None, "shares": None, "share_years": None, "year_share_raster": None, "year_shares": None})
    return chunk


def _build() -> dict:
    return {"chunks": [_chunk("eftcl", _EFTCL_CODES), _chunk("tcl", None), _coarse_chunk()]}


def test_year_fixture_matches_producer() -> None:
    if os.environ.get("VIZGRID_WIRE_YEAR_FIXTURE_WRITE") == "1":
        _FIXTURE_PATH.write_text(json.dumps(_build(), indent=2) + "\n", encoding="utf-8")
        return
    data = json.loads(_FIXTURE_PATH.read_text(encoding="utf-8"))
    assert data == _build()
    eft, other, coarse = data["chunks"]
    dec = zstandard.ZstdDecompressor().decompress
    assert list(dec(base64.b64decode(coarse["share_raster"]))) == coarse["shares"] == [196, 64, 0, 4]
    by_year = dec(base64.b64decode(coarse["year_share_raster"]))
    assert list(by_year) == coarse["year_shares"]
    assert len(by_year) == coarse["h"] * coarse["w"] * len(coarse["share_years"])
    assert eft["share_raster"] is None and other["year_share_raster"] is None
    raw = zstandard.ZstdDecompressor().decompress(base64.b64decode(eft["year_raster"]))
    assert list(raw) == eft["codes"] == [6, 25, 0, 25]
    assert len(raw) == eft["h"] * eft["w"]
    assert other["year_raster"] is None
