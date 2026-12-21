# SPDX-License-Identifier: Apache-2.0

"""A remote listing key that would land outside the job's directory fails the download before any file is copied."""

from __future__ import annotations

import pytest

from app.core import source_download
from tests.core.test_source_download import env, s3  # noqa: F401  (the shared fixtures)

pytestmark = pytest.mark.register


@pytest.mark.parametrize("key, unsafe", [
    ("c/0/1", False), ("zarr.json", False), ("a..b/c", False), ("v1/..hidden", False),
    ("../x", True), ("a/../../x", True), ("a/..", True), ("/etc/x", True), ("a\\..\\x", True),
    ("c\\0", True), ("", True), ("a\x00b", True),
])
def test_unsafe_remote_key_classification(key, unsafe):
    assert source_download.unsafe_remote_key(key) is unsafe


def test_a_listing_with_an_escaping_key_fails_the_job_and_copies_nothing(env, monkeypatch):  # noqa: F811
    cfg, client, root = env["cfg"], env["client"], env["root"]
    job_id = client.post("/api/settings/sources/pixel_area/download",
                         json={"destination": str(root / "gnw"), "acknowledge_cost": True}).json()["job_id"]
    real_listing = source_download.remote_listing
    monkeypatch.setattr(source_download, "remote_listing", lambda *a, **k: real_listing(*a, **k) + [
        {"key": "../../escaped", "size": 1, "last_modified": None}])
    copied: list[str] = []
    monkeypatch.setattr(source_download, "_copy_one", lambda fs, remote, local: copied.append(str(local)))
    source_download.run_download_pass(cfg)
    job = source_download.get_job(cfg, job_id)
    assert job["state"] == "failed" and job["error_code"] == "unsafe_remote_key"
    assert copied == []
    assert not (root / "escaped").exists() and not (root.parent / "escaped").exists()
