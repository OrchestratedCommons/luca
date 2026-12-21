# SPDX-License-Identifier: Apache-2.0
"""The eftcl layer's coarse lane layout and aggregation; the tcl layout is unchanged."""
from __future__ import annotations

import numpy as np
import pytest

from app.core import vizgrid  # noqa: F401  (import order: vizgrid first)
from app.core import vizgrid_coarse as vc

FILL = 255


def test_eftcl_layout_names_27_lanes():
    layout = vc.lane_layout("eftcl", tcl_last_code=25)
    assert len(layout.names) == 27
    assert layout.names[:3] == ("cov", "ymask", "n_2001")
    assert layout.names[-1] == "n_2025"
    assert "n_pre2020" not in layout.names


def test_eftcl_layout_refuses_over_32():
    with pytest.raises(ValueError, match="> 32"):
        vc.lane_layout("eftcl", tcl_last_code=33)


def test_tcl_layout_unchanged():
    layout = vc.lane_layout("tcl", tcl_last_code=25)
    assert layout.names == ("cov", "ymask", "n_pre2020", "n_2020", "n_2021", "n_2022", "n_2023", "n_2024", "n_2025")


def test_new_layout_reads_filtered_ceiling():
    assert vc._new_layout("eftcl").tcl_last_code == 25


def test_eftcl_aggregation_counts_and_ymask():
    layout = vc.lane_layout("eftcl", tcl_last_code=25)
    v = np.full((4, 4), FILL, dtype=np.uint8)
    v[0, 0] = 6
    v[0, 1] = 10
    v[1, 0] = 25
    v[1, 1] = 0
    cells, unrep = vc._aggregate_native_chunk_full("eftcl", layout, v, 0, 0, 4)
    assert unrep == 0
    lanes = cells[(0, 0)]
    name = lambda n: int(lanes[layout.names.index(n)])  # noqa: E731
    assert name("cov") == 4
    assert name("n_2006") == 1 and name("n_2010") == 1 and name("n_2025") == 1
    assert name("n_2007") == 0
    assert name("ymask") == (1 << 5) | (1 << 9) | (1 << 24)
