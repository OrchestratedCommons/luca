# SPDX-License-Identifier: Apache-2.0

"""Tests for the single-location export refusal while analysis is unfinished.

An export of a location whose analysis has not finished is refused with a
structured, client-distinguishable error that carries no metric values; finished
locations and whole-list exports are unchanged.
"""

from __future__ import annotations
from app.results import dbconnect  # in-process opens share the app's configuration

import ast
import hashlib
import importlib
import inspect
import json
import math
import re
from pathlib import Path

import duckdb
import pytest
from click.testing import CliRunner
from fastapi.testclient import TestClient

from app import cli as cli_module
from app.api import deps
from app.config import AppConfig, DatasetConfig, OutputConfig
from app.results import export as export_module
from app.results import queries
from app.results.integrity import (
    DETAIL_ANALYSES,
    EXPORT_NOT_FINISHED,
    EXPORT_REMEDY,
    ExportBlocked,
    KNOWN_WIRE_STATUSES,
)
from app.results.seed import seed_synthetic
from app.results import attribution

YEARS = [2021, 2022, 2023, 2024, 2025]
AC5_GOLDEN_LINE = "Error: export_blocked: 1 offending object(s): 1:alerts:Requested. Remedy: narrow_to_complete"
# Re-pinned 2026-10-27 by the operator ruling that adds the standard `error_number` column beside `error_code`
# (and leads the explanation with that number): the post-2020 table this locks gains those cells. The digest is
# still over the whole table under the comment block, so any OTHER change to it still fails here.
AC6_GOLDEN_SHA256 = "64d26caa1c96f3e08cdacb3b302b1b87836da31d893ab33ec75144244a74df54"
_IDENTITY_FIELDS = frozenset({"location_id", "load_order"})


@pytest.fixture
def chokepoint_db(tmp_path) -> str:
    db = tmp_path / "detail-export-chokepoint.duckdb"
    seed_synthetic(
        str(db),
        list_id="demo-001",
        n=5,
        years=YEARS,
        processed_date="2026-08-01",
    )
    return str(db)


@pytest.fixture
def armed_chokepoint_db(chokepoint_db: str) -> str:
    conn = duckdb.connect(chokepoint_db)
    try:
        conn.execute("DELETE FROM viz_status WHERE list_id = 'demo-001' AND location_id = 1")
        conn.execute(
            "INSERT INTO viz_status (list_id, location_id, status) VALUES ('demo-001', 1, 'Requested')"
        )
    finally:
        conn.close()
    return chokepoint_db


def _create_app(monkeypatch: pytest.MonkeyPatch, db_path: str):
    cache_clear = getattr(deps.get_config, "cache_clear", None)
    if callable(cache_clear):
        cache_clear()
    monkeypatch.setattr(
        deps,
        "get_config",
        lambda: AppConfig(
            datasets=DatasetConfig(uris={}),
            output=OutputConfig(duckdb_path=db_path),
        ),
    )
    from app.api.main import create_app

    return create_app()


def _client(monkeypatch: pytest.MonkeyPatch, db_path: str) -> TestClient:
    return TestClient(_create_app(monkeypatch, db_path), raise_server_exceptions=False)


def classify(res) -> str:
    if 200 <= res.status_code < 300:
        return "released"
    if 500 <= res.status_code < 600:
        return "fault"
    if 400 <= res.status_code < 500:
        try:
            body = res.json()
        except Exception:  # noqa: BLE001
            return "opaque"
        detail = body.get("detail") if isinstance(body, dict) else None
        if isinstance(detail, dict) and detail.get("code") == EXPORT_NOT_FINISHED:
            return "refused"
        return "opaque"
    return "other"


def _flatten_leaves(value, prefix: str = "") -> list[tuple[str, object]]:
    if isinstance(value, dict):
        out: list[tuple[str, object]] = []
        for key, child in value.items():
            child_prefix = f"{prefix}.{key}" if prefix else key
            out.extend(_flatten_leaves(child, child_prefix))
        return out
    if isinstance(value, list):
        out: list[tuple[str, object]] = []
        for idx, child in enumerate(value):
            child_prefix = f"{prefix}[{idx}]"
            out.extend(_flatten_leaves(child, child_prefix))
        return out
    return [(prefix, value)]


def _collect_numeric_values(value, *, top_key: str | None = None) -> list[float]:
    if isinstance(value, dict):
        out: list[float] = []
        for key, child in value.items():
            if top_key is None and key in _IDENTITY_FIELDS:
                continue
            out.extend(_collect_numeric_values(child, top_key=key))
        return out
    if isinstance(value, list):
        out: list[float] = []
        for child in value:
            out.extend(_collect_numeric_values(child, top_key=top_key))
        return out
    if isinstance(value, bool):
        return []
    if isinstance(value, (int, float)):
        n = float(value)
        if math.isfinite(n):
            return [n]
    return []


def _iter_route_contexts(app):
    for route in app.routes:
        path = getattr(route, "path", None)
        methods = getattr(route, "methods", None)
        endpoint = getattr(route, "endpoint", None)
        if isinstance(path, str) and methods is not None and endpoint is not None:
            yield route

        candidates = getattr(route, "effective_candidates", None)
        if callable(candidates):
            for candidate in candidates():
                cand_path = getattr(candidate, "path", None)
                cand_methods = getattr(candidate, "methods", None)
                cand_endpoint = getattr(candidate, "endpoint", None)
                if isinstance(cand_path, str) and cand_methods is not None and cand_endpoint is not None:
                    yield candidate


def _discover_export_routes(app) -> list:
    routes = []
    seen: set[tuple[str, str]] = set()
    for route in _iter_route_contexts(app):
        path = getattr(route, "path", "")
        methods = set(getattr(route, "methods", set()) or set())
        endpoint = getattr(route, "endpoint", None)
        if endpoint is None or "GET" not in methods:
            continue
        if not isinstance(path, str) or not path.startswith("/api/"):
            continue
        if "/export" not in path:
            continue
        if path.endswith("/export/permission"):
            # a verdict endpoint, not an export payload: it reads the gate, never the CSV builder
            continue
        key = (path, getattr(endpoint, "__qualname__", repr(endpoint)))
        if key in seen:
            continue
        seen.add(key)
        routes.append(route)
    return routes


def _concrete_url(path: str) -> str:
    values = {"list_id": "demo-001", "loc_id": "1", "location_id": "1"}

    def _replace(match: re.Match[str]) -> str:
        key = match.group(1)
        if key not in values:
            raise AssertionError(f"unenumerated export route: {path}")
        return values[key]

    return re.sub(r"\{([^}]+)\}", _replace, path)


def test_refusal_and_fault_are_client_distinguishable(monkeypatch, armed_chokepoint_db):
    client = _client(monkeypatch, armed_chokepoint_db)

    refusal = client.get("/api/lists/demo-001/locations/1/export")
    assert classify(refusal) == "refused"

    def _boom(*args, **kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(export_module, "unified_csv_bytes", _boom)
    fault = client.get("/api/lists/demo-001/locations/2/export")
    assert classify(fault) == "fault"

    assert classify(refusal) != classify(fault)
    assert 400 <= refusal.status_code < 500


def test_refusal_body_has_zero_metric_values(monkeypatch, armed_chokepoint_db):
    client = _client(monkeypatch, armed_chokepoint_db)
    res = client.get("/api/lists/demo-001/locations/1/export")

    assert res.status_code == 409
    body = res.json()
    detail = body["detail"]
    offending = detail["offending"]

    # Check 1: the response schema is closed (walk every leaf)
    leaves = _flatten_leaves(body)
    actual_paths = {path for path, _ in leaves}
    expected_paths = {
        "detail.code",
        "detail.remedy",
        *{
            f"detail.offending[{idx}].{key}"
            for idx in range(len(offending))
            for key in ("location_id", "analysis", "state")
        },
    }
    assert actual_paths == expected_paths

    # Check 2: every leaf value is within its allowed domain
    assert detail["code"] == EXPORT_NOT_FINISHED
    assert detail["remedy"] == EXPORT_REMEDY

    conn = dbconnect.connect(armed_chokepoint_db, read_only=True, retry_s=2.0)
    try:
        roster_ids = {
            int(r[0])
            for r in conn.execute(
                "SELECT location_id FROM post2020_results WHERE list_id = 'demo-001' AND location_id >= 0"
            ).fetchall()
        }
    finally:
        conn.close()

    for item in offending:
        assert isinstance(item["location_id"], int)
        assert item["location_id"] in roster_ids
        assert item["analysis"] is None or item["analysis"] in DETAIL_ANALYSES
        assert item["state"] in KNOWN_WIRE_STATUSES

    for _path, leaf in leaves:
        assert not isinstance(leaf, float)

    # Check 3: no numeric value from the unfinished location's detail appears in the
    # response, excluding declared identity fields.
    conn = dbconnect.connect(armed_chokepoint_db, read_only=True, retry_s=2.0)
    try:
        row = queries.get_location_detail(conn, "demo-001", 1, YEARS)
    finally:
        conn.close()
    assert row is not None

    metric_values = _collect_numeric_values(row)
    assert metric_values

    response_leaf_values = [
        leaf
        for path, leaf in leaves
        if not path.endswith(".location_id")
    ]
    for value in metric_values:
        assert value not in response_leaf_values

    raw = res.content.decode("utf-8", errors="ignore")
    for value in metric_values:
        token = json.dumps(value)
        pattern = rf"(?<![0-9A-Za-z_.+\-]){re.escape(token)}(?![0-9A-Za-z_.+\-])"
        assert re.search(pattern, raw) is None


def test_404_precedes_refusal(monkeypatch, armed_chokepoint_db):
    client = _client(monkeypatch, armed_chokepoint_db)
    res = client.get("/api/lists/demo-001/locations/99999/export")
    assert res.status_code == 404


def test_finished_location_export_is_byte_identical(monkeypatch, chokepoint_db):
    client = _client(monkeypatch, chokepoint_db)
    res = client.get("/api/lists/demo-001/locations/1/export")

    conn = dbconnect.connect(chokepoint_db, read_only=True, retry_s=2.0)
    try:
        expected = export_module.unified_csv_bytes(
            conn,
            "demo-001",
            "detail",
            YEARS,
            loc_id=1,
        )
    finally:
        conn.close()

    assert res.status_code == 200
    assert res.content.startswith(b"\xef\xbb\xbf")
    assert res.content == expected


def test_cli_refusal_text_is_byte_identical(armed_chokepoint_db):
    result = CliRunner().invoke(
        cli_module.cli,
        [
            "export",
            "demo-001",
            "--config",
            "config.example.yaml",
            "--db",
            armed_chokepoint_db,
            "--analysis",
            "detail",
            "--location-id",
            "1",
        ],
    )

    assert result.exit_code == 1
    assert result.output.splitlines()[-1] == AC5_GOLDEN_LINE


def test_whole_list_path_unchanged(monkeypatch, chokepoint_db):
    client = _client(monkeypatch, chokepoint_db)

    ok_res = client.get("/api/lists/demo-001/export?analysis=post2020")
    assert ok_res.status_code == 200
    table = attribution.strip_csv_block(ok_res.content.decode("utf-8")).encode("utf-8")
    assert hashlib.sha256(table).hexdigest() == AC6_GOLDEN_SHA256

    conn = duckdb.connect(chokepoint_db)
    try:
        conn.execute(
            """
            INSERT INTO lists (list_id, name, location_count, analyses, status, computed, total)
            VALUES ('halted-zero', 'Halted Zero', 5, ['post2020'], 'INCOMPLETE', 0, 5)
            """
        )
    finally:
        conn.close()

    blocked_res = client.get("/api/lists/halted-zero/export?analysis=post2020")
    assert blocked_res.status_code == 409
    assert blocked_res.json()["detail"]["code"] == "EXPORT_NOTHING_COMPUTED"


def test_boundary_handler_is_behaviorally_singular(monkeypatch, armed_chokepoint_db):
    def _raise_export_blocked(*args, **kwargs):
        raise ExportBlocked([(1, "alerts", "Requested")])

    monkeypatch.setattr(export_module, "unified_csv_bytes", _raise_export_blocked)

    base_app = _create_app(monkeypatch, armed_chokepoint_db)
    routes = _discover_export_routes(base_app)
    assert routes, "no export routes discovered — the scan found nothing to check"

    for route in routes:
        url = _concrete_url(route.path)

        with_handler = TestClient(_create_app(monkeypatch, armed_chokepoint_db), raise_server_exceptions=False)
        r_with = with_handler.get(url)
        if classify(r_with) != "refused":
            pytest.fail(f"unenumerated export route: {route.path}")

        without_app = _create_app(monkeypatch, armed_chokepoint_db)
        without_app.exception_handlers.pop(ExportBlocked, None)
        without_app.middleware_stack = None
        without_handler = TestClient(without_app, raise_server_exceptions=False)
        r_without = without_handler.get(url)
        assert classify(r_without) == "fault"


def test_ast_fail_closed_and_scoped_to_export_endpoints(monkeypatch, armed_chokepoint_db):
    app = _create_app(monkeypatch, armed_chokepoint_db)
    assert ExportBlocked in app.exception_handlers

    route_targets: dict[str, set[str]] = {}
    for route in _discover_export_routes(app):
        endpoint = route.endpoint
        module_name = endpoint.__module__
        func_name = endpoint.__qualname__.split(".")[0]
        route_targets.setdefault(module_name, set()).add(func_name)

    assert route_targets, "no export endpoints discovered"

    flagged: list[str] = []
    for module_name, func_names in route_targets.items():
        module = importlib.import_module(module_name)
        source_path = inspect.getsourcefile(module)
        assert source_path is not None, f"unable to locate source for {module_name}"

        tree = ast.parse(Path(source_path).read_text(encoding="utf-8"))
        top_level = {
            node.name: node
            for node in tree.body
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
        }

        for func_name in func_names:
            fn = top_level.get(func_name)
            assert fn is not None, f"endpoint {module_name}.{func_name} not found in AST"
            for handler in [n for n in ast.walk(fn) if isinstance(n, ast.ExceptHandler)]:
                if handler.type is None:
                    exc_name = "bare"
                else:
                    try:
                        exc_name = ast.unparse(handler.type)
                    except Exception:  # noqa: BLE001
                        exc_name = handler.type.__class__.__name__
                flagged.append(f"{module_name}:{func_name}:{handler.lineno}:{exc_name}")

    assert flagged == []
