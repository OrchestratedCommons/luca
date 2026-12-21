# SPDX-License-Identifier: Apache-2.0

"""app.config: config loading and URI/storage-option resolution.

The settings models live in the `config_*` sibling modules, grouped by concern, and are re-exported
here so `from app.config import X` keeps working. This module owns `AppConfig`, `load_config` and the
URI helpers. YAML is parsed into pydantic models; dataset zarr URIs resolve from a single fsspec-openable
`root` plus relative or `{root}`-interpolated names. Credentials are never read from config:
`storage_options` is a plain fsspec pass-through (e.g. {profile: myorg}); credential precedence is
described in app/core/secretstore.py.
"""
from __future__ import annotations
import sys
from pathlib import Path
from typing import Mapping
import yaml
from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, model_validator

import app.runtime_settings as runtime_settings

from .config_analysis import (  # re-export
    AnalysisConfig,
    MemorySharesConfig,
    ZoomAdaptiveConfig,
    _MIN_ACTIVE_SHARE,
    loss_years,
    resolve_alerts_window,
)
from .config_datasets import (  # re-export
    DEFAULT_CADENCE,
    CostModelConfig,
    DatasetConfig,
    DatasetSourceConfig,
    DatasetSourceHttps,
    DatasetSourceLocal,
    DatasetSourceS3,
    DistributionConfig,
    UpstreamConfig,
    ZarrStoreConfig,
    _DatasetSourceBase,
)
from .config_help import HelpConfig  # re-export
from .config_ingest import AsyncUploadConfig, IngestConfig  # re-export
from .config_maps import CDSE_INSTANCE_ID_SENTINEL, MapsConfig  # re-export
from .config_security import SecurityConfig  # re-export
from .config_unknown_keys import warn_unknown_keys
from .config_viz import (  # re-export
    GRID_GCD_MODULUS,
    HYSTERESIS_ZOOM_DEFAULT,
    PROJECTION_M_PER_PX_Z0_DEFAULT,
    RENDER_BAND_DEFAULTS,
    SUPPORTED_ZOOM_DOMAIN,
    VIZ_TIER_FACTOR_DEFAULTS,
    RenderBand,
    UiConfig,
    VizConfig,
    VizWorkerConfig,
    _fmt_int,
    _is_integer,
    _validate_render_bands,
)


class OutputConfig(BaseModel):
    model_config = ConfigDict(extra="ignore")
    duckdb_path: str = "results.duckdb"
    csv_dir: str = "exports"
    # How long an in-process display-DB connect waits out DuckDB's same-process configuration clash (a
    # read-only connect while another thread holds a read-write one, or the reverse) before it gives up. 0 = no wait.
    connect_retry_s: float = 2.0

    @model_validator(mode="after")
    def _validate(self) -> "OutputConfig":
        if self.connect_retry_s < 0:
            raise ValueError(f"output.connect_retry_s must be >= 0, got {self.connect_retry_s}")
        return self


class LoggingConfig(BaseModel):
    """Log level of the `app` logger tree (read once at `serve` start; restart to change)."""
    model_config = ConfigDict(extra="ignore")
    level: str = "INFO"

    @model_validator(mode="after")
    def _validate(self) -> "LoggingConfig":
        self.level = self.level.upper()
        if self.level not in ("DEBUG", "INFO", "WARNING", "ERROR"):
            raise ValueError(f"logging.level must be DEBUG, INFO, WARNING or ERROR, got {self.level!r}")
        return self


class RuntimeConfig(BaseModel):
    model_config = ConfigDict(extra="ignore")
    overlay_path: str = "./data/runtime-overlay.yaml"


class DemoConfig(BaseModel):
    """The /api/health status message and its machine-readable flag.

    `banner_message` is the plain-language statement /api/health serves as `message`; `parity_state` is a
    machine-readable flag ("production": the datasets and scripts are published and alerts are a first-class
    analysis).
    """
    model_config = ConfigDict(extra="ignore")
    parity_state: str = "production"
    banner_message: str = "Results computed using methods adapted from WRI's published scripts"


class AppConfig(BaseModel):
    model_config = ConfigDict(extra="ignore")
    datasets: DatasetConfig
    analysis: AnalysisConfig = Field(default_factory=AnalysisConfig)
    output: OutputConfig = OutputConfig()
    ingest: IngestConfig = IngestConfig()
    maps: MapsConfig = Field(default_factory=MapsConfig)  # defaults to unconfigured
    security: SecurityConfig = Field(default_factory=SecurityConfig)
    runtime: RuntimeConfig = Field(default_factory=RuntimeConfig)
    demo: DemoConfig = DemoConfig()
    logging: LoggingConfig = Field(default_factory=LoggingConfig)
    viz: VizConfig = Field(default_factory=VizConfig)  # the global grid store
    # default_factory (not an eager `UiConfig()`) because UiConfig's validator lazily imports
    # app.core.footprint, and an eager default would run that import while this module is still
    # mid-load; app.core.datasets imports app.config back (circular).
    ui: UiConfig = Field(default_factory=UiConfig)
    viz_worker: VizWorkerConfig = Field(default_factory=VizWorkerConfig)
    help: HelpConfig = Field(default_factory=HelpConfig)  # the "?" menu: contact and download links
    runtime_resolution: "runtime_settings.MemoryCapResolution | None" = Field(
        default=None,
        exclude=True,
    )
    # Resolved overlay/protected paths captured at load_config time (already safety-validated).
    # The runtime PUT (/api/settings/memory) re-asserts overlay-path safety with the exact
    # inputs load_config validated and writes the resolved path, never a re-derived guess.
    _load_resolved_paths: dict = PrivateAttr(default_factory=dict)
    # Run-only source choice carried on a job's own copied config (never persisted, never on the shared config).
    _run_source_overrides: dict = PrivateAttr(default_factory=dict)
    _run_switch_to_latest: bool = PrivateAttr(default=False)
    _run_manifest_snapshot: dict | None = PrivateAttr(default=None)



def _deep_merge(base: dict, override: dict) -> dict:
    """Recursively overlay override onto base (override wins at leaves).

    Nested dicts are merged; non-dict values/lists are replaced wholesale by
    override. Used to layer a partial config.yaml over config.example.yaml.
    """
    out = dict(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def _mapping_root_or_empty(document: object, *, source: str) -> dict:
    """Normalize a YAML document root to mapping-or-empty, else fail loud."""
    if document is None:
        return {}
    if not isinstance(document, dict):
        raise ValueError(f"{source} root must be a mapping")
    return document


def _resolve_from_config_dir(raw_path: str, *, config_dir: Path) -> Path:
    p = Path(raw_path)
    if p.is_absolute():
        return p.resolve()
    return (config_dir / p).resolve()


def load_config(path: str = "config.yaml") -> AppConfig:
    """Load the one AppConfig.

    For the default config.yaml path, treat the file as a possibly partial local
    override layered over tracked config.example.yaml defaults. Explicit
    non-default paths load strictly. Credentials are never read here.
    """
    p = Path(path)
    example = Path("config.example.yaml")

    packaged_example_consulted = False
    packaged_example_document: object = None
    operator_config_document: object = None
    packaged_example_exists = example.exists()
    operator_config_exists = p.exists()

    if path == "config.yaml" and packaged_example_exists:
        packaged_example_consulted = True
        packaged_example_document = yaml.safe_load(example.read_text())
        base = _mapping_root_or_empty(packaged_example_document, source="config.example.yaml")
        if operator_config_exists:
            operator_config_document = yaml.safe_load(p.read_text())
            override = _mapping_root_or_empty(operator_config_document, source="config.yaml")
        else:
            print("config.yaml not found; using config.example.yaml", file=sys.stderr)
            override = {}
        merged = _deep_merge(base, override)
    else:
        if not operator_config_exists:
            raise FileNotFoundError(f"Config not found: {path}")
        operator_config_document = yaml.safe_load(p.read_text())
        merged = _mapping_root_or_empty(operator_config_document, source=path)

    warn_unknown_keys(AppConfig, merged)
    cfg_seed = AppConfig(**merged)
    config_dir = p.resolve().parent

    overlay_path = _resolve_from_config_dir(cfg_seed.runtime.overlay_path, config_dir=config_dir)
    secret_key_file = _resolve_from_config_dir(cfg_seed.security.secret_key_file, config_dir=config_dir)
    secret_store_dir = _resolve_from_config_dir(cfg_seed.security.secret_store_dir, config_dir=config_dir)
    from app.core.secretstore import _generated_key_path  # lazy: avoids import cycles

    # the key the app generates (under the state dir) is protected like the legacy keyfile
    generated_key_file = _generated_key_path(cfg_seed)

    overlay_path = runtime_settings.assert_overlay_path_safe(
        overlay_path=overlay_path,
        config_path=p.resolve(),
        example_path=example.resolve(),
        secret_key_file=secret_key_file,
        secret_store_dir=secret_store_dir,
        generated_key_file=generated_key_file,
        allow_missing_parent=(cfg_seed.runtime.overlay_path == RuntimeConfig().overlay_path),
    )

    resolution = runtime_settings.resolve_memory_cap(
        packaged_example_path=example,
        packaged_example_consulted=packaged_example_consulted,
        packaged_example_exists=packaged_example_exists,
        packaged_example_document=packaged_example_document,
        operator_config_path=p,
        operator_config_exists=operator_config_exists,
        operator_config_document=operator_config_document,
        runtime_overlay_path=overlay_path,
        field_default_gb=AnalysisConfig().memory_budget_gb,
        zoom_cells_ceiling=cfg_seed.analysis.zoom_adaptive.max_cells_ceiling,
        shares=cfg_seed.analysis.memory_shares,
        app_min_gb=cfg_seed.analysis.app_min_gb,
    )

    runtime_layer = next((layer for layer in resolution.layers if layer.role == "runtime_overlay"), None)
    if runtime_layer is None:
        raise ValueError("memory cap resolution missing runtime_overlay layer")
    if runtime_layer.state == "rejected":
        raise ValueError(
            f"runtime_overlay rejected ({runtime_layer.reason})"
            + (f" at {runtime_layer.path}" if runtime_layer.path else "")
        )
    if runtime_layer.state == "supplied" and runtime_layer.value_gb is not None:
        merged = _deep_merge(merged, {"analysis": {"memory_budget_gb": runtime_layer.value_gb}})

    # The overlay also carries one widened key: the runtime PUT writes the wire
    # `max_cells_native` as `analysis.zoom_adaptive.max_cells_ceiling`, and only load_config can
    # apply it (the resolution layer carries the memory budget; this ceiling is merged here so a
    # PUT survives the next load). The overlay was already schema-validated inside
    # resolve_memory_cap, so this read cannot admit a rejectable value.
    overlay_document = runtime_settings.read_overlay_document(overlay_path)
    if overlay_document is not None:
        overlay_analysis = overlay_document.get("analysis")
        if isinstance(overlay_analysis, Mapping):
            overlay_za = overlay_analysis.get("zoom_adaptive")
            if isinstance(overlay_za, Mapping) and "max_cells_ceiling" in overlay_za:
                merged = _deep_merge(
                    merged,
                    {
                        "analysis": {
                            "zoom_adaptive": {"max_cells_ceiling": overlay_za["max_cells_ceiling"]}
                        }
                    },
                )

    # The overlay also carries one widened `viz` key: `viz.grid_store_max_gb`, the map store's own
    # limit. The PUT writes it and only load_config can apply it, so a saved limit is live for every
    # pass that starts after the save (the drain loop and every ensure request re-read
    # `get_config()`), with no restart and no eviction. The overlay was already schema-validated
    # inside resolve_memory_cap (`RuntimeOverlay` forbids unknown keys), so this read cannot admit a
    # rejectable value; an overlay carrying any other `viz` key is rejected there.
    if overlay_document is not None:
        overlay_viz = overlay_document.get("viz")
        if isinstance(overlay_viz, Mapping) and "grid_store_max_gb" in overlay_viz:
            merged = _deep_merge(
                merged, {"viz": {"grid_store_max_gb": overlay_viz["grid_store_max_gb"]}}
            )

    # The overlay also carries the user's credential SOURCE choices: `security.credential_source_pins` (which
    # source each credential uses) and `security.credential_names` (the lookup names a named source reads).
    # They are merged here for the same reason as the keys above — the PUT writes them and only load_config
    # can apply them — so a switch in Settings is live at the next load with no restart. The deployer's lock
    # (`security.credential_source_lock`) is NOT taken from the overlay: it is config.yaml, and the overlay's
    # security model forbids it (RuntimeOverlaySecurity).
    if overlay_document is not None:
        overlay_security = overlay_document.get("security")
        if isinstance(overlay_security, Mapping):
            for key in ("credential_source_pins", "credential_names"):
                if key in overlay_security:
                    merged = _deep_merge(merged, {"security": {key: overlay_security[key]}})

    cfg = AppConfig(**merged)
    cfg._load_resolved_paths = {
        "overlay_path": str(overlay_path),
        "config_path": str(p.resolve()),
        "example_path": str(example.resolve()),
        "secret_key_file": str(secret_key_file),
        "secret_store_dir": str(secret_store_dir),
        "generated_key_file": str(generated_key_file),
    }
    resolution = runtime_settings.resolve_memory_cap(
        packaged_example_path=example,
        packaged_example_consulted=packaged_example_consulted,
        packaged_example_exists=packaged_example_exists,
        packaged_example_document=packaged_example_document,
        operator_config_path=p,
        operator_config_exists=operator_config_exists,
        operator_config_document=operator_config_document,
        runtime_overlay_path=overlay_path,
        field_default_gb=AnalysisConfig().memory_budget_gb,
        zoom_cells_ceiling=cfg.analysis.zoom_adaptive.max_cells_ceiling,
        shares=cfg.analysis.memory_shares,
        app_min_gb=cfg.analysis.app_min_gb,
    )
    cfg.runtime_resolution = resolution
    return cfg


def resolved_uri(cfg: DatasetConfig, key: str) -> str:
    """Full fsspec-openable URI for a logical dataset key.

    The dataset `root` is any fsspec prefix (local path or s3://…). A uris[key] entry may be:
      - "{root}/name.zarr"  -> {root} substituted
      - "s3://…/name.zarr" or "/abs/name.zarr" -> absolute, used as-is (overrides root)
      - "name.zarr"         -> joined onto root
    URIs are expected as {root}/…, scheme://…, or POSIX-absolute — NOT Windows drive paths.
    """
    rel = cfg.uris[key]
    root = cfg.root.rstrip("/")
    if "{root}" in rel:
        return rel.replace("{root}", root)
    if "://" in rel or rel.startswith("/"):
        return rel
    return f"{root}/{rel}"


def resolved_storage_options(cfg: DatasetConfig) -> dict:
    """fsspec storage_options — a plain pass-through of config values, with no credential resolution
    here (precedence: see app/core/secretstore.py; sourceconfig applies it to dataset sources)."""
    return dict(cfg.storage_options)
