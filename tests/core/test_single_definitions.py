# SPDX-License-Identifier: Apache-2.0

"""One definition each: the alert epoch, the hydrate file lock and the memory-update validation entry point."""

from __future__ import annotations

import ast
from datetime import date
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.core import datasets, engine, hydrate
from app.results import alerts_dates, seed
from app.runtime_settings_memory import MemoryUpdateRefused, plan_memory_update

pytestmark = pytest.mark.register

APP = Path(__file__).resolve().parents[2] / "app"


def _is_epoch_literal(node: ast.AST) -> bool:
    return (
        isinstance(node, ast.Call)
        and getattr(node.func, "id", getattr(node.func, "attr", "")) == "date"
        and [getattr(a, "value", None) for a in node.args] == [2014, 12, 31]
    )


def test_the_alert_epoch_literal_appears_once_in_the_app():
    holders = sorted(
        str(path.relative_to(APP))
        for path in APP.rglob("*.py")
        if any(_is_epoch_literal(node) for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))))
    )
    assert holders == ["results/alerts_dates.py"]


def test_every_epoch_name_is_the_same_object():
    assert alerts_dates.ALERTS_EPOCH == date(2014, 12, 31)
    assert datasets._ALERTS_EPOCH is alerts_dates.ALERTS_EPOCH
    assert engine._ALERTS_EPOCH is alerts_dates.ALERTS_EPOCH
    assert seed.ALERTS_EPOCH is alerts_dates.ALERTS_EPOCH


def test_hydrate_reads_no_test_environment_and_locks_with_flock(monkeypatch, tmp_path):
    source = (APP / "core" / "hydrate.py").read_text(encoding="utf-8")
    assert "LUC_ANALYTICS_HYDRATE_" not in source
    assert "os.environ" not in source
    assert "os.getenv" not in source

    calls = []
    monkeypatch.setattr(hydrate.fcntl, "flock", lambda fd, op: calls.append(op))
    for lock_path in (tmp_path / f".{hydrate.MANIFEST_NAME}.lock", tmp_path / "chunk.publish.lock"):
        calls.clear()
        with hydrate._file_lock(lock_path):
            pass
        assert calls == [hydrate.fcntl.LOCK_EX, hydrate.fcntl.LOCK_UN]


def test_memory_update_with_nothing_supplied_or_both_reserve_forms_is_refused():
    body = dict(memory_budget_gb=None, max_cells_native=None, host_limit_gb=None, os_reserve_gb=None,
                clear_host_limit=False, clear_os_reserve=False)
    cfg = SimpleNamespace(runtime_resolution=None)
    with pytest.raises(MemoryUpdateRefused) as empty:
        plan_memory_update(SimpleNamespace(**body), cfg)
    assert (empty.value.status, empty.value.detail) == (422, "nothing to update")
    with pytest.raises(MemoryUpdateRefused) as both:
        plan_memory_update(SimpleNamespace(**{**body, "os_reserve_gb": 1.0, "clear_os_reserve": True}), cfg)
    assert both.value.status == 422 and "exclusive" in both.value.detail
    with pytest.raises(MemoryUpdateRefused) as unresolved:
        plan_memory_update(SimpleNamespace(**{**body, "memory_budget_gb": 2.0}), cfg)
    assert unresolved.value.status == 500
