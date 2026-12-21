# SPDX-License-Identifier: Apache-2.0

"""Building a distribution: pack layout, manifest base URL, on-disk subset checks and declared constants."""

from __future__ import annotations

from pathlib import Path

import pytest
from click.testing import CliRunner

from app.cli import cli
from app.config import AppConfig, DatasetConfig
from app.core import distribution

from tests.distribution_support import (  # noqa: F401
    _artifact_from_store,
    _cfg,
    _dist_doc,
    _write_intdist_store,
    _write_tcl_store,
)

pytestmark = pytest.mark.register


@pytest.mark.parametrize("bad_subpath", ["../escape.zarr", "/abs/path.zarr", ".", "", "/"])
def test_pack_store_escape_stage_root_rejected_negative_control(tmp_path, bad_subpath):
    store = tmp_path / "src" / "v5/tcl_year.zarr"
    _write_tcl_store(store)
    stage = tmp_path / "stage"

    with pytest.raises(RuntimeError, match="target_subpath|stage_root") as exc:
        distribution._pack_store(store, stage, bad_subpath, "tar.zst")
    assert "[UMH-016]" in str(exc.value)
    assert not stage.exists(), "_pack_store must fail before any stage_root write"


def test_pack_store_rejects_absolute_target_subpath_before_write(tmp_path):
    store = tmp_path / "src" / "v5/tcl_year.zarr"
    _write_tcl_store(store)
    stage = tmp_path / "stage"

    with pytest.raises(RuntimeError, match="target_subpath|stage_root") as exc:
        distribution._pack_store(store, stage, "/absolute/escape.zarr", "tar.zst")

    assert "[UMH-016]" in str(exc.value)
    assert not stage.exists(), "absolute target_subpath must be rejected before stage writes"


def test_resolve_target_store_escape_root_rejected_negative_control(tmp_path):
    cfg = _cfg(tmp_path)
    with pytest.raises(RuntimeError, match="escapes datasets.root") as exc:
        distribution._resolve_target_store(cfg, "../escape.zarr")
    assert "[UMH-017]" in str(exc.value)


def test_pack_store_writes_at_target_subpath_layout(tmp_path):
    store = tmp_path / "src" / "v5/tcl_year.zarr"
    _write_tcl_store(store)
    stage = tmp_path / "stage"

    out = distribution._pack_store(store, stage, "v5/tcl_year.zarr", "tar.zst")
    assert out == stage / "v5/tcl_year.zarr.tar.zst"
    assert out.exists()
    assert not (stage / "tcl_year.zarr.tar.zst").exists()


def test_distinct_subpaths_same_basename_no_collision(tmp_path):
    stage = tmp_path / "stage"

    store_a = tmp_path / "src" / "a/data.zarr"
    store_b = tmp_path / "src" / "b/data.zarr"
    _write_tcl_store(store_a, value=7)
    _write_tcl_store(store_b, value=9)

    out_a = distribution._pack_store(store_a, stage, "a/data.zarr", "tar.zst")
    out_b = distribution._pack_store(store_b, stage, "b/data.zarr", "tar.zst")

    assert out_a == stage / "a/data.zarr.tar.zst"
    assert out_b == stage / "b/data.zarr.tar.zst"
    assert out_a != out_b
    assert out_a.exists() and out_b.exists()

    packed = sorted(p.relative_to(stage).as_posix() for p in stage.rglob("*.tar.zst"))
    assert packed == ["a/data.zarr.tar.zst", "b/data.zarr.tar.zst"]


def test_manifest_url_matches_on_disk_archive_path(tmp_path, monkeypatch):
    cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(tmp_path / "root"),
            cache_dir=str(tmp_path / "cache"),
            uris={
                "tcl_year": "{root}/v5/tcl_year.zarr",
                "int_dist": "{root}/v3/intdist_date_conf.zarr",
            },
        )
    )
    stores = {
        "tcl_zarr": tmp_path / "store" / "v5/tcl_year.zarr",
        "int_dist_zarr": tmp_path / "store" / "v3/intdist_date_conf.zarr",
    }
    _write_tcl_store(stores["tcl_zarr"])
    _write_intdist_store(stores["int_dist_zarr"])

    monkeypatch.setattr(distribution, "_DATASET_KEYS", {"tcl_year": "tcl_zarr", "int_dist": "int_dist_zarr"})
    monkeypatch.setattr(distribution.hydrate_core, "hydrate_window", lambda _cfg, ds_key, _extent: stores[ds_key])

    base_url = "https://example.invalid/base"
    out_path = tmp_path / "distribution-out.json"
    doc = distribution.build_manifest(
        cfg,
        extent=distribution.extent_to_geom([0, 0, 1, 1]),
        out_path=out_path,
        base_url=base_url,
        compression="tar.zst",
    )

    stage_root = Path(cfg.datasets.cache_dir).parent / ".dist-build"
    base = base_url.rstrip("/") + "/"
    for ds in doc["datasets"]:
        tail = ds["url"]
        assert tail.startswith(base)
        rel_tail = tail[len(base):]
        on_disk = stage_root / rel_tail
        assert on_disk.exists(), f"missing packed artifact for {ds['logical_name']}: {rel_tail}"


def test_stage_root_no_stale_archive(tmp_path, monkeypatch):
    cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(tmp_path / "root"),
            cache_dir=str(tmp_path / "cache"),
            uris={"tcl_year": "{root}/v5/tcl_year.zarr"},
        )
    )
    store = tmp_path / "store" / "v5/tcl_year.zarr"
    _write_tcl_store(store)

    stage_root = Path(cfg.datasets.cache_dir).parent / ".dist-build"
    stale = stage_root / "stale" / "old.tar.zst"
    stale.parent.mkdir(parents=True, exist_ok=True)
    stale.write_bytes(b"stale")
    assert stale.exists()

    monkeypatch.setattr(distribution, "_DATASET_KEYS", {"tcl_year": "tcl_zarr"})
    monkeypatch.setattr(distribution.hydrate_core, "hydrate_window", lambda *_args, **_kwargs: store)

    distribution.build_manifest(
        cfg,
        extent=distribution.extent_to_geom([0, 0, 1, 1]),
        out_path=tmp_path / "distribution-out.json",
        base_url="https://example.invalid/base",
        compression="tar.zst",
    )

    assert not stale.exists(), "build start must clear stale stage_root artifacts"


def test_build_manifest_empty_base_url_rejected_negative_control(tmp_path, monkeypatch):
    cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(tmp_path / "root"),
            cache_dir=str(tmp_path / "cache"),
            uris={"tcl_year": "{root}/v5/tcl_year.zarr"},
        )
    )
    store = tmp_path / "store" / "v5/tcl_year.zarr"
    _write_tcl_store(store)

    monkeypatch.setattr(distribution, "_DATASET_KEYS", {"tcl_year": "tcl_zarr"})
    monkeypatch.setattr(distribution.hydrate_core, "hydrate_window", lambda *_args, **_kwargs: store)

    with pytest.raises(ValueError, match="non-empty base_url"):
        distribution.build_manifest(
            cfg,
            extent=distribution.extent_to_geom([0, 0, 1, 1]),
            out_path=tmp_path / "distribution-out.json",
            base_url="",
            compression="tar.zst",
        )


def test_build_manifest_invalid_base_url_scheme_rejected_negative_control(tmp_path, monkeypatch):
    cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(tmp_path / "root"),
            cache_dir=str(tmp_path / "cache"),
            uris={"tcl_year": "{root}/v5/tcl_year.zarr"},
        )
    )
    store = tmp_path / "store" / "v5/tcl_year.zarr"
    _write_tcl_store(store)

    monkeypatch.setattr(distribution, "_DATASET_KEYS", {"tcl_year": "tcl_zarr"})
    monkeypatch.setattr(distribution.hydrate_core, "hydrate_window", lambda *_args, **_kwargs: store)

    with pytest.raises(ValueError, match="unsupported distribution url scheme"):
        distribution.build_manifest(
            cfg,
            extent=distribution.extent_to_geom([0, 0, 1, 1]),
            out_path=tmp_path / "distribution-out.json",
            base_url="ftp://example.invalid/base",
            compression="tar.zst",
        )


def test_build_manifest_base_url_rejected_before_hydrate_negative_control(tmp_path, monkeypatch):
    cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(tmp_path / "root"),
            cache_dir=str(tmp_path / "cache"),
            uris={"tcl_year": "{root}/v5/tcl_year.zarr"},
        )
    )
    monkeypatch.setattr(distribution, "_DATASET_KEYS", {"tcl_year": "tcl_zarr"})

    called = {"hydrate": 0}

    def _hydrate_boom(*_args, **_kwargs):
        called["hydrate"] += 1
        raise AssertionError("hydrate_window must not run when base_url prevalidation fails")

    monkeypatch.setattr(distribution.hydrate_core, "hydrate_window", _hydrate_boom)

    with pytest.raises(ValueError, match="unsupported distribution url scheme"):
        distribution.build_manifest(
            cfg,
            extent=distribution.extent_to_geom([0, 0, 1, 1]),
            out_path=tmp_path / "distribution-out.json",
            base_url="ftp://example.invalid/base",
            compression="tar.zst",
        )

    assert called["hydrate"] == 0


@pytest.mark.parametrize("bad_base_url", ["", "example.invalid/base"])
def test_empty_or_schemeless_base_url_manifest_rejected(tmp_path, monkeypatch, bad_base_url):
    cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(tmp_path / "root"),
            cache_dir=str(tmp_path / "cache"),
            uris={"tcl_year": "{root}/v5/tcl_year.zarr"},
        )
    )
    store = tmp_path / "store" / "v5/tcl_year.zarr"
    _write_tcl_store(store)

    monkeypatch.setattr(distribution, "_DATASET_KEYS", {"tcl_year": "tcl_zarr"})
    monkeypatch.setattr(distribution.hydrate_core, "hydrate_window", lambda *_args, **_kwargs: store)

    with pytest.raises(ValueError, match="non-empty base_url|unsupported distribution url scheme"):
        distribution.build_manifest(
            cfg,
            extent=distribution.extent_to_geom([0, 0, 1, 1]),
            out_path=tmp_path / "distribution-out.json",
            base_url=bad_base_url,
            compression="tar.zst",
        )


def test_build_manifest_target_subpath_validated_before_any_stage_write(tmp_path, monkeypatch):
    cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(tmp_path / "root"),
            cache_dir=str(tmp_path / "cache"),
            uris={"tcl_year": "{root}/../escape.zarr"},
        )
    )

    monkeypatch.setattr(distribution, "_DATASET_KEYS", {"tcl_year": "tcl_zarr"})

    called = {"hydrate": 0}

    def _hydrate_boom(*_args, **_kwargs):
        called["hydrate"] += 1
        raise AssertionError("hydrate_window must not be called when target_subpath prevalidation fails")

    monkeypatch.setattr(distribution.hydrate_core, "hydrate_window", _hydrate_boom)

    with pytest.raises(ValueError, match="target_subpath") as exc:
        distribution.build_manifest(
            cfg,
            extent=distribution.extent_to_geom([0, 0, 1, 1]),
            out_path=tmp_path / "distribution-out.json",
            base_url="https://example.invalid/base",
            compression="tar.zst",
        )

    assert "[UMH-016]" in str(exc.value)
    assert called["hydrate"] == 0
    stage_root = Path(cfg.datasets.cache_dir).parent / ".dist-build"
    assert stage_root.exists()
    assert not any(stage_root.rglob("*")), "stage_root should remain empty on prevalidation failure"


def test_on_disk_subset_assert_uses_archive_relpaths_negative_control(tmp_path):
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    doc = _dist_doc(entry)

    stage_root = tmp_path / "stage"
    stage_root.mkdir(parents=True, exist_ok=True)

    # Defect shape: flattened basename path instead of full target_subpath prefix.
    built_relpaths = ["tcl_year.zarr.tar.zst"]
    with pytest.raises(RuntimeError, match="archive subset mismatch"):
        distribution._assert_on_disk_subset_of_manifest(doc, stage_root, built_relpaths)


def test_on_disk_subset_assert_scans_stage_root_negative_control(tmp_path):
    entry = {
        "logical_name": "tcl_year",
        "url": "https://example.invalid/v5/tcl_year.zarr.tar.zst",
        "compression": "tar.zst",
        "sha256": "0" * 64,
        "size_bytes": 1,
        "extracted_size_bytes": 1,
        "target_subpath": "v5/tcl_year.zarr",
        "declared_constants": {},
    }
    doc = _dist_doc(entry)

    stage_root = tmp_path / "scan-stage"
    stage_root.mkdir(parents=True, exist_ok=True)
    wrong = stage_root / "tcl_year.zarr.tar.zst"
    wrong.parent.mkdir(parents=True, exist_ok=True)
    wrong.write_bytes(b"not-the-declared-relpath")

    # Forge built_relpaths to match the declared ones; the on-disk scan must still catch the missing
    # actual file at v5/tcl_year.zarr.tar.zst.
    built_relpaths = ["v5/tcl_year.zarr.tar.zst"]
    with pytest.raises(RuntimeError, match="missing on disk"):
        distribution._assert_on_disk_subset_of_manifest(doc, stage_root, built_relpaths)


def test_on_disk_subset_assert_rejects_extra_undeclared_archive_negative_control(tmp_path):
    entry = {
        "logical_name": "tcl_year",
        "url": "https://example.invalid/v5/tcl_year.zarr.tar.zst",
        "compression": "tar.zst",
        "sha256": "0" * 64,
        "size_bytes": 1,
        "extracted_size_bytes": 1,
        "target_subpath": "v5/tcl_year.zarr",
        "declared_constants": {},
    }
    doc = _dist_doc(entry)

    stage_root = tmp_path / "scan-stage-extra"
    declared_file = stage_root / "v5/tcl_year.zarr.tar.zst"
    declared_file.parent.mkdir(parents=True, exist_ok=True)
    declared_file.write_bytes(b"declared")

    extra_file = stage_root / "stale/old-extra.tar.zst"
    extra_file.parent.mkdir(parents=True, exist_ok=True)
    extra_file.write_bytes(b"extra")

    built_relpaths = ["v5/tcl_year.zarr.tar.zst"]
    with pytest.raises(RuntimeError, match="unexpected undeclared"):
        distribution._assert_on_disk_subset_of_manifest(doc, stage_root, built_relpaths)


def test_sole_store_dir_rejects_top_level_extras_negative_control(tmp_path):
    staged = tmp_path / "staged"
    (staged / "store").mkdir(parents=True, exist_ok=True)
    (staged / "extra.txt").write_bytes(b"extra")

    with pytest.raises(RuntimeError, match="exactly one top-level store dir") as exc:
        distribution._sole_store_dir(staged, name="v5/tcl_year.zarr")
    assert "[UMH-018]" in str(exc.value)


def test_declared_constant_drift_warns(tmp_path):
    cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(tmp_path / "root"),
            cache_dir=str(tmp_path / "cache"),
            uris={},
            declared_constants={"max_tcl_code": 24, "max_alert_day": 4199},
        )
    )
    with pytest.warns(RuntimeWarning, match="declared_constants drift"):
        distribution._check_declared_constants(cfg, {"declared_constants": {"max_tcl_code": 25}})


def test_declared_constant_no_drift_silent(tmp_path):
    import warnings

    cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(tmp_path / "root"),
            cache_dir=str(tmp_path / "cache"),
            uris={},
            declared_constants={"max_tcl_code": 24},
        )
    )
    with warnings.catch_warnings(record=True) as rec:
        warnings.simplefilter("always")
        distribution._check_declared_constants(cfg, {"declared_constants": {"max_tcl_code": 24}})
    assert len(rec) == 0


def test_build_distribution_requires_extent(tmp_path):
    cfg_path = tmp_path / "config.yaml"
    cfg_path.write_text(
        "datasets:\n"
        "  root: ./data/current\n"
        "  cache_dir: ./data/cache\n"
        "  uris: {}\n",
        encoding="utf-8",
    )
    out = CliRunner().invoke(cli, ["build-distribution", "--config", str(cfg_path)])
    assert out.exit_code != 0
    assert "requires an extent" in out.output
