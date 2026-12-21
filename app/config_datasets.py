# SPDX-License-Identifier: Apache-2.0

"""Dataset settings: the `datasets:` block of the config.

Sources, distribution manifest hydration, upstream manifest, S3 cost model and the local zarr chunk store.
"""
from __future__ import annotations
import math
from pathlib import Path
from typing import Annotated, Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator


class DistributionConfig(BaseModel):
    """Distribution-manifest hydration settings."""

    model_config = ConfigDict(extra="ignore")
    extent_bbox: tuple[float, float, float, float] | None = None
    disk_margin_fraction: float = 0.10
    download_timeout_s: int = 300
    manifest_load_timeout_s: int = 60
    manifest_max_bytes: int = 8 * 1024 * 1024
    manifest_max_datasets: int = 32
    manifest_max_subset_entries: int = 32
    max_url_length: int = 4096
    max_target_subpath_length: int = 1024
    download_chunk_bytes: int = 1024 * 1024
    artifact_max_bytes: int = 8 * 1024 * 1024 * 1024
    extracted_max_bytes: int = 32 * 1024 * 1024 * 1024
    extracted_size_tolerance_bytes: int = 64 * 1024
    archive_member_max_count: int = 200000
    archive_member_max_bytes: int = 4 * 1024 * 1024 * 1024
    max_compression_ratio: float = 512.0
    zstd_max_window_size: int = 2**31
    stale_temp_timeout_factor: float = 2.0
    default_compression: Literal["tar.zst", "tar"] = "tar.zst"
    base_url: str = ""

    @model_validator(mode="after")
    def _check(self) -> "DistributionConfig":
        if not (0.0 <= self.disk_margin_fraction < 1.0):
            raise ValueError(
                "datasets.distribution.disk_margin_fraction must be in [0,1), "
                f"got {self.disk_margin_fraction}"
            )
        if self.download_timeout_s <= 0:
            raise ValueError(
                "datasets.distribution.download_timeout_s must be > 0, "
                f"got {self.download_timeout_s}"
            )
        if self.manifest_load_timeout_s <= 0:
            raise ValueError(
                "datasets.distribution.manifest_load_timeout_s must be > 0, "
                f"got {self.manifest_load_timeout_s}"
            )
        if self.manifest_max_bytes <= 0:
            raise ValueError(
                "datasets.distribution.manifest_max_bytes must be > 0, "
                f"got {self.manifest_max_bytes}"
            )
        if self.manifest_max_datasets <= 0:
            raise ValueError(
                "datasets.distribution.manifest_max_datasets must be > 0, "
                f"got {self.manifest_max_datasets}"
            )
        if self.manifest_max_subset_entries <= 0:
            raise ValueError(
                "datasets.distribution.manifest_max_subset_entries must be > 0, "
                f"got {self.manifest_max_subset_entries}"
            )
        if self.manifest_max_subset_entries > self.manifest_max_datasets:
            raise ValueError(
                "datasets.distribution.manifest_max_subset_entries must be <= "
                "datasets.distribution.manifest_max_datasets"
            )
        if self.max_url_length <= 0:
            raise ValueError(
                "datasets.distribution.max_url_length must be > 0, "
                f"got {self.max_url_length}"
            )
        if self.max_target_subpath_length <= 0:
            raise ValueError(
                "datasets.distribution.max_target_subpath_length must be > 0, "
                f"got {self.max_target_subpath_length}"
            )
        if self.download_chunk_bytes <= 0:
            raise ValueError(
                "datasets.distribution.download_chunk_bytes must be > 0, "
                f"got {self.download_chunk_bytes}"
            )
        if self.artifact_max_bytes <= 0:
            raise ValueError(
                "datasets.distribution.artifact_max_bytes must be > 0, "
                f"got {self.artifact_max_bytes}"
            )
        if self.extracted_max_bytes <= 0:
            raise ValueError(
                "datasets.distribution.extracted_max_bytes must be > 0, "
                f"got {self.extracted_max_bytes}"
            )
        if self.extracted_size_tolerance_bytes < 0:
            raise ValueError(
                "datasets.distribution.extracted_size_tolerance_bytes must be >= 0, "
                f"got {self.extracted_size_tolerance_bytes}"
            )
        if self.archive_member_max_count <= 0:
            raise ValueError(
                "datasets.distribution.archive_member_max_count must be > 0, "
                f"got {self.archive_member_max_count}"
            )
        if self.archive_member_max_bytes <= 0:
            raise ValueError(
                "datasets.distribution.archive_member_max_bytes must be > 0, "
                f"got {self.archive_member_max_bytes}"
            )
        if self.max_compression_ratio <= 1.0:
            raise ValueError(
                "datasets.distribution.max_compression_ratio must be > 1.0, "
                f"got {self.max_compression_ratio}"
            )
        if self.zstd_max_window_size <= 0:
            raise ValueError(
                "datasets.distribution.zstd_max_window_size must be > 0, "
                f"got {self.zstd_max_window_size}"
            )
        if self.stale_temp_timeout_factor <= 0:
            raise ValueError(
                "datasets.distribution.stale_temp_timeout_factor must be > 0, "
                f"got {self.stale_temp_timeout_factor}"
            )
        if self.extent_bbox is not None:
            w, s, e, n = self.extent_bbox
            if not (w < e and s < n):
                raise ValueError(
                    "datasets.distribution.extent_bbox must be W<E and S<N, "
                    f"got {self.extent_bbox}"
                )
        return self


class _DatasetSourceBase(BaseModel):
    model_config = ConfigDict(extra="forbid")
    location: str


class DatasetSourceLocal(_DatasetSourceBase):
    source_kind: Literal["local"]

    @model_validator(mode="after")
    def _check_location(self) -> "DatasetSourceLocal":
        if "://" in self.location:
            raise ValueError("local source.location must not contain '://'")
        return self


class DatasetSourceHttps(_DatasetSourceBase):
    source_kind: Literal["https"]

    @model_validator(mode="after")
    def _check_location(self) -> "DatasetSourceHttps":
        if not (self.location.startswith("http://") or self.location.startswith("https://")):
            raise ValueError("https source.location must start with http:// or https://")
        return self


class DatasetSourceS3(_DatasetSourceBase):
    source_kind: Literal["s3"]
    requester_pays: bool = False

    @model_validator(mode="after")
    def _check_location(self) -> "DatasetSourceS3":
        if not self.location.startswith("s3://"):
            raise ValueError("s3 source.location must start with s3://")
        return self


DatasetSourceConfig = Annotated[
    DatasetSourceLocal | DatasetSourceHttps | DatasetSourceS3,
    Field(discriminator="source_kind"),
]


# Each dataset's update cadence as the WRI manifest describes it: integrated disturbance alerts are updated monthly;
# tree cover loss (TCL) and its drivers are annual releases; pixel area, SBTN natural forests 2020 and JRC forest cover
# 2020 are fixed baselines. `datasets.upstream.cadence` overrides per dataset.
DEFAULT_CADENCE: dict[str, str] = {
    "pixel_area": "static",
    "sbtn_area": "static",
    "jrc_area": "static",
    "tcl_year": "annual",
    "tcl_drivers": "annual",
    "int_dist": "monthly",
    # the four optional emissions-factor layers are annual releases (no default source; the cadence still advises)
    "filtered_tcl_year": "annual",
    "emis_co2": "annual",
    "emis_ch4": "annual",
    "emis_n2o": "annual",
}


# WRI's emissions-factor manifest: the stores of the emissions-factor analysis (its own entry names). The default of
# `datasets.upstream.extra_manifests`; the test suite empties it (tests/conftest.py) so a suite that serves one
# fixture manifest never reaches for a second.
DEFAULT_EXTRA_MANIFESTS: list[dict] = [
    {
        "uri": "s3://gnw-monitoring-data/ghg-manifest.json",
        "entries": {
            "filtered_tcl_year": "filtered_tcl_zarr",
            "emis_co2": "forest_gross_emissions_co2",
            "emis_ch4": "forest_gross_emissions_ch4",
            "emis_n2o": "forest_gross_emissions_n2o",
        },
    }
]


class ExtraManifestConfig(BaseModel):
    """A further WRI manifest read with the main one (same bucket rules, one more small billed GET per check), and
    the datasets it locates: dataset key -> that manifest's ENTRY NAME (never a path)."""

    model_config = ConfigDict(extra="ignore")
    uri: str
    entries: dict[str, str] = Field(default_factory=dict)


class UpstreamConfig(BaseModel):
    """Where the published datasets are, by the WRI manifest.

    Config names the manifest and each dataset's manifest ENTRY NAME, never a store path: upstream paths change and
    are never overwritten, and `post2020-manifest.json` is the pointer. The path is read from the manifest at
    check / prefill time (one small billed GET on the requester-pays bucket).

    `extra_manifests` names WRI's other manifests and the datasets each locates: the four emissions-factor stores
    are listed in `ghg-manifest.json`, not in `post2020-manifest.json`. Their entries join the same snapshot, so a
    dataset located by either manifest has one version, one currency and one date rule.

    `published_locations` is WRI's own S3 location for those four stores, used only until a manifest read has
    located them (a fresh install can size and source them before its first check). It holds no other path, never
    names a key of `entries`, and carries no currency of its own."""

    model_config = ConfigDict(extra="ignore")
    manifest_uri: str = "s3://gnw-monitoring-data/post2020-manifest.json"
    # the AWS region of every S3 source unless `regions` names one for that dataset
    region: str = "us-east-1"
    regions: dict[str, str] = Field(default_factory=dict)
    entries: dict[str, str] = Field(
        default_factory=lambda: {
            "pixel_area": "pixel_area_zarr",
            "sbtn_area": "sbtn_area_zarr",
            "jrc_area": "jrc_area_zarr",
            "int_dist": "int_dist_zarr",
            "tcl_drivers": "tcl_drivers_zarr",
            "tcl_year": "tcl_zarr",
        }
    )
    published_locations: dict[str, str] = Field(
        default_factory=lambda: {
            "filtered_tcl_year": "s3://gnw-monitoring-data/zarrs/filtered.tcl.year.v1.zarr",
            "emis_co2": "s3://gnw-monitoring-data/zarrs/emissions.co2.MgCO2e_ha-1.v1.zarr",
            "emis_ch4": "s3://gnw-monitoring-data/zarrs/emissions.ch4.MgCO2e_ha-1.v1.zarr",
            "emis_n2o": "s3://gnw-monitoring-data/zarrs/emissions.n2o.MgCO2e_ha-1.v1.zarr",
        }
    )
    extra_manifests: list[ExtraManifestConfig] = Field(
        default_factory=lambda: [ExtraManifestConfig(**m) for m in DEFAULT_EXTRA_MANIFESTS]
    )
    manifest_max_bytes: int = 1024 * 1024
    # the last manifest read (and the last attempt's outcome); None -> beside datasets.source_store_path
    snapshot_path: str | None = None
    # The PUBLISHER's own dataset-version metadata (the GFW Data API). A published store's URI carries the
    # version token (`...intdist_date_conf.v20261004.zarr`) and the API declares that version's content date
    # range, so the alerts window's end can be the data's own last date even when the store declares no zarr
    # attrs (WRI's int_dist store declares none). Read ONCE per version token and cached beside the manifest
    # snapshot; a failed read falls through to the run date (never a silent "latest").
    publisher_api_base_url: str = "https://data-api.globalforestwatch.org"
    publisher_dataset_id: str = "gfw_integrated_alerts"
    # How often each dataset changes upstream, which drives the RECOMMENDED sourcing on its card
    # (static / annual -> download once, read locally; quarterly / monthly -> read from S3 per analysis).
    # A recommendation, never a switch. Datasets not named here keep DEFAULT_CADENCE (from the manifest descriptions).
    cadence: dict[str, Literal["static", "annual", "quarterly", "monthly"]] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _check(self) -> "UpstreamConfig":
        if not self.manifest_uri.startswith("s3://"):
            raise ValueError(f"datasets.upstream.manifest_uri must start with s3://, got {self.manifest_uri!r}")
        for key, loc in self.published_locations.items():
            if not loc.startswith("s3://"):
                raise ValueError(f"datasets.upstream.published_locations[{key!r}] must start with s3://, got {loc!r}")
            if key in self.entries:
                raise ValueError(f"datasets.upstream: {key!r} is in both entries and published_locations")
        seen = set(self.entries)
        for extra in self.extra_manifests:
            if not extra.uri.startswith("s3://"):
                raise ValueError(f"datasets.upstream.extra_manifests uri must start with s3://, got {extra.uri!r}")
            for key in extra.entries:
                if key in seen:
                    raise ValueError(f"datasets.upstream: {key!r} is located by more than one manifest")
                seen.add(key)
        if self.manifest_max_bytes <= 0:
            raise ValueError(f"datasets.upstream.manifest_max_bytes must be > 0, got {self.manifest_max_bytes}")
        if not self.publisher_api_base_url.startswith(("http://", "https://")):
            raise ValueError(
                "datasets.upstream.publisher_api_base_url must start with http:// or https://, "
                f"got {self.publisher_api_base_url!r}"
            )
        if not self.publisher_dataset_id.strip():
            raise ValueError("datasets.upstream.publisher_dataset_id must be non-empty")
        return self


class CostModelConfig(BaseModel):
    """The prices an S3 read is costed at (the measured requests and bytes of a run are the data; these
    turn them into an "about $x"). Defaults: AWS us-east-1 S3 Standard list prices (GET/HEAD per 1,000 requests,
    LIST per 1,000 requests, data transfer out to the internet per GB). HEAD is billed at the GET rate; an OTHER
    operation is costed at the GET rate too. A GB here is 1024^3 bytes, as AWS bills."""

    model_config = ConfigDict(extra="ignore")
    get_per_1000: float = 0.0004
    list_per_1000: float = 0.005
    transfer_per_gb: float = 0.09
    label: str = "AWS us-east-1 list prices"

    @model_validator(mode="after")
    def _check(self) -> "CostModelConfig":
        for name in ("get_per_1000", "list_per_1000", "transfer_per_gb"):
            if getattr(self, name) < 0:
                raise ValueError(f"datasets.cost_model.{name} must be >= 0, got {getattr(self, name)}")
        return self


class ZarrStoreConfig(BaseModel):
    """The shared local zarr chunk store (app/core/zarr_store.py).

    `root` is where the per-(dataset, source-identity) chunk directories live; it defaults to
    `<datasets.cache_dir>/.zarr-store` and is RESTART-BOUND. `max_gb` is the cap enforced by an eviction
    pass and is LIVE (read at every pass; the runtime overlay wins over config). `min_free_gb` is the
    filesystem reserve below which a chunk is served from the source but never stored; RESTART-BOUND.

    `snapshot_max_age_h` is how long a validated snapshot of a store's metadata and listings is
    trusted by a LOCAL-FIRST open (the map path) before that open revalidates against the source; RESTART-BOUND.
    """

    model_config = ConfigDict(extra="ignore")
    root: str | None = None                  # None -> <cache_dir>/.zarr-store (resolved lazily)
    max_gb: float = 50.0                     # default 50 GB; LIVE via runtime overlay
    min_free_gb: float = 10.0                # restart-bound free-space reserve
    snapshot_max_age_h: float = 24.0         # a map open trusts a snapshot validated within this many hours

    @model_validator(mode="after")
    def _check(self) -> "ZarrStoreConfig":
        for name in ("max_gb", "min_free_gb", "snapshot_max_age_h"):
            value = getattr(self, name)
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(float(value)):
                raise ValueError(f"datasets.zarr_store.{name} must be a finite number, got {value!r}")
            if float(value) < 0:
                raise ValueError(f"datasets.zarr_store.{name} must be >= 0, got {value}")
        return self


class DatasetConfig(BaseModel):
    model_config = ConfigDict(extra="ignore")   # unknown keys are logged by load_config, not refused
    root: str = "./data/current"                 # fsspec-openable prefix (local path or s3://…);
                                                 # neutral placeholder — real value in gitignored config.yaml
    uris: dict[str, str]                         # logical name → relative, absolute URI, or {root}/… form
    storage_options: dict = Field(default_factory=dict)  # fsspec pass-through, NO creds (e.g. {profile: myorg})
    sources: dict[str, DatasetSourceConfig] = Field(default_factory=dict)
    source_store_path: str = "./data/source_config.json"
    cache_dir: str = "./data/cache"              # local hydrated-window cache root (portable path)
    version_id: str = "v1"                       # dataset-version invalidation token (opaque string)
    declared_constants: dict = Field(default_factory=dict)   # manifest tier of the
    #   attrs→manifest→config chain. Optional deployer override of the DECLARED integer maxima.
    #   Keys: {"max_tcl_code": int, "max_alert_day": int}. Empty by default ⇒ tier is skipped.
    distribution: DistributionConfig = Field(default_factory=DistributionConfig)
    # The app writes downloaded datasets ONLY under these directories (on disk or a designated mapped
    # drive); every other path is refused BY NAME (not_under_download_root). Empty = downloads and the
    # rooted Browse are off. Restart-bound.
    download_roots: list[str] = Field(default_factory=list)
    # READ-ONLY roots the rooted Browse also lists (read-only scope). Nothing is
    # written under them; a download destination under one is refused BY NAME (browse_only_root). Restart-bound.
    browse_roots: list[str] = Field(default_factory=list)
    # A pasted Windows drive path (D:\... or D:/...) reads as <this>/<letter>/... when that mount exists,
    # else it is refused by name (windows_drive_not_mounted). POSIX servers only (WSL's automount root).
    windows_drive_mount_root: str = "/mnt"
    # how often the supervised download worker looks for a queued job (seconds; 0 disables the worker)
    download_poll_interval_s: int = 2
    upstream: UpstreamConfig = Field(default_factory=UpstreamConfig)
    # prices for the measured S3 reads of a run (CostModelConfig)
    cost_model: CostModelConfig = Field(default_factory=CostModelConfig)
    # the shared local zarr chunk store (one directory per dataset + source identity)
    zarr_store: ZarrStoreConfig = Field(default_factory=ZarrStoreConfig)

    @model_validator(mode="after")
    def _check_disjoint_trees(self) -> "DatasetConfig":
        if "://" in self.root or "://" in self.cache_dir:
            return self
        root = Path(self.root).resolve()
        cache = Path(self.cache_dir).resolve()
        if root == cache or root in cache.parents or cache in root.parents:
            raise ValueError(
                f"datasets.root ({self.root}) and datasets.cache_dir ({self.cache_dir}) "
                "must be disjoint trees (no overlap/nesting)"
            )
        return self
