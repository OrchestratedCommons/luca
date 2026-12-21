# SPDX-License-Identifier: Apache-2.0
"""Saved map configurations: the folder is the list. /api/map-configurations list, save, rename, delete."""
from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from app.api import deps
from app.api.main import create_app
from app.config import AppConfig, DatasetConfig
from app.config_viz import UiConfig
from app.core import hostpath, mapconfigs

KIND = mapconfigs.PAYLOAD_KIND
URL = "/api/map-configurations"


def _payload(marker: str = "a") -> dict:
    return {"kind": KIND, "version": 1, "name": marker, "visible": {}, "opacity": {}}


@pytest.fixture
def env(tmp_path):
    cfg = AppConfig(datasets=DatasetConfig(uris={}, source_store_path=str(tmp_path / "data" / "source_config.json")))
    app = create_app()
    app.dependency_overrides[deps.get_config] = lambda: cfg
    return TestClient(app), tmp_path / "data" / mapconfigs.FOLDER_NAME


def _names(body: dict) -> list[str]:
    return [item["name"] for item in body["items"]]


def test_an_empty_install_lists_nothing_and_names_the_folder(env):
    client, folder = env
    body = client.get(URL).json()
    assert body["items"] == []
    assert body["folder"] == str(folder.resolve())


def test_save_writes_one_file_and_the_list_is_the_folder(env):
    client, folder = env
    r = client.post(URL, json={"name": "soy.mpky", "payload": _payload("soy")})
    assert r.status_code == 200, r.text
    assert _names(r.json()) == ["soy.mpky"]
    assert json.loads((folder / "soy.mpky").read_text(encoding="utf-8")) == _payload("soy")
    # a file put in the folder by hand is in the list; a file removed by hand is gone
    (folder / "by-hand.mpky").write_text(json.dumps(_payload("hand")), encoding="utf-8")
    assert sorted(_names(client.get(URL).json())) == ["by-hand.mpky", "soy.mpky"]
    (folder / "soy.mpky").unlink()
    assert _names(client.get(URL).json()) == ["by-hand.mpky"]


def test_an_existing_name_is_refused_unless_overwrite_is_set(env):
    client, folder = env
    client.post(URL, json={"name": "soy.mpky", "payload": _payload("first")})
    r = client.post(URL, json={"name": "soy.mpky", "payload": _payload("second")})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "name_taken"
    assert json.loads((folder / "soy.mpky").read_text(encoding="utf-8"))["name"] == "first"
    r = client.post(URL, json={"name": "soy.mpky", "payload": _payload("second"), "overwrite": True})
    assert r.status_code == 200
    assert json.loads((folder / "soy.mpky").read_text(encoding="utf-8"))["name"] == "second"
    assert not [p for p in folder.iterdir() if p.name.endswith(".tmp")]


@pytest.mark.parametrize("name", ["", "soy", "soy.json", "../soy.mpky", "a/b.mpky", "a\\b.mpky", ".hidden.mpky",
                                  "c:evil.mpky", ".mpky", "x" * 130 + ".mpky"])
def test_a_name_that_is_not_a_plain_mpky_file_name_is_refused_and_nothing_is_written(env, name):
    client, folder = env
    r = client.post(URL, json={"name": name, "payload": _payload()})
    assert r.status_code == 422 and r.json()["detail"]["code"] == "name_invalid"
    assert not folder.exists() or list(folder.iterdir()) == []
    assert not (folder.parent / "soy.mpky").exists()


def test_a_payload_of_another_kind_or_too_large_is_refused(env):
    client, _ = env
    r = client.post(URL, json={"name": "a.mpky", "payload": {"kind": "something.else"}})
    assert r.status_code == 422 and r.json()["detail"]["code"] == "payload_invalid"
    big = {**_payload(), "pad": "x" * (mapconfigs.MAX_BYTES + 1)}
    r = client.post(URL, json={"name": "a.mpky", "payload": big})
    assert r.status_code == 422 and r.json()["detail"]["code"] == "too_large"


def test_a_file_that_is_not_a_map_configuration_is_not_listed_and_not_touched(env):
    client, folder = env
    folder.mkdir(parents=True)
    (folder / "broken.mpky").write_text("{not json", encoding="utf-8")
    (folder / "other.mpky").write_text(json.dumps({"kind": "something.else"}), encoding="utf-8")
    (folder / "notes.txt").write_text("hello", encoding="utf-8")
    assert client.get(URL).json()["items"] == []
    assert sorted(p.name for p in folder.iterdir()) == ["broken.mpky", "notes.txt", "other.mpky"]


def test_rename_moves_the_file_and_refuses_a_taken_or_missing_name(env):
    client, folder = env
    client.post(URL, json={"name": "a.mpky", "payload": _payload("a")})
    client.post(URL, json={"name": "b.mpky", "payload": _payload("b")})
    r = client.post(f"{URL}/rename", json={"name": "a.mpky", "new_name": "b.mpky"})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "name_taken"
    r = client.post(f"{URL}/rename", json={"name": "gone.mpky", "new_name": "c.mpky"})
    assert r.status_code == 404 and r.json()["detail"]["code"] == "not_found"
    r = client.post(f"{URL}/rename", json={"name": "a.mpky", "new_name": "c.mpky"})
    assert r.status_code == 200 and sorted(_names(r.json())) == ["b.mpky", "c.mpky"]
    assert json.loads((folder / "c.mpky").read_text(encoding="utf-8"))["name"] == "a"


def test_delete_removes_that_file_only(env):
    client, folder = env
    client.post(URL, json={"name": "a.mpky", "payload": _payload("a")})
    client.post(URL, json={"name": "b.mpky", "payload": _payload("b")})
    r = client.post(f"{URL}/delete", json={"name": "a.mpky"})
    assert r.status_code == 200 and _names(r.json()) == ["b.mpky"]
    assert [p.name for p in folder.iterdir()] == ["b.mpky"]
    assert client.post(f"{URL}/delete", json={"name": "a.mpky"}).status_code == 404


def test_the_folder_can_be_set_and_a_windows_drive_path_is_shown_as_typed_form(tmp_path):
    mount = tmp_path / "mnt"
    (mount / "c").mkdir(parents=True)
    cfg = AppConfig(datasets=DatasetConfig(uris={}, windows_drive_mount_root=str(mount)),
                    ui=UiConfig(map_configurations_dir=r"C:\LocalFiles\configs"))
    assert mapconfigs.folder(cfg) == (mount / "c" / "LocalFiles" / "configs").resolve()
    mapconfigs.save(cfg, "a.mpky", _payload(), overwrite=False)
    listed = mapconfigs.list_configs(cfg)
    assert listed["folder_windows"] == r"C:\LocalFiles\configs"
    assert [i["name"] for i in listed["items"]] == ["a.mpky"]


def test_windows_display_of_a_path_outside_the_drive_mounts(monkeypatch):
    monkeypatch.delenv("WSL_DISTRO_NAME", raising=False)
    assert hostpath.windows_display("/home/u/data", "/mnt") is None
    monkeypatch.setenv("WSL_DISTRO_NAME", "Ubuntu-22.04")
    assert hostpath.windows_display("/home/u/data", "/mnt") == r"\\wsl.localhost\Ubuntu-22.04\home\u\data"
    assert hostpath.windows_display("/mnt/d/x/y", "/mnt") == r"D:\x\y"
