# SPDX-License-Identifier: Apache-2.0
"""Tests for the CDSE earliest-date floor (`cdse_min_date`): validated at load and served to clients.

The floor is a single configurable value with two requirements.

The client must read it from the server rather than keep its own copy. Otherwise an operator
editing the config moves the server's floor and leaves the client's behind, and the client keeps
composing date windows the server refuses (400, grey map, no visible error). The floor is therefore
served on /capabilities, beside `attribution`.

It must be validated when the config loads. An unvalidated string parsed on every request turns a
typo into a 500 on every CDSE tile, instead of a startup failure that names the field.
"""
from __future__ import annotations

import pytest

from app.config import AppConfig, DatasetConfig, MapsConfig, OutputConfig


def _maps(**kw: object) -> MapsConfig:
    return MapsConfig(**kw)  # type: ignore[arg-type]


class TestMinDateValidatedAtLoad:
    def test_the_default_is_valid(self) -> None:
        assert _maps().cdse_min_date == "2015-06-23"

    def test_a_valid_non_default_date_is_accepted(self) -> None:
        assert _maps(cdse_min_date="2020-01-01").cdse_min_date == "2020-01-01"

    # Without the load-time validator these would raise at request time instead, as a 500.
    @pytest.mark.parametrize("bad", ["not-a-date", "2015-13-01", "23-06-2015", "", "2015-06-31"])
    def test_a_malformed_value_is_REFUSED_AT_LOAD(self, bad: str) -> None:
        with pytest.raises(ValueError) as exc:
            _maps(cdse_min_date=bad)
        # The message must name the field, so the reader knows which key is wrong.
        assert "cdse_min_date" in str(exc.value)

    def test_the_check_is_NOT_gated_on_cdse_enabled(self) -> None:
        # A malformed value in a disabled block must still be refused; otherwise it surfaces
        # only when someone enables the provider.
        with pytest.raises(ValueError):
            _maps(cdse_enabled=False, cdse_min_date="not-a-date")


class TestTheValidatedValueIsTheUSEDValue:
    """The value the validator checks must be the value the request path uses.

    A validator that strips whitespace for its own check but stores the unstripped original
    would accept a padded YAML value at load, and the request path's
    `date.fromisoformat(str(cfg.maps.cdse_min_date))` would then raise on every tile request.
    The validator must store the normalised value it checked.
    """

    def test_a_padded_value_is_NORMALISED_not_merely_tolerated(self) -> None:
        m = _maps(cdse_min_date="  2015-06-23  ")
        assert m.cdse_min_date == "2015-06-23"

    def test_the_REQUEST_PATH_can_parse_what_the_validator_accepted(self) -> None:
        # This is the call the tile endpoint makes, verbatim. A padded value must not raise here.
        from datetime import date as _d

        m = _maps(cdse_min_date="  2015-06-23  ")
        assert _d.fromisoformat(str(m.cdse_min_date)) == _d(2015, 6, 23)

    # The value must be in canonical form, not merely parseable. `fromisoformat` on 3.11+
    # accepts these, but the value is served raw to a client that compares it lexicographically,
    # and string-comparing '20150623' against '2015-06-23' gives a silently wrong answer.
    @pytest.mark.parametrize("noncanonical", ["20150623", "2015-W26-2"])
    def test_a_parseable_but_NON_CANONICAL_form_is_refused(self, noncanonical: str) -> None:
        with pytest.raises(ValueError) as exc:
            _maps(cdse_min_date=noncanonical)
        assert "canonical" in str(exc.value)

    def test_RED_control_the_canonical_check_would_pass_a_bare_parse(self) -> None:
        # Control: the canonical check does work a bare parse cannot, because both of these parse.
        from datetime import date as _d

        for s in ("20150623", "2015-W26-2"):
            assert _d.fromisoformat(s) == _d(2015, 6, 23)


class TestFloorIsServed:
    def _capabilities(self, **maps: object) -> dict[str, object]:
        # `basemap_capabilities` is an async route handler: calling it without awaiting returns a
        # coroutine object, so it is driven with asyncio.run.
        import asyncio

        from app.api.routers.basemap import basemap_capabilities

        cfg = AppConfig(
            datasets=DatasetConfig(uris={}),
            output=OutputConfig(duckdb_path="unused.duckdb"),
            maps=MapsConfig(**maps),  # type: ignore[arg-type]
        )
        resp = asyncio.run(basemap_capabilities(cfg))
        return {p.id: p for p in resp.providers}  # type: ignore[return-value]

    def test_cdse_capability_carries_the_configured_floor(self) -> None:
        providers = self._capabilities(cdse_min_date="2020-01-01")
        assert providers["cdse"].temporal_min_date == "2020-01-01"

    def test_the_default_floor_is_served_too(self) -> None:
        providers = self._capabilities()
        assert providers["cdse"].temporal_min_date == "2015-06-23"

    # A served value that moves when the config moves is what distinguishes this from a second
    # hardcoded copy; a test that only checked the default would pass equally against a constant.
    def test_moving_the_config_MOVES_the_served_floor(self) -> None:
        a = self._capabilities(cdse_min_date="2015-06-23")["cdse"].temporal_min_date
        b = self._capabilities(cdse_min_date="2021-07-04")["cdse"].temporal_min_date
        assert a != b
        assert b == "2021-07-04"

