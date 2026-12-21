<!-- SPDX-License-Identifier: Apache-2.0 -->

# Testing

This page describes the test suites, how they map to the code, how tests are named, and how to run them.

## Suites and runners

| Suite | Runner and config | What it covers | Files |
|---|---|---|---|
| Python | pytest (`[tool.pytest.ini_options]` in `pyproject.toml`, shared fixtures in `tests/conftest.py`) | the backend under `app/`, the scripts under `scripts/`, and repository-wide checks | `tests/**/test_*.py` |
| Web, jsdom | vitest with jsdom (`web/vitest.config.ts`, setup in `web/src/test/setup.ts`) | components, hooks, libraries, styles (as source text) and i18n | `web/src/**/*.test.ts(x)`, except `*.browser.test.*` |
| Web, browser lane | vitest browser mode in headless Chromium through Playwright (`web/vitest.browser.config.ts`) | real layout, real Leaflet, real canvas capture: geometry and image content that jsdom cannot measure | `web/src/**/*.browser.test.ts(x)` |
| End to end | Node scripts with Playwright, driven by `tests/e2e/run.sh` | a served build with data on port 8000 (or `BASE_URL`) | `tests/e2e/*.e2e.mjs` |
| Smoke | pytest, marker `smoke` | Python 3.12 imports and dependencies, and the distribution hydrate inside a built image | `tests/smoke/` |

The jsdom suite applies no CSS and has no 2D canvas context. A check that depends on layout or on the pixels
of a captured image belongs in the browser lane (`*.browser.test.tsx`). The browser lane serves map tiles from
a local fixture plugin (`web/test/epochTileFixtures.ts`), so it never fetches from the network.

`web/test/` holds web test assets that are not part of the app source: the tile fixture plugin and
`web/test/gridWireNegative/`, a compile-time fixture (a negative case that must fail `tsc` and a positive control
that must pass) driven by `web/src/lib/gridWireNegativeFixture.test.ts`.

## How the tests map to the code

| Code | Tests |
|---|---|
| `app/api/`, `app/api/routers/` (HTTP routes, schemas, access key) | `tests/api/` |
| `app/core/` (datasets, credentials and secret store, hydrate, distribution, source downloads, versions, the visualisation grid `vizgrid*`, zarr store) | `tests/core/` (the grid tests are `tests/core/test_vizgrid_*.py`) |
| `app/ingest/`, `app/ingest/readers/` (upload contract, readers, field map, geometry, re-runs) | `tests/ingest/` |
| `app/results/` (display database, queries, exports and export gate, bridge, startup migration) | `tests/results/` |
| `app/config*.py`, `app/runtime_settings*.py`, `app/tier_contract.py` | `tests/config/` |
| `app/cli.py` | `tests/cli/` |
| Repository and packaging: Dockerfile, `entrypoint.sh`, `scripts/`, licence headers and notices, secret and wording guards | `tests/repo/` |
| Shared Python test helpers | `tests/*.py` (not collected: no `test_` prefix), `tests/structural_checks/` |
| `web/src/components/X.tsx` | `web/src/components/X.test.tsx` and `X.<behaviour>.test.tsx`; layout and image checks `X.<behaviour>.browser.test.tsx` |
| `web/src/components/mapChips/` | tests in the same folder |
| `web/src/lib/`, `web/src/hooks/`, `web/src/api/`, `web/src/types/` | the test next to the module (`<module>.<behaviour>.test.ts`) |
| `web/src/styles/*.css` | `web/src/styles/<file>.css.test.ts` (reads the stylesheet as text) |
| Cross-cutting web guards (i18n, CDN hosts, chip labels, heuristics) | `web/src/test/` |
| Fixed defects kept as regression tests | `web/src/test/register/` (`npm run test:register`) and the Python `register` marker |
| The served build | `tests/e2e/` |

A test that exercises several packages (an API test that runs the ingest pipeline, for example) lives with the
package whose behaviour it asserts.

## Naming

- Name a test file after the module it tests and the behaviour it checks, never after a ticket, version, round
  or review code.
  - Python: `tests/<package>/test_<module>[_<behaviour>].py`, for example `tests/core/test_vizgrid_clear_sizes.py`
    or `tests/api/test_api_settings_memory_model.py`.
  - Web: `<Component>.<behaviour>.test.tsx` next to the component, for example
    `web/src/components/Settings.credentialCards.test.tsx`; the browser lane adds `.browser`, and a layout check
    `.layout`, as in `ResultsShell.statusColourAndRunAgain.layout.browser.test.tsx`.
  - End to end: `tests/e2e/<feature>.e2e.mjs`, for example `source-wizard.e2e.mjs`.
  - Shared helpers: `<area>_support.py` (Python), `<Component>.testSupport.ts(x)` (web).
- A test title is a plain sentence that states the expected behaviour: `it('refuses a half or empty key pair
  and writes nothing')`, `def test_put_s3_credential_refuses_a_half_or_empty_pair_and_writes_nothing`. A
  `describe` names the unit or the feature.
- A negative control (the check fails on a planted defect) and a positive control are named as such in the title.
- File-format versions that are part of the data are kept in names (`vizgrid_wire_v1.json`, the map-key template
  fixture `v1-before-change.mpky`).

## Fixtures and synthetic data

- All fixture data is synthetic. `tests/fixtures/README.md` lists every file and the tests that use it.
- Generators (deterministic, byte-for-byte reproducible):
  - `python tests/fixtures/generate_synthetic_fixtures.py` writes the location files (CSV, GeoJSON, KML,
    shapefile zips, XLSX); `--check` compares with disk and writes nothing; `--goldens` also rewrites the web
    golden JSON in `web/src/test/fixtures/*.generated.json` from live ingest responses.
  - `python tests/fixtures/generate_synthetic_web_fixtures.py` writes the larger web fixtures.
  - `tests/fixtures/xlsx/generate_width_bound_fixtures.py` writes the column-width workbooks.
  - `VIZGRID_WIRE_FIXTURE_WRITE=1 python -m pytest tests/core/test_vizgrid_wire_fixture.py` rewrites
    `tests/fixtures/vizgrid_wire_v1.json`, the grid wire sample shared by the Python, TypeScript and e2e decoders.
- `tests/fakes3.py` is a minimal read-only S3-compatible server (HeadBucket, ListObjectsV2, HeadObject, ranged
  GetObject). Tests point real `s3fs` clients at it, so nothing reaches AWS. It records the requester-pays header.
- `tests/conftest.py` provides `demo_db` (a per-test copy of a synthetic display DB seeded once per session),
  `client` (a TestClient over that copy), `empty_db_client`,
  `cfg` and `datasets` (real-data session fixtures), `masterkey_cfg`, and autouse fixtures that clear the config
  and tile caches between tests, isolate credential sources (no environment key, Docker secret, OS credential
  manager or OS master-key store is read), and stub the S3 location check for suites that do not use `fakes3`.
- Area helpers: `tests/dataset_mount.py`, `tests/distribution_support.py`, `tests/vizgrid_drain_support.py`,
  `tests/vizgrid_routes_support.py`, `tests/zarr_store_support.py`, `tests/importgraph.py` (import-graph fences),
  `tests/source_scan.py` (tree grep), `tests/structural_checks/harness.py`. Web helpers are the `*.testSupport.ts(x)`
  files next to their tests and the modules in `web/src/test/` (`repoFiles.ts`, `pyModule.ts`, `sourceCensus.ts`,
  `vizgridCellsFixture.ts` and others).

## Fake keys

The repository holds no key-shaped literal, not even an obviously fake one, because secret scanners would flag it.
Tests that need a realistic credential build it at run time:

- Python: `tests/fakekeys.py` (`aws_access_key_id(tag)`, `aws_secret_access_key(tag)`, `google_api_key(tag)`,
  `aws_doc_example_access_key_id()`, `aws_doc_example_secret_access_key()`).
- Web: `web/src/test/fakeKeys.js` (typed by `fakeKeys.d.ts`).

The values are deterministic per tag and valid nowhere. Every scanner test plants one to prove the scanner fails.

## Guard tests

| Guard | Tests |
|---|---|
| No asset from a third-party host (CDN) in shipped web source | `web/src/test/noThirdPartyAssetHosts.test.ts` |
| No parity, validation or endorsement claim in what the backend serves | `tests/repo/test_no_endorsement_claims.py` |
| Banned wording in `app/`, removed packages, hard-coded years | `tests/repo/test_neutral_language.py`, `tests/repo/test_no_hippocratic_refs.py`, `tests/repo/test_no_hardcoded_years.py` |
| American English in user-facing API messages | `tests/repo/test_american_english_messages.py` |
| Access key: required, fail closed when the key file is removed while running | `tests/api/test_access_key.py`, `tests/api/test_access_key_fail_closed.py` |
| No real-key pattern in any tracked file, the built bundle or the image | `tests/repo/test_no_real_keys_tracked.py`, `tests/repo/test_maps_bundle.py`, `tests/repo/test_maps_gitleaks.py`, `tests/repo/test_image_hygiene.py` |
| SPDX header on every first-party source; notices cover runtime dependencies | `tests/repo/test_oss_notices.py` (`scripts/check_oss_notices.py`) |
| Lock files in step with `pyproject.toml`; runtime and test locks split, every pin hashed | `tests/repo/test_check_lock_sync.py` (`scripts/check_lock_sync.py`), `tests/repo/test_lock_split.py` |
| One release version in `pyproject.toml`, `app/version.py`, `web/package.json` and its lock, `CHANGELOG.md` (unless its newest heading is `Unreleased`) | `tests/repo/test_version_sync.py` |
| Every file classified in `PROVENANCE.md` | `tests/repo/test_provenance_complete.py` |
| No line-regex allowlist in `.gitleaks.toml` | `tests/repo/test_gitleaks_allowlist.py` |
| Container seed (uploads on, downloads under `/data/datasets`), HTTP health check, warn-only store probe | `tests/repo/test_container_health_and_seed.py`, `tests/repo/test_entrypoint.py`, `tests/repo/test_dockerfile_thin.py` |
| Every repo-level file a `web/src` file imports is copied into the image's web build stage (and only there) | `tests/repo/test_dockerfile_web_imports.py` |
| A fresh install's results DB (no `lists` table yet) is healthy and its Settings pages answer | `tests/api/test_fresh_install.py` |
| Every config model field is in `config.example.yaml` with a `[live]`/`[restart]` marker; unknown keys are reported | `tests/config/test_example_coverage.py`, `tests/config/test_unknown_keys.py` |
| `app/core` does not import `app/api` | `tests/core/test_core_layering.py`; the import-graph fences in `tests/api/test_overlays.py` (`tests/importgraph.py`) |
| Only a COMPLETE list exports, and a location exports only once it is finished (F-1) | `tests/results/test_export_gate_scope.py`, `tests/results/test_export_gate_pending.py`, `web/src/components/listCsvExport.finishedOnly.test.tsx` |
| i18n: every UI string translated in all five locales, single registry, minimal allowlist | `npm run i18n:check` (`web/scripts/check-i18n.mjs`: source literals by line patterns and by the TypeScript syntax tree (`i18n-ast-literals.mjs`), and catalog values still equal to English or with changed placeholders in the web and server catalogs (`i18n-locale-identical.mjs`), against the one allowlist `web/scripts/i18n-allowlist.json` where every entry has a reason; then `web/scripts/check-chips-locales.mjs` for the presence of the map-chip keys), `web/src/test/i18nGuard.test.ts`, `i18nGuard.negativeControls.test.ts`, `i18nGuard.setterAndExpression.test.ts` (literals passed to UI-text setters, fallbacks inside `aria-label`/`title`, `confirm()`), `i18nRegistrySingleSource.test.ts`, `i18nAllowlistMinimal.test.ts` (with the negative controls for both new detectors), `i18nCiRatchet.test.ts`; server pages and export attribution in two languages: `tests/api/test_server_i18n.py` |
| e2e runner exit-code contract | `tests/repo/test_e2e_run_exit_codes.py` |

## Markers, skips and optional data

- Markers (declared in `pyproject.toml`): `smoke` (needs a local dataset copy or a built image), `register`
  (regression tests for fixed defects), `memory_bounded` (per-polygon memory ceiling).
- Real-data tests skip unless their data is supplied:
  - `LUC_ANALYTICS_TEST_DATA_ROOT`: a local copy of the dataset folders with a `TestPolygons/` folder; with
    `LUC_ANALYTICS_TEST_LOCATIONS` (a zipped shapefile) for the tiling identity test.
  - `LUC_ANALYTICS_REFERENCE_DB`, or `LUC_ANALYTICS_REFERENCE_SHAPEFILE` with `LUC_ANALYTICS_REFERENCE_DATASETS_ROOT`
    (and `LUC_ANALYTICS_REFERENCE_LIST_ID`): the reference-list identity tests.
  - `LUC_ANALYTICS_GATE_DB`, `LUC_ANALYTICS_GATE_SOURCE`, `LUC_ANALYTICS_GATE_CONFIG`, `LUC_ANALYTICS_GATE_LIST_ID`:
    the alert date-range gate.
  - `LUC_ANALYTICS_SMOKE_IMAGE`: the image for the distribution smoke tests.
  - `LUC_ANALYTICS_RUN_MEMORY_TESTS=1` (POSIX): the RSS memory test.
  - `PKGA_FOLD2_WITNESS=1`: the basemap tile-cache isolation witness.
- Tool-dependent tests skip when the tool is missing: Docker (image build and hygiene), gitleaks, `node` and
  `web/node_modules/playwright` (e2e runner contract), `web/dist` (bundle scan).

## Running the suites

```
# Python (Python 3.12, from the repository root), installed from the hashed locks
pip install -r requirements-test.lock && pip install --no-deps -e ".[test]"
python -m pytest --ignore=tests/smoke -q -n auto      # -n needs pytest-xdist; drop it to run serially
python -m pytest tests/core -q                        # one package
python -m pytest -m smoke tests/smoke                 # smoke tests (data or image required)

# Web (from web/)
npm ci
npm test                      # vitest, jsdom
npm run test:register         # the regression register only
npm run test:browser          # browser lane (run `npx playwright install chromium` once)
npx tsc -b && npm run build   # type check and production build
npm run i18n:check            # untranslated literals, then the map-chip locale check
npm run lint                  # ESLint, react-hooks rules at warn: exits 0 on warnings; the build does not run it

# End to end (a served build with data on :8000)
tests/e2e/run.sh                                   # every suite
BASE_URL=http://127.0.0.1:8000 tests/e2e/run.sh source-wizard
```

`tests/e2e/README.md` describes the e2e suites and their exit codes (0 pass, 1 fail, 2 inconclusive).

Tests that measure timing (the drawer readiness tests, the results run-again button test, the analysis-layers chip
hit-test, the map-rail centring test and the display-DB event-loop lag test) wait on outcomes rather than fixed
delays and pass on a heavily loaded machine. If one fails only under load, run it alone before treating the failure
as a defect, and report it.

## CI and the pre-release gate

`.github/workflows/secret-scan.yml` runs gitleaks on every pull request and every push to `main`. It is the only
workflow that runs automatically.

`.github/workflows/ci.yml` is the full CI and runs only when dispatched by hand (Actions > ci > Run workflow), so it
spends no Actions minutes on ordinary changes. It is the **manual pre-release gate**: dispatch it on the commit you
are about to release (docs/release.md). Its jobs:

| Job | What it runs | Blocks the gate |
|---|---|---|
| `python-tests` | `scripts/check_lock_sync.py`; install `-r requirements-test.lock` (hash-checked), then `--no-deps -e ".[test]"`; build `web/dist`; `pytest --ignore=tests/smoke` (serially) | yes |
| `dependency-audit` | `pip-audit` of `requirements.lock` as pinned; `npm audit --omit=dev --audit-level=high` | yes |
| `web-tests` | `npm ci`, `npm test` (jsdom), `npm run build` (includes `tsc -b`), `npm run i18n:check`, `npm run lint` | yes |
| `docker-smoke` | builds the image and runs the in-image hydrate smoke (`scripts/smoke_hydrate.sh`) | yes |
| `image-hygiene` | builds the image and scans it for secrets (`scripts/image-hygiene.sh`) | yes |
| `browser-lane` | `npm run test:browser` in headless Chromium | no (reports only; read its result before a release) |

The end-to-end suites (`tests/e2e/run.sh`) need a served build with real data, so CI does not run them. They are
the second manual pre-release gate: run them against a served build of the release commit before tagging.

## File size

Keep every file, tests included, under about 32 KB. When a test file grows past that, split it by behaviour into
`test_<module>_<behaviour>.py` (or `<Component>.<behaviour>.test.tsx`) and move shared fixtures and helpers into a
`*_support.py` or `*.testSupport.ts(x)` module.
