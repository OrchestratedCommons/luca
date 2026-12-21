# SPDX-License-Identifier: Apache-2.0
# Adapted from post2020.py in World Resources Institute's GNW Self-Hosted
# Monitoring scripts (https://github.com/wri/gnw-self-hosted-monitoring),
# licensed under Apache-2.0. Modified for LUC Analytics; see NOTICE.
# Alignment with the upstream script: app/core/wri_alignment.py

"""app.core.datasets: config-driven zarr dataset opening, adapted from post2020.py (WRI GNW Self-Hosted Monitoring).

Replaces the script's hardcoded s3:// URIs and inline credentials with effective source
resolution and a single sourceconfig storage-options chokepoint. Six datasets, each written
to EPSG:4326 for the .rio accessor. Dataset-source credential precedence: see app/core/secretstore.py.
"""
from __future__ import annotations
from collections.abc import Mapping
from datetime import date, timedelta
import xarray as xr
import rioxarray  # noqa: F401 — registers the .rio accessor (side-effect import)

from app.config import AppConfig
from app.core import secretstore, sourceconfig
from app.results.alerts_dates import ALERTS_EPOCH

# logical config key -> internal dataset dict key (post2020.py naming preserved)
_DATASET_KEYS = {
    "pixel_area": "pixel_area_zarr",
    "sbtn_area":  "sbtn_area_zarr",
    "jrc_area":   "jrc_area_zarr",
    "int_dist":   "int_dist_zarr",
    "tcl_drivers": "tcl_drivers_zarr",
    "tcl_year":   "tcl_zarr",
}

# The emissions-factor analysis' own layers: OPTIONAL, read only by an ef run, never part of `_DATASET_KEYS`
# (so a post2020/alerts run neither requires, opens nor clips them). Sources are explicit config only
# (`datasets.uris` / `datasets.sources` under these logical names).
_EF_DATASET_KEYS = {
    "filtered_tcl_year": "filtered_tcl_zarr",
    "emis_co2":          "emis_co2_zarr",
    "emis_ch4":          "emis_ch4_zarr",
    "emis_n2o":          "emis_n2o_zarr",
}

_AREA_CRS_KEYS = frozenset({"pixel_area_zarr", "sbtn_area_zarr", "jrc_area_zarr"})


def _label_source_crs(ds: xr.Dataset, ds_key: str, uri: str, *, inplace: bool) -> xr.Dataset:
    """Label/keep/refuse a source store's declared CRS before any reader sees it.

    EPSG:4326 or no declaration is stamped 4326 as before; a declared other CRS is kept for coded/density
    planes so the analysis converts it onto the target grid; area planes refuse (2005), and an unreadable
    declaration or unbuildable transform refuses (2004) here at the open."""
    from app.core import gridcells

    declared = gridcells.declared_crs(ds, dataset=ds_key, uri=uri)
    if declared is None or gridcells.is_epsg4326(declared):
        return ds.rio.write_crs("EPSG:4326", inplace=inplace)
    declared_text = str(declared)
    gridcells.ensure_convertible_crs(declared, dataset=ds_key, uri=uri)
    if ds_key in _AREA_CRS_KEYS:
        raise gridcells.SourceCrsRefused(
            dataset=ds_key, uri=uri, declared_crs=declared_text, reason="area"
        )
    return ds


# The emissions-factor look-back grid layer(s): served only on request (never drained, never a RENDER_LAYER_DEFS row).
EF_GRID_LAYER_DEFS = [
    ("eftcl", "Tree Cover Loss counted for emissions", "filtered_tcl_zarr", "#e8590c"),
]



def dataset_keys(ef: bool = False) -> dict[str, str]:
    """THE carrier of "the dataset keys of this list's/run's analyses": the six post2020/alerts layers, plus the four
    emissions-factor layers when the analyses include ef. Cost, preview and run provenance take their keys from here."""
    return {**_DATASET_KEYS, **_EF_DATASET_KEYS} if ef else dict(_DATASET_KEYS)


RENDER_LAYER_DEFS = [
    ("sbtn", "SBTN Natural Forest", "sbtn_area_zarr", "#177e4e"),
    ("jrc", "JRC Forest Cover", "jrc_area_zarr", "#6366f1"),
    ("tcl", "Tree Cover Loss (post-2020)", "tcl_zarr", "#ff1db4"),
    ("alerts", "Alerts", "int_dist_zarr", "#c92a6d"),
]

# The RenderLayer `validated` LABEL for alerts (no behaviour reads it). "production" is the served state; the
# exact allow-list still rejects every preview/negative form.
ALERTS_VALIDATED_STATES = {"alerts_validated", "production"}

_ALERTS_EPOCH = ALERTS_EPOCH   # alias kept for callers and tests; the one definition is app.results.alerts_dates

_STATS_MAX_ATTR = "STATISTICS_MAXIMUM"   # GFW zarr attr carrying the declared per-band maximum

# Published encoding ceilings (GFW publication constants; the max a DECLARED value may reach).
_ENCODING_CEILING = {
    ("tcl_zarr", "band_data"): 25,      # tcl_year codes 1..25 → years 2001..2025
    ("filtered_tcl_zarr", "band_data"): 25,  # filtered TCL codes 1..25 -> 2001..2025, the EF engine's bin range
    ("int_dist_zarr", "alert_date"): 65535,  # alert_date is uint16 (days after 2014-12-31)
}


def _coerce_declared_max(raw, var: str | None = None) -> int | None:
    """ONE declared statistic -> int, or None when it cannot be read.

    A published store may carry the statistic in any of these shapes, and every one of them
    means the same thing, so all are read here (never guessed, never scanned):
      - a number or a numeric string          (24, 24.0, "24", np.float32(24))
      - a one-element sequence                ([24] / (24,) / np.array([24])) — a single-band
                                              writer's per-band list
      - a mapping keyed by variable name      ({"alert_date": 24}) — a group-level per-variable
                                              table
    Returns None for anything else (a null, a NaN, a multi-band list, a foreign key)."""
    if raw is None:
        return None
    if isinstance(raw, Mapping):
        return _coerce_declared_max(raw.get(var), var) if var is not None else None
    if hasattr(raw, "tolist") and not isinstance(raw, (str, bytes)):
        raw = raw.tolist()                  # np scalar -> number; np array -> list
    if isinstance(raw, (list, tuple)):
        if len(raw) != 1:
            return None                     # a per-band list is not a single declared maximum
        return _coerce_declared_max(raw[0], var)
    try:
        return int(float(raw))
    except (TypeError, ValueError, OverflowError):
        return None


def _read_declared_max(ds: xr.Dataset, var: str) -> int | None:
    """Read the DECLARED maximum for `var` from zarr attrs (tier 1).
    Checks the variable's own attrs first, then group/dataset-level attrs, for
    STATISTICS_MAXIMUM in ANY shape the publisher may have written it (`_coerce_declared_max`).
    Returns an int, or None if absent/uncoercible (⇒ fall through).
    Zero I/O: attrs are already in memory after xr.open_zarr — no array data is touched."""
    candidates = []
    da = ds.get(var) if hasattr(ds, "get") else None
    if da is not None:
        candidates.append(da.attrs)
    candidates.append(ds.attrs)
    for attrs in candidates:
        value = _coerce_declared_max(attrs.get(_STATS_MAX_ATTR), var)
        if value is not None:
            return value
    return None


def _read_manifest_max(cfg: AppConfig | None, key: str) -> int | None:
    """Read a DECLARED maximum from the config manifest tier (tier 2).
    `key` is 'max_tcl_code' or 'max_alert_day'. Returns int, or None to fall through."""
    if cfg is None:
        return None
    raw = cfg.datasets.declared_constants.get(key)
    if raw is None:
        return None
    try:
        return int(float(raw))
    except (TypeError, ValueError, OverflowError):
        return None


def _resolve_declared(ds: xr.Dataset | None, var: str,
                      cfg: AppConfig | None, manifest_key: str) -> int | None:
    """Resolve one declared constant. Precedence (loud fail-soft, never raises):
      1. manifest — cfg.datasets.declared_constants[manifest_key] (operator override).
         AUTHORITATIVE when explicitly set: an operator override MUST beat store attrs so a
         stale STATISTICS_MAXIMUM cannot silently defeat a deliberate override.
      2. attrs        — STATISTICS_MAXIMUM on the opened dataset (tier-1 fallback, zero I/O).
      3. None         — fall through so read_dataset_meta warns and downstream uses config.
    Returns the first non-None int, or None. Total: reorders two already-total helpers."""
    v = _read_manifest_max(cfg, manifest_key)   # tier 2 first — authoritative when set
    if v is not None:
        return v
    if ds is not None:
        return _read_declared_max(ds, var)       # tier 1 fallback (attrs)
    return None


def _encoding_derived_max(dataset_key: str, var: str) -> int:
    """Encoding-derived ceiling (validation check leg): the max value the PUBLISHED encoding
    can legitimately represent for (dataset_key, var). Independent of attrs and of any array
    scan. Used ONLY by the validation check — never on the startup path.
    - tcl_year band_data: codes 1..25 → ceiling 25.
    - int_dist alert_date: uint16 → ceiling 65535.
    Raises KeyError for an unknown (dataset_key, var) so a mis-wired check fails loudly."""
    return _ENCODING_CEILING[(dataset_key, var)]


def gate_check_declared_max(declared: int | None, encoding_ceiling: int | None,
                            nanmax: int | None) -> bool:
    """Validation 3-way check: declared is encoding-valid AND equals the ground-truth
    nanmax. Pure. The CALLER (a test) supplies nanmax from np.nanmax on a SMALL fixture store
    and encoding_ceiling from _encoding_derived_max. NEVER called on the startup path.
    Returns False (never raises) on any None or NaN input, or on any inequality."""
    import math
    if declared is None or encoding_ceiling is None or nanmax is None:
        return False
    if isinstance(nanmax, float) and math.isnan(nanmax):   # guard: all-NaN fixture
        return False
    d, ceil_, nm = int(declared), int(encoding_ceiling), int(nanmax)
    return (1 <= d <= ceil_) and (d == nm)


def _derive_floor_stamp(max_tcl_code: int | None,
                        max_alert_day: int | None) -> dict:
    """Pure derivation of the auto window bounds from raw dataset maxima.
    - floor  = day-after-latest-TCL-year  = Jan 1 of (2000 + max_tcl_code + 1)
    - stamp  = alerts coverage date       = _ALERTS_EPOCH + max_alert_day days
    Returns {'derived_floor': ISO|None, 'derived_stamp': ISO|None}. None ⇒ caller
    falls back to the run date. NOT clamped to the alerts floor here (clamping is
    resolve_alerts_window's job)."""
    derived_floor = None
    if max_tcl_code is not None:
        try:
            derived_floor = date(2000 + int(max_tcl_code) + 1, 1, 1).isoformat()
        except (ValueError, OverflowError):
            derived_floor = None
    derived_stamp = None
    if max_alert_day is not None:
        try:
            derived_stamp = (_ALERTS_EPOCH + timedelta(days=int(max_alert_day))).isoformat()
        except (ValueError, OverflowError):
            derived_stamp = None
    return {"derived_floor": derived_floor, "derived_stamp": derived_stamp}


def read_dataset_meta(datasets: dict[str, xr.Dataset], *, cfg: AppConfig | None = None) -> dict:
    """Derive the alerts-window floor and coverage date from DECLARED publication constants.

    The tcl_year and int_dist maxima are declared zarr attrs (STATISTICS_MAXIMUM) — never a
    whole-array scan. Resolution per constant, in order (loud fail-soft, never silent):
      1. manifest — cfg.datasets.declared_constants[...] (operator override; AUTHORITATIVE when
                    set — an explicit override beats store attrs)
      2. attrs    — STATISTICS_MAXIMUM on the opened dataset (zero I/O; fallback when no override)
      2.5 publisher — the PUBLISHER's declared content end date for the version token of the int_dist
                    store this config opens (`app/core/publisher_dates.py`: one bounded, cached GET).
                    WRI's int_dist store declares no zarr attrs at all, so this is the only declared
                    source of the alerts coverage date for the store actually in use.
      3. run date — handled DOWNSTREAM by resolve_alerts_window when this returns None.

    Returns {'derived_floor': ISO|None, 'derived_stamp': ISO|None} (UNCLAMPED — clamping
    is resolve_alerts_window's job). A None field means "no declared constant found" ⇒
    resolve_alerts_window applies the configured floor and the run date. When the int_dist end date is
    missing from BOTH attrs and manifest, tier 2.5 asks the publisher for the content end date of the
    version the store's URI names; only when that also yields nothing does it emit a RuntimeWarning
    (loud fail-soft), and the open window ends at the run date.
    Does NO array compute() — the ~18GB startup scan is gone.

    TOTAL FUNCTION INVARIANT: this function never raises. All coercion is guarded; datasets.get
    avoids KeyError; warnings do not raise. Callers (cli.py catches only ValueError from
    resolve_alerts_window; the contract endpoint calls it inside a 503 try) rely on this.

    cfg is optional so legacy positional callers / test stubs keep working (attrs-only + None)."""
    import warnings

    max_tcl_code = _resolve_declared(datasets.get("tcl_zarr"), "band_data", cfg, "max_tcl_code")
    max_alert_day = _resolve_declared(datasets.get("int_dist_zarr"), "alert_date", cfg, "max_alert_day")
    meta = _derive_floor_stamp(max_tcl_code, max_alert_day)
    if max_tcl_code is None:
        warnings.warn(
            "read_dataset_meta: no DECLARED max_tcl_code in tcl_zarr attrs or manifest; "
            "falling back to config alerts_start_floor.",
            RuntimeWarning, stacklevel=2,
        )
    if max_alert_day is None:
        publisher_stamp = _publisher_declared_stamp(cfg)      # tier 2.5
        if publisher_stamp is not None:
            meta["derived_stamp"] = publisher_stamp
        else:
            warnings.warn(
                "read_dataset_meta: no DECLARED max_alert_day in int_dist_zarr attrs or manifest, and "
                "no publisher content date for the version of the store in use; "
                "the alerts window will end at the run date.",
                RuntimeWarning, stacklevel=2,
            )
    return meta


def _publisher_declared_stamp(cfg: AppConfig | None) -> str | None:
    """Tier 2.5 of the alerts coverage-date chain: the publisher's declared content end date for the
    version token of the int_dist store THIS config opens (the same store `open_datasets` reads).

    None when there is no config, no version token in the store URI, or the read could not complete — the
    caller then warns and resolve_alerts_window ends the open window at the run date. Total by
    construction: the publisher tier must never turn a readable run into a failed one."""
    import warnings

    if cfg is None:
        return None
    try:
        from app.core import publisher_dates   # lazy: keeps this module's import closure small

        return publisher_dates.declared_end_date(cfg, sourceconfig.effective_source(cfg, "int_dist").location)
    except Exception as exc:  # noqa: BLE001 - the total-function invariant
        warnings.warn(
            f"read_dataset_meta: the publisher content date tier could not run ({type(exc).__name__}); "
            "the alerts window will end at the run date.",
            RuntimeWarning, stacklevel=3,
        )
        return None


def _is_remote_uri(uri: str) -> bool:
    """True if `uri` is a scheme-based fsspec/remote URI (s3://, gs://, http(s)://, az://, …).
    Mirrors the "://" heuristic in app.config.resolved_uri: a scheme implies a remote store
    that accepts fsspec storage_options; POSIX-absolute (/abs) and relative (./rel, name.zarr)
    paths are local. zarr-3's xr.open_zarr rejects storage_options for a local path."""
    return "://" in uri


def ef_only_keys() -> dict[str, str]:
    """THE carrier of "the dataset keys the emissions-factor pass alone reads": the main set's pixel area (the engine
    reads only `pixel_area_zarr` from it) plus the ef layers. Adding ef to an existing list opens and costs these."""
    return {"pixel_area": _DATASET_KEYS["pixel_area"], **_EF_DATASET_KEYS}


def _wri_default_retry_applies(cfg: AppConfig, cfg_key: str) -> bool:
    """A main dataset with no source and no local folder, before any manifest read: its first open may read
    the manifest once to learn WRI's location."""
    from app.core import upstream

    if cfg_key not in _DATASET_KEYS:
        return False
    snapshot = upstream.load_snapshot(cfg)
    if snapshot and snapshot.get("read_at"):
        return False
    return sourceconfig.wri_default_applies(cfg, cfg_key)


def open_datasets(cfg: AppConfig, keys: tuple[str, ...] | None = None) -> dict[str, xr.Dataset]:
    """Open all six zarrs via the ONE opener (`zarr_store.open_dataset`), which read-through caches an S3
    source in the shared per-(dataset, identity) store and reads a local source directly. `keys` (logical names)
    opens only those of the six: the ef-only pass opens just the pixel area."""
    from app.core import s3meter, upstream, zarr_store

    out: dict[str, xr.Dataset] = {}
    manifest_read_attempted = False
    for cfg_key, ds_key in _DATASET_KEYS.items():
        if keys is not None and cfg_key not in keys:
            continue
        uri, _kwargs, _credential_origin, source = sourceconfig.open_zarr_call_args(cfg, cfg_key)
        try:
            with s3meter.dataset(cfg_key):   # a metered run counts this store's requests as cfg_key's
                ds = zarr_store.open_dataset(cfg, cfg_key)
        except Exception as exc:  # noqa: BLE001
            # An AWS credential error means the credential in use is wrong/stale (a key rotated in
            # Windows Credential Manager, a bad stored pair), whatever tier it came from — drop the cached
            # credential-manager reads so the next attempt re-reads rather than serving the stale key.
            secretstore.invalidate_credential_cache_on_auth_error(exc)
            sourceconfig.maybe_raise_requester_pays_refusal(exc, source)
            # Only a LOCAL store that is not there: a remote source's cache race is not a configuration problem.
            if isinstance(exc, FileNotFoundError) and not isinstance(exc, DatasetsMissing) and not _is_remote_uri(uri):
                missing = DatasetsMissing(cfg_key, uri)
                if manifest_read_attempted or not _wri_default_retry_applies(cfg, cfg_key):
                    raise missing from exc
                manifest_read_attempted = True
                try:
                    upstream.read_manifest(cfg)
                except Exception:  # noqa: BLE001 - keeps today's DatasetsMissing when the read fails
                    raise missing from exc
                # The read may still not yield a usable location for this key (entry absent or renamed).
                # Re-resolve so the retry and the emptiness check see the source it will actually read.
                uri, _kwargs, _credential_origin, source = sourceconfig.open_zarr_call_args(cfg, cfg_key)
                if not _is_remote_uri(uri):
                    raise missing from exc
                try:
                    with s3meter.dataset(cfg_key):
                        ds = zarr_store.open_dataset(cfg, cfg_key)
                except Exception as retry_exc:  # noqa: BLE001
                    secretstore.invalidate_credential_cache_on_auth_error(retry_exc)
                    sourceconfig.maybe_raise_requester_pays_refusal(retry_exc, source)
                    if (
                        isinstance(retry_exc, FileNotFoundError)
                        and not isinstance(retry_exc, DatasetsMissing)
                        and not _is_remote_uri(uri)
                    ):
                        raise missing from retry_exc
                    raise
            else:
                raise
        _assert_nonempty_source(ds, ds_key, uri)
        out[ds_key] = _label_source_crs(ds, ds_key, uri, inplace=True)
    return out


def open_ef_datasets(cfg: AppConfig) -> dict[str, xr.Dataset]:
    """Open the emissions-factor layers (`_EF_DATASET_KEYS`) through the same ONE opener `open_datasets` uses.

    Only an ef run calls this. A key with no source in any tier (persisted store, datasets.sources, datasets.uris) is refused by name (a missing source is a
    configuration problem, distinct from a layer that is merely sparse over one AOI, which the engine reads as 0)."""
    from app.core import s3meter, zarr_store

    out: dict[str, xr.Dataset] = {}
    for cfg_key, ds_key in _EF_DATASET_KEYS.items():
        try:
            uri, _kwargs, _credential_origin, source = sourceconfig.open_zarr_call_args(cfg, cfg_key)
        except KeyError:
            raise DatasetsMissing(cfg_key, "(no source configured)") from None
        try:
            with s3meter.dataset(cfg_key):
                ds = zarr_store.open_dataset(cfg, cfg_key)
        except Exception as exc:  # noqa: BLE001
            secretstore.invalidate_credential_cache_on_auth_error(exc)
            sourceconfig.maybe_raise_requester_pays_refusal(exc, source)
            if isinstance(exc, FileNotFoundError) and not isinstance(exc, DatasetsMissing) and not _is_remote_uri(uri):
                raise DatasetsMissing(cfg_key, uri) from exc
            raise
        _assert_nonempty_source(ds, ds_key, uri)
        out[ds_key] = _label_source_crs(ds, ds_key, uri, inplace=True)
    return out


class DatasetsMissing(FileNotFoundError):
    """A configured dataset store does not exist: no dataset location is set, or it points at the wrong place.

    A FileNotFoundError, so every existing handler still catches it; the upload and rerun workers name it
    DATASETS_MISSING instead of the generic INTERNAL."""

    def __init__(self, dataset: str, uri: str) -> None:
        super().__init__(f"dataset store {dataset} not found at {uri}")
        self.dataset = dataset


_EXPECTED_VAR = {_DATASET_KEYS["int_dist"]: "alert_date"}


def _assert_nonempty_source(ds: "xr.Dataset", ds_key: str, uri: str) -> None:
    """Fail-loud if a source store opens empty (wrong-reader / wrong runtime regression)."""
    sizes = dict(ds.sizes)
    var = _EXPECTED_VAR.get(ds_key, "band_data")
    ok = sizes.get("x", 0) > 0 and sizes.get("y", 0) > 0 and var in ds.data_vars
    if not ok:
        raise RuntimeError(
            f"zarr-v3 source read returned no data for ds_key={ds_key!r} uri={uri!r}: "
            f"dims={sizes} vars={list(ds.data_vars)} (expected x>0,y>0,{var!r}). "
            f"Likely a zarr-2 reader on a zarr-v3 store, a wrong (<3.11) interpreter, or a "
            f"stray .zgroup being honored. Ensure zarr>=3.2 under python>=3.12."
        )


def _empty_window(ds_key: str) -> xr.Dataset:
    import numpy as np

    coords = {"y": np.array([], dtype=float), "x": np.array([], dtype=float)}
    if ds_key == "int_dist_zarr":
        return xr.Dataset(
            {
                "alert_date": (("y", "x"), np.empty((0, 0), dtype=np.int32)),
                "confidence": (("y", "x"), np.empty((0, 0), dtype=np.int8)),
            },
            coords=coords,
        )
    return xr.Dataset(
        {"band_data": (("y", "x"), np.empty((0, 0), dtype=np.float32))},
        coords=coords,
    )


def _as_dataset(clipped) -> xr.Dataset:
    if isinstance(clipped, xr.Dataset):
        return clipped
    return clipped.to_dataset(name=clipped.name or "band_data")


def read_layer_window(cfg: AppConfig, ds_key: str, geom, *, allow_source: bool = False) -> xr.Dataset:
    """Read one layer's AOI window as xr.Dataset from cache first.

    If allow_source=False (render path), cache miss returns an empty dataset and never
    opens source data. If allow_source=True (hydration/provisioning only), a cache miss
    may open that single source dataset.
    """
    from app.core import engine, hydrate

    resolved = hydrate.resolve_current_leased(cfg, ds_key, geom)
    if resolved is not None:
        local, lease = resolved
        try:
            ds_local = _label_source_crs(
                xr.open_zarr(str(local), consolidated=False), ds_key, str(local), inplace=False
            )
            return _as_dataset(engine._clip(ds_local, geom))
        finally:
            hydrate._release_version_lease(lease)

    if not allow_source:
        return _empty_window(ds_key)

    from app.core import s3meter

    # the meter spans the open AND the lazy chunk reads of the clip; the AOI-clipped window is loaded inside it
    cfg_key = hydrate._cfg_key_for_ds(ds_key)
    uri = sourceconfig.effective_source(cfg, cfg_key).location
    with s3meter.non_list_read(cfg, "hydrate", cfg_key):
        ds_src = _label_source_crs(hydrate._open_layer_store(cfg, ds_key), ds_key, uri, inplace=False)
        return _as_dataset(engine._clip(ds_src, geom)).load()


def dataset_versions(cfg: AppConfig, ef: bool = False, keys: tuple[str, ...] | None = None,
                     list_check: dict | None = None) -> dict[str, dict]:
    """Provenance for RunManifest / runs table, including effective source metadata. `ef`: the run's analyses include
    ef, so its layers are recorded too (`dataset_keys`). `keys` (logical names, the `open_datasets` form) records only
    those: the ef-only run records exactly what it reads (`ef_only_keys`). `list_check`: the WRI list a billed rerun
    read, recorded on the run vintage; None (every other run) omits the field."""
    from app.core import cache_identity, upstream, versions, vintage

    out: dict[str, dict] = {}
    # The run vintage (additive keys): the profile in force, and per dataset the currency the card showed at run time
    # plus the source identity the caches key by. A run without the marker predates vintage recording.
    marker = vintage.record(cfg, list_check=list_check)
    from app.core import profiles

    resolved_by_setup = profiles.active_resolved(cfg)
    snapshot = sourceconfig.run_manifest_snapshot(cfg) or upstream.load_snapshot(cfg)
    for cfg_key in dataset_keys(ef):
        if keys is not None and cfg_key not in keys:
            continue
        try:
            provenance = sourceconfig.source_provenance(cfg, cfg_key)
        except KeyError:
            if cfg_key in _EF_DATASET_KEYS:      # the refusal open_ef_datasets makes, raised before the billed pass
                raise DatasetsMissing(cfg_key, "(no source configured)") from None
            raise
        out[cfg_key] = {
            "uri": provenance["uri"],
            "root": cfg.datasets.root,
            "source_kind": provenance["source_kind"],
            "location_origin": provenance["location_origin"],
            "credential_origin": provenance["credential_origin"],
        }
        if "requester_pays" in provenance:
            out[cfg_key]["requester_pays"] = provenance["requester_pays"]
        # WHICH retained version was read (registry id, origin, upstream entry + vintage)
        source = sourceconfig.effective_source(cfg, cfg_key)
        out[cfg_key].update(versions.provenance_for(cfg, cfg_key, source))
        try:
            selected = versions.selected_version(cfg, cfg_key, source)
        except Exception:  # noqa: BLE001 - the registry being unreadable leaves the currency unknown, never guessed
            selected = None
        setup_name = marker["profile"]["name"] if cfg_key in resolved_by_setup else None
        out[cfg_key].update(vintage.dataset_fields(cfg, cfg_key, source, selected, snapshot, setup_name))
        out[cfg_key]["source_identity"] = cache_identity.source_identity(cfg, cfg_key)
    out[vintage.VINTAGE_KEY] = marker
    return out