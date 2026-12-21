# SPDX-License-Identifier: Apache-2.0
"""The publisher's per-version content date is tier 2.5 of the coverage chain.

A run ends at that declared content date when the store declares no zarr maximum and no manifest
override exists; a read that cannot complete is a named failure, and the end is then the date in the version name
(never cached). Only a store URI with no version token falls through to the run date.
`app.results.window.publisher_stamp` asks the same publisher tier for a list with no stored window.
Offline: the HTTP reader is injected; no test touches the network.
"""
from __future__ import annotations

import json

import pytest
import xarray as xr
import numpy as np

from app.config import AnalysisConfig, AppConfig, DatasetConfig, resolve_alerts_window
from app.core import publisher_dates
from app.core.datasets import read_dataset_meta

pytestmark = pytest.mark.register

PUBLISHER_END = "2026-10-04"
INT_DIST_URI = "s3://gnw-monitoring-data/zarrs/intdist_date_conf.v20261004.zarr"
OLD_MAX_DAY = 4199                   # 2014-12-31 + 4199 days = 2026-06-30


def _answer(end_date: str) -> bytes:
    """A publisher answer in the API's own shape (data.metadata.content_date_range)."""
    return json.dumps({
        "data": {
            "dataset": "gfw_integrated_alerts",
            "version": "v20261004",
            "metadata": {"content_date_range": {"start_date": "2014-12-31", "end_date": end_date}},
        }
    }).encode("utf-8")


def _cfg(tmp_path, *, uri: str | None = INT_DIST_URI, declared: dict | None = None) -> AppConfig:
    """A config whose int_dist source names `uri` and whose state store is this test's tmp_path."""
    uris = {"int_dist": uri} if uri is not None else {"int_dist": "{root}/v3/intdist_date_conf.zarr"}
    return AppConfig(datasets=DatasetConfig(
        root=str(tmp_path / "data"),
        uris=uris,
        source_store_path=str(tmp_path / "source_config.json"),
        cache_dir=str(tmp_path / "cache"),
        declared_constants=declared or {},
    ))


def _no_attrs_store() -> xr.Dataset:
    """An int_dist store exactly like the live one: no attrs on the variable, none on the dataset."""
    return xr.Dataset(
        {
            "alert_date": (("y", "x"), np.array([[0, 10]], dtype="int32")),
            "confidence": (("y", "x"), np.array([[3, 4]], dtype="int8")),
        }
    )


def _inject(monkeypatch, *, end_date: str | None = None, failure: Exception | None = None):
    """Inject the HTTP reader: `end_date` answers like the publisher, `failure` makes the read fail."""
    calls: list[str] = []

    def _read(token: str) -> str:
        calls.append(token)
        if failure is not None:
            raise failure
        assert end_date is not None
        return end_date

    monkeypatch.setattr(publisher_dates, "read_content_end_date", lambda cfg, token: _read(token))
    return calls


def test_the_publisher_answer_is_parsed_from_the_apis_own_shape(tmp_path, monkeypatch):
    """The parser reads data.metadata.content_date_range.end_date (and nothing else)."""
    monkeypatch.setattr(publisher_dates, "_default_get", lambda cfg, url: _answer(PUBLISHER_END))
    assert publisher_dates.read_content_end_date(_cfg(tmp_path), "v20261004") == PUBLISHER_END


def test_the_metadata_url_names_the_configured_api_and_dataset(tmp_path):
    cfg = _cfg(tmp_path)
    assert publisher_dates.metadata_url(cfg, "v20261004") == (
        "https://data-api.globalforestwatch.org/dataset/gfw_integrated_alerts/v20261004"
    )
    cfg.datasets.upstream.publisher_api_base_url = "https://example.test/api/"
    cfg.datasets.upstream.publisher_dataset_id = "some_other_dataset"
    assert publisher_dates.metadata_url(cfg, "v20261007") == (
        "https://example.test/api/dataset/some_other_dataset/v20261007"
    )


def test_a_transport_failure_gives_the_version_name_date_and_is_not_cached(tmp_path):
    """An HTTP/transport error propagates out of the reader (named); the tier then answers with the date in the
    version name, never a crash, and caches nothing, so a later real answer still wins."""
    cfg = _cfg(tmp_path)

    def _boom(url):
        raise OSError("503 Service Unavailable")

    with pytest.raises(OSError):
        publisher_dates.read_content_end_date(cfg, "v20261004", get=_boom)
    with pytest.warns(RuntimeWarning, match="could not be read"):
        assert publisher_dates.declared_end_date(cfg, INT_DIST_URI, read=lambda tok: _boom("u")) == "2026-10-04"
    assert publisher_dates._load_cache(cfg) == {}      # a failure is never cached as an answer


def test_a_malformed_answer_is_a_named_failure(tmp_path):
    with pytest.raises(publisher_dates.PublisherReadFailed) as exc:
        publisher_dates._parse_end_date(b'{"data": {"metadata": {}}}')
    assert exc.value.cause == "content_date_range_absent"
    with pytest.raises(publisher_dates.PublisherReadFailed) as exc:
        publisher_dates._parse_end_date(b"<html>not json</html>")
    assert exc.value.cause == "metadata_unreadable"


def test_the_publisher_date_is_the_coverage_end_when_nothing_else_declares_it(tmp_path, monkeypatch):
    """No manifest and no store attrs: tier 2.5 supplies the run's coverage date."""
    calls = _inject(monkeypatch, end_date=PUBLISHER_END)
    meta = read_dataset_meta({"int_dist_zarr": _no_attrs_store()}, cfg=_cfg(tmp_path))
    assert meta["derived_stamp"] == PUBLISHER_END
    assert calls == ["v20261004"]


def test_no_version_token_skips_the_publisher(tmp_path, monkeypatch):
    """No version in the store URI: no request, no guessed date; the open window ends at the run date."""
    calls = _inject(monkeypatch, end_date=PUBLISHER_END)
    with pytest.warns(RuntimeWarning, match="max_alert_day"):
        meta = read_dataset_meta({"int_dist_zarr": _no_attrs_store()},
                                 cfg=_cfg(tmp_path, uri=None))
    assert meta["derived_stamp"] is None
    assert calls == []


def test_publisher_read_failure_warns_and_ends_at_the_version_name_date(tmp_path, monkeypatch):
    """A named read failure is loud and ends the open window at the date in the version name, never the run date."""
    _inject(monkeypatch, failure=publisher_dates.PublisherReadFailed("probe_timed_out"))
    with pytest.warns(RuntimeWarning) as rec:
        meta = read_dataset_meta({"int_dist_zarr": _no_attrs_store()}, cfg=_cfg(tmp_path))
    msg = " ".join(str(w.message) for w in rec)
    assert "probe_timed_out" in msg and "version name" in msg
    assert meta["derived_stamp"] == "2026-10-04"

    w = resolve_alerts_window(AnalysisConfig(), meta["derived_floor"], meta["derived_stamp"],
                              today="2026-12-07")
    assert (w["end_date"], w["end_mode"]) == ("2026-10-04", "open")


def test_the_manifest_override_does_not_ask_the_publisher(tmp_path, monkeypatch):
    """The operator's declared constant is authoritative: the publisher is not even asked."""
    calls = _inject(monkeypatch, end_date=PUBLISHER_END)
    meta = read_dataset_meta({"int_dist_zarr": _no_attrs_store()},
                             cfg=_cfg(tmp_path, declared={"max_alert_day": OLD_MAX_DAY}))
    assert meta["derived_stamp"] == "2026-06-30"
    assert calls == []


def test_a_store_attribute_beats_the_publisher_date(tmp_path, monkeypatch):
    """The store's own declared maximum is higher in the chain than the publisher's answer."""
    calls = _inject(monkeypatch, end_date=PUBLISHER_END)
    ds = _no_attrs_store()
    ds.alert_date.attrs["STATISTICS_MAXIMUM"] = OLD_MAX_DAY
    meta = read_dataset_meta({"int_dist_zarr": ds}, cfg=_cfg(tmp_path))
    assert meta["derived_stamp"] == "2026-06-30"
    assert calls == []


def test_the_version_token_is_the_stores_own_name():
    assert publisher_dates.version_token(INT_DIST_URI) == "v20261004"
    assert publisher_dates.version_token("s3://b/v20260708/intdist.v20261004.zarr") == "v20261004"
    assert publisher_dates.version_token("/mnt/e/datasets/v3/intdist_date_conf.zarr") is None
    assert publisher_dates.version_token("") is None
    assert publisher_dates.version_token(None) is None


def test_a_publisher_date_later_than_the_version_token_is_clamped_to_the_token(tmp_path, monkeypatch):
    """A store cannot hold content newer than the version its name declares."""
    _inject(monkeypatch, end_date="2026-10-07")
    assert publisher_dates.declared_end_date(_cfg(tmp_path), INT_DIST_URI) == PUBLISHER_END


def test_the_publisher_answer_is_cached_per_version_token(tmp_path, monkeypatch):
    calls = _inject(monkeypatch, end_date=PUBLISHER_END)
    cfg = _cfg(tmp_path)
    assert publisher_dates.declared_end_date(cfg, INT_DIST_URI) == PUBLISHER_END
    assert publisher_dates.declared_end_date(cfg, INT_DIST_URI) == PUBLISHER_END
    assert calls == ["v20261004"]                     # looked up ONCE

    cache = publisher_dates.cache_path(cfg)
    assert cache.name == "publisher-version-dates.json"
    assert cache.parent == tmp_path
    assert json.loads(cache.read_text(encoding="utf-8"))["versions"]["v20261004"]["end_date"] == PUBLISHER_END


def test_a_cached_answer_survives_a_later_outage(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, end_date=PUBLISHER_END)
    assert publisher_dates.declared_end_date(cfg, INT_DIST_URI) == PUBLISHER_END
    _inject(monkeypatch, failure=OSError("network down"))
    assert publisher_dates.declared_end_date(cfg, INT_DIST_URI) == PUBLISHER_END


def test_an_unreadable_cache_is_a_miss_not_an_error(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    cache = publisher_dates.cache_path(cfg)
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text("<not json>", encoding="utf-8")
    _inject(monkeypatch, end_date=PUBLISHER_END)
    assert publisher_dates.declared_end_date(cfg, INT_DIST_URI) == PUBLISHER_END
