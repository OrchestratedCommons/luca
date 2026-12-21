# SPDX-License-Identifier: Apache-2.0
"""Settings routes for the runtime memory allocation (`/api/settings/memory`), plus the runtime overlay write helpers."""

import os
from pathlib import Path

import yaml
from fastapi import APIRouter, Depends, HTTPException

from app.api import deps, schemas
from app.api.deps import get_config, memory_settings_response
from app.config import AppConfig, RuntimeConfig
import app.runtime_settings as runtime_settings
from app.runtime_settings_memory import MemoryUpdateRefused, plan_memory_update

router = APIRouter()


# ── The runtime-editable memory parent ───────────────────────────
# One parent (memory allocated to the application) with named subsidiary shares. The
# writable set is memory first, then a max-cells-at-native control clamped under the
# share-derived headroom. Shares are not editable: there is no edit control, no pending
# value and no write path. Changing a share is a config.yaml edit plus a restart.
# `memory_settings_response` lives in app.api.deps (shared with /api/meta) to keep
# the lists-router import closure free of app.core.* (the overlay import-graph fence).


def _overlay_write_target(cfg: AppConfig) -> Path:
    """The resolved overlay path, re-asserting path safety with the exact inputs load_config
    validated (captured on the cfg at load time). A directly-constructed AppConfig (test
    harness) carries no captured paths; its raw overlay path is resolved directly."""
    resolved = getattr(cfg, "_load_resolved_paths", None)
    if resolved:
        overlay_path = Path(resolved["overlay_path"])
        runtime_settings.assert_overlay_path_safe(
            overlay_path=overlay_path,
            config_path=Path(resolved["config_path"]),
            example_path=Path(resolved["example_path"]),
            secret_key_file=Path(resolved["secret_key_file"]),
            secret_store_dir=Path(resolved["secret_store_dir"]),
            generated_key_file=Path(resolved["generated_key_file"]) if resolved.get("generated_key_file") else None,
            # Mirrors load_config (app/config.py): the default overlay path may sit in a data/
            # directory that does not exist yet, and _atomic_write_yaml creates it. Without this, a
            # deployment that sets no runtime.overlay_path and has no data/ would answer every Apply
            # with a 500 and never persist a memory setting.
            allow_missing_parent=(cfg.runtime.overlay_path == RuntimeConfig().overlay_path),
        )
        return overlay_path
    return Path(cfg.runtime.overlay_path).resolve()


def _atomic_write_yaml(path: Path, document: dict) -> None:
    """tmp + atomic replace so a crash mid-write can never leave a truncated overlay that
    the next load_config would reject (silently reverting the memory setting)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(yaml.safe_dump(document, default_flow_style=False), encoding="utf-8")
    os.replace(tmp, path)


def _read_overlay_for_write(overlay_path: Path) -> dict:
    """The overlay as a dict, ready to be merged and rewritten. A missing file is an empty overlay; an
    unreadable one is refused (never overwritten blind), because replacing it would silently drop every
    setting it carries."""
    if not overlay_path.exists():
        return {}
    try:
        parsed = yaml.safe_load(overlay_path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError):
        raise HTTPException(status_code=500, detail="runtime overlay is unreadable") from None
    return parsed if isinstance(parsed, dict) else {}


def write_overlay_section(cfg: AppConfig, section: str, update) -> AppConfig:
    """Apply `update` to ONE overlay section and return the freshly loaded config.

    `update` receives the section's current mapping (a copy) and returns the mapping to write, or None/empty
    to remove the section entirely — so a cleared pin or name set leaves no empty shell behind. The write is
    the same one the memory PUT makes: the path-safety re-assertion, tmp + atomic replace, then the
    `get_config.cache_clear()` idiom, so the next `load_config` merges the change and the response is built
    from the config the app will actually use."""
    overlay_path = _overlay_write_target(cfg)
    document = _read_overlay_for_write(overlay_path)
    current = dict(document.get(section) or {})
    written = update(current)
    if written:
        document[section] = written
    else:
        document.pop(section, None)
    try:
        _atomic_write_yaml(overlay_path, document)
    except OSError as exc:
        raise HTTPException(status_code=500, detail="failed to persist runtime overlay") from exc

    cache_clear = getattr(deps.get_config, "cache_clear", None)
    if cache_clear is not None and callable(cache_clear):
        cache_clear()
    return deps.get_config()


@router.get("/memory", response_model=schemas.MemorySettingsResponse)
def get_memory_settings(cfg: AppConfig = Depends(get_config)) -> schemas.MemorySettingsResponse:
    payload = memory_settings_response(cfg)
    if payload is None:
        raise HTTPException(status_code=500, detail="runtime memory resolution unavailable")
    return payload


@router.put("/memory", response_model=schemas.MemorySettingsResponse)
def put_memory_settings(
    body: schemas.MemorySettingsUpdate,
    cfg: AppConfig = Depends(get_config),
) -> schemas.MemorySettingsResponse:
    """PUT /api/settings/memory: four optional value keys plus two clear operations.

    The validation (every bound, against the state the write would produce) lives in
    `runtime_settings_memory.plan_memory_update`; this route applies the plan to the overlay file.
    """
    try:
        plan = plan_memory_update(body, cfg)
    except MemoryUpdateRefused as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
    analysis_update, remove_keys = plan.analysis_update, plan.remove_keys

    # Step 4 — write the overlay with only the supplied keys, tmp + atomic replace, after the path-safety
    # assertion. Absent/null keys are not written and existing overlay values are preserved (never cleared)
    # — except the two clear operations, which remove host_limit_gb / os_reserve_gb.
    overlay_path = _overlay_write_target(cfg)
    existing: dict = {}
    if overlay_path.exists():
        try:
            parsed = yaml.safe_load(overlay_path.read_text(encoding="utf-8"))
            if isinstance(parsed, dict):
                existing = parsed
        except (OSError, yaml.YAMLError):
            raise HTTPException(status_code=500, detail="runtime overlay is unreadable") from None

    merged_analysis = dict(existing.get("analysis") or {})
    for key, value in analysis_update.items():
        if key == "zoom_adaptive" and isinstance(merged_analysis.get("zoom_adaptive"), dict):
            merged_analysis["zoom_adaptive"] = {
                **merged_analysis["zoom_adaptive"],
                **value,  # type: ignore[arg-type]
            }
        else:
            merged_analysis[key] = value
    for key in remove_keys:
        merged_analysis.pop(key, None)
    document = dict(existing)
    document["analysis"] = merged_analysis

    try:
        _atomic_write_yaml(overlay_path, document)
    except OSError as exc:
        raise HTTPException(status_code=500, detail="failed to persist runtime overlay") from exc

    # Step 5 — invalidate the config cache using the existing idiom at app/api/main_workers.py, so the
    # next Depends(get_config) re-runs load_config, re-reads the overlay, and rebuilds
    # cfg.runtime_resolution. The response body is built from the freshly loaded config.
    cache_clear = getattr(deps.get_config, "cache_clear", None)
    if cache_clear is not None and callable(cache_clear):
        cache_clear()

    fresh = deps.get_config()
    payload = memory_settings_response(fresh)
    if payload is None:
        raise HTTPException(status_code=500, detail="runtime memory resolution unavailable")
    return payload
