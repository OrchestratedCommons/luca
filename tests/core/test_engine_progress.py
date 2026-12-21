# SPDX-License-Identifier: Apache-2.0
"""Tests for progress callbacks and early-halt behaviour of the engine's process_features and tiled variants."""
import pytest

from app.config import AppConfig, DatasetConfig
from app.core import engine
from app.ingest.reader import Feature

pytestmark = pytest.mark.register


def _cfg():
    return AppConfig(
        datasets=DatasetConfig(
            root="/tmp/none",
            uris={
                "pixel_area": "pixel_area.zarr",
                "sbtn_area": "sbtn_area.zarr",
                "jrc_area": "jrc_area.zarr",
                "int_dist": "int_dist.zarr",
                "tcl_drivers": "tcl_drivers.zarr",
                "tcl_year": "tcl_year.zarr",
            },
        )
    )


def _features(n=3):
    return [
        Feature(location_id=i + 1, name=f"L{i+1}", geometry=None, attrs={})
        for i in range(n)
    ]


def test_progress_cb_called_monotonic_with_error_rows():
    feats = _features(4)
    calls = []

    def cb(done, total):
        calls.append((done, total))

    post, alerts, _bins = engine.process_features(feats, {}, _cfg(), None, progress_cb=cb)
    assert len(post) == 4
    assert len(alerts) == 4
    assert calls == [(1, 4), (2, 4), (3, 4), (4, 4)]


def test_progress_cb_exception_does_not_abort():
    feats = _features(3)

    def cb(_done, _total):
        raise RuntimeError("boom")

    post, alerts, _bins = engine.process_features(feats, {}, _cfg(), None, progress_cb=cb)
    assert len(post) == 3
    assert len(alerts) == 3


def test_should_halt_returns_prefix():
    feats = _features(5)
    seen = {"n": 0}

    def cb(done, _total):
        seen["n"] = done

    def should_halt():
        return seen["n"] >= 2

    post, _alerts, _bins = engine.process_features(
        feats,
        {},
        _cfg(),
        None,
        progress_cb=cb,
        should_halt=should_halt,
    )
    assert len(post) == 2


def test_progress_none_byte_compatible_shape():
    feats = _features(2)
    a_post, a_alerts, a_bins = engine.process_features(feats, {}, _cfg(), None)
    b_post, b_alerts, b_bins = engine.process_features(feats, {}, _cfg(), None, progress_cb=None, should_halt=None)
    assert [r.status for r in a_post] == [r.status for r in b_post]
    assert [r.status for r in a_alerts] == [r.status for r in b_alerts]
    assert a_bins == b_bins


def test_tiled_progress_and_halt_prefix():
    feats = _features(4)
    seen = []

    def cb(done, total):
        seen.append((done, total))

    n = {"done": 0}

    def cb_count(done, _total):
        n["done"] = done

    def stop():
        return n["done"] >= 1

    engine.process_features_tiled(feats, {}, _cfg(), None, progress_cb=cb)
    assert seen == [(1, 4), (2, 4), (3, 4), (4, 4)]

    post, _alerts, _bins = engine.process_features_tiled(
        feats,
        {},
        _cfg(),
        None,
        progress_cb=cb_count,
        should_halt=stop,
    )
    assert len(post) == 1
