# SPDX-License-Identifier: Apache-2.0
"""parse_yield refuses what cannot be a usable yield: a decimal whose exponent overflows normalisation, one that
underflows to zero as a float, and signalling NaN. None of them crashes ingest or yields 0."""
from __future__ import annotations

import pytest

from app.ingest.ef_inputs import parse_yield


@pytest.mark.parametrize("raw", ["1e999999999", "1e-999999999", "sNaN", "NaN", "Infinity", "0", "-1", "1.00001"])
def test_unusable_yields_are_refused_never_zero_and_never_raise(raw):
    assert parse_yield(raw) is None


def test_a_normal_yield_still_parses():
    assert parse_yield("1399.9846") == 1399.9846
