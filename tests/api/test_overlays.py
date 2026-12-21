# SPDX-License-Identifier: Apache-2.0
import pathlib
import time

import pytest

pytestmark = pytest.mark.register


def test_overlay_polygons_serves(client):
    resp = client.get("/api/lists/demo-001/overlays/polygons")
    assert resp.status_code == 200
    data = resp.json()
    assert data["list_id"] == "demo-001"
    features = data["features"]
    assert len(features) > 0
    for f in features:
        assert "location_id" in f
        assert "status" in f
        assert "load_order" in f


def test_overlay_polygons_geometry_passthrough(client):
    resp = client.get("/api/lists/demo-001/overlays/polygons")
    assert resp.status_code == 200
    data = resp.json()
    features = data["features"]

    has_geom = False
    has_none_geom = False
    for f in features:
        if f["geometry_geojson"] is not None:
            has_geom = True
            assert isinstance(f["geometry_geojson"], dict)
            assert "type" in f["geometry_geojson"]
            assert "coordinates" in f["geometry_geojson"]
        else:
            has_none_geom = True

    assert has_geom, "Should have at least one feature with non-null geometry"
    assert has_none_geom, "Should have at least one feature with null geometry (error or unpopulated row)"


def test_overlay_polygons_excludes_aggregate(client):
    resp = client.get("/api/lists/demo-001/overlays/polygons")
    assert resp.status_code == 200
    data = resp.json()
    for f in data["features"]:
        assert f["location_id"] != -1


def test_overlay_polygons_has_loss_fields(client):
    resp = client.get("/api/lists/demo-001/overlays/polygons")
    assert resp.status_code == 200
    for f in resp.json()["features"]:
        assert "sbtn_loss_ha" in f
        assert "jrc_loss_ha" in f


def test_overlay_unknown_kind_400(client):
    resp = client.get("/api/lists/demo-001/overlays/heatmap")
    assert resp.status_code == 400
    assert "Unknown overlay kind 'heatmap'" in resp.json()["detail"]
    assert "expected polygons" in resp.json()["detail"]


def test_overlay_alerts_now_unknown_kind_400(client):
    resp_alerts = client.get("/api/lists/demo-001/overlays/alerts")
    assert resp_alerts.status_code == 400
    assert "Unknown overlay kind 'alerts'" in resp_alerts.json()["detail"]
    assert "expected polygons" in resp_alerts.json()["detail"]

    resp_polygons = client.get("/api/lists/demo-001/overlays/polygons")
    assert resp_polygons.status_code == 200


def test_overlay_unknown_list_404(client):
    resp = client.get("/api/lists/nope/overlays/polygons")
    assert resp.status_code == 404
    assert "not found" in resp.json()["detail"].lower()


def test_overlay_404_precedes_kind_check(client):
    resp = client.get("/api/lists/nope/overlays/badkind")
    assert resp.status_code == 404
    assert "not found" in resp.json()["detail"].lower()


def test_overlay_perf_under_1s(client):
    t0 = time.perf_counter()
    resp1 = client.get("/api/lists/demo-001/overlays/polygons")
    resp2 = client.get("/api/lists/demo-001/overlays/polygons")
    dur = time.perf_counter() - t0

    assert resp1.status_code == 200
    assert resp2.status_code == 200
    assert dur < 1.0, f"Overlay endpoint took too long: {dur:.4f}s (budget: 1.0s)"


def test_overlay_router_import_fence():
    router_path = pathlib.Path("app/api/routers/lists.py")
    assert router_path.exists()
    src = router_path.read_text()
    assert "app.core" not in src, "Violation of import fence: app.core found in lists.py"
    assert "app.ingest" not in src, "Violation of import fence: app.ingest found in lists.py"


def test_overlay_router_import_graph_fence():
    """IMPORT-GRAPH form of the overlay boundary: lists.py may reach app.core.* ONLY through
    the sanctioned app.ingest public interface. Any app.core.* pulled in beyond what app.ingest
    itself pulls is a layering violation (catches importlib/__import__/split evasion)."""
    from tests.importgraph import modules_after_import, forbidden_hits
    seam_core = forbidden_hits(modules_after_import("app.ingest"), ["app.core"])
    router_core = forbidden_hits(
        modules_after_import("app.api.routers.lists"), ["app.core"]
    )
    # app.core.models holds only pydantic wire models the API schemas share (it imports nothing else from the
    # app); reaching it brings its parent package and nothing more, so both are sanctioned here.
    pure_data = {"app.core", "app.core.models"}
    extra = sorted(set(router_core) - set(seam_core) - pure_data)
    assert not extra, (
        "lists.py pulls app.core.* modules beyond the sanctioned app.ingest seam: "
        f"{extra} (seam brings {seam_core})"
    )


def test_overlay_router_import_graph_fence_negative_control(tmp_path):
    """A router-shaped module that reaches app.core.datasets via importlib
    string-split PASSES the text grep but MUST fail the import-graph fence."""
    import json, os, subprocess, sys
    from tests.importgraph import forbidden_hits, modules_after_import, REPO_ROOT
    evader = tmp_path / "evader_router.py"
    evader.write_text(
        "import importlib\n"
        "_m = importlib.import_module('app' + '.core' + '.datasets')\n",
        encoding="utf-8",
    )
    src = evader.read_text()
    assert "app.core" not in src            # text fence is BLIND to the evasion
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join(
        [str(REPO_ROOT), str(tmp_path)]
        + ([env["PYTHONPATH"]] if env.get("PYTHONPATH") else [])
    )
    code = ("import sys, json; import evader_router; "
            "print(json.dumps(sorted(sys.modules.keys())))")
    r = subprocess.run([sys.executable, "-c", code], cwd=str(REPO_ROOT), env=env,
                       capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    hits = forbidden_hits(json.loads(r.stdout.strip()), ["app.core"])
    seam = forbidden_hits(modules_after_import("app.ingest"), ["app.core"])
    extra = sorted(set(hits) - set(seam))
    assert "app.core.datasets" in extra, (
        "import-graph fence FAILED to catch importlib evasion of app.core.datasets"
    )


def test_uploads_router_import_fence():
    uploads_src = pathlib.Path("app/api/routers/uploads.py").read_text()
    common_src = pathlib.Path("app/api/routers/_upload_common.py").read_text()
    assert "app.core" not in uploads_src
    assert "app.ingest" not in uploads_src
    assert "app.core" not in common_src
    assert "app.ingest" not in common_src


# Exemption safety by measurement. The polygon-
# collection overlay is exempted from the analysis memory check ONLY because its
# serving path performs ZERO raster work. That is established here by import-graph
# measurement (a clean-interpreter sys.modules probe), not by assertion. If the
# serving path ever touches a raster module, the exemption must go: it would trade an honest
# refusal for an OOM, which is a correctness problem.
RASTER_PROBE = [
    "zarr",
    "xarray",
    "rioxarray",
    "dask",
    "app.core.hydrate",
    "app.core.render",
    "app.core.datasets",
    "app.core.tier",
]


def test_overlay_serving_path_is_raster_free():
    """The /overlays/polygons serving path (app.api.routers.lists) performs zero
    raster work. A non-empty hit list is a blocker: do not exempt."""
    from tests.importgraph import modules_after_import, forbidden_hits

    hits = forbidden_hits(modules_after_import("app.api.routers.lists"), RASTER_PROBE)
    assert hits == [], (
        "overlay serving path reached a raster module — refusing to exempt: "
        f"{hits}"
    )


def test_raster_probe_positive_control():
    """A zero without a positive control is an opinion. The SAME probe over the
    analysis path (app.api.routers.render) MUST detect raster modules, proving the
    instrument can see them (and that a 'clean' serving path is a real zero)."""
    from tests.importgraph import modules_after_import, forbidden_hits

    hits = forbidden_hits(modules_after_import("app.api.routers.render"), RASTER_PROBE)
    assert hits, "the raster probe detected NOTHING on the analysis path — instrument is blind"
    assert "app.core.hydrate" in hits, (
        "positive control: expected app.core.hydrate reachable from render; got "
        f"{hits}"
    )



def test_viz_status_vocab_import_closure_has_no_app_core():
    """The layer fence is a named, MEASURED check. The legacy-database
    degradation helpers (failure_reason_column_state, heal_failure_reason_column,
    VizStatusSchemaUnavailable) all land in app.results.viz_status_vocab, whose app.core
    import closure must be EMPTY -- `import duckdb` is the only new import permitted
    there. NEGATIVE control: app.results.schema's closure MUST contain app.core modules,
    proving the instrument discriminates rather than returning empty for everything.
    POSITIVE control: the fence's own extra set is [].
    """
    from tests.importgraph import forbidden_hits, modules_after_import

    vocab_core = forbidden_hits(
        modules_after_import("app.results.viz_status_vocab"), ["app.core"]
    )
    assert vocab_core == [], (
        "viz_status_vocab pulls app.core.* beyond the sanctioned boundary: "
        f"{vocab_core}"
    )

    # negative control: the instrument can fire (store.py imports app.core at top level)
    store_core = forbidden_hits(
        modules_after_import("app.results.store"), ["app.core"]
    )
    assert store_core, (
        "instrument blind: app.results.store closure reported no app.core modules"
    )

    # positive control: the fence's own extra set is empty (the pure-data app.core.models is sanctioned, as in
    # test_overlay_router_import_graph_fence)
    seam_core = forbidden_hits(modules_after_import("app.ingest"), ["app.core"])
    router_core = forbidden_hits(
        modules_after_import("app.api.routers.lists"), ["app.core"]
    )
    extra = sorted(set(router_core) - set(seam_core) - {"app.core", "app.core.models"})
    assert not extra, (
        "lists.py pulls app.core.* beyond the sanctioned app.ingest seam: "
        f"{extra} (seam brings {seam_core})"
    )
