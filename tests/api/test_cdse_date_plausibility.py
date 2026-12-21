# SPDX-License-Identifier: Apache-2.0
"""Tests that `_validate_cdse_dates` refuses dates outside the possible Sentinel-2 window.

An impossible date (before Sentinel-2A first light, or in the future) is still a well-formed one,
so grammar, calendar, order and span checks alone let it through to the upstream, which answered
with a plausible-looking image. A 200 with an image body is not a refusal. The dates must be
checked for plausibility as well as presence, because a refusal is a signal a user can act on
and a plausible JPEG for an impossible date is a quiet wrong answer.
"""
from __future__ import annotations

import pytest
from fastapi import HTTPException

from app.api.routers.basemap import _validate_cdse_dates
from app.config import AppConfig, DatasetConfig, MapsConfig, OutputConfig


def _cfg() -> AppConfig:
    # AppConfig requires `datasets`, so the config is built the way the basemap-proxy tests build it.
    return AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path="unused.duckdb"),
        maps=MapsConfig(),
    )


# Sentinel-2A first light. No Sentinel-2 imagery can exist before this date, so a request for an
# earlier date is a query that cannot have results, not one that happens to have none.
FIRST_LIGHT = "2015-06-23"


@pytest.mark.parametrize(
    "bad",
    [
        "1066-10-14",  # centuries before first light
        "1900-01-01",
        "2015-06-22",  # the day before first light: the boundary, off by one day
        "2099-12-31",  # comfortably in the future
    ],
)
def test_implausible_dates_refuse(bad: str) -> None:
    """An impossible date raises a 4xx with a JSON detail and never reaches the provider."""
    with pytest.raises(HTTPException) as exc:
        _validate_cdse_dates(bad, _cfg())
    assert 400 <= exc.value.status_code < 500, f"{bad} must refuse with a 4xx"
    detail = exc.value.detail
    assert isinstance(detail, dict), "the refusal carries a JSON detail, not a bare string"
    assert detail.get("code") == "IMPLAUSIBLE_DATES", detail
    # The message names the window, so a caller can correct the request without reading the source.
    assert FIRST_LIGHT in str(detail.get("message", "")), detail


def test_first_light_itself_is_accepted() -> None:
    """Positive control: the boundary date is inside the window.

    Without this, a guard that refused everything would pass every test above, and an off-by-one
    that excluded first light would go unnoticed.
    """
    assert _validate_cdse_dates(FIRST_LIGHT, _cfg()) == (FIRST_LIGHT, FIRST_LIGHT)


def test_an_ordinary_recent_date_is_still_accepted() -> None:
    """Positive control: the guard must not break the normal path."""
    assert _validate_cdse_dates("2025-06-10", _cfg()) == ("2025-06-10", "2025-06-10")


def test_a_range_straddling_first_light_refuses() -> None:
    """A range whose start predates first light is as impossible as a single date that does.

    Checking only the start, or only the end, would leave half the surface open: a range is how
    someone could reach back past first light without naming a single bad date.
    """
    with pytest.raises(HTTPException) as exc:
        _validate_cdse_dates("2015-06-01/2015-07-01", _cfg())
    assert exc.value.detail.get("code") == "IMPLAUSIBLE_DATES"
