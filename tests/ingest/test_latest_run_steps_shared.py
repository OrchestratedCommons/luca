# SPDX-License-Identifier: Apache-2.0
"""The two Latest run steps - pinning the run's editions and advancing Settings after a successful list read -
are shared by the Run again path and the New List door, so the two doors cannot drift apart.
"""

from __future__ import annotations

import ast
import pathlib

from app.core import upstream
from app.ingest import rerun


def _setup(monkeypatch, kind: str) -> None:
    monkeypatch.setattr(rerun, "run_setup", lambda cfg: {"kind": kind, "name": kind})


def test_a_advance_after_read_advances_under_latest_when_ok(monkeypatch):
    calls = []
    _setup(monkeypatch, "latest")
    monkeypatch.setattr(upstream, "advance_latest", lambda cfg: calls.append(cfg))
    cfg = object()
    rerun.advance_after_read(cfg, {"ok": True})
    assert calls == [cfg]


def test_b_advance_after_read_does_nothing_under_saved_setup(monkeypatch):
    calls = []
    _setup(monkeypatch, "saved")
    monkeypatch.setattr(upstream, "advance_latest", lambda cfg: calls.append(cfg))
    rerun.advance_after_read(object(), {"ok": True})
    assert calls == []


def test_c_advance_after_read_does_nothing_when_read_failed(monkeypatch):
    calls = []
    _setup(monkeypatch, "latest")
    monkeypatch.setattr(upstream, "advance_latest", lambda cfg: calls.append(cfg))
    rerun.advance_after_read(object(), {"ok": False})
    assert calls == []


def test_d_advance_after_read_does_nothing_without_a_list_check(monkeypatch):
    calls = []
    _setup(monkeypatch, "latest")
    monkeypatch.setattr(upstream, "advance_latest", lambda cfg: calls.append(cfg))
    rerun.advance_after_read(object(), None)
    assert calls == []


def _called_attrs(source: str) -> set[str]:
    tree = ast.parse(source)
    out = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            func = node.func
            if isinstance(func, ast.Attribute):
                out.add(func.attr)
            elif isinstance(func, ast.Name):
                out.add(func.id)
    return out


def _function(tree: ast.AST, name: str) -> ast.FunctionDef:
    for node in ast.walk(tree):
        if isinstance(node, ast.FunctionDef) and node.name == name:
            return node
    raise AssertionError(f"function {name} not found")


def _rerun_references(source: str) -> set[str]:
    tree = ast.parse(source)
    out = set()
    for node in ast.walk(tree):
        if (isinstance(node, ast.Attribute) and isinstance(node.value, ast.Attribute)
                and node.value.attr == "rerun"):
            out.add(node.attr)
    return out


def test_e_both_doors_call_the_shared_steps_and_only_one_advance_call_exists():
    uploads_src = pathlib.Path("app/api/routers/uploads.py").read_text()
    rerun_src = pathlib.Path("app/ingest/rerun.py").read_text()
    uploads_refs = _rerun_references(uploads_src)
    assert "latest_run_config" in uploads_refs
    assert "advance_after_read" in uploads_refs

    tree = ast.parse(rerun_src)
    start_attrs = _called_attrs(ast.unparse(_function(tree, "start")))
    assert "latest_run_config" in start_attrs
    assert "advance_after_read" in start_attrs

    assert rerun_src.count("upstream.advance_latest(") == 1
    advance = _function(tree, "advance_after_read")
    advance_src = ast.get_source_segment(rerun_src, advance)
    assert advance_src is not None
    assert advance_src.count("upstream.advance_latest(") == 1
