# SPDX-License-Identifier: Apache-2.0
"""The pure ring rule (1005 crossing, 1006 pinch, 1007 spike) and the area a ring encloses as drawn.

The shapes come from the rule v3 reference corpus; every ring there omits its closing point, so each is
closed here before it reaches the rule.
"""
from __future__ import annotations

import time

import pytest

from app.core import engine
from tests.core.ring_shapes import FUZZ_RINGS, RING_CASES

S = "GEOMETRY_SELF_INTERSECTION"
PI = "GEOMETRY_PINCHED"
SP = "GEOMETRY_SPIKE"


def _close(ring):
    return [*ring, ring[0]]


@pytest.mark.parametrize("name,rings,codes,region_area", RING_CASES, ids=[c[0] for c in RING_CASES])
def test_ring_problems(name, rings, codes, region_area):
    found: set[str] = set()
    for ring in rings:
        found |= engine._ring_problems(_close(ring))
    assert found == set(codes), name


@pytest.mark.parametrize("name,rings,codes,region_area", RING_CASES, ids=[c[0] for c in RING_CASES])
def test_ring_region_area(name, rings, codes, region_area):
    if region_area is None:
        return
    got = engine.ring_region(_close(rings[0])).area
    assert got == pytest.approx(region_area, abs=1e-9), name


@pytest.mark.parametrize("ring,codes,region_area", FUZZ_RINGS, ids=range(len(FUZZ_RINGS)))
def test_fuzz_ring_codes_and_area(ring, codes, region_area):
    closed = _close(ring)
    problems, region = engine._ring_analysis(closed)
    assert problems == set(codes), ring
    assert region.area == pytest.approx(region_area, abs=1e-9), ring


def _inward_pinch_5001():
    """The inward-pinch square with extra vertices on its outer edges: 5,001 points including the close."""
    base = [(0, 0), (5, 0), (3, 3), (7, 3), (5, 0), (10, 0), (10, 10), (0, 10)]
    edges = [((10, 0), (10, 10)), ((10, 10), (0, 10)), ((0, 10), (0, 0))]
    target = 5000
    extra = target - len(base)
    counts = [extra // 3, extra // 3, extra - 2 * (extra // 3)]
    ring = []
    for index, point in enumerate(base):
        ring.append(point)
        nxt = base[(index + 1) % len(base)]
        for edge_index, (start, end) in enumerate(edges):
            if point == start and nxt == end:
                for step in range(1, counts[edge_index] + 1):
                    t = step / (counts[edge_index] + 1)
                    ring.append(
                        (
                            start[0] + t * (end[0] - start[0]),
                            start[1] + t * (end[1] - start[1]),
                        )
                    )
    return [*ring, ring[0]]


def test_a_5001_vertex_inward_pinch_is_1006_under_one_second():
    ring = _inward_pinch_5001()
    assert len(ring) == 5001
    start = time.perf_counter()
    problems = engine._ring_problems(ring)
    elapsed = time.perf_counter() - start
    assert problems == {PI}
    assert elapsed < 1.0, elapsed


def test_a_1602_vertex_zigzag_is_1005_under_three_seconds():
    k = 800
    ring = [(i, i % 2) for i in range(k + 1)] + [(i, 1 - (i % 2)) for i in range(k, 0, -1)]
    ring = _close(ring)
    assert len(ring) == 1602
    start = time.perf_counter()
    problems = engine._ring_problems(ring)
    elapsed = time.perf_counter() - start
    assert problems == {S}
    assert elapsed < 3.0, elapsed
