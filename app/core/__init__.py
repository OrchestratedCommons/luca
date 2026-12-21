# SPDX-License-Identifier: Apache-2.0

"""app.core: the analysis core, adapted from post2020.py (WRI GNW Self-Hosted Monitoring).

Config-driven zarr dataset URIs (cloud-direct or local copy), iteration over features from a
shapefile/GeoJSON, a per-location try/except that yields a status/error row, and all outputs
(per-year loss plus 7 drivers, SBTN/JRC baselines side by side).
Credentials are injected through the environment (AWS_SHARED_CREDENTIALS_FILE) and are never
hardcoded here. `app run <file>` writes the results to DuckDB and a CSV export.
"""
