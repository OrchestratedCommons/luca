<!-- SPDX-License-Identifier: Apache-2.0 -->

# Architecture

How LUC Analytics is put together: the modules, which may import which, the background work, where state lives,
and the few rules that keep it consistent. The README has the short layer table and "Where to change what"; this
page is the longer map. Paths are relative to the repository root.

## The process

LUC Analytics is **one Python process** serving a FastAPI app (`app/api/main.py`, `create_app`) with uvicorn, plus
background threads started by the app's lifespan. The web UI is a static React build (`web/dist`) that the same
process serves when it exists. All shared state is on local disk: DuckDB files, zarr stores, JSON and YAML files.
Nothing coordinates two processes, so the app must run as exactly one process per data folder (see
[Single-process model](#single-process-model)).

## Module map

### `app/` top level

| Module | Role |
|---|---|
| `cli.py` | The `luc-analytics` command: `serve`, `run`, `export`, `hydrate`, `doctor`, `build-distribution` |
| `config.py` | `AppConfig` and `load_config`: reads `config.yaml`, resolves dataset URIs, merges the runtime overlay's live keys |
| `config_analysis.py`, `config_datasets.py`, `config_ingest.py`, `config_maps.py`, `config_security.py`, `config_viz.py` | One pydantic model per config block (`analysis`, `datasets`, `ingest`, `maps`, `security`, `viz_worker`/`ui`/`viz`) |
| `config_unknown_keys.py` | Logs each config key that no model declares (the `security` block refuses unknown keys outright) |
| `runtime_settings.py` | The runtime overlay (settings changed in the UI): its schema, its path checks, and the layered resolution of the memory cap and cell budget |
| `runtime_settings_host.py`, `runtime_settings_memory.py` | Host memory probe (cgroup limit); validation and planning of `PUT /api/settings/memory` |
| `tier_contract.py` | The map-grid tier geometry: the global lattice and the coarse factors. Import-light, shared by API and core |
| `s3_ops.py`, `credential_vocab.py` | Shared vocabularies with no dependencies (S3 operation names; credential source and reason literals), kept outside `app.core` so the API schemas need not import core |
| `serve_lock.py` | The data-folder lock that allows one `serve` per data folder |
| `version.py` | `__version__` (kept equal to `pyproject.toml`; `tests/repo/test_version_sync.py`) |

### `app/api/`: HTTP

| Module | Role |
|---|---|
| `main.py` | The app factory: middleware, exception handlers, `include_router` for every router, the SPA catch-all |
| `main_workers.py` | The start-up passes and the background workers (see [Background work](#background-work)) |
| `access.py` | The access-key guard (fail closed; `/api/health` is the only exempt path) |
| `middleware.py` | Request id (`X-Request-ID`), security headers, and the early upload-size refusal |
| `logsetup.py` | Logging: the `app` logger handler at `logging.level`, access-key redaction on the access log, quiet `httpx` |
| `deps.py` | The cached config accessor and per-request DuckDB connections (read-only and read-write) |
| `schemas*.py` | Wire models, split by area (`schemas_grid`, `schemas_lists`, `schemas_settings`, `schemas_sources`, `schemas_versions`) |
| `routers/` | One router per area: `lists`, `uploads` (+ `_upload_common`), `detail`, `geometry`, `maps`, `render` (map grid), `preflight`, `capture_readiness`, `attribution`, `health`, `settings` (+ `settings_credentials`, `settings_downloads`, `settings_memory`, `settings_sources`), `basemap` (tile proxy; + `basemap_cache`, `basemap_cdse`, `basemap_common`, `basemap_planet`, `basemap_probe`) |

### `app/ingest/`: from an uploaded file to analysed rows

| Module | Role |
|---|---|
| `reader.py`, `readers/` | Parse zipped shapefile, GeoJSON, KML, CSV and XLSX into features |
| `validators.py` | Record-level checks with typed findings |
| `contract.py` (+ `contract_types`, `contract_geometry`, `contract_inspect`, `contract_gates`, `contract_gate`, `contract_rerun`, `contract_runstore`) | The upload contract: accept, validate, analyse into a run DB, commit to the display DB; the typed error taxonomy |
| `geometry_build.py` | The one owner of the area-of-interest geometry formula (point radius, buffers) |
| `jobstore.py` | The DuckDB job store for upload and re-run jobs, and its recovery sweeps |
| `rerun.py` | Re-running a list ("Newer data available"), with a placeholder list while it runs |

### `app/core/`: data, analysis, credentials, map grid

| Family | Modules | Role |
|---|---|---|
| Analysis | `engine`, `datasets`, `models`, `footprint`, `gridcells`, `tileclassify` | The per-location analysis adapted from `post2020.py`; `models` holds pure data types |
| Sources and versions | `sourceconfig`, `upstream`, `versions*`, `profiles`, `refresh`, `vintage`, `hostpath` | Where each dataset is read from (bucket, local copy, URL), WRI's manifest, dataset versions |
| Local copies | `source_download*`, `zarr_store*`, `zarr_fingerprint`, `hydrate`, `cache_identity`, `distribution*` | Downloads, the shared read-through local chunk store, integrity checks against the manifest hash, pre-built windows |
| Credentials | `secretstore*`, `masterkey_os`, `credmanager`, `awscheck`, `s3meter` | The credential chain, the encrypted store and its master key, AWS checks, metering of S3 reads |
| Map grid | `vizgrid` (facade) and `vizgrid_*`, `viz_status`, `viz_worker` | The precomputed map grid store and the worker that fills it |

### `app/results/`: the stored results

| Module | Role |
|---|---|
| `schema.py` | DDL of the display DB and of run DBs; start-up migration (`init_db`) and the schema version |
| `bridge.py` | Copies a finished run into the display DB in one transaction; placeholder lists for re-runs |
| `store.py`, `dbconnect.py`, `startup.py` | Run-DB writes; connection helpers with retry; the start-up migration call |
| `queries.py`, `queries_detail.py`, `queries_lists.py` | Reads behind the results tables, the location drawer and the lists page |
| `integrity.py` | The finished-state rules: per-object state, and the checks that withhold metrics and exports until finished |
| `export.py`, `export_gate.py` | CSV export and the export permission check |
| `attribution.py` | The data citation every export and report carries |
| `viz_status_vocab.py`, `drivers.py`, `alerts_dates.py`, `area_check.py`, `window.py`, `vintage.py`, `s3cost.py`, `seed.py`, `list_records.py` | Vocabularies and helpers; `seed` builds the synthetic demo list |

### `web/src/`

`components/` (screens and controls; `mapChips/` for the map chips), `lib/` (client logic: map rendering, PDF
report, formatting; [web/src/lib/README.md](../web/src/lib/README.md) groups its files by family), `hooks/`, `api/`
(typed endpoint calls; `client.ts` has the shared error-body reader `apiErrorFrom`), `types/`, `locales/` (en, es,
fr, id, pt), `styles/`. `App.tsx` loads the results, new-list and settings screens lazily; the PDF code (`jspdf`,
`html2canvas`) loads on the first PDF export.

## Dependency rule and data flow

Data flows **upload → ingest → core analysis → run DB → bridge → display DB → API → web**. That is the order in
which a list moves through the system; it is **not** an import rule. The import rule is:

- **Nothing imports `app.api`** from `app.core`, `app.ingest` or `app.results`. `tests/core/test_core_layering.py`
  enforces it for core (an AST walk that also sees function-level imports). The few values core needs from the API
  side live in core (for example the bind-host variable name in `app/core/source_download_roots.py`).
- **`app.core.models` is pure data** and imports nothing from `app` (also `test_core_layering.py`); every layer may
  use it.
- **core may import results and ingest.** core reads and writes results (metering rows, grid status, run
  vintage) and shares the ingest job store (source downloads and version scans keep their jobs there; `refresh`
  reads the ingest `Feature` type), so `app.core` imports `app.results` and `app.ingest` (about 24 top-level
  imports). `app.results` imports core only for `app.core.models`.
- **Router fences.** `tests/api/test_overlays.py` fences the list and upload routers: `routers/lists.py` reaches
  core only through the `app.ingest` seam, and the map-grid serving path loads no raster stack (zarr, xarray,
  rioxarray, dask). These fences use `tests/importgraph.py`, which imports a module in a fresh interpreter and
  inspects `sys.modules`, so a dynamic import cannot evade them.
- **Known upward seam.** The ingest contract looks up a few test seams on the lists router through
  `sys.modules` (`app/ingest/contract.py`, `contract_rerun.py`) instead of importing it. It is a runtime lookup,
  not an import; replacing it with an ingest-owned seams module is planned after the Beta.

## Background work

`app/api/main.py`'s lifespan runs these steps in order (`app/api/main_workers.py`); each is best effort, logs a
failure and never stops start-up:

1. **Reconcile caches**: clear import-time config caches, apply `logging.level`, reconcile the dataset cache and run
   one eviction pass on the local chunk store.
2. **Migrate the display DB** (`app/results/startup.py`, `schema.init_db`) before the first request.
3. **Sweep the map-grid store**: remove unpublished `*.tmp` files and trash left by a clear. Skipped unless the
   process is provably single-worker.
4. **Upload jobs** (`start_upload_jobs`): open the job store, mark jobs a restart interrupted, remove orphan
   re-run placeholder lists, delete orphan run DBs. If `ingest.async_upload.job_sweep_interval_s` > 0 (default 0,
   off), thread `upload-sweep` also expires uncommitted jobs, deletes orphan run DBs and reclaims stale active jobs.
   Flag `async_uploads_ok`.
5. **Source downloads** (`start_download_worker`): mark downloads a restart cut off as interrupted (never resumed
   automatically), resume version scans, then thread `source-download` polls the download queue. Flag
   `download_worker_ok` (false after 3 consecutive failures).
6. **Map-grid drain** (`start_viz_worker`): reclaim work a dead process left in progress, then thread `viz-drain`
   fills the grid store. Flag `viz_worker_ok`.
7. **Calculation executor** (`start_executor`): a thread pool (`viz.jit_workers`) for on-demand grid chunks; only
   in a single-worker process. Flag `viz_executor_ok`.
8. **Credential warm-up** (`security.cred_resolver_warmup`, default on): thread `cred-warmup` reads the
   credential chain once so the first request does not wait for it.

Per-request jobs run on their own threads: `upload-job-<id>`, `rerun-job-<id>`, `version-scan-<id>`.

On shutdown, `stop_workers` sets every stop event, joins the `upload-sweep`, `viz-drain` and `source-download`
threads with a 5 s bound each (a thread still alive is logged), and shuts the executor down, marking grid chunks
still computing as expired. All threads are daemons.

**Job store.** Upload and re-run jobs live in `<display DB>.jobs.duckdb` (`app/ingest/jobstore.py`; tables
`upload_jobs`, `upload_job_records`). Active states: queued, parsing, awaiting_window, analysing, awaiting_commit,
committing, partial_committing, discarding; final states: done, error, discarded, expired, interrupted. A job in a
worker state whose thread is gone and whose `updated_at` is older than `ingest.async_upload.job_stale_active_s`
(default 3600 s) is marked interrupted when the list is re-run or by the periodic sweep. Downloads use the table
`source_download_jobs` in the same file (`app/core/source_download_jobs.py`).

**Health.** `GET /api/health` (`app/api/routers/health.py`; no access key needed) always answers 200 while the
process serves. It reports `status` (`ok` or `degraded`), `db` (`ok`, `db_missing`, `db_busy`, `db_unavailable`),
`workers` (`uploads`, `downloads`, `viz_drain`, `viz_executor`: the four flags above), the list count and a
banner `message`. It never returns exception text. The image's `HEALTHCHECK` calls it. A fresh install's results
database holds no results tables until the first list is created; that is `ok` with a list count of 0, while a
database whose `lists` table exists without its display view is `db_unavailable`.

## Storage

### Where state lives

Relative paths in the config resolve against the working directory. The container's entrypoint runs from the
config's folder (`/data`), so every path below lands in the `/data` volume. Defaults from `config.example.yaml`:

| What | Config key (default) | In the container |
|---|---|---|
| Config | `LUC_ANALYTICS_CONFIG` | `/data/config.yaml` (seeded on first start) |
| Display DB | `output.duckdb_path` (`results.duckdb`) | `/data/results.duckdb` |
| Run DBs (one per run, deleted after commit) | `<display DB>.<run id>.run.duckdb` | `/data/results.duckdb.<ulid>.run.duckdb` |
| Job store | `<display DB>` + `ingest.async_upload.job_store_suffix` (`.jobs.duckdb`) | `/data/results.duckdb.jobs.duckdb` |
| Data-folder lock | `.luc-serve.lock` beside the display DB | `/data/.luc-serve.lock` |
| Dataset cache | `datasets.cache_dir` (`./data/cache`) | `/data/data/cache` |
| Local chunk store | `datasets.zarr_store.root` (unset: `<cache_dir>/.zarr-store`) | `/data/data/cache/.zarr-store` |
| Map-grid store | `<cache_dir>/vizgrid/` | `/data/data/cache/vizgrid/` |
| Dataset source settings | `datasets.source_store_path` (`./data/source_config.json`) | `/data/data/source_config.json` |
| Runtime overlay | `runtime.overlay_path` (`./data/runtime-overlay.yaml`) | `/data/data/runtime-overlay.yaml` |
| Encrypted credential store | `security.secret_store_dir` (`./data/secrets.d`), one `<name>.enc.json` per credential | `/data/data/secrets.d/` |
| State folder (access key, master key) | `security.state_dir`, else `LUC_ANALYTICS_STATE_DIR`, else the per-user state folder | `/data/state/` (`access-key`, `secret.key`) |
| Downloaded datasets | `datasets.download_roots` (`[]`: downloads refused) | `/data/datasets` (seeded) |
| CLI CSV exports | `output.csv_dir` (`exports`) | `/data/exports` (CLI `export` only; the UI streams exports) |

The doubled `/data/data/` is the example's `./data/` prefix resolved from `/data`; it is harmless and kept so an
existing volume keeps its layout. The basemap tile cache is in memory only (`app/api/routers/basemap_cache.py`).

### Display DB and run DBs

- The **display DB** (`results.duckdb`) is what the UI reads: `lists`, `list_run_history`, the per-location
  result tables `post2020_results` and `alerts_results` with their display views, `alert_day_bins`, `viz_status`,
  `s3_metering` and `_results_schema_meta` (`app/results/schema.py`). Start-up migrates it forward in place
  (`init_db`: additive column changes, then a legacy backfill in one transaction marked done only on success) and
  records an integer schema version, which a build never lowers. Back up `/data` before upgrading
  ([release.md](release.md#upgrading-an-install)).
- A **run DB** holds one analysis run while it is computed (`runs`, `run_post2020_results`, `run_alerts_results`,
  `run_alert_day_bins`, `run_s3_metering`). A run never writes the display DB directly.
- The **bridge** (`app/results/bridge.py`) moves a finished run in: it attaches the run DB read-only and, in one
  display-DB transaction, deletes the list's old rows, copies the run's rows and metering, and writes the list row
  (`bridge_run_to_list`); a re-run swaps rows in place, archives the previous run in `list_run_history` and keeps
  user annotations (`swap_run_into_list`). Commits are serialised by one in-process lock. The run DB is deleted
  afterwards; orphans are swept at start-up.
- While a re-run computes, the list is a **placeholder** (status INCOMPLETE, 0 of N finished; `seed_pending_list`).
  A placeholder has no metrics and cannot be exported, and a crash leaves no orphan: start-up removes placeholders
  whose job did not finish.

### Map-grid store (`vizgrid`)

The map shows precomputed grid values, not raster reads. The store is
`<cache_dir>/vizgrid/v1/<layer>/<edition>/f<factor>/` (`app/core/vizgrid.py`, `vizgrid_store.py`):

- `<edition>` is 16 hex characters of the source identity (source kind, location, manifest hash;
  `app/core/cache_identity.py`), so a new dataset version gets a new store and never mixes with the old one.
- The native tier (`f1`) is a Zarr v3 array over the global lattice in 512 × 512 chunks; a missing chunk means
  "not calculated". Coarse tiers (`f8`, `f16`, `f64`; `viz.tier_factors`) hold per-cell lane counts with a
  provenance sidecar per chunk (`vizgrid_coarse_store.py`).
- **Atomic publish.** A chunk is written to `<name>.tmp`, flushed and fsynced, then moved into place with one
  `os.replace` (`vizgrid_publish.py`). Readers see the old chunk or the new one, never a partial one. Locks live
  outside the store (`.locks/`). Clearing renames `vizgrid/` to `vizgrid.trash-<id>` and deletes it later.
- The start-up sweep deletes only `*.tmp` and trash, never a store, and only in a single-worker process.

`app/core/vizgrid.py` is the facade of the `vizgrid_*` family and the import surface for callers; siblings import
their real modules. Tests patch a name in the module that looks it up
(`monkeypatch.setattr(module, name, ...)`). `tests/core/test_vizgrid_facade.py` checks that every sibling can be
imported first, in a fresh interpreter.

### Runtime overlay

Settings changed in the UI are written to the runtime overlay (`runtime.overlay_path`), atomically, never to
`config.yaml`. Its allowlist is its pydantic schema (`app/runtime_settings.py`, `RuntimeOverlay` and its parts,
each refusing unknown keys, so an overlay with any other key is rejected whole):

- `analysis.memory_budget_gb`, `analysis.host_limit_gb`, `analysis.os_reserve_gb`,
  `analysis.zoom_adaptive.max_cells_ceiling`;
- `datasets.zarr_store.max_gb`;
- `viz.grid_store_max_gb`.

These keys take effect live (saving clears the cached config); every other setting is read once per process and
needs a restart. `config.example.yaml` marks each key `[live]` or `[restart]`. The overlay path may not overlap the
config files, the master-key file or the credential store (`assert_overlay_path_safe`). Dataset source choices made
in Settings are stored separately, in `datasets.source_store_path`.

## Single-process model

The job store, the map-grid publish locks, the display-DB commit lock and the start-up sweeps are in-process, so
two server processes on one data folder would corrupt each other's work. Therefore:

- `luc-analytics serve` always runs uvicorn with `workers=1`, sets `WEB_CONCURRENCY=1`, and holds an exclusive lock
  on `<data folder>/.luc-serve.lock` (`app/serve_lock.py`); a second `serve` on the same data stops at once.
- `vizgrid._single_process()` is the one parser of `WEB_CONCURRENCY`. Where it reports more than one worker, the
  start-up sweep and the calculation executor stay off.
- A launch with `uvicorn --workers N` that does not set `WEB_CONCURRENCY` cannot be detected from inside the
  process. Use `luc-analytics serve`.

## Requests: access, logging, headers

Middleware, outermost first: request id, security headers, CORS, access key, upload size guard.

- **Access** (`app/api/access.py`): no user accounts. Bound to the loopback, no key is needed. On any other address
  `serve` requires `LUC_ANALYTICS_ACCESS_KEY` (environment or Docker secret) or generates `<state dir>/access-key`
  and prints the link once. A request that arrives on a network address with no key in force is refused (503),
  however the app was launched. With a key, a request needs the `luc_access` cookie (set by `/?access_key=<key>`;
  HttpOnly, SameSite=Strict, Secure over https), the `X-LUC-Access-Key` header or `Authorization: Bearer <key>`.
- **Logging** (`app/api/logsetup.py`): the `app` logger writes to stderr at `logging.level` (default `INFO`; set at
  start-up), each line carrying the request id. `access_key=` values are redacted from access-log lines; `httpx`
  and `httpcore` log at WARNING so a provider key in a URL is never logged.
- **Headers** (`app/api/middleware.py`): every response carries `X-Request-ID` (a safe incoming id is kept),
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY` and
  `Content-Security-Policy: frame-ancestors 'none'`.
- **Uploads**: a POST to an upload route whose `Content-Length` exceeds `ingest.max_upload_bytes` (+ 64 KiB) is
  refused with `413 FILE_TOO_LARGE` before its body is read; a body without a length is bounded while streaming.

## Results integrity (F-1)

No metric and no export before an object's analysis has finished. `app/results/integrity.py` resolves each
location's state (NotComputed, Requested, Processing, Complete, Failed, Stale); queries withhold the values of
locations that have not finished, and the list's total row stays empty while any location is unfinished.
`app/results/export_gate.py` refuses a list export when no location has finished (`409 EXPORT_NOTHING_COMPUTED`)
and a detail export of an unfinished location; the web client disables the matching buttons. There is no override.
