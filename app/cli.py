# SPDX-License-Identifier: Apache-2.0

"""app.cli: the `luc-analytics` command-line entry point.

`run <file>` ingests a location list, runs the post-2020 and alerts analyses against the configured
zarr datasets, persists the results to DuckDB and exports CSV. `serve` starts the API and web UI,
`doctor` is an environment pre-flight, `hydrate` and `build-distribution` manage local dataset
copies, and `export` writes a list's unified CSV.
"""
from __future__ import annotations
import importlib
import json
import logging
import os
import re
import time
from datetime import datetime, timezone
from pathlib import Path

import click
import sys
import duckdb
from fastapi import HTTPException
from shapely.geometry import shape
from ulid import ULID

from app.config import load_config, resolve_alerts_window, loss_years, resolved_uri
from app.ingest.reader import read_features
from app.core import s3meter, secretstore, sourceconfig
from app.core.datasets import open_datasets, dataset_versions, read_dataset_meta, _DATASET_KEYS
from app.core.engine import process_features
from app.results.store import init_db, insert_run, insert_post2020, insert_alerts, insert_alert_bins
from app.results.export import export_csv
from app.results.csv_format import parse_dialect
from app.results import queries, export, alerts_dates, window as results_window
from app.results.bridge import bridge_run_to_list
from app.results.integrity import ExportBlocked, ListNotFound, export_blocked_message
from app.results.export_gate import LIST_NOT_FOUND, ExportRefused, export_refused_message

log = logging.getLogger(__name__)

DISTRIBUTION_NAME = "distribution.json"


@click.group()
def cli() -> None:
    """LUC Analytics: serve the app, run analyses from the command line, check the environment."""


def _list_id_from_file(file: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", Path(file).stem.lower()).strip("-")
    return slug or "list-001"


@cli.command()
@click.argument("file", type=click.Path(exists=True, dir_okay=False))
@click.option("--config", "config_path", default="config.yaml", help="Config YAML path.")
@click.option("--output", default=None, help="Override DuckDB output path.")
@click.option("--list-id", "list_id", default=None,
              help="Display list_id for the API (default: slug of filename).")
@click.option("--list-name", "list_name", default=None, help="Display name for the list.")
def run(file: str, config_path: str, output: str | None, list_id: str | None, list_name: str | None) -> None:
    """Run post-2020 + alerts analysis on a shapefile/GeoJSON/zip location list."""
    cfg = load_config(config_path)

    display_db = output or cfg.output.duckdb_path
    run_db = f"{display_db}.run.duckdb"
    years = loss_years(cfg.analysis)
    
    list_id = list_id or _list_id_from_file(file)
    list_name = list_name or Path(file).stem

    click.echo(f"Reading features from {file} ...")
    features = read_features(file)
    click.echo(f"  {len(features)} features (CRS-sensed → EPSG:4326)")

    click.echo(f"Opening datasets (root={cfg.datasets.root}) ...")
    # the CLI run's billed reads belong to no stored list yet: one non-list meter, phase `cli_process`
    with s3meter.non_list_read(cfg, "cli_process", list_id, display_db=display_db):
        datasets = open_datasets(cfg)

        # Derive window bounds from dataset metadata
        meta = read_dataset_meta(datasets, cfg=cfg)
        try:
            window = resolve_alerts_window(cfg.analysis, meta["derived_floor"], meta["derived_stamp"])
        except ValueError as e:
            raise click.ClickException(str(e))

        run_id = str(ULID())
        started = datetime.now(timezone.utc)
        t0 = time.perf_counter()
        post_rows, alert_rows, alert_bins = process_features(features, datasets, cfg, window)
        finished = datetime.now(timezone.utc)

    ok = sum(1 for r in post_rows if r.status == "ok")
    err = sum(1 for r in post_rows if r.status == "error")

    con = init_db(run_db, years)
    insert_run(con, run_id, file, started, finished, ok, err, dataset_versions(cfg))
    insert_post2020(con, run_id, post_rows, years)
    insert_alerts(con, run_id, alert_rows)
    insert_alert_bins(con, run_id, alert_bins)
    paths = export_csv(con, run_id, cfg.output.csv_dir)
    con.close()

    try:
        bridge_run_to_list(display_db, run_db, run_id, list_id, list_name, window, commodity=None, years=years)
    finally:
        try:
            os.remove(run_db)
        except OSError:
            pass

    total = round(time.perf_counter() - t0, 2)
    click.echo(f"Run {run_id}: ok={ok} error={err} wall={total}s")
    click.echo(f"  API list_id: {list_id}  DB: {display_db}")
    click.echo(f"  CSV:    {paths['post2020']} ; {paths['alerts']}")


def _build_hydrate_requests(cfg, manifest_path: str | None, list_id: str | None) -> list[dict]:
    if manifest_path:
        try:
            payload = json.loads(Path(manifest_path).read_text(encoding="utf-8"))
        except Exception as exc:  # noqa: BLE001
            raise click.ClickException(f"invalid manifest '{manifest_path}': {exc}") from exc
        if not isinstance(payload, list):
            raise click.ClickException("manifest JSON must be a list of entries")
        return payload

    if not list_id:
        raise click.ClickException("provide either --manifest or --list-id")

    conn = duckdb.connect(cfg.output.duckdb_path, read_only=True)
    try:
        if queries.get_list_meta(conn, list_id) is None:
            raise click.ClickException(f"List '{list_id}' not found in {cfg.output.duckdb_path}")
        rows = queries.get_polygons_overlay(conn, list_id)
    finally:
        conn.close()

    from app.core.datasets import RENDER_LAYER_DEFS

    ds_keys = [entry[2] for entry in RENDER_LAYER_DEFS]
    requests: list[dict] = []
    for row in rows:
        raw = row.get("geometry_geojson")
        if raw is None:
            log.warning("hydrate: skipping location_id=%s (NULL geometry)", row.get("location_id"))
            continue
        try:
            geom = shape(json.loads(raw))
        except Exception as exc:  # noqa: BLE001
            log.warning("hydrate: skipping location_id=%s (invalid geometry: %s)", row.get("location_id"), exc)
            continue
        for ds_key in ds_keys:
            requests.append({"ds_key": ds_key, "geom": geom})

    if not requests:
        click.echo("Nothing to hydrate (no usable geometries).")
    return requests


@cli.command()
@click.option("--config", "config_path", default="config.yaml", help="Config YAML path.")
@click.option("--manifest", "manifest_path", default=None,
              help="JSON manifest of {ds_key,bbox} windows to hydrate.")
@click.option("--list-id", "list_id", default=None,
              help="Hydrate all render layers for every geometry in this list.")
@click.option("--distribution", "distribution_source", default=None,
              help="Distribution manifest path or URL (file://, http://, https://).")
def hydrate(
    config_path: str,
    manifest_path: str | None,
    list_id: str | None,
    distribution_source: str | None,
) -> None:
    """Selective-pull configured zarr windows into the local cache."""
    cfg = load_config(config_path)
    from app.core import hydrate as hydrate_core

    if distribution_source:
        if manifest_path or list_id:
            raise click.ClickException(
                "--distribution is mutually exclusive with --manifest/--list-id"
            )
        from app.core import distribution as distribution_core

        paths = distribution_core.hydrate_from_distribution(cfg, distribution_source)
        for path in paths:
            click.echo(f"hydrated distribution store -> {path}")
        click.echo(f"Hydrated {len(paths)} stores into {cfg.datasets.root}")
        return

    requests = _build_hydrate_requests(cfg, manifest_path, list_id)
    paths = hydrate_core.hydrate_manifest(cfg, requests)
    for req, path in zip(requests, paths):
        click.echo(f"cached {req.get('ds_key')} -> {path}")
    click.echo(f"Hydrated {len(paths)} windows into {hydrate_core.cache_root(cfg)}")


@cli.command("build-distribution")
@click.option("--config", "config_path", default="config.yaml", help="Config YAML path.")
@click.option("--extent", "extent_arg", default=None,
              help="Extent as 'W,S,E,N' or a path to GeoJSON.")
@click.option("--out", "out_path", default=DISTRIBUTION_NAME,
              help="Output distribution manifest path.")
@click.option("--base-url", "base_url", default=None,
              help="Artifact URL prefix (defaults to datasets.distribution.base_url).")
@click.option("--compression", "compression", default=None,
              type=click.Choice(["tar.zst", "tar"]),
              help="Artifact compression (defaults to datasets.distribution.default_compression).")
def build_distribution(
    config_path: str,
    extent_arg: str | None,
    out_path: str,
    base_url: str | None,
    compression: str | None,
) -> None:
    """Build a distribution manifest and dataset archives for an extent."""
    cfg = load_config(config_path)
    from app.core import distribution as distribution_core

    extent_input = extent_arg if extent_arg is not None else cfg.datasets.distribution.extent_bbox
    if extent_input is None:
        raise click.ClickException(
            "build-distribution requires an extent: pass --extent or set datasets.distribution.extent_bbox"
        )

    resolved_base_url = cfg.datasets.distribution.base_url if base_url is None else base_url
    resolved_compression = (
        cfg.datasets.distribution.default_compression if compression is None else compression
    )

    try:
        extent = distribution_core.extent_to_geom(extent_input)
        doc = distribution_core.build_manifest(
            cfg,
            extent=extent,
            out_path=out_path,
            base_url=resolved_base_url,
            compression=resolved_compression,
        )
    except Exception as exc:  # noqa: BLE001
        raise click.ClickException(str(exc)) from exc

    click.echo(f"Wrote {out_path}")
    click.echo(f"datasets={len(doc['datasets'])} scope={doc['scope']}")


@cli.command()
@click.option("--host", default=lambda: os.environ.get("LUC_ANALYTICS_BIND_HOST", "127.0.0.1"), show_default="127.0.0.1",
              help="Address to listen on. Anything other than a loopback address needs an access key.")
@click.option("--port", default=lambda: int(os.environ.get("PORT", "8000")), show_default="8000", type=int)
@click.option("--config", "config_path",
              default=lambda: os.environ.get("LUC_ANALYTICS_CONFIG", "config.yaml"),
              help="Config YAML path (defaults to $LUC_ANALYTICS_CONFIG or config.yaml).")
def serve(host: str, port: int, config_path: str) -> None:
    """Serve the API and the web UI.

    Listens on 127.0.0.1 by default. To listen on a network interface (for example 0.0.0.0 in a
    container), the app needs an access key: supply LUC_ANALYTICS_ACCESS_KEY (environment or Docker
    secret), or let this command generate one in the state directory. The link that carries the key is
    printed once, when the key is generated.
    """
    from contextlib import ExitStack

    import uvicorn

    from app.api import access, logsetup
    from app.serve_lock import DataDirInUse, data_dir_lock

    os.environ["CONFIG_PATH"] = config_path
    cfg = load_config(config_path)
    key = access.load_key(cfg)
    if not access.is_loopback(host) and key is None:
        key, created = access.ensure_key(cfg)
        if created:
            click.echo(
                "serve: listening on a network interface, so an access key was generated and saved to "
                f"{access.key_file_path(cfg)}.\n"
                f"serve: open http://localhost:{port}/?access_key={key} (once per browser)."
            )
    try:
        access.check_bind(host, key)
    except access.BindRefused as exc:
        raise click.ClickException(str(exc)) from exc
    os.environ[access.BIND_HOST_ENV] = host  # the app reads it to fail closed if the key disappears (app/api/access.py)
    logsetup.configure_logging(cfg.logging.level)
    with ExitStack() as stack:
        try:
            stack.enter_context(data_dir_lock(cfg))
        except DataDirInUse as exc:
            raise click.ClickException(str(exc)) from exc
        # One worker, always: the job store, the map-grid executor and the in-process locks assume one process.
        os.environ["WEB_CONCURRENCY"] = "1"
        uvicorn.run("app.api.main:app", host=host, port=port, workers=1)


@cli.command()
@click.option("--check-store", is_flag=True, default=False,
              help="Also open one configured zarr store and assert non-empty "
                   "(real-store readiness healthcheck).")
@click.option("--config", "config_path",
              # Click evaluates callable defaults lazily at invocation, so this
              # picks up $LUC_ANALYTICS_CONFIG set by container env at runtime.
              default=lambda: os.environ.get("LUC_ANALYTICS_CONFIG", "config.yaml"),
              help="Config YAML path (defaults to $LUC_ANALYTICS_CONFIG or config.yaml).")
def doctor(check_store: bool, config_path: str) -> None:
    """Fail-fast pre-flight: verify app + geo/data stack imports.

    With --check-store, additionally opens ONE configured zarr store and asserts
    it returns non-empty data.
    """
    mods = ["pyogrio", "rioxarray", "shapely", "pyproj", "duckdb",
            "xarray", "zarr", "s3fs", "ulid", "dask"]
    missing = []
    for m in mods:
        try:
            __import__(m)
        except Exception as e:  # noqa: BLE001
            missing.append(f"{m}: {e}")

    try:
        importlib.import_module("app.api.main")
    except Exception as e:  # noqa: BLE001
        missing.append(f"app.api.main: {e}")

    if missing:
        raise click.ClickException("Missing/broken deps:\n  " + "\n  ".join(missing))
    click.echo("All imports OK.")

    # One warning when the Sentinel-2 (CDSE) basemap is turned off: the map layer and its credential test are both
    # gated on that one setting, and a config seeded before the CDSE endpoints existed holds it as false. A config
    # that cannot be read at all is not this command's finding to report (serve reports it), so the warning is skipped.
    from app.cdse_status import disabled_warning
    try:
        warning = disabled_warning(load_config(config_path))
    except Exception:  # noqa: BLE001 - a config read is not part of the import check above
        warning = None
    if warning:
        click.echo(warning, err=True)

    if check_store:
        _doctor_check_store(config_path)


def _store_present(uri: str) -> bool:
    """True if a local store path exists, or the URI is remote."""
    if "://" in uri:
        return True
    return Path(uri).exists()


def _doctor_check_store(config_path: str) -> None:
    """Open ONE configured zarr store and assert it is non-empty."""
    import xarray as xr

    from app.config import load_config
    from app.core.datasets import _DATASET_KEYS, _assert_nonempty_source

    try:
        cfg = load_config(config_path)
    except FileNotFoundError as e:
        click.echo(f"check-store: config absent ({e}); liveness only.")
        return
    except Exception as e:  # noqa: BLE001
        raise click.ClickException(
            f"check-store: config {config_path!r} present but not loadable: {e}"
        )

    probe_cfg_key = None
    probe_uri = None
    for cfg_key in _DATASET_KEYS:
        try:
            uri = sourceconfig.effective_uri(cfg, cfg_key)
        except KeyError:
            continue
        except Exception as e:  # noqa: BLE001
            raise click.ClickException(
                f"check-store: configured store cfg_key={cfg_key} has an "
                f"unresolvable URI: {e}"
            )
        if _store_present(uri):
            probe_cfg_key, probe_uri = cfg_key, uri
            break

    if probe_uri is None:
        click.echo("check-store: no store to verify (unhydrated); liveness only.")
        return

    ds_key = _DATASET_KEYS[probe_cfg_key]
    opened_uri: dict[str, str] = {}
    try:
        def _open_leg() -> None:
            # the leg runs in its own thread: the meter is opened here (a doctor check belongs to no list)
            with s3meter.non_list_read(cfg, "doctor", probe_cfg_key):
                _open_leg_metered()

        def _open_leg_metered() -> None:
            open_uri, kwargs, _credential_origin, source = sourceconfig.open_zarr_call_args(cfg, probe_cfg_key)
            opened_uri["uri"] = open_uri
            try:
                ds = xr.open_zarr(open_uri, **s3meter.metered_open_kwargs(kwargs))
            except Exception as exc:  # noqa: BLE001
                # `check-store` opens the same S3 store with the same cached credential-manager
                # key, so an AWS credential error drops that cache and the next attempt re-reads.
                secretstore.invalidate_credential_cache_on_auth_error(exc)
                sourceconfig.maybe_raise_requester_pays_refusal(exc, source)
                raise
            _assert_nonempty_source(ds, ds_key, open_uri)

        # Bound the blocking leg with the configurable probe deadline. A blackholed or hung
        # endpoint must give up within the bound, never block for tens of minutes. On expiry we
        # surface an explicit timed-out message (never silence).
        sourceconfig.run_probe_leg(_open_leg, timeout_s=cfg.security.probe_timeout_s)
    except sourceconfig.ProbeTimedOut:
        raise click.ClickException(
            f"check-store: store {probe_uri!r} "
            f"(cfg_key={probe_cfg_key} ds_key={ds_key}) timed out after "
            f"{cfg.security.probe_timeout_s}s without opening."
        )
    except Exception as e:  # noqa: BLE001
        raise click.ClickException(
            f"check-store: store {probe_uri!r} "
            f"(cfg_key={probe_cfg_key} ds_key={ds_key}) failed "
            f"real-store readiness: {e}"
        )
    click.echo(
        f"check-store: store OK (cfg_key={probe_cfg_key} ds_key={ds_key} "
        f"@ {opened_uri['uri']})."
    )


@cli.command("export")
@click.argument("list_id")
@click.option("--config", "config_path", default="config.yaml", help="Config YAML path.")
@click.option("--db", "db_path", default=None, help="Override display DuckDB path.")
@click.option(
    "--analysis",
    type=click.Choice(["post2020", "alerts", "detail"]),
    default="post2020",
    help="Which unified export to emit.",
)
@click.option("--location-id", "loc_id", type=int, default=None, help="Required when --analysis detail.")
@click.option("--start", "start", default=None, help="Optional start date (YYYY-MM-DD).")
@click.option("--end", "end", default=None, help="Optional end date (YYYY-MM-DD).")
@click.option("--output", "-o", default=None, help="Output file (default: stdout).")
@click.option("--csv-format", "csv_format_name",
              type=click.Choice(["comma", "semicolon"]), default="comma", show_default=True,
              help="CSV dialect: comma (separator , decimal .) or semicolon (separator ; decimal ,).")
def export_cmd(list_id, config_path, db_path, analysis, loc_id, start, end, output, csv_format_name):
    """Write the unified CSV (UTF-8 with BOM) for a list from the display DB."""
    cfg = load_config(config_path)
    db = db_path or cfg.output.duckdb_path
    years = loss_years(cfg.analysis)
    if analysis == "detail" and loc_id is None:
        raise click.ClickException("--location-id is required for --analysis detail")

    try:
        con = duckdb.connect(db, read_only=True)
    except Exception as e:  # noqa: BLE001 - missing/locked DB → user error
        raise click.ClickException(f"cannot open display DB '{db}': {e}")

    payload: bytes | None = None
    try:
        if queries.get_list_meta(con, list_id) is None:
            raise click.ClickException(f"List '{list_id}' not found in {db}")

        start_day: int | None = None
        end_day: int | None = None
        if (start is None) != (end is None):
            raise click.ClickException("start/end must be provided together")
        if start is not None and end is not None:
            floor_str, stamp_str, source = results_window.resolve_list_window(con, cfg, list_id)
            if source == "config_default":
                raise click.ClickException("alerts window unavailable for this list")
            try:
                s, e = results_window.validate_custom_window(start, end, floor_str, stamp_str)
            except HTTPException as exc:
                raise click.ClickException(exc.detail) from exc
            start_day = alerts_dates.alert_day_number_from_date(s)
            end_day = alerts_dates.alert_day_number_from_date(e)

        try:
            payload = export.unified_csv_bytes(
                con,
                list_id,
                analysis,
                years,
                loc_id=loc_id,
                start_day=start_day,
                end_day=end_day,
                dialect=parse_dialect(csv_format_name),
                cfg=cfg,
            )
        except ExportBlocked as exc:
            raise click.ClickException(export_blocked_message(exc))
        except ExportRefused as exc:  # a whole-list export of a list that is not COMPLETE
            if exc.perm.reason == LIST_NOT_FOUND:
                raise click.ClickException(f"List '{list_id}' not found in {db}")
            raise click.ClickException(export_refused_message(exc.perm))
        except ListNotFound:
            raise click.ClickException(f"List '{list_id}' not found in {db}")
    finally:
        con.close()

    if payload is None:
        raise click.ClickException(f"Location {loc_id} not found in list '{list_id}'")
    if output:
        Path(output).write_bytes(payload)
        click.echo(f"Wrote {output}")
    else:
        sys.stdout.buffer.write(payload)


if __name__ == "__main__":
    cli()