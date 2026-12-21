<!-- SPDX-License-Identifier: Apache-2.0 -->

# Provenance

Every file in this repository, with one class (see NOTICE):

- **NEW**: written for this project by Claude (an AI model) under Elliott Ichimura's direction.
- **WRI-DERIVED**: adapted from a script in WRI's GNW Self-Hosted Monitoring repository
  (https://github.com/wri/gnw-self-hosted-monitoring, Apache-2.0: post2020.py, ghg.py or hash_zarr.py) and modified, or
  (the colour palette) derived from WRI's Global Nature Watch Horizon product; the file header says so.
- **WRI-ORIGINAL**: copied unchanged from that repository (`third_party/gnw-self-hosted-monitoring/`).
- **THIRD-PARTY**: copied from another source under its own licence (THIRD-PARTY-NOTICES.md).

Class counts: NEW 1643, THIRD-PARTY 6, WRI-DERIVED 7, WRI-ORIGINAL 3; 1659 files.

Files of the source repository that were not carried over (class EXCLUDE), by folder:

| Folder | Files | Reason |
| --- | --- | --- |
| `.github/` | 1 | disabled release placeholder |
| `.gitleaksignore` | 1 | internal process file |
| (two build-process folders) | 2032 | build-process records and harness state |
| `BUILD-NOTES.md` | 1 | internal process file |
| `CODEBASE_MAP.md` | 1 | internal process file |
| `DONE.json` | 1 | internal process file |
| `DONE.md` | 1 | internal process file |
| `app/api/routers/map_configurations.py` | NEW | new in this release |
| `app/core/mapconfigs.py` | NEW | new in this release |
| `app/ingest/yield_import.py` | NEW | new in this release. Reads a yield CSV for an existing list (preview and commit share it). |
| `archive/` | 3 | superseded code record |
| `codebase_map.json` | 1 | internal process file |
| `design/` | 2 | internal gate artifacts |
| `docs/` | 4 | process and build-harness files |
| `evidence-build/` | 47 | internal build evidence |
| `parity-report/` | 1 | internal comparison report |
| `register-coverage.md` | 1 | internal process file |
| `scripts/` | 19 | process and build-harness files |
| `tests/` | 12 | process and build-harness files |
| `tests/api/test_map_configurations.py` | NEW | new in this release |
| `tests/api/test_meta_ef_lookback.py` | NEW | new in this release |
| `tests/api/test_vizgrid_eftcl_routes.py` | NEW | new in this release |
| `tests/api/test_yield_import.py` | NEW | new in this release |
| `tests/core/test_vizgrid_cell_share.py` | NEW | new in this release |
| `tests/fixtures/` | 5 | real-looking location samples |
| `tests/core/test_vizgrid_clear_eftcl.py` | NEW | new in this release |
| `tests/core/test_vizgrid_eftcl_drain.py` | NEW | new in this release |
| `tests/core/test_vizgrid_eftcl_layout.py` | NEW | new in this release |
| `tests/core/test_vizgrid_eftcl_pins.py` | NEW | new in this release |
| `tests/core/test_vizgrid_eftcl_selection.py` | NEW | new in this release |
| `tests/ingest/test_rerun_add_ef.py` | NEW | new in this release |
| `tools/` | 3 | one-off data preparation tools |
| `web/` | 2 | process and build-harness files |
| (root process files and removed tests) | 30 | build-harness, process or obsolete files removed during the clean-up |

A row names one file, every file directly in a folder (`folder/*`), or every file under a folder
(`folder/**`); a folder row states its file count, and every file in it has the class and note of that row.
`tests/repo/test_provenance_complete.py` checks that every file is classified exactly once.

| File | Class | Origin and notes |
| --- | --- | --- |
| `.dockerignore` | NEW | from the source repository |
| `.env.example` | NEW | from the source repository |
| `.gitignore` | NEW | from the source repository |
| `.gitleaks.toml` | NEW | from the source repository |
| `CHANGELOG.md` | NEW | new in this release |
| `CONTRIBUTING.md` | NEW | written for the public repository (owner 2026-12-03) |
| `DATA-ATTRIBUTION.md` | NEW | new in this release |
| `Dockerfile` | NEW | from the source repository |
| `LICENSE` | THIRD-PARTY | from the source repository. Apache License 2.0 text (Apache Software Foundation), unmodified. |
| `NOTICE` | NEW | from the source repository |
| `PROVENANCE.md` | NEW | new in this release |
| `README.md` | NEW | from the source repository |
| `SECURITY.md` | NEW | written for the public repository (owner 2026-12-03) |
| `THIRD-PARTY-NOTICES.md` | NEW | from the source repository |
| `app/ingest/ef_inputs.py` | NEW | new in this release. The emissions-factor inputs of an upload (yield columns, commodity, yield bounds). |
| `config.example.yaml` | NEW | from the source repository |
| `distribution.example.json` | NEW | from the source repository |
| `entrypoint.sh` | NEW | from the source repository |
| `pyproject.toml` | NEW | from the source repository |
| `requirements-test.lock` | NEW | new in this release |
| `requirements.lock` | NEW | from the source repository |
| `.githooks/pre-push` | NEW | from the source repository |
| `.github/CODEOWNERS` | NEW | written for the public repository (owner 2026-12-03) |
| `.github/actions/free-runner-disk/action.yml` | NEW | written for the public repository |
| `.github/pull_request_template.md` | NEW | written for the public repository (owner 2026-12-03) |
| `.github/workflows/pr-checks.yml` | NEW | written for the public repository (owner 2026-12-03) |
| `app/__init__.py` | NEW | from the source repository |
| `app/cli.py` | NEW | from the source repository |
| `app/cdse_status.py` | NEW | new in this release |
| `app/config.py` | NEW | from the source repository |
| `app/config_analysis.py` | NEW | split from app/config.py |
| `app/config_datasets.py` | NEW | split from app/config.py |
| `app/config_help.py` | NEW | new in this release |
| `app/config_ingest.py` | NEW | split from app/config.py |
| `app/config_maps.py` | NEW | split from app/config.py |
| `app/config_security.py` | NEW | split from app/config.py |
| `app/config_unknown_keys.py` | NEW | new in this release |
| `app/config_viz.py` | NEW | split from app/config.py |
| `app/credential_vocab.py` | NEW | from the source repository |
| `app/runtime_settings.py` | NEW | from the source repository |
| `app/runtime_settings_host.py` | NEW | split from app/runtime_settings.py |
| `app/runtime_settings_memory.py` | NEW | new in this release |
| `app/s3_ops.py` | NEW | from the source repository |
| `app/serve_lock.py` | NEW | new in this release |
| `app/tier_contract.py` | NEW | from the source repository |
| `app/version.py` | NEW | new in this release |
| `app/i18n.py` | NEW | new in this release |
| `app/locales/**` | NEW | 5 files; new in this release |
| `app/api/__init__.py` | NEW | from the source repository |
| `app/api/access.py` | NEW | new in this release |
| `app/api/deps.py` | NEW | from the source repository |
| `app/api/local_data_versions.py` | NEW | from the source repository |
| `app/api/logsetup.py` | NEW | new in this release |
| `app/api/main.py` | NEW | from the source repository |
| `app/api/main_workers.py` | NEW | new in this release |
| `app/api/middleware.py` | NEW | new in this release |
| `app/api/schemas.py` | NEW | from the source repository |
| `app/api/schemas_grid.py` | NEW | split from app/api/schemas.py |
| `app/api/schemas_lists.py` | NEW | split from app/api/schemas.py |
| `app/api/schemas_settings.py` | NEW | split from app/api/schemas.py |
| `app/api/schemas_sources.py` | NEW | split from app/api/schemas.py |
| `app/api/schemas_versions.py` | NEW | from the source repository |
| `app/api/routers/__init__.py` | NEW | from the source repository |
| `app/api/routers/_upload_common.py` | NEW | from the source repository |
| `app/api/routers/attribution.py` | NEW | new in this release |
| `app/api/routers/basemap.py` | NEW | from the source repository |
| `app/api/routers/basemap_cache.py` | NEW | split from app/api/routers/basemap.py |
| `app/api/routers/basemap_cdse.py` | NEW | split from app/api/routers/basemap.py |
| `app/api/routers/basemap_common.py` | NEW | split from app/api/routers/basemap.py |
| `app/api/routers/basemap_planet.py` | NEW | split from app/api/routers/basemap.py |
| `app/api/routers/basemap_probe.py` | NEW | split from app/api/routers/basemap.py |
| `app/api/routers/capture_readiness.py` | NEW | from the source repository |
| `app/api/routers/detail.py` | NEW | from the source repository |
| `app/api/routers/geometry.py` | NEW | from the source repository |
| `app/api/routers/health.py` | NEW | from the source repository |
| `app/api/routers/help.py` | NEW | new in this release |
| `app/api/routers/lists.py` | NEW | from the source repository |
| `app/api/routers/maps.py` | NEW | from the source repository |
| `app/api/routers/preflight.py` | NEW | from the source repository |
| `app/api/routers/render.py` | NEW | from the source repository |
| `app/api/routers/settings.py` | NEW | from the source repository |
| `app/api/routers/settings_credentials.py` | NEW | split from app/api/routers/settings.py |
| `app/api/routers/settings_credential_sources.py` | NEW | new in this release |
| `app/api/routers/settings_downloads.py` | NEW | split from app/api/routers/settings.py |
| `app/api/routers/settings_memory.py` | NEW | split from app/api/routers/settings.py |
| `app/api/routers/settings_sources.py` | NEW | split from app/api/routers/settings.py |
| `app/api/routers/uploads.py` | NEW | from the source repository |
| `app/api/routers/s3_history.py` | NEW | new in this release |
| `app/core/__init__.py` | NEW | from the source repository |
| `app/core/awscheck.py` | NEW | from the source repository |
| `app/core/cache_identity.py` | NEW | from the source repository |
| `app/core/credmanager.py` | NEW | from the source repository |
| `app/core/credsources.py` | NEW | new in this release |
| `app/core/datasets.py` | WRI-DERIVED | from the source repository. Dataset opening adapted from post2020.py (manifest-named zarrs, EPSG:4326 write, alert day-count origin). |
| `app/core/distribution.py` | NEW | from the source repository |
| `app/core/distribution_archive.py` | NEW | split from app/core/distribution.py |
| `app/core/distribution_build.py` | NEW | split from app/core/distribution.py |
| `app/core/distribution_manifest.py` | NEW | split from app/core/distribution.py |
| `app/core/engine.py` | WRI-DERIVED | from the source repository. Per-location analysis adapted from post2020.py (clip, area, post-2020 loss, drivers, alerts). |
| `app/core/footprint.py` | NEW | from the source repository |
| `app/core/gridcells.py` | NEW | from the source repository |
| `app/core/hostpath.py` | NEW | from the source repository |
| `app/core/hydrate.py` | NEW | from the source repository |
| `app/core/masterkey_os.py` | NEW | from the source repository |
| `app/core/models.py` | WRI-DERIVED | from the source repository. Result fields adapted from post2020.py's output variables (total, SBTN, JRC, loss, alerts, the seven driver areas). |
| `app/core/profiles.py` | NEW | from the source repository |
| `app/core/publisher_dates.py` | NEW | new in this release: the publisher's declared content end date per dataset version (GFW Data API metadata) |
| `app/core/refresh.py` | NEW | from the source repository |
| `app/core/s3meter.py` | NEW | from the source repository |
| `app/core/secretstore.py` | NEW | from the source repository |
| `app/core/secretstore_files.py` | NEW | split from app/core/secretstore.py |
| `app/core/secretstore_providers.py` | NEW | split from app/core/secretstore.py |
| `app/core/source_download.py` | NEW | from the source repository |
| `app/core/source_download_jobs.py` | NEW | split from app/core/source_download.py |
| `app/core/source_download_roots.py` | NEW | split from app/core/source_download.py |
| `app/core/source_download_updates.py` | NEW | split from app/core/source_download.py |
| `app/core/sourceconfig.py` | NEW | from the source repository |
| `app/core/tileclassify.py` | NEW | from the source repository |
| `app/core/upstream.py` | NEW | from the source repository |
| `app/core/versions.py` | NEW | from the source repository |
| `app/core/versions_home.py` | NEW | split from app/core/versions.py |
| `app/core/vintage.py` | NEW | from the source repository |
| `app/core/viz_status.py` | NEW | from the source repository |
| `app/core/viz_worker.py` | NEW | from the source repository |
| `app/core/vizgrid.py` | NEW | from the source repository |
| `app/core/vizgrid_cellstate.py` | NEW | split from app/core/vizgrid.py |
| `app/core/vizgrid_clear.py` | NEW | split from app/core/vizgrid.py |
| `app/core/vizgrid_clear_ops.py` | NEW | split from app/core/vizgrid.py |
| `app/core/vizgrid_coarse.py` | NEW | split from app/core/vizgrid.py |
| `app/core/vizgrid_coarse_pass.py` | NEW | split from app/core/vizgrid.py |
| `app/core/vizgrid_coarse_store.py` | NEW | split from app/core/vizgrid.py |
| `app/core/vizgrid_ensure.py` | NEW | split from app/core/vizgrid.py |
| `app/core/vizgrid_identity.py` | NEW | split from app/core/vizgrid.py |
| `app/core/vizgrid_inventory.py` | NEW | split from app/core/vizgrid.py |
| `app/core/vizgrid_jobs.py` | NEW | split from app/core/vizgrid.py |
| `app/core/vizgrid_native.py` | NEW | split from app/core/vizgrid.py |
| `app/core/vizgrid_publish.py` | NEW | split from app/core/vizgrid.py |
| `app/core/vizgrid_repair.py` | NEW | split from app/core/vizgrid.py |
| `app/core/vizgrid_selection.py` | NEW | split from app/core/vizgrid.py |
| `app/core/vizgrid_store.py` | NEW | split from app/core/vizgrid.py |
| `app/core/vizgrid_wire.py` | NEW | split from app/core/vizgrid.py |
| `app/core/wri_alignment.py` | NEW | new in this release. The record of when alignment with WRI's scripts was last confirmed, and against which commit. |
| `app/core/zarr_fingerprint.py` | WRI-DERIVED | new in this release. Fingerprint algorithm adapted from hash_zarr.py; the header names hash_zarr.py. |
| `app/core/zarr_store.py` | NEW | from the source repository |
| `app/core/zarr_store_inventory.py` | NEW | split from app/core/zarr_store.py |
| `app/core/zarr_store_meta.py` | NEW | split from app/core/zarr_store.py |
| `app/ingest/__init__.py` | NEW | from the source repository |
| `app/ingest/contract.py` | NEW | from the source repository |
| `app/ingest/contract_gate.py` | NEW | new in this release |
| `app/ingest/contract_gates.py` | NEW | split from app/ingest/contract.py |
| `app/ingest/contract_geometry.py` | NEW | split from app/ingest/contract.py |
| `app/ingest/contract_inspect.py` | NEW | split from app/ingest/contract.py |
| `app/ingest/contract_rerun.py` | NEW | split from app/ingest/contract.py |
| `app/ingest/contract_runstore.py` | NEW | split from app/ingest/contract.py |
| `app/ingest/contract_types.py` | NEW | split from app/ingest/contract.py |
| `app/ingest/geometry_build.py` | NEW | from the source repository |
| `app/ingest/jobstore.py` | NEW | from the source repository |
| `app/ingest/reader.py` | NEW | from the source repository |
| `app/ingest/rerun.py` | NEW | from the source repository |
| `app/ingest/validators.py` | NEW | from the source repository |
| `app/ingest/assets/ne_10m_land.geojson` | THIRD-PARTY | from the source repository. Simplified from Natural Earth 1:10m Land (public domain). |
| `app/ingest/readers/__init__.py` | NEW | from the source repository |
| `app/ingest/readers/geojson_reader.py` | NEW | from the source repository |
| `app/ingest/readers/kml_reader.py` | NEW | from the source repository. KML parsing approach follows a polygon conversion utility produced by Elliott Ichimura, with some elements derived from WRI content. |
| `app/ingest/readers/shapefile_reader.py` | NEW | from the source repository |
| `app/results/__init__.py` | NEW | from the source repository |
| `app/results/alerts_dates.py` | WRI-DERIVED | from the source repository. Alert day-number origin (2014-12-31) adapted from post2020.py. |
| `app/results/area_check.py` | NEW | from the source repository |
| `app/results/attribution.py` | NEW | new in this release |
| `app/results/bridge.py` | NEW | from the source repository |
| `app/results/centroid.py` | NEW | new in this release |
| `app/results/csv_format.py` | NEW | new in this release |
| `app/results/dbconnect.py` | NEW | from the source repository |
| `app/results/drivers.py` | NEW | from the source repository |
| `app/results/export.py` | NEW | from the source repository |
| `app/results/ef_factors.py` | WRI-DERIVED | new in this release. Emissions-factor weighting and production arithmetic adapted from ghg.py (Apache-2.0). |
| `app/results/export_gate.py` | NEW | from the source repository |
| `app/results/integrity.py` | NEW | from the source repository |
| `app/results/list_records.py` | NEW | from the source repository |
| `app/results/queries.py` | NEW | from the source repository |
| `app/results/queries_detail.py` | NEW | split from app/results/queries.py |
| `app/results/queries_lists.py` | NEW | split from app/results/queries.py |
| `app/results/s3cost.py` | NEW | from the source repository |
| `app/results/schema.py` | NEW | from the source repository |
| `app/results/seed.py` | NEW | from the source repository |
| `app/results/startup.py` | NEW | from the source repository |
| `app/results/store.py` | NEW | from the source repository |
| `app/results/vintage.py` | NEW | from the source repository |
| `app/results/version_stamp.py` | NEW | new in this release |
| `app/results/viz_status_vocab.py` | NEW | from the source repository |
| `app/results/window.py` | NEW | from the source repository |
| `app/results/s3history.py` | NEW | new in this release |
| `docs/architecture.md` | NEW | new in this release |
| `docs/clean-room-map-bindings.md` | NEW | from the source repository |
| `docs/mac-docker.md` | NEW | new in this release |
| `docs/release.md` | NEW | new in this release |
| `docs/security.md` | NEW | new in this release |
| `docs/testing.md` | NEW | new in this release |
| `docs/user-guide/**` | NEW | 41 files; new in this release (the user guide: English, and the es, fr, id and pt editions) |
| `docs/windows-docker.md` | NEW | new in this release |
| `docs/wri-alignment.md` | NEW | new in this release. The known departures from WRI's analysis scripts, by code reading. |
| `scripts/__init__.py` | NEW | from the source repository |
| `scripts/capture_csv_body_baseline.py` | NEW | new in this release |
| `scripts/check_dco.py` | NEW | new in this release |
| `scripts/check_lock_sync.py` | NEW | from the source repository |
| `scripts/check_oss_notices.py` | NEW | from the source repository |
| `scripts/clean-container-tests.sh` | NEW | new in this release |
| `scripts/fetch_ne_land.py` | NEW | from the source repository |
| `scripts/image-hygiene.sh` | NEW | from the source repository |
| `scripts/image_hygiene.py` | NEW | from the source repository |
| `scripts/install-luca.ps1` | NEW | new in this release |
| `scripts/install-luca.sh` | NEW | new in this release |
| `scripts/publish-content-patterns.toml` | NEW | written for the publication check (owner 2026-12-03) |
| `scripts/publish_check.py` | NEW | written for the publication check (owner 2026-12-03) |
| `scripts/secret-scan.sh` | NEW | from the source repository |
| `scripts/seed_demo.py` | NEW | from the source repository |
| `scripts/setup-hooks.sh` | NEW | from the source repository |
| `scripts/smoke_hydrate.sh` | NEW | from the source repository |
| `scripts/verify_image.sh` | NEW | from the source repository |
| `tests/__init__.py` | NEW | from the source repository |
| `tests/api/test_ef_inspect.py` | NEW | new in this release |
| `tests/api/test_ef_results.py` | NEW | new in this release |
| `tests/conftest.py` | NEW | from the source repository |
| `tests/dataset_mount.py` | NEW | from the source repository |
| `tests/distribution_support.py` | NEW | new in this release |
| `tests/ef_support.py` | NEW | new in this release |
| `tests/fakekeys.py` | NEW | new in this release |
| `tests/fakes3.py` | NEW | from the source repository |
| `tests/importgraph.py` | NEW | from the source repository |
| `tests/ingest/test_ef_inputs.py` | NEW | new in this release |
| `tests/ingest/test_ef_inputs_published_column.py` | NEW | new in this release |
| `tests/ingest/test_ef_upload_pipeline.py` | NEW | new in this release |
| `tests/ingest/test_ef_dataset_keys.py` | NEW | new in this release |
| `tests/ingest/test_ef_fixture_matches_inspect.py` | NEW | new in this release |
| `tests/ingest/test_ef_fuzzy_and_complete.py` | NEW | new in this release |
| `tests/results/test_ef_export.py` | NEW | new in this release |
| `tests/results/test_ef_window.py` | NEW | new in this release |
| `tests/results/test_bridge_yield_and_delete.py` | NEW | new in this release |
| `tests/runtime_data_paths.py` | NEW | new in this release |
| `tests/source_scan.py` | NEW | new in this release |
| `tests/vizgrid_drain_support.py` | NEW | new in this release |
| `tests/vizgrid_routes_support.py` | NEW | new in this release |
| `tests/zarr_store_support.py` | NEW | from the source repository |
| `tests/api/__init__.py` | NEW | new in this release |
| `tests/api/test_access_key.py` | NEW | new in this release |
| `tests/api/test_access_key_fail_closed.py` | NEW | new in this release |
| `tests/api/test_access_network_scope.py` | NEW | new in this release |
| `tests/api/test_server_i18n.py` | NEW | new in this release |
| `tests/api/test_api.py` | NEW | from the source repository |
| `tests/api/test_api_export.py` | NEW | split from tests/api/test_api.py |
| `tests/api/test_api_geometry_s3.py` | NEW | from the source repository |
| `tests/api/test_api_preflight.py` | NEW | from the source repository |
| `tests/api/test_api_settings.py` | NEW | from the source repository |
| `tests/api/test_api_settings_credential_sources.py` | NEW | new in this release |
| `tests/api/test_api_settings_local_data.py` | NEW | from the source repository |
| `tests/api/test_api_settings_memory.py` | NEW | from the source repository |
| `tests/api/test_api_settings_memory_model.py` | NEW | from the source repository |
| `tests/api/test_api_settings_persistence.py` | NEW | from the source repository |
| `tests/api/test_api_settings_probe.py` | NEW | split from tests/api/test_api.py |
| `tests/api/test_api_settings_provider_probe.py` | NEW | from the source repository |
| `tests/api/test_api_settings_reserve_clear_and_basemap_key.py` | NEW | from the source repository |
| `tests/api/test_api_settings_s3_credential_and_planet_username.py` | NEW | from the source repository |
| `tests/api/test_api_settings_s3_source_and_cdse_id.py` | NEW | from the source repository |
| `tests/api/test_api_settings_sources_currency_states.py` | NEW | original to LUC Analytics |
| `tests/api/test_api_settings_sources_ef.py` | NEW | new in this release |
| `tests/api/test_api_settings_sources_new_install_default.py` | NEW | original to LUC Analytics |
| `tests/api/test_api_viz_status.py` | NEW | from the source repository |
| `tests/api/test_basemap_proxy.py` | NEW | from the source repository |
| `tests/api/test_basemap_proxy_capabilities.py` | NEW | split from tests/api/test_basemap_proxy.py |
| `tests/api/test_basemap_tile_cache_isolation.py` | NEW | from the source repository |
| `tests/api/test_cdse_date_plausibility.py` | NEW | from the source repository |
| `tests/api/test_cdse_min_date_floor.py` | NEW | from the source repository |
| `tests/api/test_cdse_provider.py` | NEW | from the source repository |
| `tests/api/test_cdse_provider_faults.py` | NEW | split from tests/api/test_cdse_provider.py |
| `tests/api/test_cdse_probe_disabled.py` | NEW | new in this release |
| `tests/api/test_cdse_showlogo.py` | NEW | from the source repository |
| `tests/api/test_config_single_flight.py` | NEW | new in this release |
| `tests/api/test_csv_format_rejection.py` | NEW | new in this release |
| `tests/api/test_db_connect_busy_answer.py` | NEW | from the source repository |
| `tests/api/test_fresh_install.py` | NEW | new in this release |
| `tests/api/test_grid_wire_schema.py` | NEW | from the source repository |
| `tests/api/test_health_tokens.py` | NEW | new in this release |
| `tests/api/test_help_routes.py` | NEW | new in this release |
| `tests/api/test_lifespan_workers.py` | NEW | new in this release |
| `tests/api/test_local_data_configured.py` | NEW | from the source repository |
| `tests/api/test_local_data_versions_malformed_records.py` | NEW | from the source repository |
| `tests/api/test_logging_and_headers.py` | NEW | new in this release |
| `tests/api/test_maps.py` | NEW | from the source repository |
| `tests/api/test_overlays.py` | NEW | from the source repository |
| `tests/api/test_yield_import_and_add_ef_guards.py` | NEW | new in this release |
| `tests/api/test_retired_grid_routes.py` | NEW | from the source repository |
| `tests/api/test_results_page_scale.py` | NEW | written for the list-page pagination (operator 2026-10-28) |
| `tests/api/test_spa_fallback.py` | NEW | from the source repository |
| `tests/api/test_upload_api.py` | NEW | from the source repository |
| `tests/api/test_upload_temp_files.py` | NEW | new in this release |
| `tests/api/test_uploads_async.py` | NEW | from the source repository |
| `tests/api/test_upload_status_error_number.py` | NEW | new in this release |
| `tests/api/test_uploads_disabled_code.py` | NEW | new in this release |
| `tests/api/test_uploads_inspect_samples.py` | NEW | from the source repository |
| `tests/api/test_viz_tile_zstd_threadsafe.py` | NEW | from the source repository |
| `tests/api/test_basemap_light.py` | NEW | new in this release |
| `tests/api/test_halt_refused_while_saving.py` | NEW | new in this release |
| `tests/api/test_meta_ef_palette_anchor.py` | NEW | new in this release |
| `tests/api/test_upload_analysis_progress.py` | NEW | new in this release |
| `tests/api/test_vizgrid_eftcl_year_routes.py` | NEW | new in this release |
| `tests/cli/__init__.py` | NEW | new in this release |
| `tests/cli/test_cli_bridge.py` | NEW | from the source repository |
| `tests/cli/test_cli_export.py` | NEW | from the source repository |
| `tests/cli/test_doctor_check_store.py` | NEW | from the source repository |
| `tests/cli/test_hydrate_list_requests.py` | NEW | new in this release |
| `tests/cli/test_serve_single_process.py` | NEW | new in this release |
| `tests/cli/test_cli_output_db_metering.py` | NEW | new in this release |
| `tests/config/__init__.py` | NEW | new in this release |
| `tests/config/test_analysis_resolution_fence.py` | NEW | from the source repository |
| `tests/config/test_config.py` | NEW | from the source repository |
| `tests/config/test_config_default_window_resolution.py` | NEW | from the source repository |
| `tests/config/test_config_load.py` | NEW | from the source repository |
| `tests/config/test_cdse_seeded_defaults.py` | NEW | new in this release |
| `tests/config/test_cdse_partial_config_removed.py` | NEW | new in this release |
| `tests/config/test_enabled_render_bands.py` | NEW | from the source repository |
| `tests/config/test_example_coverage.py` | NEW | new in this release |
| `tests/config/test_loss_years_config.py` | NEW | from the source repository |
| `tests/config/test_loss_years_config_idempotency.py` | NEW | from the source repository |
| `tests/config/test_memory_cap_layering.py` | NEW | from the source repository |
| `tests/config/test_render_bands.py` | NEW | from the source repository |
| `tests/config/test_render_bands_precondition.py` | NEW | from the source repository |
| `tests/config/test_runtime_settings.py` | NEW | from the source repository |
| `tests/config/test_tier_union.py` | NEW | from the source repository |
| `tests/config/test_unknown_keys.py` | NEW | new in this release |
| `tests/core/__init__.py` | NEW | new in this release |
| `tests/core/ring_shapes.py` | NEW | new in this release |
| `tests/core/test_alerts_binning.py` | NEW | from the source repository |
| `tests/core/test_alerts_first_class_dataset.py` | NEW | from the source repository |
| `tests/core/test_alerts_window_derivation.py` | NEW | from the source repository |
| `tests/core/test_alerts_window_open_end.py` | NEW | new in this release |
| `tests/core/test_alerts_window_publisher_date.py` | NEW | new in this release |
| `tests/core/test_alerts_window_source_fidelity.py` | NEW | new in this release |
| `tests/core/test_core_layering.py` | NEW | new in this release |
| `tests/core/test_credential_cache.py` | NEW | from the source repository |
| `tests/core/test_credential_chain.py` | NEW | from the source repository |
| `tests/core/test_credential_cold_read.py` | NEW | from the source repository |
| `tests/core/test_credential_invalidation.py` | NEW | from the source repository |
| `tests/core/test_credential_source_names.py` | NEW | new in this release |
| `tests/core/test_credential_sources.py` | NEW | new in this release |
| `tests/core/test_credmanager.py` | NEW | from the source repository |
| `tests/core/test_dataset_profiles_vintage.py` | NEW | from the source repository |
| `tests/core/test_dataset_source_core.py` | NEW | from the source repository |
| `tests/core/test_dataset_version_history.py` | NEW | from the source repository |
| `tests/core/test_dataset_version_history_adopted.py` | NEW | split from tests/core/test_dataset_version_history.py |
| `tests/core/test_ef_engine.py` | NEW | new in this release |
| `tests/core/test_ef_factors.py` | NEW | new in this release |
| `tests/core/test_local_version_identity.py` | NEW | original to LUC Analytics |
| `tests/core/test_datasets.py` | NEW | from the source repository |
| `tests/core/test_distribution.py` | NEW | from the source repository |
| `tests/core/test_distribution_build.py` | NEW | split from tests/core/test_distribution.py |
| `tests/core/test_distribution_extract.py` | NEW | split from tests/core/test_distribution.py |
| `tests/core/test_distribution_hydrate.py` | NEW | split from tests/core/test_distribution.py |
| `tests/core/test_engine_float64.py` | NEW | new in this release |
| `tests/core/test_engine_geometry_kind.py` | NEW | new in this release |
| `tests/core/test_engine_memory.py` | NEW | from the source repository |
| `tests/core/test_engine_progress.py` | NEW | from the source repository |
| `tests/core/test_engine_ring_rule.py` | NEW | new in this release |
| `tests/core/test_engine_window.py` | NEW | from the source repository |
| `tests/core/test_footprint.py` | NEW | from the source repository |
| `tests/core/test_gridcells.py` | NEW | from the source repository |
| `tests/core/test_hydrate.py` | NEW | from the source repository |
| `tests/core/test_hydrate_cache_identity.py` | NEW | from the source repository |
| `tests/core/test_hydrate_current_pointer_reconcile.py` | NEW | from the source repository |
| `tests/core/test_masterkey_invalid_api.py` | NEW | from the source repository |
| `tests/core/test_masterkey_os.py` | NEW | from the source repository |
| `tests/core/test_masterkey_os_fallthrough.py` | NEW | from the source repository |
| `tests/core/test_masterkey_os_real_read.py` | NEW | from the source repository |
| `tests/core/test_masterkey_os_safety.py` | NEW | from the source repository |
| `tests/core/test_new_install_wri_default.py` | NEW | new in this release |
| `tests/core/test_requester_pays_probe.py` | NEW | from the source repository |
| `tests/core/test_secretstore.py` | NEW | from the source repository |
| `tests/core/test_single_definitions.py` | NEW | new in this release |
| `tests/core/test_source_confinement.py` | NEW | new in this release |
| `tests/core/test_source_crs_convert.py` | NEW | new in this release |
| `tests/core/test_source_download.py` | NEW | from the source repository |
| `tests/core/test_source_download_update_all_and_stop.py` | NEW | from the source repository |
| `tests/core/test_source_folder_paths.py` | NEW | from the source repository |
| `tests/core/test_source_remote_keys.py` | NEW | new in this release |
| `tests/core/test_source_typed_location_confinement.py` | NEW | new in this release |
| `tests/core/test_sourceconfig.py` | NEW | from the source repository |
| `tests/core/test_tiling_edge_both_axes.py` | NEW | new in this release |
| `tests/core/test_tiling_identity.py` | NEW | from the source repository |
| `tests/core/test_upstream_extra_manifest.py` | NEW | new in this release |
| `tests/core/test_version_identity_review_fixes.py` | NEW | original to LUC Analytics |
| `tests/core/test_versions_date_ordering.py` | NEW | from the source repository |
| `tests/core/test_versions_home.py` | NEW | from the source repository |
| `tests/core/test_viz_status.py` | NEW | from the source repository |
| `tests/core/test_viz_worker.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_carryover.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_cellstate.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_chunk_locks.py` | NEW | new in this release |
| `tests/core/test_vizgrid_clear.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_clear_all.py` | NEW | split from tests/core/test_vizgrid_clear.py |
| `tests/core/test_vizgrid_clear_list_hard.py` | NEW | split from tests/core/test_vizgrid_clear.py |
| `tests/core/test_vizgrid_clear_routes.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_clear_routes_limit.py` | NEW | split from tests/core/test_vizgrid_clear.py |
| `tests/core/test_vizgrid_clear_sizes.py` | NEW | split from tests/core/test_vizgrid_clear.py |
| `tests/core/test_vizgrid_coarse.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_config.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_drain.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_drain_outcomes.py` | NEW | split from tests/core/test_vizgrid_drain.py |
| `tests/core/test_vizgrid_drain_restart.py` | NEW | split from tests/core/test_vizgrid_drain.py |
| `tests/core/test_vizgrid_ensure_crs.py` | NEW | new in this release |
| `tests/core/test_vizgrid_extents.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_facade.py` | NEW | new in this release |
| `tests/core/test_vizgrid_integrity.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_integrity_readback.py` | NEW | split from tests/core/test_vizgrid_integrity.py |
| `tests/core/test_vizgrid_jobs.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_jobs_oracle.py` | NEW | split from tests/core/test_vizgrid_jobs.py |
| `tests/core/test_vizgrid_lattice.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_native.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_provenance.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_readiness.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_repair_queue.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_repair_queue_lost.py` | NEW | split from tests/core/test_vizgrid_repair_queue.py |
| `tests/core/test_vizgrid_retention.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_routes.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_routes_admission.py` | NEW | split from tests/core/test_vizgrid_routes.py |
| `tests/core/test_vizgrid_routes_refusals.py` | NEW | split from tests/core/test_vizgrid_routes.py |
| `tests/core/test_vizgrid_selection.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_sweep.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_wire.py` | NEW | from the source repository |
| `tests/core/test_vizgrid_wire_fixture.py` | NEW | from the source repository |
| `tests/core/test_zarr_fingerprint.py` | NEW | new in this release |
| `tests/core/test_zarr_store.py` | NEW | from the source repository |
| `tests/core/test_zarr_store_inventory.py` | NEW | split from tests/core/test_zarr_store.py |
| `tests/core/test_zarr_store_meter.py` | NEW | from the source repository |
| `tests/core/test_config_light.py` | NEW | new in this release |
| `tests/core/test_hydrate_meter_covers_lazy_reads.py` | NEW | new in this release |
| `tests/core/test_s3_non_list_reads.py` | NEW | new in this release |
| `tests/core/test_vizgrid_eftcl_year.py` | NEW | new in this release |
| `tests/core/test_vizgrid_wire_year_fixture.py` | NEW | new in this release |
| `tests/e2e/**` | NEW | 22 files; from the source repository |
| `tests/fixtures/04_SYN_3857_XY_Area_Centroids.geojson` | NEW | new in this release |
| `tests/fixtures/04_SYN_4326_XY_Area_Centroids.geojson` | NEW | new in this release |
| `tests/fixtures/README.md` | NEW | new in this release |
| `tests/fixtures/analysis_radius_002_km.csv` | NEW | from the source repository |
| `tests/fixtures/api_meta_golden_default.json` | NEW | from the source repository |
| `tests/fixtures/api_meta_golden_nondefault.json` | NEW | from the source repository |
| `tests/fixtures/csv_body_baseline_20261027.json` | NEW | new in this release. The data rows of three synthetic CSV exports, captured by scripts/capture_csv_body_baseline.py on 2026-10-27 (first captured at commit 56d74c1). |
| `tests/fixtures/generate_synthetic_fixtures.py` | NEW | new in this release |
| `tests/fixtures/generate_synthetic_web_fixtures.py` | NEW | new in this release |
| `tests/fixtures/mini.csv` | NEW | from the source repository |
| `tests/fixtures/preserved_unit_absence_functions.json` | NEW | from the source repository |
| `tests/fixtures/vizgrid_wire_v1.json` | NEW | from the source repository |
| `tests/fixtures/vizgrid_wire_year_v1.json` | NEW | new in this release |
| `tests/fixtures/geometry_source/GS_discriminator.csv` | NEW | from the source repository |
| `tests/fixtures/geometry_source/GS_dual_source.csv` | NEW | from the source repository |
| `tests/fixtures/mapped_values/A1_SYN_4326_XY.csv` | NEW | new in this release |
| `tests/fixtures/source_crs/**` | NEW | 10 files; new in this release |
| `tests/fixtures/xlsx/00_SYN_4326_3857_XY_Area_Polygon.csv` | NEW | new in this release |
| `tests/fixtures/xlsx/00_SYN_4326_3857_XY_Area_Polygon.xlsx` | NEW | new in this release |
| `tests/fixtures/xlsx/01_synthetic_fields_XY_Centroid_Polygon.csv` | NEW | new in this release |
| `tests/fixtures/xlsx/01_synthetic_fields_XY_Centroid_Polygon.xlsx` | NEW | new in this release |
| `tests/fixtures/xlsx/A2_SYN_3857_XY_Radius.xlsx` | NEW | new in this release |
| `tests/fixtures/xlsx/A2_SYN_4326_XY_Radius.xlsx` | NEW | new in this release |
| `tests/fixtures/xlsx/N_narrow.xlsx` | NEW | from the source repository |
| `tests/fixtures/xlsx/RC_rowcount_twin.csv` | NEW | from the source repository |
| `tests/fixtures/xlsx/RC_rowcount_twin.xlsx` | NEW | from the source repository |
| `tests/fixtures/xlsx/W_absent.xlsx` | NEW | from the source repository |
| `tests/fixtures/xlsx/W_forged.xlsx` | NEW | from the source repository |
| `tests/fixtures/xlsx/W_header_only.xlsx` | NEW | from the source repository |
| `tests/fixtures/xlsx/W_honest.xlsx` | NEW | from the source repository |
| `tests/fixtures/xlsx/W_late.xlsx` | NEW | from the source repository |
| `tests/fixtures/xlsx/W_positional.xlsx` | NEW | from the source repository |
| `tests/fixtures/xlsx/generate_width_bound_fixtures.py` | NEW | from the source repository |
| `tests/ingest/__init__.py` | NEW | new in this release |
| `tests/install/fake_docker.py` | NEW | new in this release |
| `tests/fixtures/first-analysis-SYN.geojson` | NEW | new in this release. A one-hectare polygon around the point at 5.160624, -75.777979 that `tests/api/test_api_geometry_s3.py` uses for the geometry analysis. |
| `tests/install/run_install_tests.ps1` | NEW | new in this release |
| `tests/install/run_install_tests.sh` | NEW | new in this release |
| `tests/ingest/test_aoi_units_conformance.py` | NEW | from the source repository |
| `tests/ingest/test_crs_provenance_characterization.py` | NEW | from the source repository |
| `tests/ingest/test_ef_commit_inputs.py` | NEW | new in this release |
| `tests/ingest/test_ef_halted_pass_not_complete.py` | NEW | new in this release |
| `tests/ingest/test_ef_parse_yield_limits.py` | NEW | new in this release |
| `tests/ingest/test_field_map_api_override.py` | NEW | from the source repository |
| `tests/ingest/test_field_map_intrinsic_formats.py` | NEW | from the source repository |
| `tests/ingest/test_field_map_override.py` | NEW | from the source repository |
| `tests/ingest/test_field_map_single_owner.py` | NEW | from the source repository |
| `tests/ingest/test_field_map_sizing_linkage.py` | NEW | from the source repository |
| `tests/ingest/test_format_conformance.py` | NEW | new in this release |
| `tests/ingest/test_geometry_build.py` | NEW | from the source repository |
| `tests/ingest/test_geometry_source_carrier.py` | NEW | from the source repository |
| `tests/ingest/test_geometry_source_choice.py` | NEW | new in this release |
| `tests/ingest/test_geometry_source_suppression_table.py` | NEW | from the source repository |
| `tests/ingest/test_ingest.py` | NEW | from the source repository |
| `tests/ingest/test_ingest_contract.py` | NEW | from the source repository |
| `tests/ingest/test_ingest_contract_kml.py` | NEW | split from tests/ingest/test_ingest.py |
| `tests/ingest/test_ingest_e2e.py` | NEW | from the source repository |
| `tests/ingest/test_ingest_s3_sizing.py` | NEW | from the source repository |
| `tests/ingest/test_ingest_self_intersection.py` | NEW | new in this release |
| `tests/ingest/test_ingest_validators.py` | NEW | from the source repository |
| `tests/ingest/test_ingest_xlsx.py` | NEW | from the source repository |
| `tests/ingest/test_job_gate.py` | NEW | new in this release |
| `tests/ingest/test_jobstore_recovery.py` | NEW | new in this release |
| `tests/ingest/test_mapped_values_match_source.py` | NEW | from the source repository |
| `tests/ingest/test_point_declaration_partial_characterization.py` | NEW | from the source repository |
| `tests/ingest/test_rerun_and_s3_metering.py` | NEW | from the source repository |
| `tests/ingest/test_rerun_in_place.py` | NEW | from the source repository |
| `tests/ingest/test_rerun_in_place_failures.py` | NEW | split from tests/ingest/test_rerun_in_place.py |
| `tests/ingest/test_rerun_name.py` | NEW | from the source repository |
| `tests/ingest/test_rerun_placeholder_recovery.py` | NEW | new in this release |
| `tests/ingest/test_size_suggestion.py` | NEW | from the source repository |
| `tests/ingest/test_source_crs_reproject.py` | NEW | from the source repository |
| `tests/ingest/test_upload_jobstore.py` | NEW | from the source repository |
| `tests/ingest/test_validator_error.py` | NEW | new in this release |
| `tests/ingest/test_zip_extraction.py` | NEW | new in this release |
| `tests/repo/__init__.py` | NEW | new in this release |
| `tests/repo/test_american_english_messages.py` | NEW | from the source repository |
| `tests/repo/test_check_dco.py` | NEW | new in this release |
| `tests/repo/test_check_lock_sync.py` | NEW | from the source repository |
| `tests/repo/test_container_health_and_seed.py` | NEW | new in this release |
| `tests/repo/test_docker_build.py` | NEW | from the source repository |
| `tests/repo/test_dockerfile_thin.py` | NEW | from the source repository |
| `tests/repo/test_dockerfile_web_imports.py` | NEW | new in this release |
| `tests/repo/test_e2e_run_exit_codes.py` | NEW | from the source repository |
| `tests/repo/test_entrypoint.py` | NEW | from the source repository |
| `tests/repo/test_gitleaks_allowlist.py` | NEW | new in this release |
| `tests/repo/test_guide_heading_parity.py` | NEW | new in this release |
| `tests/repo/test_image_hygiene.py` | NEW | from the source repository |
| `tests/repo/test_install_scripts.py` | NEW | new in this release |
| `tests/repo/test_installer_hashes.py` | NEW | new in this release |
| `tests/repo/test_lock_split.py` | NEW | new in this release |
| `tests/repo/test_maps_bundle.py` | NEW | from the source repository |
| `tests/repo/test_maps_gitleaks.py` | NEW | from the source repository |
| `tests/repo/test_neutral_language.py` | NEW | from the source repository |
| `tests/repo/test_no_endorsement_claims.py` | NEW | new in this release |
| `tests/repo/test_no_hardcoded_years.py` | NEW | from the source repository |
| `tests/repo/test_no_hippocratic_refs.py` | NEW | from the source repository |
| `tests/repo/test_no_build_traces.py` | NEW | new in this release |
| `tests/repo/test_no_real_keys_tracked.py` | NEW | from the source repository |
| `tests/repo/test_oss_notices.py` | NEW | from the source repository |
| `tests/repo/test_provenance_complete.py` | NEW | new in this release |
| `tests/repo/test_publish_check.py` | NEW | written for the publication check (owner 2026-12-03) |
| `tests/repo/test_runtime_data_isolation.py` | NEW | new in this release |
| `tests/repo/test_structural_check_suite.py` | NEW | from the source repository |
| `tests/repo/test_verify_image_first_analysis.py` | NEW | new in this release. Drives the image check with stubbed docker and curl commands. |
| `tests/repo/test_version_sync.py` | NEW | new in this release |
| `tests/repo/test_wri_alignment_record.py` | NEW | new in this release. Checks the alignment record and its pointers. |
| `tests/results/__init__.py` | NEW | new in this release |
| `tests/results/test_aggregate_excluded_disclosure.py` | NEW | new in this release |
| `tests/results/test_alert_date_range_gate.py` | NEW | from the source repository |
| `tests/results/test_area_reconciliation.py` | NEW | from the source repository |
| `tests/results/test_attribution.py` | NEW | new in this release |
| `tests/results/test_bridge.py` | NEW | from the source repository |
| `tests/results/test_bridge_centroid.py` | NEW | new in this release |
| `tests/results/test_bridge_seed_consolidation.py` | NEW | from the source repository |
| `tests/results/test_csv_comment_cells.py` | NEW | new in this release |
| `tests/results/test_csv_comment_quoting.py` | NEW | new in this release |
| `tests/results/test_csv_dialect.py` | NEW | new in this release |
| `tests/results/test_csv_machine_header.py` | NEW | new in this release |
| `tests/results/test_csv_stamp_shapes.py` | NEW | new in this release |
| `tests/results/test_csv_legacy_vintage.py` | NEW | new in this release |
| `tests/results/test_csv_version_stamp.py` | NEW | new in this release |
| `tests/results/test_custom_window_display_integrity.py` | NEW | from the source repository |
| `tests/results/test_custom_window_display_integrity_location.py` | NEW | split from tests/results/test_custom_window_display_integrity.py |
| `tests/results/test_detail_export_chokepoint.py` | NEW | from the source repository |
| `tests/results/test_display_db_connect_clash.py` | NEW | from the source repository |
| `tests/results/test_display_db_single_configuration.py` | NEW | from the source repository |
| `tests/results/test_display_integrity_backend.py` | NEW | from the source repository |
| `tests/results/test_dominant_driver_key.py` | NEW | from the source repository |
| `tests/results/test_dominant_driver_key_none_safety.py` | NEW | from the source repository |
| `tests/results/test_drivers.py` | NEW | from the source repository |
| `tests/results/test_ef_storage.py` | NEW | new in this release |
| `tests/results/test_errcode_projection.py` | NEW | from the source repository |
| `tests/results/test_error_codes_multi.py` | NEW | new in this release |
| `tests/repo/test_error_code_registry.py` | NEW | new in this release |
| `tests/results/test_export_builder.py` | NEW | from the source repository |
| `tests/results/test_export_csv_path.py` | NEW | new in this release |
| `tests/results/test_export_error_code_columns.py` | NEW | from the source repository |
| `tests/results/test_export_error_numbers.py` | NEW | new in this release |
| `tests/results/test_export_gate.py` | NEW | from the source repository |
| `tests/results/test_export_gate_pending.py` | NEW | new in this release |
| `tests/results/test_export_gate_positive_control.py` | NEW | from the source repository |
| `tests/results/test_export_gate_scope.py` | NEW | new in this release |
| `tests/results/test_identity_reference_list.py` | NEW | new in this release |
| `tests/results/test_integrity_gate.py` | NEW | new in this release |
| `tests/results/test_list_completeness.py` | NEW | from the source repository |
| `tests/results/test_list_csv_localized_explanation.py` | NEW | new in this release |
| `tests/results/test_list_run_timing.py` | NEW | from the source repository |
| `tests/results/test_post2020_state_source.py` | NEW | from the source repository |
| `tests/results/test_queries.py` | NEW | from the source repository |
| `tests/results/test_rename_ef_name.py` | NEW | new in this release |
| `tests/results/test_schema.py` | NEW | from the source repository |
| `tests/results/test_schema_migration.py` | NEW | new in this release |
| `tests/results/test_seed.py` | NEW | from the source repository |
| `tests/results/test_startup_migration_run_history.py` | NEW | from the source repository |
| `tests/results/test_startup_migration_run_timing.py` | NEW | from the source repository |
| `tests/results/test_viz_failure_reason_gate.py` | NEW | from the source repository |
| `tests/results/test_viz_failure_reason_vocabulary.py` | NEW | from the source repository |
| `tests/results/test_window_module.py` | NEW | from the source repository |
| `tests/smoke/**` | NEW | 4 files; from the source repository |
| `tests/structural_checks/__init__.py` | NEW | from the source repository |
| `tests/structural_checks/harness.py` | NEW | from the source repository |
| `third_party/gnw-self-hosted-monitoring/LICENSE` | WRI-ORIGINAL | new in this release. WRI's copy of the Apache License 2.0 for its scripts. |
| `third_party/gnw-self-hosted-monitoring/README.md` | NEW | new in this release |
| `third_party/gnw-self-hosted-monitoring/hash_zarr.py` | WRI-ORIGINAL | new in this release. Verbatim copy of WRI's hash_zarr.py (commit 190b4633). |
| `third_party/gnw-self-hosted-monitoring/manifests/post2020-manifest.json` | WRI-ORIGINAL | new in this release. Verbatim copy of WRI's post2020-manifest.json (commit 190b4633). |
| `web/eslint.config.js` | NEW | new in this release |
| `web/index.html` | NEW | from the source repository |
| `web/package-lock.json` | NEW | from the source repository |
| `web/package.json` | NEW | from the source repository |
| `web/src/api/endpoints.yieldImport.test.ts` | NEW | new in this release |
| `web/src/components/AllLocationsMapButton.jump.test.tsx` | NEW | new in this release |
| `web/src/components/CredentialNameEditor.tsx` | NEW | new in this release |
| `web/src/components/CredentialSourceGroup.test.tsx` | NEW | new in this release |
| `web/src/components/CredentialSourceGroup.tsx` | NEW | new in this release |
| `web/src/components/CredentialSources.locales.test.tsx` | NEW | new in this release |
| `web/src/components/EfTab.map.test.tsx` | NEW | new in this release |
| `web/src/components/FloatingHint.touch.test.tsx` | NEW | new in this release |
| `web/src/components/ImportYieldsDialog.test.tsx` | NEW | new in this release |
| `web/src/components/ImportYieldsDialog.tsx` | NEW | new in this release. The Lists "Import yields" dialog. |
| `web/src/components/ListsTable.addEfMenu.test.tsx` | NEW | new in this release |
| `web/src/components/LocationDetailDrawer.noEfLayer.test.tsx` | NEW | new in this release |
| `web/src/components/LocationDetailDrawer.mapGroup.test.tsx` | NEW | new in this release |
| `web/src/components/LocationDetailDrawer.mapGroup.ts` | NEW | new in this release |
| `web/src/components/MachineTranslationNotice.test.tsx` | NEW | new in this release |
| `web/src/components/MachineTranslationNotice.tsx` | NEW | new in this release |
| `web/src/components/MapKeyTemplateBar.folder.test.tsx` | NEW | new in this release |
| `web/src/components/MapLayers.readout.drag.test.tsx` | NEW | new in this release |
| `web/src/components/MapTimeFilterBar.efLookback.test.tsx` | NEW | new in this release |
| `web/src/components/MapView.efLookback.ts` | NEW | new in this release |
| `web/src/components/MapView.identifyJump.test.tsx` | NEW | new in this release |
| `web/src/components/MapView.mapGroup.test.tsx` | NEW | new in this release |
| `web/src/components/RerunDialog.addEf.test.tsx` | NEW | new in this release |
| `web/src/hooks/useAllLocationsJump.test.tsx` | NEW | new in this release |
| `web/src/hooks/useAllLocationsJump.ts` | NEW | new in this release |
| `web/src/hooks/useVizgridMap.efLookback.test.tsx` | NEW | new in this release |
| `web/src/hooks/useVizgridMap.readinessEf.test.tsx` | NEW | new in this release |
| `web/src/lib/aggregateRow.ts` | NEW | new in this release |
| `web/src/lib/applyConfiguration.ts` | NEW | new in this release |
| `web/src/lib/compositeGrid.share.test.ts` | NEW | new in this release |
| `web/src/lib/credentialSources.ts` | NEW | new in this release |
| `web/src/lib/efLookback.test.ts` | NEW | new in this release |
| `web/src/lib/efLookback.ts` | NEW | new in this release |
| `web/src/lib/groupState.test.ts` | NEW | new in this release |
| `web/src/lib/groupState.ts` | NEW | new in this release |
| `web/src/lib/configurationDrift.test.ts` | NEW | new in this release |
| `web/src/lib/configurationDrift.ts` | NEW | new in this release |
| `web/src/lib/mapKeyTemplateSave.test.ts` | NEW | new in this release |
| `web/src/lib/mapKeyTemplateSave.ts` | NEW | new in this release |
| `web/src/lib/prefsChange.ts` | NEW | new in this release |
| `web/src/lib/layerRegistry.efOption.test.ts` | NEW | new in this release |
| `web/src/lib/mapKeyTemplateSections.test.ts` | NEW | new in this release |
| `web/src/lib/mapKeyTemplateSections.ts` | NEW | new in this release |
| `web/src/lib/prefs.activeTemplateGroup.test.ts` | NEW | new in this release |
| `web/src/lib/vizgridWire.efBands.test.ts` | NEW | new in this release |
| `web/src/lib/vizgridWire.share.test.ts` | NEW | new in this release |
| `web/src/test/americanEnglish.test.ts` | NEW | new in this release |
| `web/src/test/credentialSources.testSupport.ts` | NEW | new in this release |
| `web/src/test/mapConfigurationServer.ts` | NEW | new in this release |
| `web/tsconfig.json` | NEW | from the source repository |
| `web/tsconfig.node.json` | NEW | from the source repository |
| `web/vite.config.ts` | NEW | from the source repository |
| `web/vitest.browser.config.ts` | NEW | from the source repository |
| `web/vitest.config.ts` | NEW | from the source repository |
| `web/scripts/**` | NEW | 5 files; from the source repository |
| `web/src/App.deepLink.test.tsx` | NEW | new in this release |
| `web/src/App.errorBoundary.test.tsx` | NEW | new in this release |
| `web/src/App.noDemoBanner.test.tsx` | NEW | from the source repository |
| `web/src/App.tsx` | NEW | from the source repository |
| `web/src/main.tsx` | NEW | from the source repository |
| `web/src/vite-env.d.ts` | NEW | from the source repository |
| `web/src/api/attribution.ts` | NEW | new in this release |
| `web/src/api/client.apiErrorFrom.test.ts` | NEW | new in this release |
| `web/src/api/client.ts` | NEW | from the source repository |
| `web/src/api/endpoints.efLocation.test.ts` | NEW | new in this release |
| `web/src/api/endpoints.sourceCrs.test.ts` | NEW | from the source repository |
| `web/src/api/endpoints.ts` | NEW | from the source repository |
| `web/src/api/endpoints.viz.test.ts` | NEW | from the source repository |
| `web/src/api/endpointsMapData.ts` | NEW | new in this release |
| `web/src/api/endpointsSettings.ts` | NEW | new in this release |
| `web/src/api/help.ts` | NEW | new in this release |
| `web/src/api/endpoints.analysesEf.test.ts` | NEW | new in this release |
| `web/src/components/AggregateExcludedChip.tsx` | NEW | new in this release |
| `web/src/components/AlertsTab.scope.test.tsx` | NEW | from the source repository |
| `web/src/components/AlertsTab.test.tsx` | NEW | from the source repository |
| `web/src/components/AlertsTab.tsx` | NEW | from the source repository |
| `web/src/components/AlertsTab.pagination.test.tsx` | NEW | written for the list-page pagination (operator 2026-10-28) |
| `web/src/components/AlertsWindowChip.test.tsx` | NEW | from the source repository |
| `web/src/components/AlertsWindowChip.tsx` | NEW | from the source repository |
| `web/src/components/AllLocationsMapButton.overlay.test.tsx` | NEW | from the source repository |
| `web/src/components/AllLocationsMapButton.test.tsx` | NEW | from the source repository |
| `web/src/components/AllLocationsMapButton.tsx` | NEW | from the source repository |
| `web/src/components/AnalysisLayersToggle.layout.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/AnalysisLayersToggleChip.layout.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/AnalysisLayersToggleChip.layout.browser.testSupport.tsx` | NEW | split from web/src/components/AnalysisLayersToggleChip.tsx |
| `web/src/components/AnalysisLayersToggleChip.layout.laneGaps.browser.test.tsx` | NEW | split from web/src/components/AnalysisLayersToggleChip.tsx |
| `web/src/components/AnalysisLayersToggleChip.layout.neverFold.browser.test.tsx` | NEW | split from web/src/components/AnalysisLayersToggleChip.tsx |
| `web/src/components/AnalysisLayersToggleChip.layout.panel.browser.test.tsx` | NEW | split from web/src/components/AnalysisLayersToggleChip.tsx |
| `web/src/components/AnalysisLayersToggleChip.tsx` | NEW | from the source repository |
| `web/src/components/AppShell.test.tsx` | NEW | from the source repository |
| `web/src/components/AppShell.tsx` | NEW | from the source repository |
| `web/src/components/AreaReconciliationMark.test.tsx` | NEW | from the source repository |
| `web/src/components/AreaReconciliationMark.tsx` | NEW | from the source repository |
| `web/src/components/AttributionHeightWatcher.tsx` | NEW | from the source repository |
| `web/src/components/AwsCredentialCard.tsx` | NEW | from the source repository |
| `web/src/components/BasemapSelector.test.tsx` | NEW | from the source repository |
| `web/src/components/BasemapSelector.tsx` | NEW | from the source repository |
| `web/src/components/CellDetailChip.layout.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/CellDetailChip.test.tsx` | NEW | from the source repository |
| `web/src/components/CellDetailChip.tsx` | NEW | from the source repository |
| `web/src/components/CredentialsPanel.test.tsx` | NEW | from the source repository |
| `web/src/components/CredentialsPanel.tsx` | NEW | from the source repository |
| `web/src/components/DataPrivacyNotice.tsx` | NEW | new in this release |
| `web/src/components/DataSourcesFooter.test.tsx` | NEW | new in this release |
| `web/src/components/DataSourcesFooter.tsx` | NEW | new in this release |
| `web/src/components/DataTable.test.tsx` | NEW | from the source repository |
| `web/src/components/DataTable.tsx` | NEW | from the source repository |
| `web/src/components/DatasetProfileBar.latestGrid.test.tsx` | NEW | new in this release |
| `web/src/components/DatasetProfileBar.test.tsx` | NEW | from the source repository |
| `web/src/components/DatasetProfileBar.tsx` | NEW | from the source repository |
| `web/src/components/DatasetSourceCard.tsx` | NEW | from the source repository |
| `web/src/components/DatasetStatusGrid.layout.test.tsx` | NEW | new in this release |
| `web/src/components/DatasetStatusGrid.tsx` | NEW | new in this release |
| `web/src/components/DirectoryPicker.tsx` | NEW | from the source repository |
| `web/src/components/DisclosureToggle.tsx` | NEW | from the source repository |
| `web/src/components/ErrorBoundary.mapSurfaces.test.tsx` | NEW | new in this release |
| `web/src/components/ErrorBoundary.tsx` | NEW | new in this release |
| `web/src/components/FieldMapSurface.geomSource.test.tsx` | NEW | from the source repository |
| `web/src/components/FieldMapSurface.intrinsicEmpty.test.tsx` | NEW | from the source repository |
| `web/src/components/FieldMapSurface.test.tsx` | NEW | from the source repository |
| `web/src/components/FieldMapSurface.tsx` | NEW | from the source repository |
| `web/src/components/FormatToggle.summaryRetention.test.tsx` | NEW | from the source repository |
| `web/src/components/FormatToggle.test.tsx` | NEW | from the source repository |
| `web/src/components/FormatToggle.tsx` | NEW | from the source repository |
| `web/src/components/GuidePage.test.tsx` | NEW | new in this release |
| `web/src/components/GuidePage.tsx` | NEW | new in this release |
| `web/src/components/HelpDialogs.tsx` | NEW | new in this release |
| `web/src/components/HelpInstallCommand.tsx` | NEW | new in this release |
| `web/src/components/HelpMenu.test.tsx` | NEW | new in this release |
| `web/src/components/HelpMenu.tsx` | NEW | new in this release |
| `web/src/components/ImageryPeriodPrompt.tsx` | NEW | from the source repository |
| `web/src/components/InfoChip.test.tsx` | NEW | from the source repository |
| `web/src/components/InfoChip.tsx` | NEW | from the source repository |
| `web/src/components/LanguageSelector.test.tsx` | NEW | from the source repository |
| `web/src/components/LanguageSelector.tsx` | NEW | from the source repository |
| `web/src/components/LegalPage.tsx` | NEW | new in this release |
| `web/src/components/ListsTable.rename.test.tsx` | NEW | from the source repository |
| `web/src/components/ListsTable.statusChip.test.tsx` | NEW | from the source repository |
| `web/src/components/ListsTable.test.tsx` | NEW | from the source repository |
| `web/src/components/ListsTable.tsx` | NEW | from the source repository |
| `web/src/components/ListTableFilterBar.tsx` | NEW | written for the list-page pagination (operator 2026-10-28) |
| `web/src/components/LocationBoundaryMap.cellDetail.test.tsx` | NEW | from the source repository |
| `web/src/components/LocationBoundaryMap.readinessGate.test.tsx` | NEW | from the source repository |
| `web/src/components/LocationBoundaryMap.tsx` | NEW | from the source repository |
| `web/src/components/LocationDetailDrawer.alertsScope.test.tsx` | NEW | from the source repository |
| `web/src/components/LocationDetailDrawer.clear.test.tsx` | NEW | from the source repository |
| `web/src/components/LocationDetailDrawer.detailsDialog.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/LocationDetailDrawer.downloadActions.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/LocationDetailDrawer.downloadActions.test.tsx` | NEW | from the source repository |
| `web/src/components/LocationDetailDrawer.exportRefusal.test.tsx` | NEW | from the source repository |
| `web/src/components/LocationDetailDrawer.header.order.test.tsx` | NEW | original to LUC Analytics |
| `web/src/components/LocationDetailDrawer.header.tsx` | NEW | split from web/src/components/LocationDetailDrawer.tsx |
| `web/src/components/LocationDetailDrawer.mapSlot.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/LocationDetailDrawer.pdfExport.test.tsx` | NEW | from the source repository |
| `web/src/components/LocationDetailDrawer.readiness.ts` | NEW | split from web/src/components/LocationDetailDrawer.tsx |
| `web/src/components/LocationDetailDrawer.readinessSeam.test.tsx` | NEW | from the source repository |
| `web/src/components/LocationDetailDrawer.sections.tsx` | NEW | split from web/src/components/LocationDetailDrawer.tsx |
| `web/src/components/LocationDetailDrawer.staleness.test.tsx` | NEW | from the source repository |
| `web/src/components/LocationDetailDrawer.test.tsx` | NEW | from the source repository |
| `web/src/components/LocationDetailDrawer.tsx` | NEW | from the source repository |
| `web/src/components/LocationDetailDrawer.vizgrid.test.tsx` | NEW | from the source repository |
| `web/src/components/LocationDetailDrawer.vizgrid.ts` | NEW | split from web/src/components/LocationDetailDrawer.tsx |
| `web/src/components/LocationMapSurface.capture.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/LocationMapSurface.capture.browser.testSupport.tsx` | NEW | split from web/src/components/LocationMapSurface.tsx |
| `web/src/components/LocationMapSurface.capture.colours.browser.test.tsx` | NEW | split from web/src/components/LocationMapSurface.tsx |
| `web/src/components/LocationMapSurface.tsx` | NEW | from the source repository |
| `web/src/components/LocationScopeLift.test.tsx` | NEW | from the source repository |
| `web/src/components/LossYearRangeSelector.test.tsx` | NEW | from the source repository |
| `web/src/components/LossYearRangeSelector.tsx` | NEW | from the source repository |
| `web/src/components/LossYearsSelector.test.tsx` | NEW | from the source repository |
| `web/src/components/LossYearsSelector.tsx` | NEW | from the source repository |
| `web/src/components/MainMapView.test.tsx` | NEW | from the source repository |
| `web/src/components/MainMapView.tsx` | NEW | from the source repository |
| `web/src/components/MapClearDialog.topmost.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/MapClearDialog.tsx` | NEW | from the source repository |
| `web/src/components/MapClearPanel.test.tsx` | NEW | from the source repository |
| `web/src/components/MapClearPanel.tsx` | NEW | from the source repository |
| `web/src/components/MapDateRangeChip.test.tsx` | NEW | from the source repository |
| `web/src/components/MapDateRangeChip.tsx` | NEW | from the source repository |
| `web/src/components/MapKey.confidence.test.tsx` | NEW | split from web/src/components/MapKey.tsx |
| `web/src/components/MapKey.layout.test.tsx` | NEW | split from web/src/components/MapKey.tsx |
| `web/src/components/MapKey.legendSamples.test.tsx` | NEW | from the source repository |
| `web/src/components/MapKey.legendWidth.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/MapKey.opacityEntry.test.tsx` | NEW | from the source repository |
| `web/src/components/MapKey.style.test.tsx` | NEW | from the source repository |
| `web/src/components/MapKey.template.mapLayers.test.tsx` | NEW | split from web/src/components/MapKey.tsx |
| `web/src/components/MapKey.template.registry.test.tsx` | NEW | split from web/src/components/MapKey.tsx |
| `web/src/components/MapKey.template.test.tsx` | NEW | from the source repository |
| `web/src/components/MapKey.template.testSupport.tsx` | NEW | split from web/src/components/MapKey.tsx |
| `web/src/components/MapKey.test.tsx` | NEW | from the source repository |
| `web/src/components/MapKey.testSupport.tsx` | NEW | split from web/src/components/MapKey.tsx |
| `web/src/components/MapKey.tsx` | NEW | from the source repository |
| `web/src/components/MapKey.vizgrid.test.tsx` | NEW | from the source repository |
| `web/src/components/MapKeyTemplateBar.tsx` | NEW | from the source repository |
| `web/src/components/MapLayers.capture.ts` | NEW | split from web/src/components/MapLayers.tsx |
| `web/src/components/MapLayers.disclosures.ts` | NEW | split from web/src/components/MapLayers.tsx |
| `web/src/components/MapLayers.factor1Paint.test.ts` | NEW | from the source repository |
| `web/src/components/MapLayers.paint.ts` | NEW | split from web/src/components/MapLayers.tsx |
| `web/src/components/MapLayers.panes.ts` | NEW | split from web/src/components/MapLayers.tsx |
| `web/src/components/MapLayers.readout.ts` | NEW | split from web/src/components/MapLayers.tsx |
| `web/src/components/MapLayers.state.ts` | NEW | split from web/src/components/MapLayers.tsx |
| `web/src/components/MapLayers.subPixelDisclosure.test.tsx` | NEW | from the source repository |
| `web/src/components/MapLayers.substitutedDisclosure.test.tsx` | NEW | from the source repository |
| `web/src/components/MapLayers.test.tsx` | NEW | from the source repository |
| `web/src/components/MapLayers.tsx` | NEW | from the source repository |
| `web/src/components/MapLayers.types.ts` | NEW | split from web/src/components/MapLayers.tsx |
| `web/src/components/MapLayers.vizgrid.readout.test.tsx` | NEW | from the source repository |
| `web/src/components/MapLayers.vizgrid.test.tsx` | NEW | from the source repository |
| `web/src/components/MapRail.tsx` | NEW | from the source repository |
| `web/src/components/MapSurfaceShell.test.tsx` | NEW | from the source repository |
| `web/src/components/MapSurfaceShell.tsx` | NEW | from the source repository |
| `web/src/components/MapSwipe.tsx` | NEW | from the source repository |
| `web/src/components/MapTimeFilterBar.test.tsx` | NEW | from the source repository |
| `web/src/components/MapTimeFilterBar.tsx` | NEW | from the source repository |
| `web/src/components/MapView.basemap.ts` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.basemapNotice.test.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.basemapSheet.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.centroidFallback.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.chipSheets.test.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.chromeSwitches.test.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.gridStatus.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.handlers.ts` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.helpers.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.hooks.ts` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.identify.test.tsx` | NEW | from the source repository |
| `web/src/components/MapView.imageryState.ts` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.imagerySwipe.test.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.locationLoad.ts` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.locationView.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.mapsConfig.ts` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.overlayBody.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.overlayData.ts` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.overlayScope.test.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.sheetPortal.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.test.tsx` | NEW | from the source repository |
| `web/src/components/MapView.testSupport.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.tileStatus.ts` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.timeFilters.test.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.tsx` | NEW | from the source repository |
| `web/src/components/MapView.types.ts` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.vizgrid.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/MapView.vizgrid.browser.testSupport.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.vizgrid.chips.browser.test.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.vizgrid.coarseTier.browser.test.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.vizgrid.datasets.test.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.vizgrid.forcedState.test.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.vizgrid.maxResolution.test.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.vizgrid.noMaxClaim.test.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.vizgrid.test.tsx` | NEW | from the source repository |
| `web/src/components/MapView.vizgrid.testSupport.tsx` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MapView.vizgridNotice.ts` | NEW | split from web/src/components/MapView.tsx |
| `web/src/components/MarkdownView.tsx` | NEW | new in this release |
| `web/src/components/NewListShell.areaRadius.test.tsx` | NEW | split from web/src/components/NewListShell.tsx |
| `web/src/components/NewListShell.crsEffects.test.tsx` | NEW | from the source repository |
| `web/src/components/NewListShell.derive.ts` | NEW | split from web/src/components/NewListShell.tsx |
| `web/src/components/NewListShell.errorDetail.i18n.test.tsx` | NEW | from the source repository |
| `web/src/components/NewListShell.fileRoundTrip.test.tsx` | NEW | from the source repository |
| `web/src/components/NewListShell.inspectFailure.test.tsx` | NEW | from the source repository |
| `web/src/components/NewListShell.intrinsicFormats.test.tsx` | NEW | from the source repository |
| `web/src/components/NewListShell.listCheck.test.tsx` | NEW | new in this release. The new list's WRI list-check cost and refusal. |
| `web/src/components/NewListShell.manual.test.tsx` | NEW | from the source repository |
| `web/src/components/NewListShell.manualBlock.tsx` | NEW | split from web/src/components/NewListShell.tsx |
| `web/src/components/NewListShell.manualFieldMap.test.tsx` | NEW | split from web/src/components/NewListShell.tsx |
| `web/src/components/NewListShell.manualJobError.test.tsx` | NEW | written for the manual job-failure surface |
| `web/src/components/NewListShell.manualValidation.ts` | NEW | split from web/src/components/NewListShell.tsx |
| `web/src/components/NewListShell.pollOnceJoin.test.tsx` | NEW | from the source repository |
| `web/src/components/NewListShell.sizePanels.tsx` | NEW | split from web/src/components/NewListShell.tsx |
| `web/src/components/NewListShell.sizing.test.tsx` | NEW | split from web/src/components/NewListShell.tsx |
| `web/src/components/NewListShell.sizing.tsx` | NEW | split from web/src/components/NewListShell.tsx |
| `web/src/components/NewListShell.sizingEffects.ts` | NEW | split from web/src/components/NewListShell.tsx |
| `web/src/components/NewListShell.sourceCrs.test.tsx` | NEW | from the source repository |
| `web/src/components/NewListShell.state.test.tsx` | NEW | from the source repository |
| `web/src/components/NewListShell.supersededMismatch.test.tsx` | NEW | from the source repository |
| `web/src/components/NewListShell.test.tsx` | NEW | from the source repository |
| `web/src/components/NewListShell.testSupport.tsx` | NEW | split from web/src/components/NewListShell.tsx |
| `web/src/components/NewListShell.tsx` | NEW | from the source repository |
| `web/src/components/NewListShell.uploadJob.ts` | NEW | split from web/src/components/NewListShell.tsx |
| `web/src/components/NewListShell.views.tsx` | NEW | split from web/src/components/NewListShell.tsx |
| `web/src/components/OverlayMapView.identify.test.tsx` | NEW | from the source repository |
| `web/src/components/OverlayMapView.test.tsx` | NEW | from the source repository |
| `web/src/components/OverlayMapView.tsx` | NEW | from the source repository |
| `web/src/components/PdfReportButton.attribution.test.tsx` | NEW | split from web/src/components/PdfReportButton.tsx |
| `web/src/components/PdfReportButton.ef.test.tsx` | NEW | new in this release |
| `web/src/components/PdfReportButton.reportDate.test.ts` | NEW | original to LUC Analytics |
| `web/src/components/PdfReportButton.resolutionLine.test.tsx` | NEW | from the source repository |
| `web/src/components/PdfReportButton.test.tsx` | NEW | from the source repository |
| `web/src/components/PdfReportButton.tsx` | NEW | from the source repository |
| `web/src/components/PixelScaleReadout.test.tsx` | NEW | from the source repository |
| `web/src/components/PixelScaleReadout.tsx` | NEW | from the source repository |
| `web/src/components/PostTab.scope.test.tsx` | NEW | from the source repository |
| `web/src/components/PostTab.test.tsx` | NEW | from the source repository |
| `web/src/components/PostTab.tsx` | NEW | from the source repository |
| `web/src/components/PostTab.pagination.test.tsx` | NEW | written for the list-page pagination (operator 2026-10-28) |
| `web/src/components/RadioOption.tsx` | NEW | from the source repository |
| `web/src/components/RefusalNotice.test.tsx` | NEW | from the source repository |
| `web/src/components/RefusalNotice.tsx` | NEW | from the source repository |
| `web/src/components/RerunDialog.carryover.test.tsx` | NEW | from the source repository |
| `web/src/components/RerunDialog.datelessName.test.tsx` | NEW | from the source repository |
| `web/src/components/RerunDialog.inPlaceChoice.test.tsx` | NEW | from the source repository |
| `web/src/components/RerunDialog.latestGrid.test.tsx` | NEW | new in this release |
| `web/src/components/RerunDialog.listCheck.test.tsx` | NEW | new in this release |
| `web/src/components/RerunDialog.radioOptions.test.tsx` | NEW | from the source repository |
| `web/src/components/RerunDialog.runAgain.test.tsx` | NEW | from the source repository |
| `web/src/components/RerunDialog.tsx` | NEW | from the source repository |
| `web/src/components/RunSetupNotice.test.tsx` | NEW | new in this release |
| `web/src/components/RunSetupNotice.tsx` | NEW | new in this release |
| `web/src/components/ResultsShell.cache.test.tsx` | NEW | from the source repository |
| `web/src/components/ResultsShell.inPlaceUpdate.test.tsx` | NEW | from the source repository |
| `web/src/components/ResultsShell.measuredReads.test.tsx` | NEW | from the source repository |
| `web/src/components/ResultsShell.processingTime.test.tsx` | NEW | from the source repository |
| `web/src/components/ResultsShell.revisit.test.tsx` | NEW | from the source repository |
| `web/src/components/ResultsShell.runAgainButton.test.tsx` | NEW | from the source repository |
| `web/src/components/ResultsShell.statusColourAndRunAgain.layout.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/ResultsShell.test.tsx` | NEW | from the source repository |
| `web/src/components/ResultsShell.tsx` | NEW | from the source repository |
| `web/src/components/ResultsTabs.errorLabel.test.tsx` | NEW | from the source repository |
| `web/src/components/ResultsTabs.excludedNote.test.tsx` | NEW | new in this release |
| `web/src/components/ResumeUploadBanner.test.tsx` | NEW | from the source repository |
| `web/src/components/ResumeUploadBanner.tsx` | NEW | from the source repository |
| `web/src/components/RowActions.tsx` | NEW | from the source repository |
| `web/src/components/RowMenu.place.test.tsx` | NEW | written for the row-menu portal and viewport placement (operator 2026-10-28) |
| `web/src/components/RowMenu.tsx` | NEW | written for the row-menu portal and viewport placement (operator 2026-10-28) |
| `web/src/components/ListsTable.rowMenu.test.tsx` | NEW | written for the row-menu portal and viewport placement (operator 2026-10-28) |
| `web/src/components/Settings.basemapEmpty.test.tsx` | NEW | from the source repository |
| `web/src/components/Settings.credentialCards.test.tsx` | NEW | from the source repository |
| `web/src/components/Settings.emissionsSources.test.tsx` | NEW | new in this release |
| `web/src/components/Settings.memoryCardAndS3Fields.test.tsx` | NEW | from the source repository |
| `web/src/components/Settings.memoryModel.test.tsx` | NEW | from the source repository |
| `web/src/components/Settings.memoryTree.test.tsx` | NEW | split from web/src/components/Settings.tsx |
| `web/src/components/Settings.s3AndCdse.test.tsx` | NEW | split from web/src/components/Settings.tsx |
| `web/src/components/Settings.sourceCore.test.tsx` | NEW | from the source repository |
| `web/src/components/Settings.sourceKindAndDownload.test.tsx` | NEW | from the source repository |
| `web/src/components/Settings.statusColoursAndSections.test.tsx` | NEW | from the source repository |
| `web/src/components/Settings.test.tsx` | NEW | from the source repository |
| `web/src/components/Settings.testSupport.ts` | NEW | split from web/src/components/Settings.tsx |
| `web/src/components/Settings.tsx` | NEW | from the source repository |
| `web/src/components/SettingsAdvancedSources.tsx` | NEW | new in this release |
| `web/src/components/SettingsCsvFormat.test.tsx` | NEW | new in this release |
| `web/src/components/SettingsCsvFormat.tsx` | NEW | new in this release |
| `web/src/components/SettingsDialog.tsx` | NEW | from the source repository |
| `web/src/components/SettingsInfoChip.tsx` | NEW | from the source repository |
| `web/src/components/SettingsKindsHelp.tsx` | NEW | from the source repository |
| `web/src/components/SettingsLocalData.i18n.test.ts` | NEW | from the source repository |
| `web/src/components/SettingsLocalData.reloadAndSizes.test.tsx` | NEW | split from web/src/components/SettingsLocalData.tsx |
| `web/src/components/SettingsLocalData.test.tsx` | NEW | from the source repository |
| `web/src/components/SettingsLocalData.testSupport.tsx` | NEW | split from web/src/components/SettingsLocalData.tsx |
| `web/src/components/SettingsLocalData.tsx` | NEW | from the source repository |
| `web/src/components/SettingsMapData.test.tsx` | NEW | from the source repository |
| `web/src/components/SettingsMapData.tsx` | NEW | from the source repository |
| `web/src/components/SettingsMemory.tsx` | NEW | new in this release |
| `web/src/components/SettingsProviderCards.tsx` | NEW | new in this release |
| `web/src/components/SettingsSeeVersionsPin.test.tsx` | NEW | from the source repository |
| `web/src/components/SettingsUnrecordedLists.tsx` | NEW | from the source repository |
| `web/src/components/SettingsVersionGroup.emissionsKeys.test.ts` | NEW | new in this release |
| `web/src/components/SettingsVersionGroup.test.tsx` | NEW | from the source repository |
| `web/src/components/SettingsVersionGroup.tsx` | NEW | from the source repository |
| `web/src/components/SettingsVersionHome.test.tsx` | NEW | from the source repository |
| `web/src/components/SettingsVersionSection.tsx` | NEW | from the source repository |
| `web/src/components/SettingsVersionSectionToggle.test.tsx` | NEW | from the source repository |
| `web/src/components/SourceWizard.cards.test.tsx` | NEW | from the source repository |
| `web/src/components/SourceWizard.controlMapping.test.tsx` | NEW | split from web/src/components/SourceWizard.tsx |
| `web/src/components/SourceWizard.optionAndFolderSteps.test.tsx` | NEW | from the source repository |
| `web/src/components/SourceWizard.steps.test.tsx` | NEW | split from web/src/components/SourceWizard.tsx |
| `web/src/components/SourceWizard.testSupport.tsx` | NEW | split from web/src/components/SourceWizard.tsx |
| `web/src/components/SourceWizard.tsx` | NEW | from the source repository |
| `web/src/components/SourceWizard.versionDates.test.tsx` | NEW | from the source repository |
| `web/src/components/SourcesHeader.tsx` | NEW | from the source repository |
| `web/src/components/SourcesHeader.listAge.test.tsx` | NEW | new in this release |
| `web/src/components/SourcesHeader.updates.test.tsx` | NEW | from the source repository |
| `web/src/components/StateViews.test.tsx` | NEW | from the source repository |
| `web/src/components/StateViews.tsx` | NEW | from the source repository |
| `web/src/components/StrokeStyleControls.tsx` | NEW | from the source repository |
| `web/src/components/TemporalBasemapPicker.test.tsx` | NEW | from the source repository |
| `web/src/components/TemporalBasemapPicker.tsx` | NEW | from the source repository |
| `web/src/components/VizStatusCell.reasonTexts.test.tsx` | NEW | from the source repository |
| `web/src/components/VizStatusCell.test.tsx` | NEW | from the source repository |
| `web/src/components/VizStatusCell.tsx` | NEW | from the source repository |
| `web/src/components/ZoomLevelIndicator.tsx` | NEW | from the source repository |
| `web/src/components/attributionZone.ladder.layout.browser.test.tsx` | NEW | new in this release |
| `web/src/components/attributionZone.layout.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/attributionZone.sheet.layout.browser.test.tsx` | NEW | new in this release |
| `web/src/components/attributionZone.testSupport.tsx` | NEW | new in this release |
| `web/src/components/dataTable.pager.layout.browser.test.tsx` | NEW | new in this release |
| `web/src/components/dateInputSemantics.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/listCsvExport.finishedOnly.test.tsx` | NEW | new in this release |
| `web/src/components/listVizColumn.visible.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/locationsTableActions.layout.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/mapChipLayout.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/mapChipPlacement.test.tsx` | NEW | from the source repository |
| `web/src/components/mapClear.i18n.test.ts` | NEW | from the source repository |
| `web/src/components/mapClear.states.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/mapKeyTemplateSwitch.test.tsx` | NEW | from the source repository |
| `web/src/components/mapPanels.test.tsx` | NEW | from the source repository |
| `web/src/components/mapRail.zoomStable.layout.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/mapRailZone.centred.layout.browser.test.tsx` | NEW | new in this release |
| `web/src/components/mapRailZone.layout.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/mapRailZone.testSupport.tsx` | NEW | new in this release |
| `web/src/components/mapViewTitle.visible.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/orderColumnPinned.layout.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/overlayKeyboard.test.tsx` | NEW | new in this release |
| `web/src/components/resultsTabsDesktop.layout.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/settingsForm.ts` | NEW | new in this release |
| `web/src/components/settingsLocalData.layout.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/settingsMemoryTable.layout.browser.test.tsx` | NEW | from the source repository |
| `web/src/components/settingsSourceHygiene.test.ts` | NEW | from the source repository |
| `web/src/components/sheetHost.focus.test.tsx` | NEW | from the source repository |
| `web/src/components/sheetHost.test.tsx` | NEW | from the source repository |
| `web/src/components/sheetHost.title.test.tsx` | NEW | from the source repository |
| `web/src/components/sheetHost.tsx` | NEW | from the source repository |
| `web/src/components/sortHeaders.keyboard.test.tsx` | NEW | new in this release |
| `web/src/components/staleResponse.guard.test.tsx` | NEW | new in this release |
| `web/src/components/uploadsDisabled.notice.test.tsx` | NEW | new in this release |
| `web/src/components/useSettingsProviders.ts` | NEW | new in this release |
| `web/src/components/useSettingsSources.ts` | NEW | new in this release |
| `web/src/components/vizStatusColumn.test.tsx` | NEW | from the source repository |
| `web/src/components/vizStatusColumn.tsx` | NEW | from the source repository |
| `web/src/components/fixtures/**` | NEW | 4 files; new in this release (synthetic5.ef.json written by tests/fixtures/generate_synthetic_web_fixtures.py) |
| `web/src/components/mapChips/**` | NEW | 29 files; from the source repository |
| `web/src/hooks/useCaptureReadinessSource.test.tsx` | NEW | from the source repository |
| `web/src/hooks/useCaptureReadinessSource.ts` | NEW | from the source repository |
| `web/src/hooks/useModalFocus.test.tsx` | NEW | new in this release |
| `web/src/hooks/useModalFocus.ts` | NEW | new in this release |
| `web/src/hooks/useTileEpoch.test.tsx` | NEW | from the source repository |
| `web/src/hooks/useTileEpoch.ts` | NEW | from the source repository |
| `web/src/hooks/useVizClear.test.tsx` | NEW | from the source repository |
| `web/src/hooks/useVizClear.ts` | NEW | from the source repository |
| `web/src/hooks/useVizStatuses.test.ts` | NEW | from the source repository |
| `web/src/hooks/useVizStatuses.ts` | NEW | from the source repository |
| `web/src/hooks/useVizgridMap.forcedView.test.tsx` | NEW | split from web/src/hooks/useVizgridMap.ts |
| `web/src/hooks/useVizgridMap.readiness.test.tsx` | NEW | split from web/src/hooks/useVizgridMap.ts |
| `web/src/hooks/useVizgridMap.test.tsx` | NEW | from the source repository |
| `web/src/hooks/useVizgridMap.testSupport.tsx` | NEW | split from web/src/hooks/useVizgridMap.ts |
| `web/src/hooks/useVizgridMap.ts` | NEW | from the source repository |
| `web/src/hooks/vizgridMapSupport.ts` | NEW | new in this release |
| `web/src/lib/README.md` | NEW | new in this release |
| `web/src/lib/acceptParity.test.ts` | NEW | from the source repository |
| `web/src/lib/applySavedTemplate.ts` | NEW | from the source repository |
| `web/src/lib/basemapProbe.test.ts` | NEW | from the source repository |
| `web/src/lib/basemapProbe.ts` | NEW | from the source repository |
| `web/src/lib/basemaps.test.ts` | NEW | from the source repository |
| `web/src/lib/basemaps.ts` | NEW | from the source repository |
| `web/src/lib/blStack.test.ts` | NEW | from the source repository |
| `web/src/lib/blStack.ts` | NEW | from the source repository |
| `web/src/lib/captureAnalysisInput.ts` | NEW | from the source repository |
| `web/src/lib/captureAnalysisInput.vizgrid.test.ts` | NEW | from the source repository |
| `web/src/lib/captureContract.chipBlock.test.ts` | NEW | from the source repository |
| `web/src/lib/captureContract.drift.test.ts` | NEW | from the source repository |
| `web/src/lib/captureContract.ts` | NEW | from the source repository |
| `web/src/lib/captureExit.test.ts` | NEW | from the source repository |
| `web/src/lib/captureExit.ts` | NEW | from the source repository |
| `web/src/lib/captureReadinessConfig.ts` | NEW | from the source repository |
| `web/src/lib/captureReady.test.ts` | NEW | from the source repository |
| `web/src/lib/captureReady.tileAbort.test.ts` | NEW | from the source repository |
| `web/src/lib/captureReady.ts` | NEW | from the source repository |
| `web/src/lib/captureRefusalCopy.test.ts` | NEW | from the source repository |
| `web/src/lib/captureRefusalCopy.ts` | NEW | from the source repository |
| `web/src/lib/captureWait.test.ts` | NEW | from the source repository |
| `web/src/lib/captureWait.ts` | NEW | from the source repository |
| `web/src/lib/cellDetailMode.test.ts` | NEW | from the source repository |
| `web/src/lib/cellDetailMode.ts` | NEW | from the source repository |
| `web/src/lib/color.test.ts` | NEW | from the source repository |
| `web/src/lib/color.ts` | NEW | from the source repository |
| `web/src/lib/completeness.test.ts` | NEW | from the source repository |
| `web/src/lib/completeness.ts` | NEW | from the source repository |
| `web/src/lib/compositeGrid.browserTestHelpers.tsx` | NEW | from the source repository |
| `web/src/lib/compositeGrid.opacity.test.ts` | NEW | from the source repository |
| `web/src/lib/compositeGrid.presence.test.ts` | NEW | from the source repository |
| `web/src/lib/compositeGrid.test.ts` | NEW | from the source repository |
| `web/src/lib/compositeGrid.ts` | NEW | from the source repository |
| `web/src/lib/compositeGrid.vizgrid.test.ts` | NEW | from the source repository |
| `web/src/lib/crsDeclaration.test.ts` | NEW | from the source repository |
| `web/src/lib/crsDeclaration.ts` | NEW | from the source repository |
| `web/src/lib/csvFormat.test.ts` | NEW | new in this release |
| `web/src/lib/csvFormat.ts` | NEW | new in this release |
| `web/src/lib/dataUsed.age.test.ts` | NEW | new in this release |
| `web/src/lib/dataUsed.latestSummary.test.ts` | NEW | new in this release |
| `web/src/lib/dataUsed.listCheck.test.ts` | NEW | new in this release |
| `web/src/lib/dataUsed.ts` | NEW | from the source repository |
| `web/src/lib/datasetVersions.coherence.test.ts` | NEW | from the source repository |
| `web/src/lib/datasetVersions.ts` | NEW | from the source repository |
| `web/src/lib/dateRangePresets.test.ts` | NEW | from the source repository |
| `web/src/lib/dateRangePresets.ts` | NEW | from the source repository |
| `web/src/lib/driverDisplay.test.ts` | NEW | from the source repository |
| `web/src/lib/driverDisplay.ts` | NEW | from the source repository |
| `web/src/lib/drivers.test.ts` | NEW | from the source repository |
| `web/src/lib/drivers.ts` | NEW | from the source repository |
| `web/src/lib/errorDetail.test.ts` | NEW | from the source repository |
| `web/src/lib/errorDetail.ts` | NEW | from the source repository |
| `web/src/lib/exportFilename.test.ts` | NEW | from the source repository |
| `web/src/lib/exportFilename.ts` | NEW | from the source repository |
| `web/src/lib/extentReady.test.ts` | NEW | from the source repository |
| `web/src/lib/extentReady.ts` | NEW | from the source repository |
| `web/src/lib/finestAdmissibleBand.test.ts` | NEW | from the source repository |
| `web/src/lib/format.fixed.test.ts` | NEW | new in this release |
| `web/src/lib/format.test.ts` | NEW | from the source repository |
| `web/src/lib/format.ts` | NEW | from the source repository |
| `web/src/lib/geomSelection.test.ts` | NEW | from the source repository |
| `web/src/lib/geomSelection.ts` | NEW | from the source repository |
| `web/src/lib/geomSelection.types.test-d.ts` | NEW | from the source repository |
| `web/src/lib/geomSource.ts` | NEW | from the source repository |
| `web/src/lib/googleMaps.capabilitiesRetry.test.ts` | NEW | from the source repository |
| `web/src/lib/googleMaps.ts` | NEW | from the source repository |
| `web/src/lib/gridWireNegativeFixture.test.ts` | NEW | from the source repository |
| `web/src/lib/gridWireParity.test.ts` | NEW | from the source repository |
| `web/src/lib/i18n.controlledVocab.test.ts` | NEW | from the source repository |
| `web/src/lib/i18n.mapAndUploadCopy.test.ts` | NEW | from the source repository |
| `web/src/lib/i18n.parity.test.ts` | NEW | from the source repository |
| `web/src/lib/i18n.protectedGlyphs.test.ts` | NEW | from the source repository |
| `web/src/lib/i18n.render.test.tsx` | NEW | from the source repository |
| `web/src/lib/i18n.test.ts` | NEW | from the source repository |
| `web/src/lib/i18n.translationsDiffer.test.ts` | NEW | from the source repository |
| `web/src/lib/i18n.ts` | NEW | from the source repository |
| `web/src/lib/i18n.uploadErrorTranslations.test.ts` | NEW | from the source repository |
| `web/src/lib/i18n.vizgrid.test.ts` | NEW | from the source repository |
| `web/src/lib/identifyPolygon.test.ts` | NEW | from the source repository |
| `web/src/lib/identifyPolygon.ts` | NEW | from the source repository |
| `web/src/lib/infoRegistry.ts` | NEW | from the source repository |
| `web/src/lib/installCommands.test.ts` | NEW | new in this release |
| `web/src/lib/installCommands.ts` | NEW | new in this release |
| `web/src/lib/layerRegistry.stackOrder.test.ts` | NEW | written for the layer-order fix (operator 2026-10-19) |
| `web/src/lib/layerRegistry.styleSource.test.ts` | NEW | from the source repository |
| `web/src/lib/layerRegistry.test.ts` | NEW | from the source repository |
| `web/src/lib/layerRegistry.ts` | NEW | from the source repository |
| `web/src/lib/listsSort.test.ts` | NEW | from the source repository |
| `web/src/lib/listsSort.ts` | NEW | from the source repository |
| `web/src/lib/listTable.test.ts` | NEW | written for the list-page pagination (operator 2026-10-28) |
| `web/src/lib/listTable.ts` | NEW | written for the list-page pagination (operator 2026-10-28) |
| `web/src/lib/lossChart.test.ts` | NEW | from the source repository |
| `web/src/lib/lossChart.ts` | NEW | from the source repository |
| `web/src/lib/lossConfig.ts` | NEW | from the source repository |
| `web/src/lib/lossYears.test.ts` | NEW | from the source repository |
| `web/src/lib/lossYears.ts` | NEW | from the source repository |
| `web/src/lib/manualGeoJson.test.ts` | NEW | from the source repository |
| `web/src/lib/manualGeoJson.ts` | NEW | from the source repository |
| `web/src/lib/mapBounds.test.ts` | NEW | from the source repository |
| `web/src/lib/mapBounds.ts` | NEW | from the source repository |
| `web/src/lib/mapGroups.test.ts` | NEW | new in this release |
| `web/src/lib/mapGroups.ts` | NEW | new in this release |
| `web/src/lib/mapKeyTemplate.imagery.test.ts` | NEW | from the source repository |
| `web/src/lib/mapKeyTemplate.test.ts` | NEW | from the source repository |
| `web/src/lib/mapKeyTemplate.theme.test.ts` | NEW | from the source repository |
| `web/src/lib/mapKeyTemplate.ts` | NEW | from the source repository |
| `web/src/lib/mapKeyTemplate.v1fixture.test.ts` | NEW | from the source repository |
| `web/src/lib/mapStrokeStyles.test.ts` | NEW | from the source repository |
| `web/src/lib/mapStrokeStyles.ts` | NEW | from the source repository |
| `web/src/lib/markdown.test.ts` | NEW | new in this release |
| `web/src/lib/markdown.ts` | NEW | new in this release |
| `web/src/lib/meta.tsx` | NEW | from the source repository |
| `web/src/lib/mountMap.cleanupAsync.browser.test.tsx` | NEW | from the source repository |
| `web/src/lib/palette.test.ts` | NEW | from the source repository |
| `web/src/lib/palette.ts` | NEW | from the source repository |
| `web/src/lib/palette.vizgrid.test.ts` | NEW | from the source repository |
| `web/src/lib/pdfCapture.protocol.test.ts` | NEW | from the source repository |
| `web/src/lib/pdfCapture.ts` | NEW | from the source repository |
| `web/src/lib/pdfLegend.keyOrder.test.ts` | NEW | written for the layer-order fix (operator 2026-10-19) |
| `web/src/lib/pdfLegend.test.ts` | NEW | from the source repository |
| `web/src/lib/pdfLegend.ts` | NEW | from the source repository |
| `web/src/lib/pdfReport.alerts.test.ts` | NEW | split from web/src/lib/pdfReport.ts |
| `web/src/lib/pdfReport.attribution.test.ts` | NEW | split from web/src/lib/pdfReport.ts |
| `web/src/lib/pdfReport.coarseNote.test.ts` | NEW | from the source repository |
| `web/src/lib/pdfReport.driversKeyPlacement.test.ts` | NEW | original to LUC Analytics |
| `web/src/lib/pdfReport.layout.test.ts` | NEW | from the source repository |
| `web/src/lib/pdfReport.pages.test.ts` | NEW | original to LUC Analytics |
| `web/src/lib/pdfReport.test.ts` | NEW | from the source repository |
| `web/src/lib/pdfReport.testSupport.ts` | NEW | split from web/src/lib/pdfReport.ts |
| `web/src/lib/pdfReport.ts` | NEW | from the source repository |
| `web/src/lib/pdfReportData.ef.test.ts` | NEW | new in this release |
| `web/src/lib/pdfReportData.test.ts` | NEW | from the source repository |
| `web/src/lib/pdfReportData.ts` | NEW | from the source repository |
| `web/src/lib/pdfReportLabels.test.ts` | NEW | from the source repository |
| `web/src/lib/pdfReportLabels.ts` | NEW | from the source repository |
| `web/src/lib/prefs.activeTemplate.test.ts` | NEW | from the source repository |
| `web/src/lib/prefs.layerColor.test.ts` | NEW | from the source repository |
| `web/src/lib/prefs.layerOpacity.test.ts` | NEW | from the source repository |
| `web/src/lib/prefs.layerVisible.test.ts` | NEW | from the source repository |
| `web/src/lib/prefs.mapGroup.test.ts` | NEW | new in this release |
| `web/src/lib/prefs.showPixelBoundaries.test.ts` | NEW | from the source repository |
| `web/src/lib/prefs.strokeTheme.test.ts` | NEW | from the source repository |
| `web/src/lib/prefs.test.ts` | NEW | from the source repository |
| `web/src/lib/prefs.ts` | NEW | from the source repository |
| `web/src/lib/presenceFloorExcised.guard.test.ts` | NEW | from the source repository |
| `web/src/lib/renderBands.projectionParity.test.ts` | NEW | from the source repository |
| `web/src/lib/renderBands.test.ts` | NEW | from the source repository |
| `web/src/lib/renderBands.ts` | NEW | from the source repository |
| `web/src/lib/renderBands.vizgrid.test.ts` | NEW | from the source repository |
| `web/src/lib/renderBandsConfig.parity.test.ts` | NEW | from the source repository |
| `web/src/lib/renderBandsDefaults.ts` | NEW | new in this release |
| `web/src/lib/renderBandsLattice.ts` | NEW | new in this release |
| `web/src/lib/profileSwitch.ts` | NEW | new in this release |
| `web/src/lib/requestSubject.ts` | NEW | from the source repository |
| `web/src/lib/retiredGridSymbols.guard.test.ts` | NEW | from the source repository |
| `web/src/lib/s3CheckMessage.ts` | NEW | from the source repository |
| `web/src/lib/s3Reads.ts` | NEW | from the source repository |
| `web/src/lib/savedMapKeyTemplates.test.ts` | NEW | from the source repository |
| `web/src/lib/savedMapKeyTemplates.ts` | NEW | from the source repository |
| `web/src/lib/savedTemplates.covisible.test.tsx` | NEW | from the source repository |
| `web/src/lib/scopeOverride.test.ts` | NEW | from the source repository |
| `web/src/lib/scopeOverride.ts` | NEW | from the source repository |
| `web/src/lib/scopedCommit.test.ts` | NEW | from the source repository |
| `web/src/lib/scopedCommit.ts` | NEW | from the source repository |
| `web/src/lib/seeVersions.ts` | NEW | from the source repository |
| `web/src/lib/selectionInputs.oneway.test.ts` | NEW | from the source repository |
| `web/src/lib/selectionInputs.test.ts` | NEW | from the source repository |
| `web/src/lib/selectionInputs.ts` | NEW | from the source repository |
| `web/src/lib/servedRatioForChip.test.ts` | NEW | from the source repository |
| `web/src/lib/sharedS3Check.ts` | NEW | from the source repository |
| `web/src/lib/snapshotViewport.test.ts` | NEW | from the source repository |
| `web/src/lib/snapshotViewport.ts` | NEW | from the source repository |
| `web/src/lib/sourceCard.test.ts` | NEW | from the source repository |
| `web/src/lib/sourceCard.ts` | NEW | from the source repository |
| `web/src/lib/sourceCard.wriDefault.test.ts` | NEW | original to LUC Analytics |
| `web/src/lib/subPixelPresence.nativeMax.test.ts` | NEW | from the source repository |
| `web/src/lib/subPixelPresence.ts` | NEW | from the source repository |
| `web/src/lib/swipeClip.browser.test.tsx` | NEW | from the source repository |
| `web/src/lib/swipeClip.ts` | NEW | from the source repository |
| `web/src/lib/templateLayerIds.ts` | NEW | from the source repository |
| `web/src/lib/temporalGranularity.test.ts` | NEW | from the source repository |
| `web/src/lib/temporalGranularity.ts` | NEW | from the source repository |
| `web/src/lib/tileEpoch.test.ts` | NEW | from the source repository |
| `web/src/lib/tileEpoch.ts` | NEW | from the source repository |
| `web/src/lib/uploadErrors.test.ts` | NEW | from the source repository |
| `web/src/lib/uploadErrors.ts` | NEW | from the source repository |
| `web/src/lib/uploadSession.ts` | NEW | from the source repository |
| `web/src/lib/upstreamStates.test.ts` | NEW | original to LUC Analytics |
| `web/src/lib/useActiveMapKeyTemplate.ts` | NEW | from the source repository |
| `web/src/lib/useCellDetailMode.ts` | NEW | from the source repository |
| `web/src/lib/useEdgeScrollCue.ts` | NEW | from the source repository |
| `web/src/lib/useMapLiveView.test.ts` | NEW | from the source repository |
| `web/src/lib/useMapLiveView.ts` | NEW | from the source repository |
| `web/src/lib/useSavedTemplates.ts` | NEW | from the source repository |
| `web/src/lib/vizgrid.browser.test.tsx` | NEW | from the source repository |
| `web/src/lib/vizgrid.browser.testSupport.tsx` | NEW | new in this release |
| `web/src/lib/vizgrid.nativeDensity.browser.test.tsx` | NEW | new in this release |
| `web/src/lib/vizgridSuiteDecoder.guard.test.ts` | NEW | from the source repository |
| `web/src/lib/vizgridSuiteFoldAgreement.guard.test.tsx` | NEW | from the source repository |
| `web/src/lib/vizgridSuiteFoldAgreement.realBundle.guard.test.tsx` | NEW | new in this release |
| `web/src/lib/vizgridSuiteHarness.foldRoutes.guard.test.ts` | NEW | new in this release |
| `web/src/lib/vizgridSuiteHarness.foldSurface.guard.test.ts` | NEW | new in this release |
| `web/src/lib/vizgridSuiteHarness.guard.test.ts` | NEW | from the source repository |
| `web/src/lib/vizgridSuiteHarness.testSupport.ts` | NEW | new in this release |
| `web/src/lib/vizgridSuitePayloadRecorder.guard.test.ts` | NEW | from the source repository |
| `web/src/lib/vizgridSuitePdfReport.guard.test.ts` | NEW | from the source repository |
| `web/src/lib/vizgridSuitePresencePaint.census.guard.test.ts` | NEW | new in this release |
| `web/src/lib/vizgridSuitePresencePaint.guard.test.ts` | NEW | from the source repository |
| `web/src/lib/vizgridSuitePresencePaint.testSupport.ts` | NEW | new in this release |
| `web/src/lib/vizgridWire.test.ts` | NEW | from the source repository |
| `web/src/lib/vizgridWire.ts` | NEW | from the source repository |
| `web/src/lib/vocabCoverage.ts` | NEW | from the source repository |
| `web/src/lib/wireState.test.ts` | NEW | from the source repository |
| `web/src/lib/wireState.ts` | NEW | from the source repository |
| `web/src/lib/rleaflet/**` | NEW | 10 files; from the source repository |
| `web/src/locales/**` | NEW | 31 files; from the source repository |
| `web/src/styles/AlertsTab.css` | NEW | from the source repository |
| `web/src/styles/AlertsTab.css.test.ts` | NEW | from the source repository |
| `web/src/styles/AppShell.css` | NEW | from the source repository |
| `web/src/styles/AppShell.css.test.ts` | NEW | from the source repository |
| `web/src/styles/AreaReconciliationMark.css` | NEW | from the source repository |
| `web/src/styles/DataSources.css` | NEW | new in this release |
| `web/src/styles/DatasetStatusGrid.css` | NEW | new in this release |
| `web/src/styles/DataTable.css` | NEW | from the source repository |
| `web/src/styles/DataTable.css.test.ts` | NEW | from the source repository |
| `web/src/styles/FieldMapSurface.css` | NEW | from the source repository |
| `web/src/styles/FormatToggle.css` | NEW | from the source repository |
| `web/src/styles/HelpMenu.css` | NEW | new in this release |
| `web/src/styles/HelpMenu.css.test.ts` | NEW | written for the brand color alignment (operator 2026-12-01) |
| `web/src/styles/InfoChip.css` | NEW | from the source repository |
| `web/src/styles/ListsTable.css` | NEW | from the source repository |
| `web/src/styles/ListsTable.css.test.ts` | NEW | written for the phone-width lists table (sticky Name column, container overflow) (operator 2026-10-28) |
| `web/src/styles/ListTableFilterBar.css` | NEW | written for the list-page pagination (operator 2026-10-28) |
| `web/src/styles/ListTableFilterBar.css.test.ts` | NEW | written for the list-page pagination (operator 2026-10-28) |
| `web/src/styles/LocationDetailDrawer.css` | NEW | from the source repository |
| `web/src/styles/LocationDetailDrawer.css.test.ts` | NEW | from the source repository |
| `web/src/styles/LossYearsSelector.css` | NEW | from the source repository |
| `web/src/styles/LossYearsSelector.css.test.ts` | NEW | written for the brand color alignment (operator 2026-12-01) |
| `web/src/styles/MapLayers.css` | NEW | from the source repository |
| `web/src/styles/MapLayers.css.deletedNames.test.ts` | NEW | split from web/src/styles/MapLayers.css |
| `web/src/styles/MapLayers.css.laneLadder.test.ts` | NEW | split from web/src/styles/MapLayers.css |
| `web/src/styles/MapLayers.css.test.ts` | NEW | from the source repository |
| `web/src/styles/MapLayers.css.testSupport.ts` | NEW | split from web/src/styles/MapLayers.css |
| `web/src/styles/MapOverlaySurface.css` | NEW | from the source repository |
| `web/src/styles/MapSurfaceShell.css` | NEW | from the source repository |
| `web/src/styles/MapView.css` | NEW | from the source repository |
| `web/src/styles/MapView.css.test.ts` | NEW | from the source repository |
| `web/src/styles/NewListShell.css` | NEW | from the source repository |
| `web/src/styles/OverlayMapView.css` | NEW | from the source repository |
| `web/src/styles/PostTab.css` | NEW | from the source repository |
| `web/src/styles/RadioOption.css` | NEW | from the source repository |
| `web/src/styles/RerunDialog.css` | NEW | from the source repository |
| `web/src/styles/ResultsShell.css` | NEW | from the source repository |
| `web/src/styles/ResultsShell.css.test.ts` | NEW | written for the brand color alignment (operator 2026-12-01) |
| `web/src/styles/ResumeUploadBanner.css` | NEW | from the source repository |
| `web/src/styles/ResumeUploadBanner.css.test.ts` | NEW | from the source repository |
| `web/src/styles/Settings.css` | NEW | from the source repository |
| `web/src/styles/Settings.css.test.ts` | NEW | from the source repository |
| `web/src/styles/StateViews.css` | NEW | from the source repository |
| `web/src/styles/VizStatusColumn.css` | NEW | from the source repository |
| `web/src/styles/VizStatusColumn.css.test.ts` | NEW | from the source repository |
| `web/src/styles/base.css` | NEW | from the source repository |
| `web/src/styles/base.css.test.ts` | NEW | written for the brand color alignment (operator 2026-12-01) |
| `web/src/styles/cssRuleHelper.test.ts` | NEW | written for the brand color alignment (operator 2026-12-01) |
| `web/src/styles/laneTokenConsumers.test.ts` | NEW | from the source repository |
| `web/src/styles/tokens.css` | WRI-DERIVED | from the source repository. Data-layer and driver colours derived from (not a precise implementation of) WRI's Global Nature Watch Horizon product (https://horizon.globalnaturewatch.org/); the app chrome is not derived from it. |
| `web/src/styles/tokens.css.test.ts` | NEW | from the source repository |
| `web/src/styles/fonts/inter-test.css` | NEW | from the source repository |
| `web/src/styles/fonts/inter.css` | NEW | new in this release |
| `web/src/styles/fonts/inter/InterVariable-latin.woff2` | THIRD-PARTY | from the source repository. Inter typeface (Rasmus Andersson), SIL OFL 1.1. |
| `web/src/styles/fonts/inter/OFL.txt` | THIRD-PARTY | from the source repository. SIL Open Font License 1.1 text for Inter. |
| `web/src/styles/fonts/sora.css` | NEW | new in this release |
| `web/src/styles/fonts/sora/SoraVariable-latin.woff2` | THIRD-PARTY | from the Sora Project. Sora typeface (variable, latin subset), SIL OFL 1.1. |
| `web/src/styles/fonts/sora/OFL.txt` | THIRD-PARTY | from the Sora Project. SIL Open Font License 1.1 text for Sora. |
| `web/src/test/backendFormatSources.ts` | NEW | from the source repository |
| `web/src/test/backendVocabSources.ts` | NEW | from the source repository |
| `web/src/test/chipLength.test.ts` | NEW | from the source repository |
| `web/src/test/fakeKeys.d.ts` | NEW | new in this release |
| `web/src/test/fakeKeys.js` | NEW | new in this release |
| `web/src/test/guideCaptionQuote.test.ts` | NEW | new in this release |
| `web/src/test/i18nAllowlistMinimal.test.ts` | NEW | from the source repository |
| `web/src/test/i18nCiRatchet.test.ts` | NEW | from the source repository |
| `web/src/test/i18nGuard.negativeControls.test.ts` | NEW | new in this release |
| `web/src/test/i18nGuard.setterAndExpression.test.ts` | NEW | new in this release |
| `web/src/test/i18nGuard.test.ts` | NEW | from the source repository |
| `web/src/test/i18nGuard.testSupport.ts` | NEW | new in this release |
| `web/src/test/i18nInventoryBaseline.ts` | NEW | from the source repository |
| `web/src/test/i18nRegistrySingleSource.test.ts` | NEW | from the source repository |
| `web/src/test/noHeuristics.test.ts` | NEW | from the source repository |
| `web/src/test/noPreviewLanguage.test.tsx` | NEW | from the source repository |
| `web/src/test/noThirdPartyAssetHosts.test.ts` | NEW | new in this release |
| `web/src/test/paletteNormalize.ts` | NEW | from the source repository |
| `web/src/test/pyModule.ts` | NEW | new in this release |
| `web/src/test/repoFiles.ts` | NEW | new in this release |
| `web/src/test/settingsSources.ts` | NEW | from the source repository |
| `web/src/test/setup.ts` | NEW | from the source repository |
| `web/src/test/sourceCensus.ts` | NEW | from the source repository |
| `web/src/test/vizgridCellsFixture.ts` | NEW | from the source repository |
| `web/src/test/fixtures/**` | NEW | 4 files; from the source repository |
| `web/src/test/register/**` | NEW | 42 files; from the source repository |
| `web/src/types/memorySources.types.test.ts` | NEW | from the source repository |
| `web/src/types/mjs-modules.d.ts` | NEW | from the source repository |
| `web/src/types/results.ts` | NEW | from the source repository |
| `web/src/types/resultsMemory.ts` | NEW | new in this release |
| `web/src/types/resultsSettings.ts` | NEW | new in this release |
| `web/src/types/resultsVersions.ts` | NEW | from the source repository |
| `web/src/types/resultsViz.ts` | NEW | new in this release |
| `web/src/types/versionHome.ts` | NEW | from the source repository |
| `web/src/types/fileSystemAccess.d.ts` | NEW | new in this release |
| `web/test/**` | NEW | 5 files; from the source repository |
| `tests/ingest/test_import_review_errors.py` | NEW | new in this release |
| `tests/results/test_import_errors_csv.py` | NEW | new in this release |
| `web/src/components/NewListShell.review.browser.test.tsx` | NEW | new in this release |
| `web/src/components/NewListShell.review.test.tsx` | NEW | new in this release |
| `web/src/components/NewListShell.review.errorNumber.test.tsx` | NEW | new in this release |
| `web/src/lib/uploadErrors.recordExplanation.test.ts` | NEW | new in this release |
| `web/src/lib/uploadErrors.errorNumber.test.ts` | NEW | new in this release |
| `tests/results/test_alerts_window_one_resolver.py` | NEW | new in this release |
| `tests/results/test_s3_cost_history.py` | NEW | new in this release |
| `web/src/components/MapDateRangeChip.windowEnd.test.tsx` | NEW | new in this release |
| `web/src/lib/floatingPlacement.ts` | NEW | new in this release |
| `web/src/lib/floatingPlacement.test.ts` | NEW | new in this release |
| `web/src/lib/basemaps.light.test.ts` | NEW | new in this release |
| `web/src/lib/efFieldMap.ts` | NEW | new in this release |
| `web/src/lib/efPalette.anchor.test.ts` | NEW | new in this release |
| `web/src/lib/efPalette.ceiling.test.ts` | NEW | new in this release |
| `web/src/lib/efPalette.test.ts` | NEW | new in this release |
| `web/src/lib/efPalette.ts` | NEW | new in this release |
| `web/src/lib/efUnits.ts` | NEW | new in this release |
| `web/src/lib/meta.efCeiling.test.tsx` | NEW | new in this release |
| `web/src/lib/pdfReportData.efUnfinished.test.ts` | NEW | new in this release |
| `web/src/lib/vizgridWire.year.test.ts` | NEW | new in this release |
| `web/src/components/FloatingHint.tsx` | NEW | new in this release |
| `web/src/components/FloatingHint.test.tsx` | NEW | new in this release |
| `web/src/styles/FloatingHint.css` | NEW | new in this release |
| `web/src/styles/EfTab.css` | NEW | new in this release |
| `tests/ingest/test_review1b_atomic_claim.py` | NEW | new in this release |
| `tests/ingest/test_credential_blocked_typed_error.py` | NEW | new in this release |
| `tests/ingest/test_ef_pass_progress.py` | NEW | new in this release |
| `tests/ingest/test_efprog2_halt_in_ef_pass.py` | NEW | new in this release |
| `web/src/components/NewListShell.review1b.test.tsx` | NEW | new in this release |
| `web/src/components/BasemapSelector.light.test.tsx` | NEW | new in this release |
| `web/src/components/CellDetailChip.onePattern.test.tsx` | NEW | new in this release |
| `web/src/components/DataTable.goToPage.test.tsx` | NEW | new in this release |
| `web/src/components/EfMethodDrawer.tsx` | NEW | new in this release |
| `web/src/components/EfTab.halted.test.tsx` | NEW | new in this release |
| `web/src/components/EfTab.test.tsx` | NEW | new in this release |
| `web/src/components/EfTab.tsx` | NEW | new in this release |
| `web/src/components/EfYieldCell.test.tsx` | NEW | new in this release |
| `web/src/components/EfYieldCell.tsx` | NEW | new in this release |
| `web/src/components/ListsTable.ef.test.tsx` | NEW | new in this release |
| `web/src/components/LocationDetailDrawer.ef.test.tsx` | NEW | new in this release |
| `web/src/components/MapDateRangeChip.configSource.test.tsx` | NEW | new in this release |
| `web/src/components/MapKey.efCaption.test.tsx` | NEW | new in this release |
| `web/src/components/MapKey.efPalette.test.tsx` | NEW | new in this release |
| `web/src/components/MapLayers.efLive.test.tsx` | NEW | new in this release |
| `web/src/components/MapLayers.efYearPaint.test.ts` | NEW | new in this release |
| `web/src/components/MapLayers.readout.arbitration.test.tsx` | NEW | new in this release |
| `web/src/components/MapTimeFilterBar.lossYearsSource.test.tsx` | NEW | new in this release |
| `web/src/components/MapView.firstRenderYears.test.tsx` | NEW | new in this release |
| `web/src/components/MapView.handlers.configOutsideWindow.test.tsx` | NEW | new in this release |
| `web/src/components/MapView.handlers.lossYearsSource.test.tsx` | NEW | new in this release |
| `web/src/components/NewListShell.ef.test.tsx` | NEW | new in this release |
| `web/src/components/UploadProgress.ef.test.tsx` | NEW | new in this release |
| `web/src/components/UploadProgress.haltConfirm.test.tsx` | NEW | new in this release |
| `web/src/lib/pdfReportMapPair.ts` | NEW | new in this release |
| `web/src/lib/pdfReportMapPair.test.ts` | NEW | new in this release |
| `web/src/lib/pdfReportGroups.ts` | NEW | new in this release |
| `web/src/lib/pdfReportGroups.test.ts` | NEW | new in this release |
| `web/src/lib/pdfReportEfLegend.ts` | NEW | new in this release |
| `web/src/lib/pdfReportEfLegend.test.ts` | NEW | new in this release |
| `web/src/lib/pdfLegend.group.test.ts` | NEW | new in this release |
| `web/src/api/attribution.ef.test.ts` | NEW | new in this release |
| `tests/api/test_detail_data_used_ef.py` | NEW | new in this release |
| `web/src/lib/pdfReportChoice.ts` | NEW | new in this release |
| `web/src/lib/pdfReportChoice.test.ts` | NEW | new in this release |
| `web/src/lib/pdfGroupCapture.ts` | NEW | new in this release |
| `web/src/lib/pdfGroupCapture.test.ts` | NEW | new in this release |
| `web/src/components/PdfReportChoiceMenu.tsx` | NEW | new in this release |
| `web/src/components/PdfReportButton.groups.test.tsx` | NEW | new in this release |
| `web/src/components/LocationDetailDrawer.pdfChoice.test.tsx` | NEW | new in this release |
| `web/src/components/LocationMapSurface.capture.ef.browser.test.tsx` | NEW | new in this release |
| `tests/api/test_ef_data_used_subset.py` | NEW | new in this release |
| `web/src/api/attribution.efDatasets.test.ts` | NEW | new in this release |
| `web/src/components/LocationDetailDrawer.efMapMount.test.tsx` | NEW | new in this release |
| `web/src/lib/pdfReportChoice.efOnly.test.ts` | NEW | new in this release |
| `web/src/components/LocationBoundaryMap.savedBasemap.test.tsx` | NEW | new in this release |
| `web/src/components/MapView.savedBasemap.test.tsx` | NEW | new in this release |
| `web/src/lib/meta.efOneCarrier.test.tsx` | NEW | new in this release |
| `tests/api/test_upload_key_gate.py` | NEW | new in this release |
| `web/src/components/NewListShell.keyGate.test.tsx` | NEW | new in this release |
| `tests/results/test_alerts_end_is_version_day.py` | NEW | new in this release |
| `tests/ingest/test_rerun_checks_wri_list.py` | NEW | new in this release |
| `tests/ingest/test_run_setup_disclosure.py` | NEW | new in this release |
| `tests/ingest/test_runs_under_latest_read_the_list.py` | NEW | new in this release |
| `tests/ingest/test_new_list_under_latest_reads_the_list.py` | NEW | new in this release |
| `tests/results/test_list_check_absent.py` | NEW | new in this release |
| `tests/ingest/test_wri_list_check_new_list_and_updates.py` | NEW | new in this release |
| `tests/core/test_latest_advance_and_no_silent_read.py` | NEW | new in this release |
| `tests/ingest/test_rerun_latest_this_run_only.py` | NEW | new in this release |
| `tests/ingest/test_latest_run_steps_shared.py` | NEW | new in this release |
| `tests/results/test_edition_date_one_rule.py` | NEW | new in this release |
