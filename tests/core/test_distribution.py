# SPDX-License-Identifier: Apache-2.0

"""Distribution manifest validation: schema, size caps, redirects and content rules."""

from __future__ import annotations

import json

import pytest

from app.core import distribution

from tests.distribution_support import (  # noqa: F401
    _FakeResponse,
    _artifact_from_store,
    _cfg,
    _dist_doc,
    _write_dist_json,
)

pytestmark = pytest.mark.register


def test_schema_version_mismatch_negative_control(tmp_path):
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    doc = _dist_doc(entry)
    doc["schema_version"] = 999
    p = _write_dist_json(tmp_path / "distribution.json", doc)
    with pytest.raises(ValueError, match="schema_version"):
        distribution.load_distribution(p)


def test_missing_key_negative_control(tmp_path):
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    doc = _dist_doc(entry)
    del doc["datasets"]
    p = _write_dist_json(tmp_path / "distribution.json", doc)
    with pytest.raises(ValueError, match="missing key"):
        distribution.load_distribution(p)


def test_subset_non_list_rejected_negative_control(tmp_path):
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    doc = _dist_doc(entry)
    doc["subset"] = "tcl_year"  # a bare string would be iterated character by character without the guard
    p = _write_dist_json(tmp_path / "distribution.json", doc)
    with pytest.raises(ValueError, match="subset must be a list"):
        distribution.load_distribution(p)


def test_datasets_non_list_rejected_negative_control(tmp_path):
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    doc = _dist_doc(entry)
    doc["datasets"] = {"only": entry}
    p = _write_dist_json(tmp_path / "distribution.json", doc)
    with pytest.raises(ValueError, match="datasets must be a list"):
        distribution.load_distribution(p)


def test_dataset_url_scheme_rejected_negative_control(tmp_path):
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    entry["url"] = "ftp://example.invalid/artifact.tar.zst"
    doc = _dist_doc(entry)
    p = _write_dist_json(tmp_path / "distribution.json", doc)
    with pytest.raises(ValueError, match="unsupported distribution url scheme") as exc:
        distribution.load_distribution(p)
    assert "[UMH-005]" in str(exc.value)


def test_manifest_max_bytes_rejected_negative_control(tmp_path):
    cfg = _cfg(tmp_path)
    cfg.datasets.distribution.manifest_max_bytes = 80

    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    doc = _dist_doc(entry)
    doc["collection"] = "x" * 512
    manifest = _write_dist_json(tmp_path / "distribution-too-big.json", doc)

    with pytest.raises(ValueError, match="manifest_max_bytes") as exc:
        distribution.hydrate_from_distribution(cfg, str(manifest))
    assert "[UMH-001]" in str(exc.value)


def test_remote_manifest_json_size_cap(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    cfg.datasets.distribution.manifest_max_bytes = 32

    # Remote payload intentionally oversized; must fail-loud before JSON parse or hydrate work.
    payload = b"{" + b'"x":' + b'"' + (b"a" * 256) + b'"}'

    def _fake_urlopen(url, timeout):
        _ = (timeout,)
        assert url.startswith("https://")
        return _FakeResponse(payload, resolved_url=url)

    monkeypatch.setattr(distribution.urllib.request, "urlopen", _fake_urlopen)

    with pytest.raises(ValueError, match="manifest_max_bytes") as exc:
        distribution.hydrate_from_distribution(cfg, "https://example.invalid/distribution.json")
    assert "[UMH-001]" in str(exc.value)


def test_local_manifest_cap_streams_bytes_not_path_stat_precheck(tmp_path, monkeypatch):
    p = tmp_path / "distribution-too-big.json"
    p.write_bytes(b"{" + b'"x":' + b'"' + (b"a" * 512) + b'"}')

    def _stat_boom(_self):
        raise AssertionError("local cap enforcement must not rely on Path.stat precheck")

    monkeypatch.setattr(type(p), "stat", _stat_boom)

    with pytest.raises(ValueError, match="manifest_max_bytes") as exc:
        distribution.load_distribution(p, max_bytes=64)
    assert "[UMH-001]" in str(exc.value)


def test_untrusted_manifest_contract_rules_exposed():
    expected = {f"UMH-{i:03d}" for i in range(1, 20)}
    assert expected.issubset(distribution._UNTRUSTED_MANIFEST_RULES)


def test_download_chunk_bytes_forwarded_from_config(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    cfg.datasets.distribution.download_chunk_bytes = 4096

    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    manifest = _write_dist_json(tmp_path / "distribution.json", _dist_doc(entry))

    seen = {"chunk": None}
    real_download = distribution._download_to_temp

    def _spy(
        url,
        temp_dir,
        *,
        timeout,
        allow_file,
        allow_insecure_http,
        chunk_bytes,
        expected_size,
        max_bytes,
    ):
        seen["chunk"] = chunk_bytes
        return real_download(
            url,
            temp_dir,
            timeout=timeout,
            allow_file=allow_file,
            allow_insecure_http=allow_insecure_http,
            chunk_bytes=chunk_bytes,
            expected_size=expected_size,
            max_bytes=max_bytes,
        )

    monkeypatch.setattr(distribution, "_download_to_temp", _spy)
    distribution.hydrate_from_distribution(cfg, str(manifest))

    assert seen["chunk"] == 4096


def test_dataset_entry_must_be_object_negative_control(tmp_path):
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    doc = _dist_doc(entry)
    doc["datasets"] = ["not-an-object"]
    p = _write_dist_json(tmp_path / "distribution-bad-entry.json", doc)
    with pytest.raises(ValueError, match="dataset entry must be an object") as exc:
        distribution.load_distribution(p)
    assert "[UMH-003]" in str(exc.value)


@pytest.mark.parametrize(
    "field,bad,match,rule",
    [
        ("url", 123, "non-empty string", "UMH-005"),
        ("compression", 123, "unsupported compression", None),
        ("sha256", 123, "64 lowercase hex", None),
        ("target_subpath", 123, "target_subpath must be a string", "UMH-006"),
        ("declared_constants", [], "declared_constants must be a dict", None),
    ],
)
def test_manifest_dataset_field_wrong_type_rejected_negative_control(tmp_path, field, bad, match, rule):
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    entry[field] = bad
    doc = _dist_doc(entry)
    p = _write_dist_json(tmp_path / f"distribution-wrong-type-{field}.json", doc)
    with pytest.raises(ValueError, match=match) as exc:
        distribution.load_distribution(p)
    if rule is not None:
        assert f"[{rule}]" in str(exc.value)


def test_subset_duplicates_rejected_negative_control(tmp_path):
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    doc = _dist_doc(entry, subset=["tcl_year", "tcl_year"])
    p = _write_dist_json(tmp_path / "distribution-bad-subset.json", doc)
    with pytest.raises(ValueError, match="subset has duplicate") as exc:
        distribution.load_distribution(p)
    assert "[UMH-004]" in str(exc.value)


def test_manifest_max_datasets_rejected_negative_control(tmp_path):
    cfg = _cfg(tmp_path)
    cfg.datasets.distribution.manifest_max_datasets = 1

    e1 = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    e2 = _artifact_from_store(tmp_path, logical="int_dist", target_subpath="v3/intdist_date_conf.zarr")
    manifest = _write_dist_json(tmp_path / "distribution-too-many.json", _dist_doc(e1, e2))

    with pytest.raises(ValueError, match="manifest_max_datasets") as exc:
        distribution.hydrate_from_distribution(cfg, str(manifest))
    assert "[UMH-003]" in str(exc.value)


def test_artifact_max_bytes_rejected_negative_control(tmp_path):
    cfg = _cfg(tmp_path)
    cfg.datasets.distribution.artifact_max_bytes = 1

    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    manifest = _write_dist_json(tmp_path / "distribution-cap.json", _dist_doc(entry))

    with pytest.raises(ValueError, match="artifact_max_bytes") as exc:
        distribution.hydrate_from_distribution(cfg, str(manifest))
    assert "[UMH-007]" in str(exc.value)


def test_extracted_max_bytes_rejected_negative_control(tmp_path):
    cfg = _cfg(tmp_path)
    cfg.datasets.distribution.extracted_max_bytes = 8

    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    entry["extracted_size_bytes"] = 1024
    manifest = _write_dist_json(tmp_path / "distribution-extracted-cap.json", _dist_doc(entry))

    with pytest.raises(ValueError, match="extracted_max_bytes") as exc:
        distribution.hydrate_from_distribution(cfg, str(manifest))
    assert "[UMH-008]" in str(exc.value)


@pytest.mark.parametrize(
    "field,bad,rule,match",
    [
        ("size_bytes", 0, "UMH-007", "positive int"),
        ("size_bytes", -1, "UMH-007", "positive int"),
        ("size_bytes", "1", "UMH-007", "positive int"),
        ("size_bytes", True, "UMH-007", "positive int"),
        ("extracted_size_bytes", 0, "UMH-008", "positive int"),
        ("extracted_size_bytes", -1, "UMH-008", "positive int"),
        ("extracted_size_bytes", "1", "UMH-008", "positive int"),
        ("extracted_size_bytes", False, "UMH-008", "positive int"),
    ],
)
def test_manifest_declared_size_fields_reject_wrong_type_or_non_positive_negative_control(
    tmp_path,
    field,
    bad,
    rule,
    match,
):
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    entry[field] = bad
    doc = _dist_doc(entry)
    p = _write_dist_json(tmp_path / f"distribution-bad-{field}.json", doc)
    with pytest.raises(ValueError, match=match) as exc:
        distribution.load_distribution(p)
    assert f"[{rule}]" in str(exc.value)


def test_manifest_declared_compression_ratio_bomb_rejected_negative_control(tmp_path):
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    entry["size_bytes"] = 8
    entry["extracted_size_bytes"] = 10000
    doc = _dist_doc(entry)
    p = _write_dist_json(tmp_path / "distribution-ratio-bomb.json", doc)

    with pytest.raises(ValueError, match="max_compression_ratio") as exc:
        distribution.load_distribution(p, max_compression_ratio=32.0)
    assert "[UMH-019]" in str(exc.value)


def test_extract_rejects_compression_bomb(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    entry["size_bytes"] = 16
    entry["extracted_size_bytes"] = 10_000_000
    manifest = _write_dist_json(tmp_path / "distribution-ratio-bomb-hydrate.json", _dist_doc(entry))

    called = {"download": 0}

    def _download_boom(*_args, **_kwargs):
        called["download"] += 1
        raise AssertionError("download must not start when declared compression ratio is rejected")

    monkeypatch.setattr(distribution, "_download_to_temp", _download_boom)

    with pytest.raises(ValueError, match="max_compression_ratio") as exc:
        distribution.hydrate_from_distribution(cfg, str(manifest))

    assert "[UMH-019]" in str(exc.value)
    assert called["download"] == 0


def test_manifest_duplicate_archive_output_path_rejected_negative_control(tmp_path):
    e1 = _artifact_from_store(
        tmp_path,
        logical="tcl_year",
        target_subpath="v5/tcl_year.zarr",
        compression="tar",
    )
    e2 = _artifact_from_store(
        tmp_path,
        logical="int_dist",
        target_subpath="v5/tcl_year.zarr",
        compression="tar.zst",
    )
    doc = _dist_doc(e1, e2)

    with pytest.raises(ValueError, match="duplicate target_subpath|duplicate archive output"):
        distribution.load_distribution(_write_dist_json(tmp_path / "distribution-dup-archive-path.json", doc))


def test_manifest_https_redirect_downgrade_rejected_negative_control(tmp_path, monkeypatch):
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    payload = json.dumps(_dist_doc(entry)).encode("utf-8")

    def _fake_urlopen(url, timeout):
        _ = timeout
        assert url.startswith("https://")
        return _FakeResponse(payload, resolved_url="http://example.invalid/distribution.json")

    monkeypatch.setattr(distribution.urllib.request, "urlopen", _fake_urlopen)

    with pytest.raises(ValueError, match="redirect policy") as exc:
        distribution.load_distribution("https://example.invalid/distribution.json")
    assert "[UMH-002]" in str(exc.value)


def test_artifact_redirect_to_file_rejected_negative_control(tmp_path, monkeypatch):
    payload = b"abc"

    def _fake_urlopen(url, timeout):
        _ = (url, timeout)
        return _FakeResponse(payload, resolved_url=(tmp_path / "archive.bin").resolve().as_uri())

    monkeypatch.setattr(distribution.urllib.request, "urlopen", _fake_urlopen)

    with pytest.raises(ValueError, match="redirect policy") as exc:
        distribution._download_to_temp(
            "https://example.invalid/artifact.tar.zst",
            tmp_path,
            timeout=10,
            allow_file=False,
            allow_insecure_http=False,
            chunk_bytes=64,
            expected_size=3,
            max_bytes=1024,
        )
    assert "[UMH-009]" in str(exc.value)
