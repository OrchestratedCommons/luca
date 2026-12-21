# SPDX-License-Identifier: Apache-2.0
"""Ingest reads the column inspect publishes; an oversized decimal is refused like inf."""
from __future__ import annotations

from app.ingest import ef_inputs


class _F:
    def __init__(self, attrs):
        self.attrs = attrs


def test_plain_yield_column_is_the_one_read_for_the_latest_year():
    cols = ef_inputs.yield_columns(["yield", "yield_2025", "yield_2024"], 2025)
    assert cols["primary"] == "yield" and cols["by_year"][2025] == "yield"
    assert cols["by_year"][2024] == "yield_2024"
    feat = _F({"yield": "10", "yield_2025": "99", "yield_2024": "7"})
    ef_inputs.attach_ef_inputs([feat], cols, None, None)
    assert feat.attrs["_ef_yield"] == {2025: 10.0, 2024: 7.0}


def test_oversized_decimal_is_refused_like_inf():
    for bad in ("1e999", "inf", "1E+400"):
        assert ef_inputs.parse_yield(bad) is None
    assert ef_inputs.parse_yield("1e5") == 100000.0
