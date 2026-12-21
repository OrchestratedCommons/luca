# SPDX-License-Identifier: Apache-2.0

"""Hydration from a distribution manifest: publishing, idempotence, remote manifests and the CLI."""

from __future__ import annotations

import json
import threading
from functools import partial
from pathlib import Path
from socketserver import TCPServer

import pytest
from click.testing import CliRunner

from app.cli import cli
from app.core import distribution

from tests.distribution_support import (  # noqa: F401
    _FakeResponse,
    _QuietHandler,
    _artifact_from_store,
    _cfg,
    _dist_doc,
    _write_dist_json,
)

pytestmark = pytest.mark.register


def test_duplicate_target_paths_across_archives_rejected(tmp_path):
    e1 = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    e2 = _artifact_from_store(tmp_path, logical="int_dist", target_subpath="v5/tcl_year.zarr")
    doc = _dist_doc(e1, e2)
    with pytest.raises(ValueError, match="duplicate target_subpath"):
        distribution._validate_manifest(doc)


@pytest.mark.parametrize(
    "bad_target,match",
    [
        ("", "non-empty relative subpath"),
        (".", "non-empty relative subpath"),
        ("/", "relative|non-empty relative subpath"),
    ],
)
def test_empty_dot_or_root_target_rejected_negative_control(tmp_path, bad_target, match):
    e = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    e["target_subpath"] = bad_target
    doc = _dist_doc(e)
    # Non-tautological: each bad form must fail via the schema check, before any hydrate path.
    with pytest.raises(ValueError, match=match) as exc:
        distribution._validate_manifest(doc)
    assert "[UMH-006]" in str(exc.value)


def test_sha256_path_component_collision_rejected_negative_control(tmp_path):
    # An intermediate path component ending in ".sha256" collides with the
    # atomic-publish .sha256 marker path and MUST be rejected (a.sha256/b: a check on only the
    # last component, parts[-1]=="b", would pass it).
    # Validation-only negative control: the artifact bytes need not match the mutated subpath,
    # because _validate_manifest only READS target_subpath (it does not re-pack), as in the sibling
    # test_empty_dot_or_root_target_rejected_negative_control.
    e = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    e["target_subpath"] = "a.sha256/b"
    doc = _dist_doc(e)
    with pytest.raises(ValueError, match=r"\.sha256") as exc:
        distribution._validate_manifest(doc)
    assert "[UMH-006]" in str(exc.value)


def test_hydrate_file_fixture_end_to_end(tmp_path):
    cfg = _cfg(tmp_path)
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    doc = _dist_doc(entry)
    manifest = _write_dist_json(tmp_path / "distribution.json", doc)

    out = distribution.hydrate_from_distribution(cfg, str(manifest))
    assert len(out) == 1
    final_store = Path(cfg.datasets.root) / "v5/tcl_year.zarr"
    assert final_store.exists()
    assert out[0] == final_store
    marker = final_store.with_name(final_store.name + distribution._MARKER_SUFFIX)
    assert marker.read_text(encoding="utf-8").strip() == entry["sha256"]


def test_wrong_sha_publishes_nothing(tmp_path):
    cfg = _cfg(tmp_path)
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    entry["sha256"] = "f" * 64
    doc = _dist_doc(entry)
    manifest = _write_dist_json(tmp_path / "distribution.json", doc)

    with pytest.raises(RuntimeError, match="sha256 mismatch"):
        distribution.hydrate_from_distribution(cfg, str(manifest))

    assert not (Path(cfg.datasets.root) / "v5/tcl_year.zarr").exists()


def test_idempotent_second_run_skips_download(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    doc = _dist_doc(entry)
    manifest = _write_dist_json(tmp_path / "distribution.json", doc)

    distribution.hydrate_from_distribution(cfg, str(manifest))

    def _boom(*args, **kwargs):
        raise AssertionError("second run must skip download")

    monkeypatch.setattr(distribution, "_download_to_temp", _boom)
    out = distribution.hydrate_from_distribution(cfg, str(manifest))
    assert len(out) == 1


def test_marker_missing_sentinel_match_heals_idempotently(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    manifest = _write_dist_json(tmp_path / "distribution.json", _dist_doc(entry))

    # First hydrate publishes store + marker.
    distribution.hydrate_from_distribution(cfg, str(manifest))
    final_store = Path(cfg.datasets.root) / "v5/tcl_year.zarr"
    marker = final_store.with_name(final_store.name + distribution._MARKER_SUFFIX)
    marker.unlink()
    assert not marker.exists()

    calls = {"n": 0}
    real_download = distribution._download_to_temp

    def _download_spy(*args, **kwargs):
        calls["n"] += 1
        return real_download(*args, **kwargs)

    monkeypatch.setattr(distribution, "_download_to_temp", _download_spy)

    # Real path expectation: sentinel match + marker missing => _already_hydrated=False,
    # rerun steps 1-5, step 6 idempotent skip, marker rewritten.
    out = distribution.hydrate_from_distribution(cfg, str(manifest))
    assert out == [final_store]
    assert calls["n"] == 1
    assert marker.read_text(encoding="utf-8").strip() == entry["sha256"]


def test_existing_target_sha_conflict_fails_loud_not_certified(tmp_path):
    cfg = _cfg(tmp_path)
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    manifest = _write_dist_json(tmp_path / "distribution.json", _dist_doc(entry))
    distribution.hydrate_from_distribution(cfg, str(manifest))

    changed = dict(entry)
    changed["sha256"] = "1" * 64
    manifest2 = _write_dist_json(tmp_path / "distribution-2.json", _dist_doc(changed))
    with pytest.raises(RuntimeError, match="content conflict"):
        distribution.hydrate_from_distribution(cfg, str(manifest2))


def test_remote_manifest_file_url_rejected(tmp_path):
    cfg = _cfg(tmp_path)
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    doc = _dist_doc(entry)
    manifest_path = _write_dist_json(tmp_path / "distribution.json", doc)

    handler = partial(_QuietHandler, directory=str(tmp_path))
    with TCPServer(("127.0.0.1", 0), handler) as httpd:
        port = httpd.server_address[1]
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            url = f"http://127.0.0.1:{port}/{manifest_path.name}"
            with pytest.raises(ValueError, match="file:// artifact urls are not allowed"):
                distribution.hydrate_from_distribution(cfg, url)
        finally:
            httpd.shutdown()
            thread.join(timeout=5)


def test_remote_manifest_http_artifact_url_rejected(tmp_path):
    cfg = _cfg(tmp_path)
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    entry["url"] = "http://example.com/fake-artifact.tar.zst"
    doc = _dist_doc(entry)
    manifest_path = _write_dist_json(tmp_path / "distribution-http.json", doc)

    handler = partial(_QuietHandler, directory=str(tmp_path))
    with TCPServer(("127.0.0.1", 0), handler) as httpd:
        port = httpd.server_address[1]
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            url = f"http://127.0.0.1:{port}/{manifest_path.name}"
            with pytest.raises(ValueError, match="http artifact urls are not allowed"):
                distribution.hydrate_from_distribution(cfg, url)
        finally:
            httpd.shutdown()
            thread.join(timeout=5)


@pytest.mark.parametrize(
    "manifest_url",
    [
        "https://manifest.example.invalid/distribution.json",
        "http://manifest.example.invalid/distribution.json",
    ],
)
def test_remote_manifest_http_https_happy_path_hydrates_normally(tmp_path, monkeypatch, manifest_url):
    cfg = _cfg(tmp_path)
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")

    archive_file_url = entry["url"]
    archive_path = Path(archive_file_url.removeprefix("file://"))
    archive_payload = archive_path.read_bytes()

    entry = dict(entry)
    entry["url"] = "https://cdn.example.invalid/v5/tcl_year.zarr.tar.zst"
    manifest_payload = json.dumps(_dist_doc(entry)).encode("utf-8")

    def _fake_urlopen(url, timeout):
        _ = timeout
        if url == manifest_url:
            return _FakeResponse(manifest_payload, resolved_url=url)
        if url == entry["url"]:
            return _FakeResponse(archive_payload, resolved_url=url)
        raise AssertionError(f"unexpected urlopen url: {url}")

    monkeypatch.setattr(distribution.urllib.request, "urlopen", _fake_urlopen)

    out = distribution.hydrate_from_distribution(cfg, manifest_url)
    assert len(out) == 1
    final_store = Path(cfg.datasets.root) / "v5/tcl_year.zarr"
    assert final_store.exists()
    assert out[0] == final_store


def test_post_pull_opens_only_subset(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    e1 = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    e2 = _artifact_from_store(tmp_path, logical="int_dist", target_subpath="v3/intdist_date_conf.zarr")
    doc = _dist_doc(e1, e2, subset=["tcl_year"])
    manifest = _write_dist_json(tmp_path / "distribution.json", doc)

    calls: list[Path] = []
    real_open = distribution._open_zarr

    def _spy(path: Path):
        calls.append(path)
        return real_open(path)

    monkeypatch.setattr(distribution, "_open_zarr", _spy)
    distribution.hydrate_from_distribution(cfg, str(manifest))

    assert len(calls) == 1
    assert calls[0].as_posix().endswith("v5/tcl_year.zarr")


def test_shared_atomic_publish_is_used(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    manifest = _write_dist_json(tmp_path / "distribution.json", _dist_doc(entry))

    seen = {"n": 0}
    real = distribution.hydrate_core._atomic_publish_store

    def _spy(*args, **kwargs):
        seen["n"] += 1
        return real(*args, **kwargs)

    monkeypatch.setattr(distribution.hydrate_core, "_atomic_publish_store", _spy)
    distribution.hydrate_from_distribution(cfg, str(manifest))
    assert seen["n"] == 1


def test_cli_mutual_exclusivity(tmp_path):
    cfg_path = tmp_path / "config.yaml"
    cfg_path.write_text(
        "datasets:\n"
        "  root: ./data/current\n"
        "  cache_dir: ./data/cache\n"
        "  uris: {}\n",
        encoding="utf-8",
    )
    out = CliRunner().invoke(
        cli,
        [
            "hydrate",
            "--config",
            str(cfg_path),
            "--distribution",
            "distribution.json",
            "--manifest",
            "window-manifest.json",
        ],
    )
    assert out.exit_code != 0
    assert "mutually exclusive" in out.output


def test_distribution_example_matches_schema():
    doc = json.loads(Path("distribution.example.json").read_text(encoding="utf-8"))
    distribution._validate_manifest(doc)
