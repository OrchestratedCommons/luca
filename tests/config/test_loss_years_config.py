# SPDX-License-Identifier: Apache-2.0
import pytest
from app.results.seed import seed_synthetic

pytestmark = pytest.mark.register

SHIFTED = [2023, 2024, 2025, 2026]

@pytest.fixture
def shifted_client(tmp_path, monkeypatch):
    from app.api import deps
    from app.config import AppConfig, AnalysisConfig, DatasetConfig, OutputConfig
    from app.api.main import create_app
    from fastapi.testclient import TestClient
    from app.api.routers import lists, detail

    db = str(tmp_path / "shifted.duckdb")
    seed_synthetic(db, list_id="demo-001", n=10, years=SHIFTED)   # DDL+data use shifted years
    
    cfg_fn = lambda: AppConfig(
        datasets=DatasetConfig(uris={}),
        analysis=AnalysisConfig(loss_year_min=2023, loss_year_max=2026),
        output=OutputConfig(duckdb_path=db))
        
    if hasattr(deps.get_config, "cache_clear"):
        deps.get_config.cache_clear()

    monkeypatch.setattr(deps, "get_config", cfg_fn)
    
    app = create_app()
    app.dependency_overrides[lists.get_config] = cfg_fn
    app.dependency_overrides[detail.get_config] = cfg_fn
        
    c = TestClient(app)
    yield c
    
    app.dependency_overrides.clear()
    if hasattr(deps.get_config, "cache_clear"):
        deps.get_config.cache_clear()

def test_meta_reflects_config_years(shifted_client):
    """/api/meta returns the configured (shifted) loss years."""
    r = shifted_client.get("/api/meta")
    assert r.status_code == 200
    assert r.json()["loss_years"] == SHIFTED

def test_post2020_by_year_keys_follow_config(shifted_client):
    """The by-year keys follow the configured years, not a hardcoded 2021..2025."""
    r = shifted_client.get("/api/lists/demo-001/results/post2020")
    assert r.status_code == 200
    row = (r.json()["rows"] or [r.json()["aggregate"]])[0]
    assert sorted(int(k) for k in row["sbtn_loss_by_year"].keys()) == SHIFTED

def test_location_detail_by_year_keys_follow_config(shifted_client):
    r = shifted_client.get("/api/lists/demo-001/results/post2020")
    loc = next(x for x in r.json()["rows"] if x["location_id"] != -1)
    d = shifted_client.get(f"/api/lists/demo-001/locations/{loc['location_id']}/detail")
    assert d.status_code == 200
    assert sorted(int(k) for k in d.json()["loss_by_year_sbtn"].keys()) == SHIFTED

def test_meta_default_config(client):   # reuses conftest default client (2021..2025)
    r = client.get("/api/meta")
    assert r.status_code == 200
    assert r.json()["loss_years"] == [2021, 2022, 2023, 2024, 2025]
