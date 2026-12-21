# SPDX-License-Identifier: Apache-2.0

"""The shared vizgrid wire fixture.

THE JOIN. `tests/fixtures/vizgrid_wire_v1.json` is WRITTEN here from the Python code and read by
BOTH suites: this pytest proves the committed file still equals what the Python encoder produces, and the
TypeScript suite proves the client decoder equals the file word for word. A divergence on
either side fails a test.

Rewriting: `VIZGRID_WIRE_FIXTURE_WRITE=1 python -m pytest tests/core/test_vizgrid_wire_fixture.py`.
"""

from __future__ import annotations

import base64
import json
import os
from pathlib import Path

import numpy as np
import zstandard
from shapely.geometry import box

from app.core import vizgrid
from app.tier_contract import (
    EDGE_TOL_PX,
    FOOTPRINT_SNAP_FACTOR,
    LATTICE_COLS,
    LATTICE_PITCH_DEG,
    LATTICE_ROWS,
)

_FIXTURE_PATH = Path(__file__).resolve().parent.parent / "fixtures" / "vizgrid_wire_v1.json"

# The triples the encode_wire-built chunks carry. The test verifies the COMMITTED words
# against a fresh `encode_wire` of exactly these, so the words are not trusted blindly.
_NATIVE_TRIPLES: list[tuple[int, bool, int]] = [
    (5, True, 0),   # highest, bit 3
    (2, False, 0),  # neutral
    (0, False, 0),  # absent
    (1, False, 0),  # partial / not calculated
]
_COARSE_TRIPLES: list[tuple[int, bool, int]] = [
    (1, False, 37),   # partial with coverage 37
    (1, False, 0),    # not calculated
    (6, False, 50),   # rechecking
    (4, False, 75),   # POSITIVE_2, density band 2
    (2, False, 100),  # neutral
    (0, False, 0),    # absent
]
# Hand-set unknown words (state 7, a reserved bit, a native state 3, a coarse state 2 at
# coverage 99 — every one inemittable for factor 1).
_UNKNOWN_WORDS: list[int] = [
    int(vizgrid.CellState.RESERVED),
    1 << 11,
    3,
    2 | (99 << 4),
]

_FOOTPRINT_BOUNDS: list[tuple[float, float, float, float]] = [
    (-74.1, 4.6, -74.0, 4.7),  # a typical Location
    # exactly on pixel edges (multiples of the pitch from the origin)
    (-180.0 + 100 * LATTICE_PITCH_DEG, 90.0 - 200 * LATTICE_PITCH_DEG,
     -180.0 + 150 * LATTICE_PITCH_DEG, 90.0 - 100 * LATTICE_PITCH_DEG),
    # within 1e-7 px of an edge
    (-180.0 + (100 + 5e-8) * LATTICE_PITCH_DEG, 90.0 - (200 + 5e-8) * LATTICE_PITCH_DEG,
     -180.0 + (150 - 5e-8) * LATTICE_PITCH_DEG, 90.0 - (100 - 5e-8) * LATTICE_PITCH_DEG),
    (-74.1, 4.6, -74.1, 4.6),  # a point
    (-180.0, 89.99, -179.9, 90.0),  # north-west lattice corner
    (179.9, -90.0, 180.0, -89.99),  # south-east lattice corner
    # crossing a 64-cell line
    (-180.0 + 60 * LATTICE_PITCH_DEG, 90.0 - 70 * LATTICE_PITCH_DEG,
     -180.0 + 70 * LATTICE_PITCH_DEG, 90.0 - 60 * LATTICE_PITCH_DEG),
    (-74.25, 4.45, -73.95, 4.75),  # a wide Location
    (0.0, 0.0, 0.0, 0.0),  # the lattice centre point
]


def _words_to_raster(words: np.ndarray) -> str:
    raw = np.asarray(words, dtype="<u2").tobytes()
    frame = zstandard.ZstdCompressor(level=3).compress(raw)
    return base64.b64encode(frame).decode("ascii")


def _encode_chunk(factor: int, triples: list[tuple[int, bool, int]]) -> np.ndarray:
    state = np.array([t[0] for t in triples], dtype=np.int64)
    highest = np.array([t[1] for t in triples], dtype=bool)
    coverage = np.array([t[2] for t in triples], dtype=np.int64)
    return np.asarray(vizgrid.encode_wire(state, highest, coverage, factor), dtype=np.uint16)


def _chunk_case(
    factor: int, R: int, C: int, row0: int, col0: int, h: int, w: int, words: np.ndarray
) -> dict:
    return {
        "factor": factor,
        "R": R,
        "C": C,
        "row0": row0,
        "col0": col0,
        "h": h,
        "w": w,
        "words": [int(x) for x in words],
        "raster": _words_to_raster(words),
    }


def _known_words(factor: int) -> list[list[int]]:
    words = np.arange(65536, dtype=np.uint16)
    dec = vizgrid.decode_wire(words, factor)
    idx = np.nonzero(dec.known)[0]
    return [
        [int(words[i]), int(dec.state[i]), int(dec.highest[i]), int(dec.coverage[i]), int(dec.drawn[i])]
        for i in idx
    ]


def _build_fixture() -> dict:
    return {
        "lattice": {
            "pitch_deg": LATTICE_PITCH_DEG,
            "rows": LATTICE_ROWS,
            "cols": LATTICE_COLS,
            "chunk": vizgrid.CHUNK,
            "footprint_snap_factor": FOOTPRINT_SNAP_FACTOR,
            "edge_tol_px": EDGE_TOL_PX,
        },
        "known_words": {"1": _known_words(1), "8": _known_words(8)},
        "chunks": [
            _chunk_case(1, 1, 1, 512, 512, 2, 2, _encode_chunk(1, _NATIVE_TRIPLES)),
            _chunk_case(8, 1, 1, 512, 512, 2, 3, _encode_chunk(8, _COARSE_TRIPLES)),
            _chunk_case(1, 1, 1, 512, 512, 2, 2, np.array(_UNKNOWN_WORDS, dtype=np.uint16)),
        ],
        "footprints": [
            {
                # The geometry's OWN bounds (shapely normalises a mis-ordered box), so
                # `footprintB(bounds)` and `vizgrid.footprint(box(bounds))` share an input.
                "bounds": [float(x) for x in box(*b).bounds],
                "window": [
                    int(vizgrid.footprint(box(*b)).row0),
                    int(vizgrid.footprint(box(*b)).col0),
                    int(vizgrid.footprint(box(*b)).row1),
                    int(vizgrid.footprint(box(*b)).col1),
                ],
            }
            for b in _FOOTPRINT_BOUNDS
        ],
    }


def _load_committed() -> dict:
    return json.loads(_FIXTURE_PATH.read_text(encoding="utf-8"))


def test_fixture_matches_runtime_values() -> None:
    if os.environ.get("VIZGRID_WIRE_FIXTURE_WRITE") == "1":
        _FIXTURE_PATH.write_text(
            json.dumps(_build_fixture(), indent=2, sort_keys=False) + "\n", encoding="utf-8"
        )
        return

    data = _load_committed()

    # lattice == the Python runtime values
    lat = data["lattice"]
    assert lat["pitch_deg"] == LATTICE_PITCH_DEG
    assert lat["rows"] == LATTICE_ROWS
    assert lat["cols"] == LATTICE_COLS
    assert lat["chunk"] == vizgrid.CHUNK
    assert lat["footprint_snap_factor"] == FOOTPRINT_SNAP_FACTOR
    assert lat["edge_tol_px"] == EDGE_TOL_PX

    # known_words == decode_wire over all words
    for f, expected_n in (("1", 5), ("8", 803)):
        words = np.arange(65536, dtype=np.uint16)
        dec = vizgrid.decode_wire(words, int(f))
        idx = np.nonzero(dec.known)[0]
        expected = [
            [int(words[i]), int(dec.state[i]), int(dec.highest[i]), int(dec.coverage[i]), int(dec.drawn[i])]
            for i in idx
        ]
        assert len(expected) == expected_n
        assert data["known_words"][f] == expected

    # each chunk's words and raster
    assert len(data["chunks"]) >= 3
    encode_built = {
        tuple(_encode_chunk(1, _NATIVE_TRIPLES).tolist()),
        tuple(_encode_chunk(8, _COARSE_TRIPLES).tolist()),
    }
    for ch in data["chunks"]:
        words = np.array(ch["words"], dtype=np.uint16)
        assert tuple(words.tolist()) in encode_built or words.tolist() == _UNKNOWN_WORDS
        raw = base64.b64decode(ch["raster"])
        assert zstandard.ZstdDecompressor().decompress(raw) == np.asarray(words, "<u2").tobytes()

    # the two encode_wire chunks equal a fresh encode_wire of their triples
    assert np.array_equal(
        np.array(data["chunks"][0]["words"], dtype=np.uint16), _encode_chunk(1, _NATIVE_TRIPLES)
    )
    assert np.array_equal(
        np.array(data["chunks"][1]["words"], dtype=np.uint16), _encode_chunk(8, _COARSE_TRIPLES)
    )
    assert data["chunks"][2]["words"] == _UNKNOWN_WORDS

    # footprints == vizgrid.footprint
    assert len(data["footprints"]) >= 8
    for fp in data["footprints"]:
        win = vizgrid.footprint(box(*fp["bounds"]))
        assert [win.row0, win.col0, win.row1, win.col1] == fp["window"]
