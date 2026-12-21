# SPDX-License-Identifier: Apache-2.0

"""The hydrate cache is keyed by the SOURCE a window was read from, not by the window alone (a re-run after a
version/profile switch must never reuse windows hydrated from another version).

Control: hydrate window W under version v1, switch to v2 (different values), re-run W -> values from v2, never v1.
If the cache key were only (ds_key, window_hash) this would fail.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import numpy as np
import pytest
import xarray as xr
from shapely.geometry import box

from app.config import AppConfig, DatasetConfig
from app.core import datasets, hydrate, sourceconfig

pytestmark = pytest.mark.register

DS = "sbtn_area_zarr"
CFG_KEY = "sbtn_area"


def _band(path: Path, fill: float) -> None:
    y = np.array([4.0, 3.0, 2.0, 1.0])
    x = np.array([1.0, 2.0, 3.0, 4.0, 5.0])
    xr.Dataset({"band_data": (("y", "x"), np.full((4, 5), fill, dtype=np.float32))},
               coords={"y": y, "x": x}).to_zarr(str(path), mode="w")


@pytest.fixture
def env(tmp_path):
    src = tmp_path / "src"
    src.mkdir()
    _band(src / "v1.zarr", 1.0)
    _band(src / "v2.zarr", 0.0)
    cfg = AppConfig(datasets=DatasetConfig(
        root=str(src),
        uris={"sbtn_area": "{root}/v1.zarr"},
        cache_dir=str(tmp_path / "cache"),
        source_store_path=str(tmp_path / "source_config.json"),
    ))
    return cfg, src


def _select(cfg, path: Path) -> None:
    sourceconfig.persist_source(cfg, CFG_KEY, sourceconfig.parse_source_config({"source_kind": "local", "location": str(path)}))


def _values(cfg, geom) -> set[float]:
    return set(np.unique(datasets.read_layer_window(cfg, DS, geom)["band_data"].values).tolist())


def test_a_window_hydrated_under_v1_is_never_served_after_switching_to_v2(env):
    cfg, src = env
    geom = box(1.5, 1.5, 4.5, 3.5)
    _select(cfg, src / "v1.zarr")
    hydrate.hydrate_window(cfg, DS, geom)
    assert _values(cfg, geom) == {1.0}

    _select(cfg, src / "v2.zarr")
    # the render path never opens the source on a miss: a v1 window must not be served as v2
    assert _values(cfg, geom) in (set(), {0.0}), "a window hydrated from v1 was served for v2"
    hydrate.hydrate_window(cfg, DS, geom)  # the re-run
    assert _values(cfg, geom) == {0.0}

    # switching back reuses v1's windows (nothing was moved or deleted), and v2's stay for v2
    _select(cfg, src / "v1.zarr")
    assert _values(cfg, geom) == {1.0}
    _select(cfg, src / "v2.zarr")
    assert _values(cfg, geom) == {0.0}


def test_legacy_entries_without_identity_are_never_served_for_another_source_and_are_left_untouched(env):
    cfg, src = env
    geom = box(1.5, 1.5, 4.5, 3.5)
    # a window hydrated under the legacy (identity-less) key space, built from the configured source
    hydrate.hydrate_window(cfg, DS, geom)
    legacy_dir = Path(cfg.datasets.cache_dir) / DS / hydrate.window_key_for_geom(geom)
    assert legacy_dir.is_dir()
    before = sorted(p.relative_to(legacy_dir).as_posix() for p in legacy_dir.rglob("*"))

    _select(cfg, src / "v2.zarr")  # a version-pinned run
    assert _values(cfg, geom) in (set(), {0.0})
    hydrate.hydrate_window(cfg, DS, geom)
    assert _values(cfg, geom) == {0.0}
    assert sorted(p.relative_to(legacy_dir).as_posix() for p in legacy_dir.rglob("*")) == before  # untouched

# The tier-layer cache test was removed together with the tier cache it exercised.

# ── ONE identity function ──────────────────────────────────────────────────────────────────────────────────
# The literal identities below were computed once from the base formula (the shape `source_identity` hashed
# before the shared function): sha256 over `json.dumps({kind, location[, hash]}, sort_keys=True)`, first 16 hex.
K3_S3_WITH_HASH = "s3://synthetic-bucket-fixture/zarrs/v20260708/pixel.area.zarr"
K3_S3_PLAIN = "s3://synthetic-bucket-fixture/zarrs/v20260908/int.dist.zarr"
K3_LOCAL = "/synthetic-local-fixture/pixel.area.zarr"
K3_IDENTITY_S3_WITH_HASH = "630ea5aa967baf2c"
K3_IDENTITY_S3_PLAIN = "47a1c5fce46778dc"
K3_IDENTITY_LOCAL = "bb4408cd84fbc8a5"


def _base_identity(kind: str, location: str, hash: str | None = None) -> str:
    """An independent re-statement of the base formula, for the one case whose location cannot be a literal."""
    parts = {"kind": kind, "location": location.rstrip("/")}
    if hash:
        parts["hash"] = hash
    return hashlib.sha256(json.dumps(parts, sort_keys=True).encode("utf-8")).hexdigest()[:16]


def _identity_cfg(tmp_path):
    from app.config import DatasetSourceLocal, DatasetSourceS3
    from app.core import sourceconfig, upstream

    cfg = AppConfig(datasets=DatasetConfig(
        root=str(tmp_path / "src"),
        uris={"pixel_area": "{root}/pixel.area.zarr", "sbtn_area": "{root}/v1.zarr"},
        cache_dir=str(tmp_path / "cache"),
        source_store_path=str(tmp_path / "source_config.json"),
    ))
    sourceconfig.persist_source(cfg, "pixel_area", DatasetSourceS3(
        source_kind="s3", location=K3_S3_WITH_HASH, requester_pays=True))
    sourceconfig.persist_source(cfg, "int_dist", DatasetSourceS3(
        source_kind="s3", location=K3_S3_PLAIN, requester_pays=True))
    sourceconfig.persist_source(cfg, "sbtn_area", DatasetSourceLocal(source_kind="local", location=K3_LOCAL))
    # the snapshot names pixel_area's location with a hash and says nothing about int_dist's
    upstream._write_snapshot(cfg, {"version": 4, "zarrs": [
        {"name": upstream.entry_name(cfg, "pixel_area"), "location": K3_S3_WITH_HASH, "hash": "h-v1",
         "updatetime": "2026-07-08T00:00:00Z"},
    ]})
    return cfg


def test_identity_for_equals_source_identity(tmp_path):
    """`identity_for` is the ONE identity function and `source_identity` delegates to it, so every identity
    already on disk is unchanged. Each case is compared with a 16-hex value computed from the base formula, so a
    change to the hashing fails even though both functions change together."""
    from app.core import cache_identity

    cfg = _identity_cfg(tmp_path)
    for cfg_key, kind, location, hash, expected in (
        ("pixel_area", "s3", K3_S3_WITH_HASH, "h-v1", K3_IDENTITY_S3_WITH_HASH),
        ("int_dist", "s3", K3_S3_PLAIN, None, K3_IDENTITY_S3_PLAIN),
        ("sbtn_area", "local", K3_LOCAL, None, K3_IDENTITY_LOCAL),
    ):
        assert cache_identity.source_identity(cfg, cfg_key) == expected, cfg_key
        assert cache_identity.identity_for(kind, location, hash) == expected, cfg_key
        assert cache_identity.identity_for(kind, location, hash) == _base_identity(kind, location, hash), cfg_key
        # a trailing `/` names the same location
        assert cache_identity.identity_for(kind, location + "/", hash) == expected, cfg_key


def test_identity_for_is_total_over_its_input():
    """The identity is total: a location with no hash given, and an empty location, still hash."""
    from app.core import cache_identity

    assert cache_identity.identity_for("local", K3_LOCAL) == K3_IDENTITY_LOCAL
    assert cache_identity.identity_for("local", K3_LOCAL, None) == K3_IDENTITY_LOCAL
    assert cache_identity.identity_for("local", K3_LOCAL + "/") == K3_IDENTITY_LOCAL
    assert len(cache_identity.identity_for("local", "")) == 16