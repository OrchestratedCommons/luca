# SPDX-License-Identifier: Apache-2.0

"""Tests for memory-share validation at config load.

Shares summing above 1.0 are refused at config load, the message naming the
offending total and the three values; AppConfig construction itself fails.
A zero or sub-floor active share is also refused at load, so
`render_budget_bytes == 0` and `binding_cells == 0` are unrepresentable rather than
detected at request time. Both checks bind; `reserve = 0.0` stays legal.
"""

from __future__ import annotations

from pathlib import Path

import pytest
import yaml
from pydantic import ValidationError

from app.config import AnalysisConfig, MemorySharesConfig, load_config
import app.runtime_settings as runtime_settings


def _write_yaml(path: Path, payload: dict) -> None:
    path.write_text(yaml.safe_dump(payload), encoding="utf-8")


def _strict_config_payload(
    tmp_path: Path,
    *,
    memory_budget_gb: float = 1.5,
    shares: dict | None = None,
    overlay_path: str | None = None,
    max_cells_ceiling: int = 200000,
    grid_max_cells: int = 40000,
) -> dict:
    analysis: dict = {
        "memory_budget_gb": memory_budget_gb,
        "grid_max_cells": grid_max_cells,
        "zoom_adaptive": {"max_cells_ceiling": max_cells_ceiling},
    }
    if shares is not None:
        analysis["memory_shares"] = shares
    return {
        "datasets": {"uris": {}},
        "analysis": analysis,
        "runtime": {
            "overlay_path": overlay_path
            or str((tmp_path / "runtime-overlay.yaml").resolve()),
        },
        "security": {
            "secret_key_file": str((tmp_path / "secret.key").resolve()),
            "secret_store_dir": str((tmp_path / "secrets.d").resolve()),
        },
        "output": {"duckdb_path": "results.duckdb"},
    }


# ── Over-committed shares are REFUSED AT CONFIG LOAD ───────────────────────────

def test_shares_summing_above_one_are_refused_at_config_load(tmp_path):
    cfg_path = tmp_path / "prod.yaml"
    _write_yaml(
        cfg_path,
        _strict_config_payload(tmp_path, shares={"analysis_working_set": 0.75, "native_render": 0.45, "reserve": 0.10}),
    )

    with pytest.raises(ValidationError) as exc:
        load_config(str(cfg_path))
    message = str(exc.value)
    # The message names the offending total AND the three values.
    assert "1.30" in message
    assert "analysis_working_set=0.75" in message
    assert "native_render=0.45" in message
    assert "reserve=0.1" in message


def test_shares_model_directly_refused_above_one():
    with pytest.raises(ValidationError, match="exceeds 1.0"):
        MemorySharesConfig(analysis_working_set=0.75, native_render=0.45, reserve=0.10)


def test_negative_control_shipped_shares_load_clean(tmp_path):
    """Negative control: 0.75/0.25/0.0 loads clean."""
    cfg_path = tmp_path / "prod.yaml"
    _write_yaml(
        cfg_path,
        _strict_config_payload(tmp_path, shares={"analysis_working_set": 0.75, "native_render": 0.25, "reserve": 0.0}),
    )
    cfg = load_config(str(cfg_path))
    assert cfg.analysis.memory_shares.analysis_working_set == 0.75
    assert cfg.analysis.memory_shares.native_render == 0.25
    assert cfg.analysis.memory_shares.reserve == 0.0


# ── A zero/sub-floor ACTIVE share is UNREPRESENTABLE ───────────────────────────

def test_zero_native_render_share_is_refused_at_config_load(tmp_path):
    """A config that a sum-only validator would accept
    ({analysis_working_set: 1.0, native_render: 0.0, reserve: 0.0} — all in [0,1], sum 1.0)
    is refused at load with the field, the offending value and the floor 0.01 named."""
    cfg_path = tmp_path / "prod.yaml"
    _write_yaml(
        cfg_path,
        _strict_config_payload(tmp_path, shares={"analysis_working_set": 1.0, "native_render": 0.0, "reserve": 0.0}),
    )

    with pytest.raises(ValidationError) as exc:
        load_config(str(cfg_path))
    message = str(exc.value)
    assert "native_render" in message
    assert "0.0" in message
    assert "0.01" in message


def test_zero_analysis_working_set_share_is_refused(tmp_path):
    cfg_path = tmp_path / "prod.yaml"
    _write_yaml(
        cfg_path,
        _strict_config_payload(tmp_path, shares={"analysis_working_set": 0.0, "native_render": 1.0, "reserve": 0.0}),
    )
    with pytest.raises(ValidationError, match="analysis_working_set"):
        load_config(str(cfg_path))


def test_reserve_zero_stays_legal():
    """Positive control: `reserve` KEEPS 0.0 as legal and is EXCLUDED from the
    floor (it is a named slot, not an active subsidiary)."""
    shares = MemorySharesConfig(analysis_working_set=0.75, native_render=0.25, reserve=0.0)
    assert shares.reserve == 0.0
    # A reserve that drops an active share below the floor is still refused — the floor is
    # on the ACTIVE shares, never satisfied by shaving the reserve.
    with pytest.raises(ValidationError, match="below the minimum active share"):
        MemorySharesConfig(analysis_working_set=0.75, native_render=0.005, reserve=0.245)


def test_tiny_parent_affording_less_than_one_render_cell_is_refused(tmp_path):
    """The share-level floor misses this case: a legal parent of a few
    hundred bytes with legal 0.01+ shares still yields render_budget_bytes == 0, so the
    derived refusal (not the share-level floor) is what rejects it."""
    cfg_path = tmp_path / "prod.yaml"
    # 1e-8 GB ~= 10 bytes; int(10 x 0.25) = 2 < BYTES_PER_RENDER_CELL (194.2).
    _write_yaml(cfg_path, _strict_config_payload(tmp_path, memory_budget_gb=1e-8))
    with pytest.raises(ValidationError) as exc:
        load_config(str(cfg_path))
    message = str(exc.value)
    assert "BYTES_PER_RENDER_CELL" in message or "fewer than one render cell" in message


def test_tiny_parent_affording_less_than_one_analysis_cell_is_refused(tmp_path):
    cfg_path = tmp_path / "prod.yaml"
    # The analysis check binds analysis_working_set against _cells_denominator (24) WITHOUT
    # the native_render check firing: parent 1e-6 GB = 1073 bytes, aws 0.01 => int(1073 x
    # 0.01) = 10 < 24 (fires), nr 0.99 => int(1073 x 0.99) = 1062 >= 194.2 (passes).
    _write_yaml(
        cfg_path,
        _strict_config_payload(
            tmp_path,
            memory_budget_gb=1e-6,
            shares={"analysis_working_set": 0.01, "native_render": 0.99, "reserve": 0.0},
        ),
    )
    with pytest.raises(ValidationError) as exc:
        load_config(str(cfg_path))
    message = str(exc.value)
    assert "analysis cell" in message


def test_render_budget_and_binding_cells_always_positive_for_loadable_config():
    """The invariant the refusal buys: over the loadable-config population,
    render_budget_bytes > 0 and binding_cells > 0 cannot be reached false."""
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        # A family of loadable (parent, shares) pairs — including the floor-adjacent ones.
        for parent_gb, aws, nr, reserve in [
            (1.5, 0.75, 0.25, 0.0),      # shipped
            (4.0, 0.5, 0.5, 0.0),
            (0.001, 0.5, 0.5, 0.0),      # 0.001 GB = 1,073,741 bytes — above both checks
            (0.75, 0.01, 0.99, 0.0),     # native_render at the share floor (0.01)
        ]:
            shares = MemorySharesConfig(analysis_working_set=aws, native_render=nr, reserve=reserve)
            cells = runtime_settings.resolve_cells(
                effective_bytes=int(parent_gb * 1024**3),
                analysis_working_set=shares.analysis_working_set,
                native_render=shares.native_render,
                zoom_cells_ceiling=200000,
            )
            assert cells.render_budget_bytes > 0, (parent_gb, aws, nr, reserve)
            assert cells.render_bound > 0, (parent_gb, aws, nr, reserve)
            assert cells.memory_headroom > 0, (parent_gb, aws, nr, reserve)


# ── memory_headroom == min(affordable, render_bound); budget_bytes is NOT
#    the render bound ─────────────────────────────────────────────────────────

def test_render_bound_is_2m_not_8m_and_budget_bytes_is_not_the_render_bound(tmp_path):
    cfg_path = tmp_path / "prod.yaml"
    _write_yaml(cfg_path, _strict_config_payload(tmp_path, memory_budget_gb=1.5))

    cfg = load_config(str(cfg_path))
    cells = cfg.runtime_resolution.cells
    # budget_bytes (the ANALYSIS parent, 1.5 GiB) must NOT be read as the render bound:
    # 1.5 GiB / 194.2 B ~= 8.3M cells would be a 4x over-bound.
    budget_bytes = int(1.5 * 1024**3)
    assert cells.render_budget_bytes != budget_bytes
    # render_bound is ~2.073M, NOT ~8.3M.
    assert 2_000_000 <= cells.render_bound <= 2_100_000
    assert cells.memory_headroom == min(cells.affordable, cells.render_bound)
