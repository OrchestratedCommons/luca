<!-- SPDX-License-Identifier: Apache-2.0 -->

# Changelog

What changed in each release, for someone who installs or upgrades LUC Analytics. The newest entry is first;
[docs/release.md](docs/release.md) describes how a release is made. Versions use the PEP 440 spelling of
`pyproject.toml` (the web package spells the same version in npm semver).

## [0.9.0b0] - 2026-12-20

The first public release. It is offered as is, with no support or maintenance commitment.

Not supported by WRI. LUC Analytics is an independent project. World Resources Institute (WRI) does not endorse,
support or maintain it. Send inquiries and bugs to info@orchestratedcommons.org (note that there is no support
commitment).

### What it does

- Analyzes lists of locations (zipped shapefile, GeoJSON, KML, CSV, XLSX) for tree cover loss since 2021 inside
  two forest baselines (SBTN Natural Forest, the land that the SBTN Natural Lands Map shows as natural forest in
  2020, and JRC Global Forest Cover 2020), the drivers of that loss, and integrated disturbance alerts, using
  methods adapted from WRI's published scripts (https://github.com/wri/gnw-self-hosted-monitoring).
- Optional emissions factors (direct land-use change) for each location, from a yield (kg/ha) that you enter or
  import (a `yield` column, or `yield_<year>` for one of the 6 latest supported years). A location without a
  yield is analyzed for everything else and shows "Yield needed" until you add one.
- Reads WRI's GNW Self-Hosted Monitoring datasets from WRI online (WRI's requester-pays bucket, billed to your
  own AWS account) or from a local copy that the app downloads and verifies against WRI's manifest. Buttons
  that cause a charge to your AWS account say so, and before a list is analyzed the app shows an estimate of
  the data it will read and its cost at AWS list prices.
- "Run again with current data" and a new list read the Global Settings. "Switch to Latest (manifest)" in
  "Run again with current data" applies to that run only, reads WRI's list when the run starts at a small stated
  cost, and shows per dataset what is marked. The new-list page says which Global Settings it uses and has no
  switch. Nothing in a run changes Settings.
- Run again shows a grid of datasets with the last run's and this run's editions, read from where, and a line
  naming the datasets that are newer.
- Results name each dataset's edition date and when WRI's list was read because of Latest; the alerts info
  bubble names the alerts edition.
- Under Latest (manifest), the switch to Latest (manifest) is shown on and locked, Run again and a new list
  state the cost of reading WRI's list and ask to acknowledge it, and the switch is no longer disabled when every
  dataset is on this computer.
- Under Latest (manifest), and with the switch on, a run reads WRI's list when it starts and uses WRI's current editions, including a check of copies on this computer; results not read that way are never labeled Latest.
- Settings > Dataset sources names the Global Settings, shows the setup in use, always confirms "Use this
  setup", and the Save dialog no longer offers "Follow the latest manifest entry" (setups saved that way still
  load). An info button next to "Setup in use" explains when Latest keeps a local copy.
- Setups cover all 10 datasets, the 6 main datasets and the 4 emissions factor datasets. Latest skips an
  emissions factor dataset it cannot resolve and says so in the confirmation.
- The user guide in all five languages explains the above, the saved setups, and the local-copy rule for Latest,
  and notes that JRC Global Forest Cover 2020 has no natural/planted split.
- The User Guide explains Latest (manifest) and keeping a dataset on this computer, in all five languages.
- Check for updates now checks datasets read from WRI's storage, and says when it last checked.
- An edition is shown with one date everywhere (WRI's publication time, or the date in the edition's name when that
  time was not recorded).
- Choosing Latest (manifest) reads WRI's list first at a small stated cost; under Latest, Check for updates moves
  datasets read from WRI online to the newest edition WRI's list names, never a copy on this computer; opening
  Settings no longer reads WRI's list.
- The Use Latest confirmation is a grid of datasets with dates, symbols and a key, and one note on keeping a
  dataset on this computer.
- The dataset grids have a fixed layout, a symbol key, a green this-computer symbol and a sub-header for the three emissions gases.
- The Use Latest confirmation says when your copy on this computer is an older edition, and shows how to read
  a dataset from this computer.
- Each run records where it read every dataset; Run again says when the last run read your copy on this computer.
- User guide: numbered steps to keep a dataset on this computer under Latest, in all five languages.
- The cost acknowledgement clears when the stated cost changes.
- Settings shows how old WRI's list is (amber after 7 days), names each dataset's edition, says "Newest in WRI's
  list" under Latest, and the local-copies button is renamed "Update copies on this computer".
- Shows results per location only once that location's analysis has finished, with a map, a per-location
  drawer, CSV exports and a PDF report that carry the data citation with its access date. Loss shares below
  1% show as "<1%".
- Web UI in English, Spanish, French, Indonesian and Portuguese; the "Not supported by WRI" note is in all five.
  The Spanish, French, Indonesian and Portuguese text is machine-translated; corrections are welcome at info@orchestratedcommons.org.
- Runs as one Docker image (or `luc-analytics serve` without Docker); all state lives under `/data`.

### Behavior to know before the first start

- **Where it was tested.** Tested on Linux and Windows on Intel/AMD (amd64) computers, and tested successfully
  on Windows on Arm (arm64). Mac runs through Docker Desktop but is not yet verified on a real Mac.
- **AWS key.** A new install reads its 6 main datasets from WRI online, so it needs an AWS access key before it
  can analyze a list. Enter it under Settings > Credentials, check it (free) and save it; the welcome page
  points there, and keeps an existing key unless you choose to enter a new one. A new list is refused with
  "AWS key needed" when no key is set.
- **Access key.** The server listens on `127.0.0.1` by default; on any other address (always, in the container)
  it requires an access key, generated on the first start and printed once as a link (`docker logs`), or
  supplied with `LUC_ANALYTICS_ACCESS_KEY`. A request on a network address is refused when no key is in force,
  however the app was launched.
- **First-run config.** The container seeds `/data/config.yaml` from `config.example.yaml` when it does not
  exist, with uploads turned on (`ingest.upload_enabled: true`) and dataset downloads allowed under
  `/data/datasets` (`datasets.download_roots`). An existing `/data/config.yaml` is never changed. A bare-metal
  install keeps both off until you turn them on; the UI says so when uploads are off.
- **Locations the app cannot analyze.** Each location's shape is checked first. A point needs a size (an area
  or a radius); a point without one and a line are not analyzed. Self-intersections, pinched shapes, spikes,
  shared edges, overlapping parts, misplaced or crossing holes, and plots that are too small are reported for
  each row with a numbered error and its fix; a row can carry several. A location outside the data's coverage
  is reported as such. The user guide's troubleshooting chapter lists every code.
- **Map projection of an uploaded file.** The app works in WGS 84 latitude and longitude (EPSG:4326). A file that
  uses and documents a different coordinate reference system (in a shapefile's `.prj`, for example) is converted to
  WGS 84 before processing. When the projection is missing or unreadable and the coordinates look projected (for
  example Web Mercator, EPSG:3857), the upload stops and asks which projection the file uses, then converts from it;
  a zipped shapefile without its `.prj` file is handled the same way. A stated projection that the app does not
  recognize, or that does not fit where the coordinates lie, is refused. An analysis dataset whose coordinate system
  cannot be converted stops the analysis with error 2004, and an area dataset (pixel area, SBTN or JRC) that is not
  in WGS 84 stops it with error 2005.
- **Plots too small for an analysis.** Forest loss and alerts (10 m data) need about 0.016 ha or more, and
  emissions (about 30 m data at the equator) about 0.16 ha or more. On smaller plots an emissions result may be
  missing or zero. A long, narrow plot can fail at any size if it covers the center of no data cell.
- **Alerts window.** Integrated alerts run by default from 2026-01-01 to the alerts data coverage date, which
  the captions name. You can choose another window; its end is capped at that date.
  The end date always names the last day of the alerts data edition used, also for lists analyzed earlier.
- **Memory.** One analysis uses at most `analysis.memory_budget_gb` (default 2.0 GB, live); the app warns when
  the memory you allocate to it is below the recommended minimum.
- **One server process per data folder.** `serve` runs a single worker and takes a lock file in the data
  folder; a second `serve` on the same data stops at once with a message.
- **Exports.** A list whose locations have not finished any analysis cannot be exported (CSV or PDF); the
  buttons are disabled and the API answers `409 EXPORT_NOTHING_COMPUTED`.
- **Config keys.** `config.example.yaml` lists every key and marks it `[live]` or `[restart]`. Unknown keys are
  logged at start-up (and refused under `security`). Among them: `logging.level` (default `INFO`, restart) and
  `ingest.async_upload.job_stale_active_s` (default 3600 s: an upload job stuck in an active state for longer is
  reclaimed).
- **Health and logs.** `GET /api/health` (open without the key; the image health check calls it) reports
  `db` (`ok`, `db_missing`, `db_busy`, `db_unavailable`) and the state of each background worker, never
  exception text. The access key is redacted from access-log lines. Every response carries `X-Request-ID`
  and security headers (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`,
  `Content-Security-Policy: frame-ancestors 'none'`); the access cookie is `Secure` over https.
- **Uploads.** An upload whose declared size exceeds the cap is refused (`413 FILE_TOO_LARGE`) before its body
  is read; a zip with more than 256 members is refused.
- **Dependencies.** The image installs a hashed runtime lock (`requirements.lock`); test tooling is in
  `requirements-test.lock` and is not in the image.

### Install script checksums

Checking the install script is optional; the install script checks the app image itself.

- `install-luca.sh`: `d1577c79df3515e324865bdad0bcb138162cf50253b1b6c629d1a841d192697d`
- `install-luca.ps1`: `9ee41e5c98902bcf131529c82282c2e52fdd95a20a394a6938c335d146ac8592`

The values are for 0.9.0b0 and change whenever an install script changes.

### For beta testers

- Upgrading a beta keeps everything under `/data`. The one change since the last beta that you will notice:
  at the end of an install, the shortcut message now names the shortcut files that were written when only
  some could be, and each place that could not be written still gets its own line.
