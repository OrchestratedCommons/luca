# SPDX-License-Identifier: Apache-2.0
"""A crashing operator-enabled validator must surface a finding, not report the record as clean."""
import logging
from types import SimpleNamespace

import pytest

from app.ingest import validators

pytestmark = pytest.mark.register


def _cfg(**kw):
    base = dict(
        validation_enabled=True,
        validation_coord_check=False,
        validation_self_intersection=False,
        validation_land_water=False,
    )
    base.update(kw)
    return SimpleNamespace(**base)


def _feat():
    return SimpleNamespace(geometry={"type": "Point", "coordinates": [10.0, 20.0]})


@pytest.mark.parametrize(
    "flag,func",
    [
        ("validation_coord_check", "check_coord_validity"),
        ("validation_self_intersection", "check_self_intersection"),
        ("validation_land_water", "check_land_water"),
    ],
)
def test_crashing_validator_yields_validator_error_finding(monkeypatch, caplog, flag, func):
    def boom(*a, **k):
        raise RuntimeError("boom")

    monkeypatch.setattr(validators, func, boom)
    with caplog.at_level(logging.WARNING, logger=validators.__name__):
        out = validators.validate_feature(_feat(), _cfg(**{flag: True}), None)
    assert [f["code"] for f in out] == ["VALIDATOR_ERROR"]
    assert out[0]["severity"] == "warning"
    assert func in out[0]["message"]
    rec = [r for r in caplog.records if func in r.getMessage()]
    assert rec and rec[0].exc_info is not None


def test_healthy_validators_add_no_validator_error():
    cfg = _cfg(validation_coord_check=True, validation_self_intersection=True)
    assert validators.validate_feature(_feat(), cfg, None) == []
