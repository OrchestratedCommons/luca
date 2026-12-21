# SPDX-License-Identifier: Apache-2.0
"""Tests for the `configured` flag of local data sources: True, False or None (unknown).

A failure to read the source configuration is reported as unknown, never as unset."""
from __future__ import annotations

import pytest
import yaml

from app.api import local_data_versions
from app.config import load_config
from app.core import sourceconfig
from tests.api.test_api_settings_local_data import ALERTS, DRIVERS, _config_payload


def _cfg(tmp_path, *, drop: str | None = None):
    payload = _config_payload(tmp_path, drivers_source=str(tmp_path / "d"))
    if drop:
        del payload["datasets"]["uris"][drop]
    path = tmp_path / "prod.yaml"
    path.write_text(yaml.safe_dump(payload))
    return load_config(str(path))


def test_configured_true_and_unset_card_dataset_false(tmp_path):
    cfg = _cfg(tmp_path, drop=ALERTS)
    assert local_data_versions._configured(cfg, DRIVERS) is True
    assert local_data_versions._configured(cfg, ALERTS) is False


def test_configured_false_for_empty_location(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    monkeypatch.setattr(sourceconfig, "effective_source", lambda c, k: type("S", (), {"location": ""})())
    assert local_data_versions._configured(cfg, DRIVERS) is False


def test_configured_unknown_when_effective_source_raises(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)

    def boom(c, k):
        raise RuntimeError("registry unreadable")

    monkeypatch.setattr(sourceconfig, "effective_source", boom)
    assert local_data_versions._configured(cfg, DRIVERS) is None
