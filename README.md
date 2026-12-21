# LUC Analytics

> **Not supported by WRI.** LUC Analytics is an independent project. World Resources Institute (WRI) does not endorse, support or maintain it. Send inquiries and bugs to info@orchestratedcommons.org (note that there is no support commitment).
>
> **No cuenta con el apoyo de WRI.** LUC Analytics es un proyecto independiente. El World Resources Institute (WRI) no lo respalda, no le presta apoyo ni lo mantiene. Envíe consultas y errores a info@orchestratedcommons.org (tenga en cuenta que no hay compromiso de soporte).
>
> **Non pris en charge par le WRI.** LUC Analytics est un projet indépendant. Le World Resources Institute (WRI) ne l'approuve pas, ne le soutient pas et ne le maintient pas. Envoyez vos questions et vos bogues à info@orchestratedcommons.org (notez qu'il n'y a aucun engagement d'assistance).
>
> **Tidak didukung oleh WRI.** LUC Analytics adalah proyek independen. World Resources Institute (WRI) tidak mendukung, menyokong, atau memeliharanya. Kirim pertanyaan dan bug ke info@orchestratedcommons.org (perhatikan bahwa tidak ada komitmen dukungan).
>
> **Não é suportado pela WRI.** O LUC Analytics é um projeto independente. O World Resources Institute (WRI) não o endossa, apoia ou mantém. Envie dúvidas e erros para info@orchestratedcommons.org (observe que não há compromisso de suporte).
>
> **Independent project.** LUC Analytics is an independent open-source project maintained by Elliott Ichimura. It is not a product of World Resources Institute (WRI), which does not endorse, support or maintain it.

Project page: https://orchestratedcommons.org/luca/

## Where the data comes from

World Resources Institute (WRI) is the source of the datasets LUC Analytics reads. The reference point
for them is WRI's Data Explorer page,
[GNW Self-Hosted Monitoring](https://datasets.wri.org/datasets/gnw-self-hosted-monitoring). WRI hosts
the datasets in an Amazon S3 bucket (`s3://gnw-monitoring-data`) that is publicly accessible to anyone
who accepts Requester Pays. It is not free to access: every request and every byte transferred is billed
to the requester's own AWS account. LUC Analytics contains no datasets; each dataset keeps its own
license, and use of WRI's data is subject to WRI's terms (see [Data, cost and privacy](#data-cost-and-privacy)
and [DATA-ATTRIBUTION.md](DATA-ATTRIBUTION.md)).

## What it does

LUC Analytics analyses lists of locations (farm plots, sourcing areas, any polygons or points) for
land-use change. For each location it reports tree cover loss since 2021 inside two forest baselines
(SBTN Natural Forest and JRC Global Forest Cover 2020), the drivers of that loss, and recent integrated
disturbance alerts, using methods adapted from WRI's open-source scripts `post2020.py`, `ghg.py` and
`hash_zarr.py` in [GNW Self-Hosted Monitoring](https://github.com/wri/gnw-self-hosted-monitoring)
(Apache License 2.0; see NOTICE and PROVENANCE.md). It runs on your own
machine: a FastAPI back end, a React web UI and a command-line tool, in one Docker image. The web UI is in
English, Spanish, French, Indonesian and Portuguese.

Status: beta (0.9.0). It is offered as is, with no support or maintenance commitment. Project contact:
info@orchestratedcommons.org.

## User guide

The user guide is in [docs/user-guide](docs/user-guide/README.md).

## Install and run

Docker is the supported way to run LUC Analytics. Build the image from this repository, then start it
with the port published on your own machine only and a named volume for its data:

```bash
docker build -t luc-analytics .
docker run -d --name luc-analytics -p 127.0.0.1:8000:8000 -v luc-analytics-data:/data luc-analytics
docker logs luc-analytics
```

On the first start the log prints a one-time access link,
`http://localhost:8000/?access_key=...`. Open it once in each browser you use; the browser keeps the key
in a cookie. Keep the link private: anyone who has it can use the app. (If you publish a different host
port, for example `-p 127.0.0.1:8080:8000`, change the port in the link.)

Before you analyze a list, enter an AWS access key under **Settings > Credentials > AWS (S3 datasets)**, press **Check credentials** (free), then press **Save**; the key is stored encrypted in the volume. The six main datasets read from WRI online by default. A first analysis of one location costs less than one US cent; more locations and larger areas read more. If you do not have an AWS account, [create one](https://aws.amazon.com/resources/create-account/) and [make an access key](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html). Without an AWS account, download the datasets yourself and map local folders in **Settings > Dataset sources**.

On a Windows laptop, follow
[docs/windows-docker.md](docs/windows-docker.md): Docker Desktop, loading an image file you were given, upgrading,
backing up and uninstalling. On a Mac, [docs/mac-docker.md](docs/mac-docker.md) lists what differs.
On a laptop with Docker, `scripts/install-luca.ps1` (Windows) and `scripts/install-luca.sh` (Mac, Linux) install or
upgrade the app with one command: download, checksum, load, start, and on an upgrade a backup and a health-checked
switch with roll-back ([docs/release.md](docs/release.md#6-publish-the-image-files-and-the-install-scripts)).

### Check the install script (optional, recommended)

Optional, recommended if you want to confirm the install script is unmodified since publication. The install script checks the app image automatically. The SHA-256 values below are for 0.9.0b0. They change whenever an install script changes.

Linux:

```bash
curl -fsSLO https://luca.orchestratedcommons.org/install-luca.sh && echo "d1577c79df3515e324865bdad0bcb138162cf50253b1b6c629d1a841d192697d  install-luca.sh" | sha256sum -c - && bash install-luca.sh
```

Mac:

```bash
curl -fsSLO https://luca.orchestratedcommons.org/install-luca.sh && echo "d1577c79df3515e324865bdad0bcb138162cf50253b1b6c629d1a841d192697d  install-luca.sh" | shasum -a 256 -c - && bash install-luca.sh
```

Windows (PowerShell), one line:

```powershell
Invoke-WebRequest -Uri https://luca.orchestratedcommons.org/install-luca.ps1 -OutFile install-luca.ps1; if ((Get-FileHash .\install-luca.ps1).Hash -ne '9ee41e5c98902bcf131529c82282c2e52fdd95a20a394a6938c335d146ac8592'.ToUpper()) { throw 'install-luca.ps1 checksum mismatch' }
```

This command only downloads and checks the script. To run it, type this command in the same PowerShell window:

```powershell
powershell -ExecutionPolicy Bypass -File .\install-luca.ps1
```

**Access key.** No access key is shipped with LUC Analytics or baked into the image. Each install
generates its own key on its first start and keeps it in the `/data` volume (`/data/state/access-key`),
so it survives restarts and upgrades of the container. The link is printed only when the key is
generated; to read the key again later, run `docker exec luc-analytics cat /data/state/access-key`.
The container listens on all interfaces inside the container (needed for the published port), which is
why it always requires a key (see [Security and access](#security-and-access)).

- **Use your own key.** Set `LUC_ANALYTICS_ACCESS_KEY` (at least 16 characters) when you create the
  container; it takes precedence over the generated key file. Pass it from your shell environment or an
  env file rather than typing it on the command line, for example
  `docker run -d --name luc-analytics -e LUC_ANALYTICS_ACCESS_KEY -p 127.0.0.1:8000:8000 -v luc-analytics-data:/data luc-analytics`,
  or as a Docker secret of that name. Then open `http://localhost:8000/?access_key=<your key>` once.
- **Rotate the key.** If you supply your own key, re-create the container with a new value
  (`docker rm -f luc-analytics`, then `docker run ...` as above; the data volume is kept). If the app
  generated the key, stop the container, delete the key file, and start it again; it then generates a
  new key and prints a new link (if the file is deleted while the container runs, the app refuses every
  request until it is restarted; it never opens up without a key):

  ```bash
  docker stop luc-analytics
  docker run --rm -v luc-analytics-data:/data --entrypoint rm luc-analytics /data/state/access-key
  docker start luc-analytics
  docker logs --since 2m luc-analytics
  ```

  Browsers holding the old key are asked for the new link.

**First start.** When `/data/config.yaml` does not exist, the container writes it from
`config.example.yaml` with uploads turned on (`ingest.upload_enabled: true`) and dataset downloads allowed
under `/data/datasets` (`datasets.download_roots`), so a fresh container can create lists and download local
copies. An existing `/data/config.yaml` is never changed; to change a setting, edit it (for example
`docker cp luc-analytics:/data/config.yaml .`, edit, `docker cp config.yaml luc-analytics:/data/config.yaml`)
and restart the container.

Everything the app stores (config, results, the encrypted credential store, keys, downloaded datasets,
caches) lives under the `/data` volume ([docs/architecture.md](docs/architecture.md#where-state-lives) lists
each path). Back it up before you upgrade ([docs/release.md](docs/release.md#upgrading-an-install)).
Settings > Credentials takes your AWS credential for WRI's bucket.

## Run without Docker

For development, or where Docker is not available. Requires Python 3.12 and Node 20 or later.

```bash
pip install -r requirements-test.lock && pip install --no-deps -e ".[test]"   # hashed locks
python -m scripts.seed_demo --synthetic     # optional: a synthetic demo list, no data or credentials needed
luc-analytics serve                          # API on http://127.0.0.1:8000 (and the built UI, if web/dist exists)
cd web && npm ci && npm run dev              # UI dev server on http://localhost:5173 (proxies /api)
```

`luc-analytics serve` listens on `127.0.0.1` and then needs no access key. With `--host 0.0.0.0` it
uses `LUC_ANALYTICS_ACCESS_KEY`, or generates a key in the state directory and prints the link once, as
the container does. It runs one worker process and locks its data folder (`.luc-serve.lock` beside the
results database), so a second `serve` on the same data stops with a message.

Without Docker, `config.example.yaml` keeps uploads and downloads off, because both write to the machine:
set `ingest.upload_enabled: true` and a `datasets.download_roots` folder in your `config.yaml` once the
server is reachable only by you or sits behind an access key. The UI says when uploads are off.

Headless analysis: `luc-analytics run path/to/locations.zip --list-id my-list` (needs a `config.yaml`;
copy `config.example.yaml`). `luc-analytics doctor` checks the installation.

## Data, cost and privacy

LUC Analytics contains no datasets. It reads the zarr datasets that WRI publishes for Global Nature
Watch Self-Hosted Monitoring ([WRI Data Explorer](https://datasets.wri.org/datasets/gnw-self-hosted-monitoring)),
listed in WRI's manifest `s3://gnw-monitoring-data/post2020-manifest.json`:
pixel area, tree cover loss, SBTN Natural Forest, JRC Global Forest Cover 2020, the drivers of tree
cover loss and the integrated disturbance alerts.

- **Cost.** WRI's bucket is publicly accessible to anyone who accepts Requester Pays. It is not free to
  access: every request and every byte transferred is billed to the requester's own AWS account, that is, yours. The app marks every action that reads the bucket and shows the measured requests
  and bytes of each run. You need an AWS access key (Settings > Credentials).
- **Privacy.** When the app reads directly from WRI's bucket, WRI's storage logs record which parts of
  each dataset were requested, which can indicate the areas you analyze. Your location shapes are
  never sent anywhere. To avoid this, **download a local copy** of each dataset first
  (Settings > Dataset sources > Change > "Download a copy to this computer") and analyze from the copy.
- **Dataset versions.** Dataset paths change when WRI publishes a new version, so the app finds each
  dataset through the manifest, never through a fixed path. `datasets.upstream.manifest_uri` may also
  point to a local copy of the manifest; a pinned copy is in
  `third_party/gnw-self-hosted-monitoring/manifests/`.
- **Integrity.** A local copy is checked against the manifest's `hash` with the fingerprint method of
  WRI's `hash_zarr.py` (`app/core/zarr_fingerprint.py`; a verbatim copy of the script is in
  `third_party/gnw-self-hosted-monitoring/`).
- **Attribution and terms.** When the app reads WRI data you are bound by WRI's
  [Special Terms of Use for GNW Self-Hosted Monitoring](https://www.wri.org/about/legal/gnw-shm-tos).
  Every CSV export and PDF report carries the required citation with the access date
  (`app/results/attribution.py`); the "Data sources and licenses" footer of the app shows the same
  text. See [DATA-ATTRIBUTION.md](DATA-ATTRIBUTION.md).
- **No metrics until finished.** This applies to each location: a location shows figures, and carries
  them into exports, only once its analysis has finished; until then it shows its processing state and its
  cells stay empty. A list's total row stays empty until every location has finished, so no partial total
  is shown. A list in which no location has finished cannot be exported (CSV or PDF). See
  `app/results/integrity.py` and `app/results/export_gate.py`.

Demo and test data in this repository are synthetic.

## Security and access

- **No user accounts.** By default the server listens on `127.0.0.1` only. To listen on a network
  interface (`luc-analytics serve --host 0.0.0.0`, or any container) the app requires an access key:
  `LUC_ANALYTICS_ACCESS_KEY` (environment or Docker secret), or a key that `serve` generates in the
  state directory and prints once. Requests then need the key: the `luc_access` cookie set by opening
  `/?access_key=<key>`, the `X-LUC-Access-Key` header, or `Authorization: Bearer <key>`.
  `/api/health` stays open for health checks and reports only closed status tokens. If the key disappears
  while the server runs (key file deleted), the server refuses every other request until it is restarted;
  a request that arrives on a network address with no key in force is refused however the app was started.
  See `app/api/access.py` and [docs/security.md](docs/security.md).
- **Credentials never live in files you edit.** Dataset and basemap credentials come from, in order:
  the environment, Docker secrets (`/run/secrets/<NAME>`), the operating system's credential store
  (Windows Credential Manager, reachable only when the app runs on a Windows computer (directly or in WSL), outside Docker), then the app's encrypted store, which Settings writes.
  The store's master key comes from `LUC_ANALYTICS_SECRET_KEY`, a Docker secret, the OS credential
  store, or a generated key file in the state directory (exact order in
  [docs/security.md](docs/security.md#the-encrypted-stores-master-key)). Keys and secrets are never
  logged: the access key is redacted from access-log lines, and HTTP client logging stays at WARNING so
  provider keys in URLs are not written. Basemap keys stay on the server (tiles are proxied).
- **Logs and headers.** App logs go to stderr at `logging.level` (default `INFO`) with a request id; every
  response carries `X-Request-ID` and the security headers `X-Content-Type-Options`, `Referrer-Policy`,
  `X-Frame-Options` and `Content-Security-Policy: frame-ancestors 'none'`. The access cookie is `Secure`
  over https.
- **Health check.** `GET /api/health` (open without the key; the image health check calls it) reports `db`
  (`ok`, `db_missing`, `db_busy`, `db_unavailable`) and the state of each background worker, never
  exception text.
- **Uploads.** An upload whose declared size exceeds `ingest.max_upload_bytes` is refused
  (`413 FILE_TOO_LARGE`) before its body is read; a zip with more than 256 members is refused.
- **The image carries no secrets** (`.dockerignore` is an allowlist; `scripts/image-hygiene.sh`
  checks a built image). Secret scanning: `scripts/secret-scan.sh`, `.gitleaks.toml`. The image installs
  the hashed runtime lock (`requirements.lock`); test tooling (`requirements-test.lock`) is not in the image.

## Configuration

`config.example.yaml` documents every setting and marks each `[live]` (takes effect without a restart) or
`[restart]`; copy it to `config.yaml` (or point `LUC_ANALYTICS_CONFIG` at your file). Unknown keys are
logged at start-up (and refused in the `security` block). Settings changed in the UI are stored in a runtime
overlay (`runtime.overlay_path`, default `./data/runtime-overlay.yaml` relative to the working directory;
`/data/data/runtime-overlay.yaml` in the container), never in `config.yaml`. Only the memory, cell-budget and
store-size keys it allows take effect live ([docs/architecture.md](docs/architecture.md#runtime-overlay)).
An upload job stuck in an active state for longer than `ingest.async_upload.job_stale_active_s` (default
3600 s, `[restart]`; 0 turns the check off) is marked interrupted, so it stops blocking reruns of its list.

| Variable | Purpose |
|---|---|
| `LUC_ANALYTICS_CONFIG` | Path of the config file (default `config.yaml`; `/data/config.yaml` in the image) |
| `LUC_ANALYTICS_STATE_DIR` | Where generated keys live (default: the per-user state directory) |
| `LUC_ANALYTICS_ACCESS_KEY` | Access key for network binds |
| `LUC_ANALYTICS_SECRET_KEY` | Master key of the encrypted credential store |
| `LUC_ANALYTICS_BIND_HOST`, `PORT` | Default listen address and port for `serve` |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | The AWS credential for WRI's bucket (or set it in Settings) |
| `GOOGLE_MAPS_API_KEY`, `SATELLITE_TILES_API_KEY`, `CDSE_INSTANCE_ID` | Optional basemap providers |
| `LUC_ANALYTICS_DISTRIBUTION_MANIFEST` | Container only: hydrate datasets from a distribution manifest at start |

## Architecture

Data flows **ingest → core → results → api → web**: that is the order a list moves through the system, not
an import rule (core imports results, for example). [docs/architecture.md](docs/architecture.md) describes
the dependency rule, the background workers, the storage layout, the display and run databases, the map-grid
store and the single-process model.

| Layer | Directory | What it owns |
|---|---|---|
| Ingest | `app/ingest/` | Reading uploaded lists (zipped shapefile, GeoJSON, KML, CSV, XLSX), CRS detection and reprojection to EPSG:4326, point buffering, validation with typed errors (`contract.py`), upload jobs |
| Core | `app/core/` | Dataset sources and credentials (`sourceconfig`, `secretstore`, `credmanager`), the manifest and versions (`upstream`, `versions`, `profiles`), downloads (`source_download`), the shared local chunk store (`zarr_store`), the per-location analysis (`engine`, `datasets`, `models`: adapted from `post2020.py`), and the map grid (`vizgrid*`, `viz_worker`) |
| Results | `app/results/` | The DuckDB results store (`schema`, `queries`), CSV export (`export`), the export gate (`export_gate`, `integrity`), attribution (`attribution`), run vintage |
| API | `app/api/` | FastAPI app (`main.py`), access control (`access.py`), one router per area under `routers/`, wire schemas (`schemas*.py`) |
| CLI | `app/cli.py` | `serve`, `run`, `export`, `hydrate`, `doctor`, `build-distribution` |
| Web | `web/src/` | React + Vite + Leaflet UI: `components/` (screens and controls), `lib/` (client logic: map rendering, PDF report, formatting), `hooks/`, `api/` (typed endpoint calls), `types/`, `locales/` (en, es, fr, id, pt), `styles/` |

Key design rules:

- **One source for each fact.** Dataset definitions, config defaults, the attribution text, the
  export gate and the "data used" statement each have one owner that every surface reads. When two
  places must agree (for example a Python constant and its TypeScript mirror), a test joins them.
- **Fail loud, name the cause.** Errors carry stable codes (ingest error taxonomy in
  `app/ingest/contract.py`; credential and connection causes in `app/core/awscheck.py`); exception
  text, which can echo a credential, is never shown to users (it is logged).
- **Billed actions are explicit.** Nothing reads the requester-pays bucket on page load or in the health
  check; every billed action in the UI is a user press marked with `$`, and runs meter their S3 reads
  (`app/core/s3meter.py`). One exception: when a dataset source is configured, the container's start-up
  check (`luc-analytics doctor --check-store` in `entrypoint.sh`, warn-only) opens that one dataset once,
  which reads its metadata from the bucket.
- **One process per data folder.** Job tracking, map-grid writes and start-up sweeps are in-process, so
  `serve` runs one worker and locks the data folder.
- **The analysis is pure per location.** One location failing records an error row; the run goes on.

### Where to change what

| Change | Start here |
|---|---|
| An analysis metric | `app/core/engine.py`, `app/core/models.py`, `app/results/schema.py`, then the export columns in `app/results/export.py` and the web tables |
| A dataset or its manifest entry | `config.example.yaml` (`datasets`), `app/core/datasets.py`, `app/core/upstream.py` |
| Upload formats and validation | `app/ingest/readers/`, `app/ingest/validators.py`, `app/ingest/contract.py` |
| A new API route | a router in `app/api/routers/` (a new router also needs its `include_router` line in `app/api/main.py`), its models in `app/api/schemas*.py`, the client call in `web/src/api/` |
| A config key | the block's model in `app/config_<block>.py` (`config.py` re-exports them), then `config.example.yaml` with a `[live]` or `[restart]` marker (`tests/config/test_example_coverage.py` fails otherwise) |
| A setting the UI can change at run time | `app/runtime_settings.py` (the overlay schema is its allowlist), `app/runtime_settings_memory.py` and `app/api/routers/settings_memory.py` for the memory settings |
| Map-grid tiers and lattice | `app/tier_contract.py` |
| The map-grid store | `app/core/vizgrid.py` (the facade; the import surface for callers) and `vizgrid_*`; tests patch a name in the module that looks it up ([docs/architecture.md](docs/architecture.md#map-grid-store-vizgrid)) |
| Upload and re-run jobs | `app/ingest/jobstore.py` (job states, recovery sweeps), `app/ingest/rerun.py`, `app/api/routers/uploads.py` |
| A background worker | `app/api/main_workers.py` (start, stop, health flag), and its entry in `_WORKER_FLAGS` in `app/api/routers/health.py` |
| Credential sources and reasons shown in Settings | `app/credential_vocab.py`, `app/core/secretstore.py` |
| S3 operation names in metering | `app/s3_ops.py` |
| Logging, request id, security headers | `app/api/logsetup.py`, `app/api/middleware.py` |
| UI text | `web/src/locales/<lang>/*.json`, all five languages (`npm run i18n:check` fails on untranslated literals) |
| Map layers and colors | `web/src/lib/layerRegistry.ts`, `web/src/styles/tokens.css` |
| PDF report | `web/src/lib/pdfReport.ts`, `web/src/components/PdfReportButton.tsx` |
| Citation text | `app/results/attribution.py` and `DATA-ATTRIBUTION.md` (keep them equal) |
| Access control | `app/api/access.py` |

## Development practices

- **Tests.** Python: `python -m pytest -q` (add `-n auto` with pytest-xdist). Web: `cd web && npm test`
  (vitest, jsdom), `npm run test:browser` (Playwright Chromium for layout tests), `npm run build`,
  `npm run i18n:check`, `npm run lint`. Served-build end-to-end suites: `tests/e2e/run.sh` against a running app with
  data (see `tests/e2e/README.md`). Tests never need real credentials: fake keys are built at run time
  by `tests/fakekeys.py` and `web/src/test/fakeKeys.js`, and every secret-scanner test plants one to
  prove the scanner fails. [docs/testing.md](docs/testing.md) describes the suites, how the test folders
  map to the code, the naming convention, fixtures, guard tests, optional real-data runs, and the CI
  workflow, which runs only when dispatched by hand as the pre-release gate.
- **Releases.** [docs/release.md](docs/release.md): version bump, changelog ([CHANGELOG.md](CHANGELOG.md)),
  pre-release gate, tag, upgrade and rollback.
- **File headers.** Every source file starts with `SPDX-License-Identifier: Apache-2.0` in its comment
  syntax. Files adapted from WRI's scripts add the "Adapted from ..." notice (see PROVENANCE.md);
  files copied from other projects keep their own headers. No copyright lines in file headers.
- **File size.** Keep source files under about 32 KB. Split by concern; a split is a pure move that
  keeps import paths (the original module re-exports what moved).
- **Comments** explain why: invariants, units, failure modes, the reason for a guard. They do not
  narrate history or cite documents outside the repository.
- **Text and wording.** Every user-visible string is translated into all five languages. Describe
  results as computed "using methods adapted from WRI's published scripts"; never claim that they
  match, reproduce or are validated against any WRI product.

## License and provenance

Apache License 2.0 ([LICENSE](LICENSE)). [NOTICE](NOTICE) states where the code comes from;
[PROVENANCE.md](PROVENANCE.md) classifies every file; [DATA-ATTRIBUTION.md](DATA-ATTRIBUTION.md) lists
the data sources and their licenses; [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) lists bundled
dependencies.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md), report a security problem as described in [SECURITY.md](SECURITY.md),
and use pull requests on [github.com/OrchestratedCommons/luca](https://github.com/OrchestratedCommons/luca).
