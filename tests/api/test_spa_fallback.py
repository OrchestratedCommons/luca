# SPDX-License-Identifier: Apache-2.0
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


_DIST_INDEX = Path(__file__).resolve().parents[2] / "web" / "dist" / "index.html"


def _index_html_text() -> str:
    return _DIST_INDEX.read_text(encoding="utf-8")


def _looks_like_spa_shell(body: str) -> bool:
    text = body.lower()
    return "<!doctype html" in text or '<div id="root">' in body


@pytest.fixture(scope="module", autouse=True)
def require_dist_index_artifact():
    assert _DIST_INDEX.exists(), (
        "web/dist/index.html is required for this gate test; ensure dist is present in merge-run so this test runs (not skip)."
    )


@pytest.fixture
def spa_client(tmp_path, monkeypatch):
    from app.api import deps
    from app.api.main import create_app
    from app.config import AppConfig, DatasetConfig, OutputConfig

    deps.get_config.cache_clear()
    monkeypatch.setattr(
        deps,
        "get_config",
        lambda: AppConfig(
            datasets=DatasetConfig(uris={}),
            output=OutputConfig(duckdb_path=tmp_path / "test.duckdb"),
        ),
    )
    return TestClient(create_app())


def test_deep_route_serves_index_html(spa_client):
    """Negative control: a deep client-side route answers 200 + the index.html shell, not the static mount's 404."""
    resp = spa_client.get("/settings")
    assert resp.status_code == 200
    assert "text/html" in resp.headers.get("content-type", "")
    assert _looks_like_spa_shell(resp.text)
    assert resp.text == _index_html_text()


@pytest.mark.parametrize("route", ["/lists/abc123", "/lists/new", "/deep/unknown/route"])
def test_other_deep_routes_serve_index_html(spa_client, route):
    resp = spa_client.get(route)
    assert resp.status_code == 200
    assert "text/html" in resp.headers.get("content-type", "")
    assert _looks_like_spa_shell(resp.text)
    assert resp.text == _index_html_text()


def test_unmatched_api_returns_404_not_index(spa_client):
    resp = spa_client.get("/api/definitely-not-a-route")
    assert resp.status_code == 404
    assert "text/html" not in resp.headers.get("content-type", "")
    assert not _looks_like_spa_shell(resp.text)


def test_real_asset_is_served(spa_client):
    assets = _DIST_INDEX.parent / "assets"
    js = next(assets.glob("*.js"), None)
    assert js is not None, "expected built JS asset in web/dist/assets"

    resp = spa_client.get(f"/assets/{js.name}")
    assert resp.status_code == 200
    assert "javascript" in resp.headers.get("content-type", "") or len(resp.content) > 0


def test_missing_assets_return_404_not_index(spa_client):
    resp = spa_client.get("/assets/missing.js")
    assert resp.status_code == 404
    assert not _looks_like_spa_shell(resp.text)


def test_root_serves_index_html(spa_client):
    resp = spa_client.get("/")
    assert resp.status_code == 200
    assert "text/html" in resp.headers.get("content-type", "")
    assert _looks_like_spa_shell(resp.text)
    assert resp.text == _index_html_text()


def test_non_get_does_not_fallback_to_spa(spa_client):
    resp = spa_client.post("/settings")
    assert resp.status_code in (404, 405)
    assert resp.status_code != 200


def test_path_traversal_does_not_escape_dist(spa_client):
    resp = spa_client.get("/..%2f..%2fpyproject.toml")
    assert resp.status_code in (400, 404)
    assert "requires-python" not in resp.text
