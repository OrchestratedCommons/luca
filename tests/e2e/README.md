<!-- SPDX-License-Identifier: Apache-2.0 -->

# Served-build end-to-end checks (`tests/e2e/`)

These are real-browser checks (Playwright with Chromium) that run against a **served** build: the deployed app on
port 8000, or any URL given in `BASE_URL`. They are not jsdom tests. They exist because a fix that passes the unit
tests is not necessarily a fix that works when served; for example, a settings page can pass its unit tests while
the served backend answers `500` to every memory Apply.

## Running the suites

Run from the repository root. The suites need `web/node_modules` with Playwright's Chromium installed.

```
tests/e2e/run.sh                                  # every suite, BASE_URL=http://127.0.0.1:8000
BASE_URL=http://127.0.0.1:8000 tests/e2e/run.sh settings-persistence
```

A single suite can also be run directly with `node tests/e2e/<name>.e2e.mjs`.

Environment variables read by `run.sh`:

- `BASE_URL`: the served build to test (default `http://127.0.0.1:8000`).
- `E2E_SUITE_DIR`: run the `*.e2e.mjs` suites found in this directory instead of this one. This is used to check
  the exit-code contract with stub suites (see `tests/repo/test_e2e_run_exit_codes.py`).

`run.sh` also checks that the web toolchain's install carries the decoder's runtime dependency (`fzstd`). If it is
missing, `run.sh` installs that version into a private temporary directory from the local npm cache (offline, never
from the network) and points `NODE_PATH` at it. Nothing under the repository is written.

### Exit codes

The same codes apply to each suite and to `run.sh`. For `run.sh` the worst result wins, where 1 beats 2 beats 0.

- `0`: every step passed.
- `1`: a step failed; the failing step is named in the output.
- `2`: inconclusive, meaning no verdict. Setup failed (node, Playwright or the API), or a condition of the served
  build kept an observable from being exercised (for example a PDF export refused by the drawer's
  capture-readiness check). An inconclusive result is never a pass.

`run.sh` exits 2 only when no suite failed and at least one was inconclusive. It also exits 2 when node or
Playwright is missing, or when it finds no suites to run. A deployment pipeline that uses these suites as a
post-deploy smoke test should treat exit 1 as a failed deployment and exit 2 as "record by name and keep the
deployment".

## Suites

- `settings-persistence.e2e.mjs`: dataset source. Test connection probes the form and never saves; a failed
  connection keeps Save disabled; Save source persists and survives navigating Lists and back to Settings. Memory:
  Apply persists, and the fields show the persisted values after navigation and after a full reload. **Mutates the
  served settings and restores the originals it read at the start**, including on failure (look for the `RESTORE`
  line).
- `basemap-test-connection.e2e.mjs`: basemap providers. For planet, google and cdse, a bogus credential typed into
  the card fails Test connection with a reason, `GET /api/settings/providers` is byte-identical before and after,
  and Save stays disabled. **Writes nothing.**
- `results-pagination.e2e.mjs`: the results table of the fixture list chosen by `fixture-list.mjs`. The claimed
  page count equals ceil(API rows / 50); walking Next reaches every location the API returns in exactly that many
  pages; a named location (`E2E_LOCATION_NAME`, default `243`) is on some page with its Number; and Previous walks
  back to page 1. **Writes nothing.** `E2E_PAGE_SIZE` changes the page size (default 50).
- `memory-model.e2e.mjs`: the memory card shows the host ceiling (detected read-only with an Override, or entered),
  the editable OS reserve and provisional app minimum, the derived table with headings and info chips, and the
  dynamic Max-cells ceiling. Out-of-range values are refused inline, and edited values persist across navigation and
  a reload. **Mutates the served memory settings and restores the originals**, including on failure.
- `source-download.e2e.mjs`: source kind Local path or S3 bucket (no https), the kind-specific Location, Check size
  (billed), Download for local use (rooted destination, cost acknowledgement, progress), Pause, "Download
  incomplete", elective Resume, the card switching to the local copy, and Check for updates. It needs an S3
  stand-in: set `E2E_DOWNLOAD=1` and serve a build whose `datasets.storage_options.client_kwargs.endpoint_url`
  points at `python -m tests.fakes3 <dir> 9911` and whose `download_roots` is set. Without `E2E_DOWNLOAD=1` the
  suite prints SKIP and exits 0. **Mutates the served sources and restores them.**
- `presence-paint.e2e.mjs`: true-geometry paint of the analysis grid. On location `161` of the fixture list
  (`E2E_LOCATION_NAME`), with one layer at 60% opacity at a time, the composite-grid canvas at Max zoom 13, 14 and
  15 carries no pixel above or below the authored alpha, and its painted-pixel count equals the union of the cells'
  integer-rounded projected rectangles (Leaflet's own projection, computed from the page's own grid payload). Auto
  with only the sparse layer (sbtn) paints every positive cell at zooms 8 to 15 (a regression control). The
  Details-drawer PDF carries the sub-pixel presence disclosure at Max zoom 13 and not at Auto 13 or Max 15. When the
  drawer's capture-readiness check refuses the export after a zoom change (a basemap tile condition on the host,
  independent of the paint), the PDF steps are inconclusive: named with the refusal, never a pass, and the suite
  exits 2. `E2E_GOLDEN=1` also compares the Max 15 and Auto 13 to 15 canvas hashes against
  `golden/presence-paint.json`; its keys are `<geometry digest>|<mode>|z<zoom>|<viewport>`, so a renamed or
  re-created list still finds its golden. `E2E_WRITE_GOLDEN=1` rewrites the file. **Writes nothing to the served
  settings** (layer preferences are seeded in the browser's localStorage only).
- `pdf-report-layout.e2e.mjs`: layout and content of the Details-drawer PDF report and the matching on-screen map
  panel. `E2E_PDF_DUMP_DIR` saves the downloaded PDFs for inspection; `E2E_TILE_HOLD_MS` (default 1500) holds basemap
  tile responses to exercise the capture-readiness check; `E2E_CONTROL_STUB_TILE_ABORT=1` runs the negative control
  for that check.
- `profiles-vintage.e2e.mjs`: dataset vintage (date stamps) in the profiles, PDF and CSV. Every step is read-only
  unless `E2E_ALLOW_WRITES=1`, which also runs the step that analyses a list; use a stand-in holding a copy of the
  data for that.
- `no-preview.e2e.mjs`: preview wording is absent from the map key and the PDF in each locale
  (`E2E_LOCALES`, default `en,es,fr,id,pt`).
- `credential-origin.e2e.mjs`, `settings-credential-cards.e2e.mjs`, `source-core.e2e.mjs`, `version-history.e2e.mjs`,
  `source-wizard.e2e.mjs`, `source-wizard-folders.e2e.mjs`, `rerun-preview.e2e.mjs`, `map-ux.e2e.mjs`: Settings
  credentials, dataset-source and wizard flows, dataset version history, re-run dialogs and map behaviour. Each
  file's header comment lists its steps and any extra environment variables.

Shared helpers: `fixture-list.mjs` (fixture list selection) and `vizgridWire.mjs` (decoder and expectation helpers
for the global-grid suites).

Other environment variables read by several suites: `E2E_HEADED=1` shows the browser window instead of running
headless.

## The fixture list is chosen by property, never by name

Every suite that needs a list (`no-preview`, `pdf-report-layout`, `presence-paint`, `profiles-vintage`,
`results-pagination` and `rerun-preview`) gets it from the one selector in `fixture-list.mjs`. It picks a
COMPLETE list with at least `E2E_MIN_LOCATIONS` locations (default 200) that carries every location the list-based
suites visit (`161` and `243`, required together so those suites provably choose the same list). Ties are broken by
`location_count` descending, then `list_id` ascending. The rerun suite uses the same selector with its own property
(a COMPLETE list with stored locations, smallest first).

`E2E_LIST_ID` overrides the choice with a list ID (never a name). When no list qualifies, the suite prints
`SETUP FAILED:` naming the property and exits 2 (inconclusive, never a pass), so raising `E2E_MIN_LOCATIONS` is the
documented way to test the no-fixture case. Navigation to the chosen list goes by list ID or row identity, never by
link text.
