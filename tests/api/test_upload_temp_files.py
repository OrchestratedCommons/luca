# SPDX-License-Identifier: Apache-2.0

"""Upload temp files never outlive a refused upload, and an oversized declared body is refused before it is read.

- An upload over the size cap leaves no partial `luc_upload_*` file in the temp folder.
- A job that cannot be recorded removes the file it would have processed.
- A request whose Content-Length already exceeds the cap is answered 413 before the multipart body is spooled.
"""

import glob
import os
import tempfile

import pytest

from tests.api.test_upload_api import _client

GEOJSON = b'{"type":"FeatureCollection","features":[]}'


@pytest.fixture
def tmpdir_uploads(tmp_path, monkeypatch):
    folder = tmp_path / "tmp"
    folder.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(folder))
    return folder


def _leftovers(folder):
    return glob.glob(os.path.join(str(folder), "luc_upload_*"))


@pytest.mark.parametrize("path", ["/api/lists", "/api/lists/preview", "/api/uploads", "/api/uploads/inspect"])
def test_oversized_upload_leaves_no_partial_file(tmp_path, monkeypatch, tmpdir_uploads, path):
    client, _ = _client(tmp_path, monkeypatch, max_upload_bytes=1024)
    big = b"x" * (3 * 1024 * 1024)  # past the cap, but within the multipart allowance of the early check
    monkeypatch.setattr("app.api.middleware.MULTIPART_OVERHEAD_BYTES", 16 * 1024 * 1024)
    r = client.post(path, files={"file": ("big.geojson", big, "application/json")})
    assert r.status_code == 413, r.text
    assert _leftovers(tmpdir_uploads) == []


def test_failed_job_record_removes_the_upload_file(tmp_path, monkeypatch, tmpdir_uploads):
    from app import ingest

    client, _ = _client(tmp_path, monkeypatch)

    def _boom(*_a, **_k):
        raise RuntimeError("jobs DB unavailable")

    monkeypatch.setattr(ingest, "create_job", _boom)
    client = type(client)(client.app, raise_server_exceptions=False)
    r = client.post("/api/uploads", files={"file": ("t.geojson", GEOJSON, "application/json")})
    assert r.status_code == 500
    assert _leftovers(tmpdir_uploads) == []


@pytest.mark.parametrize("path", ["/api/lists", "/api/lists/preview", "/api/uploads", "/api/uploads/inspect"])
def test_declared_oversized_body_is_refused_before_it_is_read(tmp_path, monkeypatch, path):
    import app.api.routers._upload_common as upload_common

    client, _ = _client(tmp_path, monkeypatch, max_upload_bytes=1024)
    streamed = []
    monkeypatch.setattr(upload_common, "stream_to_temp", lambda *a, **k: streamed.append(1))
    r = client.post(path, files={"file": ("big.geojson", b"x" * (256 * 1024), "application/json")})
    assert r.status_code == 413
    assert r.json()["code"] == "FILE_TOO_LARGE"
    assert streamed == []  # the handler never ran


def test_small_upload_is_not_refused_early(tmp_path, monkeypatch):
    client, _ = _client(tmp_path, monkeypatch, max_upload_bytes=1024)
    r = client.post("/api/lists/preview", files={"file": ("t.geojson", GEOJSON, "application/json")})
    assert r.status_code != 413
