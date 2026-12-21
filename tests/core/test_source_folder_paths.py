# SPDX-License-Identifier: Apache-2.0

"""Folder paths for the dataset-source wizard.

- `datasets.browse_roots`: READ-ONLY roots the rooted browser lists for a folder the app only reads (path C / adopt /
  designate). Downloads stay confined to `download_roots`: a destination under a browse-only
  root is refused BY NAME (`browse_only_root`).
- A pasted Windows drive path (`F:\\datasets\\...`, `F:/datasets/...`) is translated to `<mount root>/<letter>/...` when
  that mount exists, else refused BY NAME (`windows_drive_not_mounted`).
- hydrate's cache manifest labels an entry with the source actually read (sourceconfig.effective_source), not the
  config.yaml URI.
"""

from __future__ import annotations

import json
import os
from functools import lru_cache
from pathlib import Path

import numpy as np
import pytest
import xarray as xr
import yaml
from fastapi.testclient import TestClient
from shapely.geometry import box

from app.config import AppConfig, DatasetConfig, load_config
from app.core import hostpath, hydrate, source_download, sourceconfig, versions

pytestmark = pytest.mark.register

posix_only = pytest.mark.skipif(os.name != "posix", reason="drive-path translation applies to a POSIX (WSL) server")


def _make_zarr(folder: Path) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "zarr.json").write_bytes(b'{"zarr_format":3,"node_type":"group"}')
    return folder


def _payload(tmp_path: Path, *, download_roots: list[str], browse_roots: list[str] | None, mount_root: str | None) -> dict:
    datasets: dict = {
        "root": "/tmp/none",
        "uris": {k: "{root}/" + k + ".zarr" for k in ("pixel_area", "sbtn_area", "jrc_area", "int_dist", "tcl_drivers", "tcl_year")},
        "source_store_path": str(tmp_path / "source_config.json"),
        "cache_dir": str(tmp_path / "cache"),
        "download_roots": download_roots,
    }
    if browse_roots is not None:
        datasets["browse_roots"] = browse_roots
    if mount_root is not None:
        datasets["windows_drive_mount_root"] = mount_root
    return {
        "datasets": datasets,
        "analysis": {"memory_budget_gb": 1.5, "grid_max_cells": 40000, "zoom_adaptive": {"max_cells_ceiling": 200000}},
        "runtime": {"overlay_path": str((tmp_path / "runtime-overlay.yaml").resolve())},
        "security": {
            "secret_key_file": str((tmp_path / "secret.key").resolve()),
            "secret_store_dir": str((tmp_path / "secrets.d").resolve()),
        },
        "output": {"duckdb_path": str((tmp_path / "test.duckdb").resolve())},
        "ingest": {"async_upload": {"enabled": False}},
        "viz_worker": {"enabled": False, "poll_interval_s": 0},
    }


@pytest.fixture
def env(tmp_path, monkeypatch):
    """One download root D and one browse-only root B (both under tmp), and a fake WSL mount root M holding drive `f`
    whose `datasets` folder IS the browse root, so `F:\\datasets\\...` names a real folder."""
    from app.api import deps
    from app.api.main import create_app
    from app.api.routers import lists as lists_router
    from app.api.routers import settings as settings_router

    mount = tmp_path / "mnt"
    browse = mount / "f" / "datasets"
    download = tmp_path / "state" / "datasets"
    browse.mkdir(parents=True)
    download.mkdir(parents=True)
    _make_zarr(browse / "gnw" / "pixel.area.zarr")
    cfg_path = tmp_path / "prod.yaml"
    cfg_path.write_text(
        yaml.safe_dump(_payload(tmp_path, download_roots=[str(download)], browse_roots=[str(browse)], mount_root=str(mount))),
        encoding="utf-8",
    )
    loader = lru_cache()(lambda: load_config(str(cfg_path)))
    monkeypatch.setattr(deps, "get_config", loader)
    cfg = loader()
    sourceconfig.persist_source(
        cfg, "pixel_area", sourceconfig.parse_source_config({"source_kind": "s3", "location": "s3://fake-gnw/pixel.zarr", "requester_pays": True})
    )
    client = TestClient(create_app())
    client.app.dependency_overrides[settings_router.get_config] = loader
    client.app.dependency_overrides[lists_router.get_config] = loader
    return {"cfg": cfg, "client": client, "browse": browse, "download": download, "mount": mount, "tmp": tmp_path}


# ── config ────────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_browse_roots_defaults_empty_and_config_example_names_it():
    assert DatasetConfig(root="/tmp/none", uris={}).browse_roots == []
    assert DatasetConfig(root="/tmp/none", uris={}).windows_drive_mount_root == "/mnt"
    example = yaml.safe_load((Path(__file__).resolve().parents[2] / "config.example.yaml").read_text(encoding="utf-8"))
    assert example["datasets"]["browse_roots"] == []


# ── browse_roots: listed read-only; a download under one is refused by name ──────────────────────────────────────────

def test_read_scope_lists_download_and_browse_roots_and_marks_the_browse_root_read_only(env):
    cfg, browse, download = env["cfg"], env["browse"], env["download"]
    top = source_download.list_directories(cfg, None, scope="read")
    assert [e["path"] for e in top["entries"]] == [str(download.resolve()), str(browse.resolve())]
    assert top["read_only_roots"] == [str(browse.resolve())]
    inside = source_download.list_directories(cfg, str(browse / "gnw"), scope="read")
    assert [e["name"] for e in inside["entries"]] == ["pixel.area.zarr"]
    assert inside["parent"] == str(browse.resolve())
    r = env["client"].get("/api/settings/fs/list", params={"dir": str(browse), "scope": "read"})
    assert r.status_code == 200 and [e["name"] for e in r.json()["entries"]] == ["gnw"]
    assert r.json()["read_only_roots"] == [str(browse.resolve())]


def test_download_scope_is_unchanged_it_never_lists_a_browse_root(env):
    cfg, browse, download = env["cfg"], env["browse"], env["download"]
    top = source_download.list_directories(cfg, None)
    assert [e["path"] for e in top["entries"]] == [str(download.resolve())]
    assert top["read_only_roots"] == []
    # the client's outside-roots note reads drive paths through the SAME mount root as the server
    assert top["drive_mount_root"] == (str(env["mount"]) if os.name == "posix" else None)
    assert env["client"].get("/api/settings/fs/list").json()["drive_mount_root"] == top["drive_mount_root"]
    r = env["client"].get("/api/settings/fs/list", params={"dir": str(browse)})
    assert r.status_code == 422 and r.json()["detail"] == "browse_only_root"
    outside = env["tmp"] / "elsewhere"
    outside.mkdir()
    r2 = env["client"].get("/api/settings/fs/list", params={"dir": str(outside), "scope": "read"})
    assert r2.status_code == 422 and r2.json()["detail"] == "not_under_browse_root"
    assert "elsewhere" not in json.dumps(r2.json())


def test_a_download_destination_under_a_browse_only_root_is_refused_by_name(env):
    cfg, client, browse = env["cfg"], env["client"], env["browse"]
    with pytest.raises(source_download.DownloadRefused) as exc:
        source_download.resolve_under_root(cfg, str(browse / "new"))
    assert exc.value.code == "browse_only_root"
    r = client.get("/api/settings/sources/pixel_area/download/preflight", params={"dir": str(browse)})
    assert r.status_code == 422 and r.json()["detail"] == "browse_only_root"
    r2 = client.post("/api/settings/sources/pixel_area/download", json={"destination": str(browse / "x"), "acknowledge_cost": True})
    assert r2.status_code == 422 and r2.json()["detail"] == "browse_only_root"
    # a folder under a browse root is still a READ location: adopt accepts it, nothing is written into it
    before = sorted(p.name for p in (browse / "gnw" / "pixel.area.zarr").iterdir())
    r3 = client.post("/api/settings/sources/pixel_area/adopt", json={"path": str(browse / "gnw" / "pixel.area.zarr"), "link": False})
    assert r3.status_code == 200 and r3.json()["local_path"] == str((browse / "gnw" / "pixel.area.zarr").resolve())
    assert sorted(p.name for p in (browse / "gnw" / "pixel.area.zarr").iterdir()) == before
    assert r3.json()["under_root"] is False  # a browse root is not a managed download root


def test_a_browse_root_under_a_download_root_is_not_read_only(tmp_path):
    """Downloads may land under a download root, so a browse root inside one is never labelled read-only."""
    download = tmp_path / "d"
    nested = download / "gnw"
    nested.mkdir(parents=True)
    cfg_path = tmp_path / "prod.yaml"
    cfg_path.write_text(yaml.safe_dump(_payload(tmp_path, download_roots=[str(download)], browse_roots=[str(nested)], mount_root=None)), encoding="utf-8")
    cfg = load_config(str(cfg_path))
    assert source_download.browse_only_roots(cfg) == []
    top = source_download.list_directories(cfg, None, scope="read")
    assert top["read_only_roots"] == [] and [e["path"] for e in top["entries"]] == [str(download.resolve())]
    assert source_download.resolve_under_root(cfg, str(nested / "x")) == (nested / "x").resolve()


def test_browse_only_is_named_even_when_no_download_root_is_configured(tmp_path):
    browse = tmp_path / "b"
    browse.mkdir()
    cfg_path = tmp_path / "prod.yaml"
    cfg_path.write_text(yaml.safe_dump(_payload(tmp_path, download_roots=[], browse_roots=[str(browse)], mount_root=None)), encoding="utf-8")
    cfg = load_config(str(cfg_path))
    with pytest.raises(source_download.DownloadRefused) as exc:
        source_download.resolve_under_root(cfg, str(browse))
    assert exc.value.code == "browse_only_root"
    with pytest.raises(source_download.DownloadRefused) as exc2:
        source_download.resolve_under_root(cfg, str(tmp_path))
    assert exc2.value.code == "no_download_roots"
    assert [e["path"] for e in source_download.list_directories(cfg, None, scope="read")["entries"]] == [str(browse.resolve())]


# ── Windows drive paths ───────────────────────────────────────────────────────────────────────────────────────────────

@posix_only
def test_drive_paths_translate_to_the_mount_when_it_exists_else_refuse_by_name(tmp_path):
    mount = tmp_path / "mnt"
    (mount / "f").mkdir(parents=True)
    assert hostpath.posix_folder("F:\\datasets\\gnw\\pixel.zarr", str(mount)) == str(mount / "f" / "datasets" / "gnw" / "pixel.zarr")
    assert hostpath.posix_folder("f:/datasets/gnw/", str(mount)) == str(mount / "f" / "datasets" / "gnw")
    assert hostpath.posix_folder("F:\\", str(mount)) == str(mount / "f")
    assert hostpath.posix_folder("  /mnt/d/datasets  ", str(mount)) == "/mnt/d/datasets"  # a POSIX path passes as typed
    assert hostpath.posix_folder("relative\\dir", str(mount)) == "relative\\dir"  # not a drive path: left alone
    with pytest.raises(hostpath.DriveNotMounted) as exc:
        hostpath.posix_folder("Q:\\data", str(mount))
    assert exc.value.code == "windows_drive_not_mounted"


@posix_only
def test_drive_paths_are_accepted_wherever_a_folder_is_typed(env):
    client, browse, download, mount = env["client"], env["browse"], env["download"], env["mount"]
    win_browse = "F:\\datasets"
    # the rooted browser
    r = client.get("/api/settings/fs/list", params={"dir": win_browse, "scope": "read"})
    assert r.status_code == 200 and r.json()["dir"] == str(browse.resolve())
    # adopt (path C) and designate (Advanced "a folder")
    r2 = client.post("/api/settings/sources/pixel_area/adopt", json={"path": "F:/datasets/gnw/pixel.area.zarr", "link": False})
    assert r2.status_code == 200 and r2.json()["local_path"] == str((browse / "gnw" / "pixel.area.zarr").resolve())
    r3 = client.post("/api/settings/sources/sbtn_area/select", json={"target": "folder", "path": "F:\\datasets\\gnw\\pixel.area.zarr"})
    assert r3.status_code == 200 and r3.json()["source"]["location"] == str((browse / "gnw" / "pixel.area.zarr").resolve())
    # a download destination (preflight): a drive path under the DOWNLOAD root translates and is accepted
    (mount / "d").symlink_to(download, target_is_directory=True)
    r4 = client.get("/api/settings/sources/pixel_area/download/preflight", params={"dir": "D:\\gnw"})
    assert r4.status_code == 200 and r4.json()["dir"] == str((download / "gnw").resolve())
    # the Advanced local-path row
    r5 = client.put("/api/settings/sources/jrc_area", json={"source_kind": "local", "location": "F:\\datasets\\gnw\\pixel.area.zarr"})
    assert r5.status_code == 200 and r5.json()["source"]["location"] == str(browse / "gnw" / "pixel.area.zarr")


@posix_only
def test_a_drive_that_is_not_mounted_is_refused_by_name_everywhere(env):
    client = env["client"]
    checks = [
        client.get("/api/settings/fs/list", params={"dir": "Q:\\x", "scope": "read"}),
        client.get("/api/settings/sources/pixel_area/download/preflight", params={"dir": "Q:\\x"}),
        client.post("/api/settings/sources/pixel_area/download", json={"destination": "Q:/x", "acknowledge_cost": True}),
        client.post("/api/settings/sources/pixel_area/adopt", json={"path": "Q:\\x\\pixel.zarr", "link": False}),
        client.post("/api/settings/sources/sbtn_area/select", json={"target": "folder", "path": "Q:\\x"}),
        client.put("/api/settings/sources/jrc_area", json={"source_kind": "local", "location": "Q:\\x"}),
    ]
    assert [(r.status_code, r.json()["detail"]) for r in checks] == [(422, "windows_drive_not_mounted")] * len(checks)


def test_profiles_check_a_drive_path_folder_through_the_same_translation(env):
    with pytest.raises(versions.VersionRefused) as exc:
        versions.validate_read_folder("Q:\\x", env["cfg"])
    assert exc.value.code == ("windows_drive_not_mounted" if os.name == "posix" else "folder_missing")


@posix_only
def test_a_profile_folder_given_as_a_drive_path_plans_the_mounted_path(env):
    """The plan (what apply would persist) carries the translated folder, never the raw drive form."""
    from app.core import profiles

    payload = profiles.capture_current(env["cfg"])
    payload["datasets"]["jrc_area"] = {"source_kind": "local", "location": "F:\\datasets\\gnw\\pixel.area.zarr", "version": None}
    plan = profiles.resolve(env["cfg"], payload)
    assert "jrc_area" not in plan["refused"]
    assert plan["datasets"]["jrc_area"]["location"] == str(env["browse"] / "gnw" / "pixel.area.zarr")


# ── hydrate: the manifest label is the source actually read ──────────────────────────────────────────────────────────

def test_hydrate_manifest_records_the_effective_source_not_the_config_uri(tmp_path):
    y = np.array([4.0, 3.0, 2.0, 1.0])
    x = np.array([1.0, 2.0, 3.0, 4.0, 5.0])
    chosen = tmp_path / "chosen" / "sbtn.zarr"
    chosen.parent.mkdir()
    xr.Dataset({"band_data": (("y", "x"), np.full((4, 5), 7.0, dtype=np.float32))}, coords={"y": y, "x": x}).to_zarr(str(chosen), mode="w")
    cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(tmp_path / "config-root"),
            uris={"sbtn_area": "{root}/sbtn.zarr", "int_dist": "{root}/alerts.zarr"},
            cache_dir=str(tmp_path / "cache"),
            source_store_path=str(tmp_path / "source_config.json"),
        )
    )
    sourceconfig.persist_source(cfg, "sbtn_area", sourceconfig.parse_source_config({"source_kind": "local", "location": str(chosen)}))
    hydrate.hydrate_window(cfg, "sbtn_area_zarr", box(1.5, 1.5, 4.5, 3.5))
    entries = [e for e in hydrate.load_manifest(cfg)["entries"] if e["ds_key"] == "sbtn_area_zarr"]
    assert [e["source_uri"] for e in entries] == [str(chosen)]
