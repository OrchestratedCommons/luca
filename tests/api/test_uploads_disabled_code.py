# SPDX-License-Identifier: Apache-2.0

"""Every list-creating route refuses with the one stable code while uploads are switched off.

The web client keys its translated "uploads are disabled in the server config" notice on
`detail.code == "UPLOADS_DISABLED"`, so the code must be the same on every route.
"""

import pytest

from tests.api.test_upload_api import _client

_GEOJSON = ("t.geojson", b'{"type":"FeatureCollection","features":[]}', "application/json")


@pytest.mark.parametrize(
    "path, kwargs",
    [
        ("/api/lists", {"files": {"file": _GEOJSON}}),
        ("/api/lists/preview", {"files": {"file": _GEOJSON}}),
        ("/api/uploads", {"files": {"file": _GEOJSON}}),
        ("/api/uploads/inspect", {"files": {"file": _GEOJSON}}),
        ("/api/lists/any-list/rerun", {"json": {}}),
    ],
)
def test_uploads_disabled_code_on_every_creating_route(tmp_path, monkeypatch, path, kwargs):
    client, _ = _client(tmp_path, monkeypatch, upload_enabled=False)
    r = client.post(path, **kwargs)
    assert r.status_code == 503, r.text
    detail = r.json()["detail"]
    assert detail["code"] == "UPLOADS_DISABLED"
    assert "ingest.upload_enabled" in detail["message"]
