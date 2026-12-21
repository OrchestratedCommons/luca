# SPDX-License-Identifier: Apache-2.0
import pytest
from fastapi.testclient import TestClient


def test_app_imports_under_py312_and_routes_mount(monkeypatch, tmp_path):
    # The default output paths are cwd-relative: keep the display DB and exports out of the repo root.
    cfg = tmp_path / "cfg.yaml"
    cfg.write_text(
        f"datasets:\n  uris: {{}}\n  cache_dir: {tmp_path / 'cache'}\n"
        f"output:\n  duckdb_path: {tmp_path / 'results.duckdb'}\n  csv_dir: {tmp_path / 'exports'}\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("CONFIG_PATH", str(cfg))
    app_main = pytest.importorskip("app.api.main")
    from app.api import deps

    deps.get_config.cache_clear()
    try:
        with TestClient(app_main.app) as client:
            assert client.get("/api/health").status_code == 200
    finally:
        deps.get_config.cache_clear()
