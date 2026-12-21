# SPDX-License-Identifier: Apache-2.0

"""The Advanced local-path row obeys the same folder rule as adopt and select-folder.

On a server bound to a network address, a typed local source folder must lie under a download or browse root,
refused with the one code `folder_not_allowed` (never an answer about whether the folder exists). A local launch
accepts any typed folder, as before.
"""

import pytest

from app.core import source_download_roots
from tests.core.test_source_folder_paths import env, posix_only  # noqa: F401 - the shared fixture


KEY = "k" * 24


@posix_only
def test_networked_server_refuses_a_typed_folder_outside_the_roots(env, monkeypatch, tmp_path):
    from app.api import access

    monkeypatch.setenv(source_download_roots.BIND_HOST_ENV, "0.0.0.0")
    monkeypatch.setenv(access.ENV_KEY, KEY)  # a network bind always runs with an access key
    client = env["client"]
    client.headers["X-LUC-Access-Key"] = KEY
    for outside in (str(tmp_path / "elsewhere"), "/etc"):
        r = client.put("/api/settings/sources/jrc_area", json={"source_kind": "local", "location": outside})
        assert (r.status_code, r.json()["detail"]) == (422, "folder_not_allowed")
    inside = str(env["browse"] / "gnw" / "pixel.area.zarr")
    ok = client.put("/api/settings/sources/jrc_area", json={"source_kind": "local", "location": inside})
    assert ok.status_code == 200, ok.text


@posix_only
def test_local_launch_accepts_any_typed_folder(env, monkeypatch, tmp_path):
    monkeypatch.setenv(source_download_roots.BIND_HOST_ENV, "127.0.0.1")
    r = env["client"].put("/api/settings/sources/jrc_area",
                          json={"source_kind": "local", "location": str(tmp_path / "elsewhere")})
    assert r.status_code == 200, r.text
