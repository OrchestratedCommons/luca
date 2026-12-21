# SPDX-License-Identifier: Apache-2.0

"""Archive extraction safety: size caps, duplicate/unsafe members and download limits."""

from __future__ import annotations

import io
import os
import tarfile

import pytest

from app.core import distribution

from tests.distribution_support import (  # noqa: F401
    _FakeResponse,
    _write_tar_archive,
    _write_tar_zst_archive,
)

pytestmark = pytest.mark.register


def test_extract_archive_byte_cap_fails_loud(tmp_path):
    archive = tmp_path / "payload.tar"
    _write_tar_archive(archive, [("store/data.bin", b"0123456789")])
    extract_dir = tmp_path / "extract"

    with pytest.raises(RuntimeError, match="extracted payload exceeds configured cap") as exc:
        distribution._extract_archive(
            archive,
            "tar",
            extract_dir,
            name="v5/tcl_year.zarr",
            zstd_max_window_size=2**31,
            expected_extracted_size_bytes=4,
            extracted_max_bytes=4096,
            extracted_size_tolerance_bytes=0,
            archive_member_max_count=100,
            archive_member_max_bytes=1024,
        )
    assert "[UMH-014]" in str(exc.value)
    assert not extract_dir.exists(), "partial extraction must be cleaned on cap exceed"


def test_extract_archive_declared_size_tolerance_allows_bounded_overflow(tmp_path):
    archive = tmp_path / "within-tolerance.tar"
    _write_tar_archive(archive, [("store/data.bin", b"0123456789")])
    extract_dir = tmp_path / "extract-ok"

    distribution._extract_archive(
        archive,
        "tar",
        extract_dir,
        name="v5/tcl_year.zarr",
        zstd_max_window_size=2**31,
        expected_extracted_size_bytes=9,
        extracted_max_bytes=4096,
        extracted_size_tolerance_bytes=1,
        archive_member_max_count=100,
        archive_member_max_bytes=1024,
    )
    assert extract_dir.exists()


def test_extracted_size_enforced(tmp_path, monkeypatch):
    archive = tmp_path / "realized-over-cap.tar"
    _write_tar_archive(archive, [("store/header.bin", b"ok")])
    extract_dir = tmp_path / "extract-realized-over"

    def _fake_extractall_checked(*_args, **_kwargs):
        payload = extract_dir / "store" / "actual.bin"
        payload.parent.mkdir(parents=True, exist_ok=True)
        payload.write_bytes(b"0123456789")

    monkeypatch.setattr(distribution, "_extractall_checked", _fake_extractall_checked)

    with pytest.raises(RuntimeError, match="extracted payload exceeds configured cap") as exc:
        distribution._extract_archive(
            archive,
            "tar",
            extract_dir,
            name="v5/tcl_year.zarr",
            zstd_max_window_size=2**31,
            expected_extracted_size_bytes=4,
            extracted_max_bytes=4096,
            extracted_size_tolerance_bytes=0,
            archive_member_max_count=100,
            archive_member_max_bytes=1024,
        )
    assert "[UMH-014]" in str(exc.value)
    assert not extract_dir.exists(), "partial extraction must be cleaned on post-extract cap exceed"


def test_extract_archive_declared_size_underflow_rejected_negative_control(tmp_path, monkeypatch):
    archive = tmp_path / "realized-under-cap.tar"
    _write_tar_archive(archive, [("store/header.bin", b"ok")])
    extract_dir = tmp_path / "extract-realized-under"

    def _fake_extractall_checked(*_args, **_kwargs):
        payload = extract_dir / "store" / "actual.bin"
        payload.parent.mkdir(parents=True, exist_ok=True)
        payload.write_bytes(b"01")

    monkeypatch.setattr(distribution, "_extractall_checked", _fake_extractall_checked)

    with pytest.raises(RuntimeError, match="smaller than declared") as exc:
        distribution._extract_archive(
            archive,
            "tar",
            extract_dir,
            name="v5/tcl_year.zarr",
            zstd_max_window_size=2**31,
            expected_extracted_size_bytes=10,
            extracted_max_bytes=4096,
            extracted_size_tolerance_bytes=1,
            archive_member_max_count=100,
            archive_member_max_bytes=1024,
        )
    assert "[UMH-014]" in str(exc.value)
    assert not extract_dir.exists(), "partial extraction must be cleaned on declared-size underflow"


def test_extract_archive_duplicate_member_rejected_negative_control(tmp_path):
    archive = tmp_path / "dup.tar"
    _write_tar_archive(archive, [("store/data.bin", b"1"), ("store/data.bin", b"2")])

    with pytest.raises(RuntimeError, match="duplicate tar member path") as exc:
        distribution._extract_archive(
            archive,
            "tar",
            tmp_path / "extract",
            name="v5/tcl_year.zarr",
            zstd_max_window_size=2**31,
            expected_extracted_size_bytes=2,
            extracted_max_bytes=4096,
            extracted_size_tolerance_bytes=0,
            archive_member_max_count=100,
            archive_member_max_bytes=1024,
        )
    assert "[UMH-015]" in str(exc.value)


def test_extract_rejects_traversal_member(tmp_path):
    archive = tmp_path / "unsafe-path.tar"
    _write_tar_archive(archive, [("../escape", b"bad")])
    extract_dir = tmp_path / "extract"
    escaped = tmp_path / "escape"

    with pytest.raises(RuntimeError, match="unsafe tar member path") as exc:
        distribution._extract_archive(
            archive,
            "tar",
            extract_dir,
            name="v5/tcl_year.zarr",
            zstd_max_window_size=2**31,
            expected_extracted_size_bytes=4,
            extracted_max_bytes=4096,
            extracted_size_tolerance_bytes=0,
            archive_member_max_count=100,
            archive_member_max_bytes=1024,
        )
    assert "[UMH-011]" in str(exc.value)
    assert not escaped.exists(), "traversal payload must not write outside extract root"
    assert not extract_dir.exists(), "partial extraction must be cleaned on traversal rejection"


def test_extract_archive_backslash_path_rejected_negative_control(tmp_path):
    archive = tmp_path / "unsafe-backslash.tar"
    _write_tar_archive(archive, [("store\\..\\escape", b"bad")])

    with pytest.raises(RuntimeError, match="unsafe tar member path") as exc:
        distribution._extract_archive(
            archive,
            "tar",
            tmp_path / "extract-backslash",
            name="v5/tcl_year.zarr",
            zstd_max_window_size=2**31,
            expected_extracted_size_bytes=4,
            extracted_max_bytes=4096,
            extracted_size_tolerance_bytes=0,
            archive_member_max_count=100,
            archive_member_max_bytes=1024,
        )
    assert "[UMH-011]" in str(exc.value)


def test_extract_archive_fifo_member_rejected_negative_control(tmp_path):
    archive = tmp_path / "unsafe-fifo.tar"
    with tarfile.open(archive, "w") as tf:
        info = tarfile.TarInfo(name="store/fifo")
        info.type = tarfile.FIFOTYPE
        info.size = 0
        tf.addfile(info)

    with pytest.raises(RuntimeError, match="unsafe tar member type") as exc:
        distribution._extract_archive(
            archive,
            "tar",
            tmp_path / "extract-fifo",
            name="v5/tcl_year.zarr",
            zstd_max_window_size=2**31,
            expected_extracted_size_bytes=0,
            extracted_max_bytes=4096,
            extracted_size_tolerance_bytes=0,
            archive_member_max_count=100,
            archive_member_max_bytes=1024,
        )
    assert "[UMH-011]" in str(exc.value)


def test_extract_rejects_symlink_member(tmp_path):
    archive = tmp_path / "unsafe-symlink.tar"
    with tarfile.open(archive, "w") as tf:
        info = tarfile.TarInfo(name="store/link")
        info.type = tarfile.SYMTYPE
        info.linkname = "../escape"
        tf.addfile(info)

    with pytest.raises(RuntimeError, match="unsafe tar member type") as exc:
        distribution._extract_archive(
            archive,
            "tar",
            tmp_path / "extract-symlink",
            name="v5/tcl_year.zarr",
            zstd_max_window_size=2**31,
            expected_extracted_size_bytes=1,
            extracted_max_bytes=4096,
            extracted_size_tolerance_bytes=0,
            archive_member_max_count=100,
            archive_member_max_bytes=1024,
        )
    assert "[UMH-011]" in str(exc.value)


def test_extract_archive_hardlink_member_rejected_negative_control(tmp_path):
    archive = tmp_path / "unsafe-hardlink.tar"
    with tarfile.open(archive, "w") as tf:
        target = tarfile.TarInfo(name="store/data.bin")
        target.size = 1
        tf.addfile(target, io.BytesIO(b"1"))

        link = tarfile.TarInfo(name="store/hardlink")
        link.type = tarfile.LNKTYPE
        link.linkname = "store/data.bin"
        tf.addfile(link)

    with pytest.raises(RuntimeError, match="unsafe tar member type") as exc:
        distribution._extract_archive(
            archive,
            "tar",
            tmp_path / "extract-hardlink",
            name="v5/tcl_year.zarr",
            zstd_max_window_size=2**31,
            expected_extracted_size_bytes=2,
            extracted_max_bytes=4096,
            extracted_size_tolerance_bytes=0,
            archive_member_max_count=100,
            archive_member_max_bytes=1024,
        )
    assert "[UMH-011]" in str(exc.value)


def test_extract_archive_device_member_rejected_negative_control(tmp_path):
    archive = tmp_path / "unsafe-device.tar"
    with tarfile.open(archive, "w") as tf:
        info = tarfile.TarInfo(name="store/dev")
        info.type = tarfile.CHRTYPE
        info.devmajor = 1
        info.devminor = 7
        tf.addfile(info)

    with pytest.raises(RuntimeError, match="unsafe tar member type") as exc:
        distribution._extract_archive(
            archive,
            "tar",
            tmp_path / "extract-device",
            name="v5/tcl_year.zarr",
            zstd_max_window_size=2**31,
            expected_extracted_size_bytes=1,
            extracted_max_bytes=4096,
            extracted_size_tolerance_bytes=0,
            archive_member_max_count=100,
            archive_member_max_bytes=1024,
        )
    assert "[UMH-011]" in str(exc.value)


def test_extract_archive_refuses_symlink_parent_path_toctou_negative_control(tmp_path):
    if not hasattr(os, "symlink"):
        pytest.skip("symlink not supported on this platform")

    archive = tmp_path / "path-race.tar"
    _write_tar_archive(archive, [("store/data.bin", b"ok")])

    extract_dir = tmp_path / "extract-race"
    outside = tmp_path / "outside"
    outside.mkdir(parents=True, exist_ok=True)
    extract_dir.mkdir(parents=True, exist_ok=True)
    (extract_dir / "store").symlink_to(outside, target_is_directory=True)

    with pytest.raises(RuntimeError, match="unsafe tar member path") as exc:
        distribution._extract_archive(
            archive,
            "tar",
            extract_dir,
            name="v5/tcl_year.zarr",
            zstd_max_window_size=2**31,
            expected_extracted_size_bytes=2,
            extracted_max_bytes=4096,
            extracted_size_tolerance_bytes=0,
            archive_member_max_count=100,
            archive_member_max_bytes=1024,
        )
    assert "[UMH-011]" in str(exc.value)
    assert not extract_dir.exists(), "partial extraction must be cleaned on path-race rejection"


def test_extract_archive_member_count_cap_rejected_negative_control(tmp_path):
    archive = tmp_path / "too-many-members.tar"
    _write_tar_archive(archive, [("store/a.bin", b"a"), ("store/b.bin", b"b")])

    with pytest.raises(RuntimeError, match="archive_member_max_count") as exc:
        distribution._extract_archive(
            archive,
            "tar",
            tmp_path / "extract",
            name="v5/tcl_year.zarr",
            zstd_max_window_size=2**31,
            expected_extracted_size_bytes=2,
            extracted_max_bytes=4096,
            extracted_size_tolerance_bytes=0,
            archive_member_max_count=1,
            archive_member_max_bytes=1024,
        )
    assert "[UMH-012]" in str(exc.value)


def test_extract_archive_member_size_cap_rejected_negative_control(tmp_path):
    archive = tmp_path / "too-large-member.tar"
    _write_tar_archive(archive, [("store/data.bin", b"0123456789")])

    with pytest.raises(RuntimeError, match="archive_member_max_bytes") as exc:
        distribution._extract_archive(
            archive,
            "tar",
            tmp_path / "extract",
            name="v5/tcl_year.zarr",
            zstd_max_window_size=2**31,
            expected_extracted_size_bytes=10,
            extracted_max_bytes=4096,
            extracted_size_tolerance_bytes=0,
            archive_member_max_count=100,
            archive_member_max_bytes=4,
        )
    assert "[UMH-013]" in str(exc.value)


def test_extract_archive_tar_zst_member_count_cap_rejected_negative_control(tmp_path):
    archive = tmp_path / "too-many-members.tar.zst"
    _write_tar_zst_archive(archive, [("store/a.bin", b"a"), ("store/b.bin", b"b")])
    extract_dir = tmp_path / "extract-zst"

    with pytest.raises(RuntimeError, match="archive_member_max_count") as exc:
        distribution._extract_archive(
            archive,
            "tar.zst",
            extract_dir,
            name="v5/tcl_year.zarr",
            zstd_max_window_size=2**31,
            expected_extracted_size_bytes=2,
            extracted_max_bytes=4096,
            extracted_size_tolerance_bytes=0,
            archive_member_max_count=1,
            archive_member_max_bytes=1024,
        )
    assert "[UMH-012]" in str(exc.value)
    assert not extract_dir.exists(), "partial extraction must be cleaned on cap exceed"


def test_download_stream_cap_rejected_negative_control(tmp_path, monkeypatch):
    payload = b"0123456789"

    def _fake_urlopen(url, timeout):
        _ = (url, timeout)
        return _FakeResponse(payload, resolved_url="https://example.invalid/archive.tar.zst")

    monkeypatch.setattr(distribution.urllib.request, "urlopen", _fake_urlopen)

    with pytest.raises(RuntimeError, match="download exceeded configured size cap") as exc:
        distribution._download_to_temp(
            "https://example.invalid/archive.tar.zst",
            tmp_path,
            timeout=10,
            allow_file=False,
            allow_insecure_http=False,
            chunk_bytes=4,
            expected_size=5,
            max_bytes=64,
        )
    assert "[UMH-010]" in str(exc.value)
