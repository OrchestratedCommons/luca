# SPDX-License-Identifier: Apache-2.0

"""app.api: the FastAPI layer that serves results to the web UI.

Serves the DuckDB results (lists, per-list results, per-location detail) to the React shell.
It reads the local DuckDB produced by app.core and holds no credentials.
"""
