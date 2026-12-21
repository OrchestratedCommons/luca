# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

import hashlib
import subprocess
from pathlib import Path
from typing import get_args

import pytest
import yaml
from pydantic import ValidationError

from app.api.routers import preflight
from app.config import AnalysisConfig, load_config
import app.runtime_settings as runtime_settings
from app.core.footprint import BYTES_PER_CELL, N_DATASETS


def _write_yaml(path: Path, payload: dict) -> None:
    path.write_text(yaml.safe_dump(payload), encoding="utf-8")


def _strict_config_payload(
    tmp_path: Path,
    *,
    memory_budget_gb: float = 1.5,
    overlay_path: str | None = None,
    max_cells_ceiling: int = 200000,
    grid_max_cells: int = 40000,
    output_path: str = "results.duckdb",
) -> dict:
    return {
        "datasets": {"uris": {}},
        "analysis": {
            "memory_budget_gb": memory_budget_gb,
            "grid_max_cells": grid_max_cells,
            "zoom_adaptive": {"max_cells_ceiling": max_cells_ceiling},
        },
        "runtime": {
            "overlay_path": overlay_path
            or str((tmp_path / "runtime-overlay.yaml").resolve()),
        },
        "security": {
            "secret_key_file": str((tmp_path / "secret.key").resolve()),
            "secret_store_dir": str((tmp_path / "secrets.d").resolve()),
        },
        "output": {"duckdb_path": output_path},
    }


def _layer(cfg, role: runtime_settings.LayerRole) -> runtime_settings.MemoryCapLayer:
    return next(layer for layer in cfg.runtime_resolution.layers if layer.role == role)


def test_resolution_carrier_populated_with_ordered_layers(tmp_path):
    cfg_path = tmp_path / "prod.yaml"
    _write_yaml(cfg_path, _strict_config_payload(tmp_path))

    cfg = load_config(str(cfg_path))
    resolution = cfg.runtime_resolution

    assert resolution is not None
    assert [layer.role for layer in resolution.layers] == [
        "field_default",
        "packaged_example",
        "operator_config",
        "runtime_overlay",
    ]
    assert len([layer for layer in resolution.layers if layer.winning]) == 1
    assert resolution.effective_gb == cfg.analysis.memory_budget_gb


@pytest.mark.parametrize(
    ("name", "writer", "expected"),
    [
        ("file_absent", None, ("file_absent", None, None)),
        (
            "unreadable",
            lambda p: p.mkdir(parents=True, exist_ok=True),
            ("rejected", "unreadable", None),
        ),
        (
            "unparseable",
            lambda p: p.write_text("analysis: [", encoding="utf-8"),
            ("rejected", "unparseable", None),
        ),
        (
            "empty_document",
            lambda p: p.write_text("", encoding="utf-8"),
            ("ignored", "empty_document", None),
        ),
        (
            "root_not_mapping",
            lambda p: p.write_text("- 1\n- 2\n", encoding="utf-8"),
            ("rejected", "root_not_mapping", None),
        ),
        (
            "key_absent",
            lambda p: p.write_text("analysis: {}\n", encoding="utf-8"),
            ("ignored", "key_absent", None),
        ),
        (
            "value_not_numeric_bool",
            lambda p: p.write_text("analysis:\n  memory_budget_gb: true\n", encoding="utf-8"),
            ("rejected", "value_not_numeric", None),
        ),
        (
            "value_not_finite",
            lambda p: p.write_text("analysis:\n  memory_budget_gb: .nan\n", encoding="utf-8"),
            ("rejected", "value_not_finite", None),
        ),
        (
            "value_out_of_range",
            lambda p: p.write_text("analysis:\n  memory_budget_gb: 0\n", encoding="utf-8"),
            ("rejected", "value_out_of_range", None),
        ),
        (
            "value_too_small_for_byte_budget",
            lambda p: p.write_text(
                "analysis:\n  memory_budget_gb: 0.000000000001\n",
                encoding="utf-8",
            ),
            ("rejected", "value_out_of_range", None),
        ),
        (
            "schema_violation",
            lambda p: p.write_text(
                "analysis:\n  memory_budget_gb: 8\nsecurity:\n  secret_store_dir: /tmp/pwned\n",
                encoding="utf-8",
            ),
            ("rejected", "schema_violation", None),
        ),
        (
            "supplied",
            lambda p: p.write_text("analysis:\n  memory_budget_gb: 8.0\n", encoding="utf-8"),
            ("supplied", None, 8.0),
        ),
    ],
)
def test_runtime_overlay_layer_states_are_distinct(tmp_path, name, writer, expected):
    overlay = tmp_path / "runtime-overlay.yaml"
    cfg_path = tmp_path / f"cfg-{name}.yaml"
    _write_yaml(
        cfg_path,
        _strict_config_payload(tmp_path, overlay_path=str(overlay.resolve())),
    )

    if writer is not None:
        writer(overlay)

    expected_state, expected_reason, expected_value = expected
    if expected_state == "rejected":
        with pytest.raises(ValueError, match=expected_reason or "runtime_overlay rejected"):
            load_config(str(cfg_path))
        return

    cfg = load_config(str(cfg_path))
    layer = _layer(cfg, "runtime_overlay")
    assert (layer.state, layer.reason, layer.value_gb) == expected


def test_runtime_overlay_invalid_utf8_is_classified_unreadable(tmp_path):
    overlay = tmp_path / "runtime-overlay.yaml"
    cfg_path = tmp_path / "cfg-invalid-utf8.yaml"
    _write_yaml(
        cfg_path,
        _strict_config_payload(tmp_path, overlay_path=str(overlay.resolve())),
    )

    overlay.write_bytes(b"\xff\xfe\xfa")
    with pytest.raises(ValueError, match="unreadable"):
        load_config(str(cfg_path))


def test_runtime_overlay_reasons_have_complete_fixture_coverage(tmp_path):
    overlay = tmp_path / "runtime-overlay.yaml"
    cfg_path = tmp_path / "cfg-reasons.yaml"
    _write_yaml(
        cfg_path,
        _strict_config_payload(tmp_path, overlay_path=str(overlay.resolve())),
    )

    fixtures = [
        (None, "file_absent", None),
        ("", "ignored", "empty_document"),
        ("analysis: [", "rejected", "unparseable"),
        ("- 1\n", "rejected", "root_not_mapping"),
        ("analysis: {}\n", "ignored", "key_absent"),
        ("analysis:\n  memory_budget_gb: true\n", "rejected", "value_not_numeric"),
        ("analysis:\n  memory_budget_gb: .nan\n", "rejected", "value_not_finite"),
        ("analysis:\n  memory_budget_gb: 0\n", "rejected", "value_out_of_range"),
        (
            "analysis:\n  memory_budget_gb: 8\nsecurity:\n  secret_store_dir: /tmp/pwned\n",
            "rejected",
            "schema_violation",
        ),
    ]

    seen: set[str] = {"unreadable"}
    overlay.mkdir(parents=True, exist_ok=True)
    with pytest.raises(ValueError, match="unreadable"):
        load_config(str(cfg_path))
    overlay.rmdir()

    for content, state, reason in fixtures:
        if overlay.exists():
            if overlay.is_dir():
                overlay.rmdir()
            else:
                overlay.unlink()
        if content is not None:
            overlay.write_text(content, encoding="utf-8")

        if state == "rejected":
            with pytest.raises(ValueError, match=reason or "runtime_overlay rejected"):
                load_config(str(cfg_path))
        else:
            cfg = load_config(str(cfg_path))
            layer = _layer(cfg, "runtime_overlay")
            assert layer.state == state
            assert layer.reason == reason
        if reason is not None:
            seen.add(reason)

    assert seen == set(get_args(runtime_settings.LayerReason))


def test_paths_are_resolved_and_packaged_example_not_consulted_on_strict_branch(tmp_path):
    cfg_path = tmp_path / "prod.yaml"
    _write_yaml(cfg_path, _strict_config_payload(tmp_path))

    cfg = load_config(str(cfg_path))

    packaged = _layer(cfg, "packaged_example")
    operator = _layer(cfg, "operator_config")
    runtime_overlay = _layer(cfg, "runtime_overlay")

    assert packaged.state == "not_consulted"
    assert operator.path == str(cfg_path.resolve())
    assert runtime_overlay.path == str((tmp_path / "runtime-overlay.yaml").resolve())


def test_overridden_layers_excludes_field_default_and_preserves_order(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)

    overlay_path = tmp_path / "runtime-overlay.yaml"
    example_payload = _strict_config_payload(
        tmp_path,
        memory_budget_gb=1.5,
        overlay_path=str(overlay_path.resolve()),
    )
    config_payload = _strict_config_payload(
        tmp_path,
        memory_budget_gb=3.0,
        overlay_path=str(overlay_path.resolve()),
    )

    _write_yaml(tmp_path / "config.example.yaml", example_payload)
    _write_yaml(tmp_path / "config.yaml", config_payload)
    overlay_path.write_text("analysis:\n  memory_budget_gb: 8.0\n", encoding="utf-8")

    cfg = load_config("config.yaml")
    resolution = cfg.runtime_resolution

    assert [layer.role for layer in resolution.layers] == [
        "field_default",
        "packaged_example",
        "operator_config",
        "runtime_overlay",
    ]
    assert resolution.overridden_layers == ["packaged_example", "operator_config"]


def test_overlay_schema_violation_rejects_whole_overlay(tmp_path):
    overlay = tmp_path / "runtime-overlay.yaml"
    cfg_path = tmp_path / "prod.yaml"

    payload = _strict_config_payload(
        tmp_path,
        overlay_path=str(overlay.resolve()),
    )
    _write_yaml(cfg_path, payload)

    overlay.write_text(
        "analysis:\n  memory_budget_gb: 8.0\n"
        "security:\n  secret_store_dir: /tmp/pwned\n"
        "output:\n  duckdb_path: /tmp/pwned.duckdb\n",
        encoding="utf-8",
    )

    with pytest.raises(ValueError, match="schema_violation"):
        load_config(str(cfg_path))


@pytest.mark.parametrize(
    "overlay_path_factory",
    [
        lambda base: str(base / "prod.yaml"),
        lambda base: str(base / "config.example.yaml"),
        lambda base: str(base / "secret.key"),
        lambda base: str(base / "secrets.d" / "runtime-overlay.yaml"),
        lambda base: str(base),
    ],
)
def test_overlay_path_collision_guard(tmp_path, monkeypatch, overlay_path_factory):
    monkeypatch.chdir(tmp_path)
    prod = tmp_path / "prod.yaml"

    _write_yaml(tmp_path / "config.example.yaml", _strict_config_payload(tmp_path))

    payload = _strict_config_payload(
        tmp_path,
        overlay_path=overlay_path_factory(tmp_path),
    )
    _write_yaml(prod, payload)

    before = hashlib.sha256(prod.read_bytes()).hexdigest()
    with pytest.raises(ValueError, match="runtime.overlay_path collision"):
        load_config(str(prod))
    after = hashlib.sha256(prod.read_bytes()).hexdigest()
    assert before == after


def test_overlay_path_parent_directory_must_exist_for_operator_path(tmp_path):
    cfg_path = tmp_path / "prod.yaml"
    missing_parent = tmp_path / "missing-parent"
    overlay_path = missing_parent / "runtime-overlay.yaml"
    _write_yaml(
        cfg_path,
        _strict_config_payload(tmp_path, overlay_path=str(overlay_path.resolve())),
    )

    with pytest.raises(ValueError, match="parent directory must exist"):
        load_config(str(cfg_path))


def test_default_overlay_path_allows_missing_parent(tmp_path):
    cfg_path = tmp_path / "prod.yaml"
    payload = {
        "datasets": {"uris": {}},
        "analysis": {"memory_budget_gb": 1.5},
        "security": {
            "secret_key_file": str((tmp_path / "secret.key").resolve()),
            "secret_store_dir": str((tmp_path / "secrets.d").resolve()),
        },
    }
    _write_yaml(cfg_path, payload)

    cfg = load_config(str(cfg_path))
    assert cfg.runtime.overlay_path == "./data/runtime-overlay.yaml"


def test_overlay_collision_uses_config_dir_for_relative_targets(tmp_path, monkeypatch):
    config_dir = tmp_path / "cfgdir"
    config_dir.mkdir(parents=True, exist_ok=True)
    (config_dir / "secrets.d").mkdir(parents=True, exist_ok=True)

    cfg_path = config_dir / "prod.yaml"
    payload = {
        "datasets": {"uris": {}},
        "analysis": {"memory_budget_gb": 1.5},
        "runtime": {
            "overlay_path": str((config_dir / "secrets.d" / "runtime-overlay.yaml").resolve())
        },
        "security": {
            "secret_key_file": "./secret.key",
            "secret_store_dir": "./secrets.d",
        },
    }
    _write_yaml(cfg_path, payload)

    monkeypatch.chdir(tmp_path)
    with pytest.raises(ValueError, match="runtime.overlay_path collision"):
        load_config(str(cfg_path))


def test_non_finite_memory_budget_rejected_by_shared_validator():
    with pytest.raises(ValidationError, match="value_not_finite"):
        AnalysisConfig(memory_budget_gb=float("nan"))
    with pytest.raises(ValidationError, match="value_not_finite"):
        AnalysisConfig(memory_budget_gb=float("inf"))
    with pytest.raises(ValidationError, match="value_out_of_range"):
        AnalysisConfig(memory_budget_gb=1e-12)

    with pytest.raises(ValueError):
        int(float("nan") * 1024**3)


def test_probe_host_limit_cgroup_v2_nested_uses_tightest_ancestor(tmp_path):
    cgroup_root = tmp_path / "sysfs"
    proc_file = tmp_path / "proc-self-cgroup"

    leaf = cgroup_root / "a" / "b"
    leaf.mkdir(parents=True, exist_ok=True)
    (leaf / "memory.max").write_text("8589934592\n", encoding="utf-8")
    ((cgroup_root / "a") / "memory.max").write_text("2147483648\n", encoding="utf-8")
    (cgroup_root / "memory.max").write_text("max\n", encoding="utf-8")
    proc_file.write_text("0::/a/b\n", encoding="utf-8")

    result = runtime_settings.probe_host_memory_limit(
        cgroup_root=cgroup_root,
        proc_self_cgroup_path=proc_file,
    )

    assert result.state == "detected"
    assert result.probe == "cgroup_v2"
    assert result.value_gb == pytest.approx(2.0)
    assert result.source_path == str((cgroup_root / "a" / "memory.max").resolve())


def test_probe_host_limit_cgroup_v2_all_max_reports_unknown(tmp_path):
    cgroup_root = tmp_path / "sysfs"
    proc_file = tmp_path / "proc-self-cgroup"

    leaf = cgroup_root / "a" / "b"
    leaf.mkdir(parents=True, exist_ok=True)
    (leaf / "memory.max").write_text("max\n", encoding="utf-8")
    ((cgroup_root / "a") / "memory.max").write_text("max\n", encoding="utf-8")
    (cgroup_root / "memory.max").write_text("max\n", encoding="utf-8")
    proc_file.write_text("0::/a/b\n", encoding="utf-8")

    result = runtime_settings.probe_host_memory_limit(
        cgroup_root=cgroup_root,
        proc_self_cgroup_path=proc_file,
    )

    assert result.state == "cannot_determine"
    assert result.probe is None


@pytest.mark.parametrize("sentinel", [9223372036854771712, 9223372036854775807])
def test_probe_host_limit_cgroup_v1_unlimited_sentinel_reports_unknown(tmp_path, sentinel):
    cgroup_root = tmp_path / "sysfs"
    proc_file = tmp_path / "proc-self-cgroup"

    (cgroup_root / "memory").mkdir(parents=True, exist_ok=True)
    (cgroup_root / "memory" / "memory.limit_in_bytes").write_text(
        f"{sentinel}\n",
        encoding="utf-8",
    )
    proc_file.write_text("1:name=systemd:/\n", encoding="utf-8")

    result = runtime_settings.probe_host_memory_limit(
        cgroup_root=cgroup_root,
        proc_self_cgroup_path=proc_file,
    )

    assert result.state == "cannot_determine"
    assert result.value_gb is None


def test_probe_host_limit_missing_files_never_raises(tmp_path):
    result = runtime_settings.probe_host_memory_limit(
        cgroup_root=tmp_path / "missing-sysfs",
        proc_self_cgroup_path=tmp_path / "missing-proc",
    )
    assert result.state == "cannot_determine"


def test_cells_resolution_uses_imported_constants_and_ceiling_term_is_definitional(tmp_path):
    """Two properties:

    1. The resolution uses the IMPORTED analysis denominator (BYTES_PER_CELL x N_DATASETS)
       — the denominator stays imported, never hardcoded.
    2. `ceiling_term == "max_cells"` iff `ceiling < memory_headroom` — STRICT `<`, with the
       equality row proving the boundary and a `native_render`-wins row as the negative control.

    There is no boolean `ceiling_binding`; it is never asserted here.
    """
    parent_bytes = int(1.5 * 1024**3)
    # Imported-constants affordable: the analysis SHARE over the IMPORTED denominator.
    affordable = int(parent_bytes * 0.75) // (BYTES_PER_CELL * N_DATASETS)
    render_bound = int(int(parent_bytes * 0.25) // runtime_settings.BYTES_PER_RENDER_CELL)
    memory_headroom = min(affordable, render_bound)

    cfg_path = tmp_path / "prod.yaml"
    _write_yaml(
        cfg_path,
        _strict_config_payload(
            tmp_path,
            memory_budget_gb=1.5,
            max_cells_ceiling=memory_headroom,  # equality row: ceiling == memory_headroom
            grid_max_cells=min(40000, memory_headroom),
        ),
    )

    cfg = load_config(str(cfg_path))
    cells = cfg.runtime_resolution.cells

    # Property 1 — imported constants, share-derived.
    assert cells.affordable == affordable
    assert cells.render_bound == render_bound
    assert cells.memory_headroom == memory_headroom
    assert cells.ceiling == memory_headroom
    # The equality row: at the boundary the tie order gives the MEMORY term precedence,
    # so ceiling_term is native_render (render_bound < affordable), NOT max_cells — the
    # strictness of the definitional criterion is proven, not assumed.
    assert cells.ceiling_term == "native_render"

    cfg2_path = tmp_path / "prod2.yaml"
    _write_yaml(
        cfg2_path,
        _strict_config_payload(
            tmp_path,
            memory_budget_gb=1.5,
            max_cells_ceiling=123456,
        ),
    )
    cfg2 = load_config(str(cfg2_path))
    assert cfg2.runtime_resolution.cells.ceiling == 123456

    # ── Property 2 — the definitional matrix. Over (parent, shares, ceiling)
    # triples, ceiling_term == "max_cells" iff ceiling < memory_headroom (STRICT), it
    # equals tightest()'s term on the same inputs, and each of the three terms wins at
    # least once. The matrix MUST include the equality row and the native_render-wins
    # row so the boundary and the negative control are proven rather than assumed.
    def _resolved(parent_gb, aws, nr, ceiling):
        return runtime_settings.resolve_cells(
            effective_bytes=int(parent_gb * 1024**3),
            analysis_working_set=aws,
            native_render=nr,
            zoom_cells_ceiling=ceiling,
        )

    # shipped shares: affordable=50,331,648, render_bound=2,073,394, headroom=2,073,394
    rows = [
        # (parent_gb, aws, nr, ceiling, expected_term, note)
        (1.5, 0.75, 0.25, 200000, "max_cells", "shipped ceiling under headroom"),
        (1.5, 0.75, 0.25, 2073394, "native_render", "equality row: ceiling == headroom (STRICT <)"),
        (1.5, 0.75, 0.25, 5000000, "native_render", "B1 negative control: OLD predicate True here"),
        (1.5, 0.01, 0.99, 1000000, "analysis_working_set", "affordable is the tightest bound"),
    ]
    for parent_gb, aws, nr, ceiling, expected, note in rows:
        cells_r = _resolved(parent_gb, aws, nr, ceiling)
        # STRICT-< definitional criterion.
        assert (cells_r.ceiling_term == "max_cells") == (ceiling < cells_r.memory_headroom), (
            f"row ({parent_gb}, {aws}, {nr}, {ceiling}): {note}"
        )
        # ceiling_term is tightest()'s term on the same inputs.
        _value, _term = runtime_settings.tightest(
            {
                "analysis_working_set": cells_r.affordable,
                "native_render": cells_r.render_bound,
                "max_cells": cells_r.ceiling,
            }
        )
        assert cells_r.ceiling_term == _term
        assert cells_r.ceiling_term == expected, note
        # The clamp is total: effective_ceiling is always the tightest value.
        assert cells_r.effective_ceiling == min(cells_r.ceiling, cells_r.memory_headroom)

    # The counterexample is a PROVEN row, not an asserted-away one: a predicate
    # (`affordable_unshared >= ceiling` over the UNSHARED parent) is TRUE at
    # ceiling=5,000,000 while ceiling_term is native_render, so a matrix built only around
    # shipped defaults would have gone green and certified a false proposition.
    affordable_old = int(1.5 * 1024**3) // (BYTES_PER_CELL * N_DATASETS)  # 67,108,864
    assert affordable_old >= 5000000  # the predicate is True there
    assert _resolved(1.5, 0.75, 0.25, 5000000).ceiling_term == "native_render"


@pytest.mark.parametrize("cap", [1.5, 0.00001, 3.14, 64.0])
def test_effective_bytes_matches_live_budget_expression(tmp_path, cap):
    cfg_path = tmp_path / f"cfg-{cap}.yaml"
    _write_yaml(cfg_path, _strict_config_payload(tmp_path, memory_budget_gb=cap))

    cfg = load_config(str(cfg_path))
    resolution = cfg.runtime_resolution

    assert resolution.effective_bytes == preflight._budget_bytes(cfg)
    assert resolution.effective_bytes == int(cap * 1024**3)


def test_default_overlay_path_is_git_ignored_and_repo_config_yaml_unchanged(tmp_path):
    repo_root = Path(__file__).resolve().parents[2]
    config_yaml = repo_root / "config.yaml"

    before_exists = config_yaml.exists()
    before_hash = hashlib.sha256(config_yaml.read_bytes()).hexdigest() if before_exists else None

    cfg_path = tmp_path / "prod.yaml"
    payload = _strict_config_payload(tmp_path, overlay_path="./data/runtime-overlay.yaml")
    _write_yaml(cfg_path, payload)

    cfg = load_config(str(cfg_path))
    assert cfg.runtime.overlay_path == "./data/runtime-overlay.yaml"

    ignored = {line.strip() for line in (repo_root / ".gitignore").read_text(encoding="utf-8").splitlines()}
    assert cfg.runtime.overlay_path.startswith("./data/")
    assert ignored & {"data/", "/data/", "data", "**/runtime-overlay*.yaml", "runtime-overlay*.yaml"}, "data/ must be git-ignored"

    after_exists = config_yaml.exists()
    after_hash = hashlib.sha256(config_yaml.read_bytes()).hexdigest() if after_exists else None
    assert (before_exists, before_hash) == (after_exists, after_hash)


# =============================================================================
# tightest() is TOTAL; ties resolve in a fixed order
# (analysis_working_set ▸ native_render ▸ max_cells ▸ zoom_curve).
# =============================================================================

def test_tightest_returns_numerically_smallest():
    assert runtime_settings.tightest({"max_cells": 5, "native_render": 3, "analysis_working_set": 10}) == (3, "native_render")
    assert runtime_settings.tightest({"zoom_curve": 1, "max_cells": 100}) == (1, "zoom_curve")


def test_tightest_tie_resolves_analysis_working_set_over_native_render():
    # affordable == render_bound => analysis_working_set (earlier in the order).
    assert runtime_settings.tightest({"analysis_working_set": 100, "native_render": 100, "max_cells": 200}) == (100, "analysis_working_set")


def test_tightest_tie_resolves_native_render_over_max_cells():
    assert runtime_settings.tightest({"native_render": 100, "max_cells": 100, "zoom_curve": 200}) == (100, "native_render")


def test_tightest_tie_resolves_max_cells_over_zoom_curve():
    assert runtime_settings.tightest({"max_cells": 100, "zoom_curve": 100}) == (100, "max_cells")


def test_tightest_three_way_tie_resolves_analysis_working_set():
    assert runtime_settings.tightest(
        {"analysis_working_set": 50, "native_render": 50, "max_cells": 50, "zoom_curve": 50}
    ) == (50, "analysis_working_set")


def test_tightest_requires_at_least_one_candidate():
    with pytest.raises(ValueError, match="at least one"):
        runtime_settings.tightest({})
