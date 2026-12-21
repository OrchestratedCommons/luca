# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

from pathlib import Path

import pytest
import yaml

import app.config as app_config
import app.runtime_settings as runtime_settings
from app.api.routers import preflight
from app.config import load_config


def _write_yaml(path: Path, payload: dict) -> None:
    path.write_text(yaml.safe_dump(payload), encoding="utf-8")


def test_runtime_overlay_moves_live_preflight_budget(tmp_path):
    config_path = tmp_path / "prod.yaml"
    overlay_path = tmp_path / "runtime-overlay.yaml"

    payload = {
        "datasets": {"uris": {}},
        "analysis": {"memory_budget_gb": 1.5},
        "runtime": {"overlay_path": str(overlay_path.resolve())},
        "security": {
            "secret_key_file": str((tmp_path / "secret.key").resolve()),
            "secret_store_dir": str((tmp_path / "secrets.d").resolve()),
        },
    }
    _write_yaml(config_path, payload)

    bounds = (0.0, 0.0, 0.1, 0.1)

    cfg_base = load_config(str(config_path))
    resp_base = preflight._response_for_bounds(bounds, cfg_base)
    assert cfg_base.analysis.memory_budget_gb == 1.5
    assert resp_base.budget_bytes == int(1.5 * 1024**3)

    overlay_path.write_text("analysis:\n  memory_budget_gb: 0.00001\n", encoding="utf-8")
    cfg_tiny = load_config(str(config_path))
    resp_tiny = preflight._response_for_bounds(bounds, cfg_tiny)
    assert cfg_tiny.analysis.memory_budget_gb == 0.00001
    assert resp_tiny.budget_bytes == int(0.00001 * 1024**3)
    assert resp_tiny.state == "beyond"

    overlay_path.write_text("analysis:\n  memory_budget_gb: 64.0\n", encoding="utf-8")
    cfg_large = load_config(str(config_path))
    resp_large = preflight._response_for_bounds(bounds, cfg_large)
    assert cfg_large.analysis.memory_budget_gb == 64.0
    assert resp_large.budget_bytes == int(64.0 * 1024**3)
    assert resp_large.state == "within"


def test_default_branch_overlay_keeps_full_merged_config_and_resolution_consistent(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)

    overlay_path = tmp_path / "runtime-overlay.yaml"
    _write_yaml(
        tmp_path / "config.example.yaml",
        {
            "datasets": {"uris": {}},
            "analysis": {
                "memory_budget_gb": 1.5,
                "budget_near_fraction": 0.61,
                "zoom_adaptive": {"max_cells_ceiling": 234567},
            },
            "runtime": {"overlay_path": str(overlay_path.resolve())},
            "security": {
                "secret_key_file": str((tmp_path / "secret.key").resolve()),
                "secret_store_dir": str((tmp_path / "secrets.d").resolve()),
            },
            "output": {
                "duckdb_path": "example.duckdb",
                "csv_dir": "exports-from-example",
            },
        },
    )

    _write_yaml(
        tmp_path / "config.yaml",
        {
            "datasets": {"uris": {}},
            "runtime": {"overlay_path": str(overlay_path.resolve())},
            "output": {"duckdb_path": "override.duckdb"},
        },
    )

    overlay_path.write_text("analysis:\n  memory_budget_gb: 8.0\n", encoding="utf-8")

    cfg = load_config("config.yaml")
    resolution = cfg.runtime_resolution

    # Sibling case to the overlay projection path: preserve all non-memory fields
    # from the merged mapping while applying only analysis.memory_budget_gb.
    assert cfg.output.csv_dir == "exports-from-example"
    assert cfg.output.duckdb_path == "override.duckdb"
    assert cfg.analysis.budget_near_fraction == 0.61

    # Sibling case to the dual-object drift: returned cfg and attached resolution
    # must describe the same effective cap.
    assert cfg.analysis.memory_budget_gb == 8.0
    assert resolution.effective_source == "runtime_overlay"
    assert resolution.effective_gb == cfg.analysis.memory_budget_gb
    assert resolution.effective_bytes == preflight._budget_bytes(cfg)


def test_default_branch_rejects_non_mapping_example_root(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    (tmp_path / "config.example.yaml").write_text("- not\n- mapping\n", encoding="utf-8")
    _write_yaml(tmp_path / "config.yaml", {"datasets": {"uris": {}}})

    with pytest.raises(ValueError, match="config.example.yaml root must be a mapping"):
        load_config("config.yaml")


def test_default_branch_rejects_non_mapping_operator_root(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    _write_yaml(tmp_path / "config.example.yaml", {"datasets": {"uris": {}}})
    (tmp_path / "config.yaml").write_text("- not\n- mapping\n", encoding="utf-8")

    with pytest.raises(ValueError, match="config.yaml root must be a mapping"):
        load_config("config.yaml")


def test_missing_runtime_overlay_layer_fails_with_named_error(tmp_path, monkeypatch):
    config_path = tmp_path / "prod.yaml"
    overlay_path = tmp_path / "runtime-overlay.yaml"

    payload = {
        "datasets": {"uris": {}},
        "analysis": {"memory_budget_gb": 1.5},
        "runtime": {"overlay_path": str(overlay_path.resolve())},
        "security": {
            "secret_key_file": str((tmp_path / "secret.key").resolve()),
            "secret_store_dir": str((tmp_path / "secrets.d").resolve()),
        },
    }
    _write_yaml(config_path, payload)

    original = app_config.runtime_settings.resolve_memory_cap

    def _fake_resolution(**_kwargs):
        return runtime_settings.MemoryCapResolution(
            effective_gb=1.5,
            effective_bytes=int(1.5 * 1024**3),
            effective_source="operator_config",
            layers=[
                runtime_settings.MemoryCapLayer(
                    role="field_default",
                    path=None,
                    state="supplied",
                    reason=None,
                    value_gb=1.5,
                    contributes=True,
                    winning=False,
                ),
                runtime_settings.MemoryCapLayer(
                    role="packaged_example",
                    path=str((tmp_path / "config.example.yaml").resolve()),
                    state="not_consulted",
                    reason=None,
                    value_gb=None,
                    contributes=False,
                    winning=False,
                ),
                runtime_settings.MemoryCapLayer(
                    role="operator_config",
                    path=str(config_path.resolve()),
                    state="supplied",
                    reason=None,
                    value_gb=1.5,
                    contributes=True,
                    winning=True,
                ),
            ],
            overridden_layers=[],
            host_limit=runtime_settings.HostLimitResolution(
                state="cannot_determine",
                value_gb=None,
                probe=None,
                source_path=None,
            ),
            cap_vs_host="unknown",
            cells=runtime_settings.CellsResolution(
                affordable=1,
                analysis_budget_bytes=24,
                render_budget_bytes=200,
                render_bound=1,
                memory_headroom=1,
                ceiling=200000,
                effective_ceiling=1,
                ceiling_term="analysis_working_set",
            ),
        )

    monkeypatch.setattr(app_config.runtime_settings, "resolve_memory_cap", _fake_resolution)
    try:
        with pytest.raises(ValueError, match="missing runtime_overlay layer"):
            load_config(str(config_path))
    finally:
        monkeypatch.setattr(app_config.runtime_settings, "resolve_memory_cap", original)


def test_rejected_runtime_overlay_raises_like_other_rejected_layers(tmp_path):
    config_path = tmp_path / "prod.yaml"
    overlay_path = tmp_path / "runtime-overlay.yaml"

    payload = {
        "datasets": {"uris": {}},
        "analysis": {"memory_budget_gb": 1.5},
        "runtime": {"overlay_path": str(overlay_path.resolve())},
        "security": {
            "secret_key_file": str((tmp_path / "secret.key").resolve()),
            "secret_store_dir": str((tmp_path / "secrets.d").resolve()),
        },
    }
    _write_yaml(config_path, payload)

    overlay_path.write_text("analysis: [\n", encoding="utf-8")

    with pytest.raises(ValueError, match="runtime_overlay rejected"):
        load_config(str(config_path))
