# SPDX-License-Identifier: Apache-2.0
"""tests.dataset_mount: availability guard for the dataset smoke tests.

These smoke tests open the REAL zarr stores named by the deployment's `config.yaml`. When
`config.yaml` is absent, `load_config` falls back to `config.example.yaml`, whose placeholder
`root: ./data/current` may not exist on disk; a guard that only checks some unrelated path
would pass and the open would then fail with FileNotFoundError instead of skipping.

`require_datasets` checks the precondition the tests actually have: the config is present
AND the stores it names are really there. Where the datasets are hydrated the tests run and
assert as usual; where they are not, the outcome is a skip.
"""
from __future__ import annotations
from app.results import dbconnect  # in-process opens share the app's configuration

import pathlib

import pytest

REPO_ROOT = pathlib.Path(__file__).resolve().parents[1]
OPERATOR_CONFIG = REPO_ROOT / "config.yaml"

# Schemes that resolve to something other than the local filesystem; presence cannot be
# established with a stat, so we let the test run and fail loudly on a genuine outage.
_REMOTE_SCHEMES = ("s3://", "gs://", "gcs://", "az://", "abfs://", "http://", "https://")


def _local_path(uri: str) -> pathlib.Path | None:
    """Local filesystem path for `uri`, or None if it is not a local URI."""
    if uri.startswith(_REMOTE_SCHEMES):
        return None
    raw = uri[len("file://"):] if uri.startswith("file://") else uri
    p = pathlib.Path(raw)
    return p if p.is_absolute() else REPO_ROOT / p


def missing_datasets_for(cfg, *keys: str) -> list[str]:
    """Which of `keys` name a local store of `cfg` that is not on disk. Empty == available.

    Takes the config OBJECT rather than re-deriving it, so a test that opens a cfg other
    than `config.yaml` (e.g. the session `cfg` fixture, which pins `config.example.yaml`)
    is guarded against the stores it ACTUALLY opens.
    """
    from app.config import resolved_uri

    missing = []
    for key in keys:
        uri = resolved_uri(cfg.datasets, key)
        path = _local_path(uri)
        if path is not None and not path.exists():
            missing.append(f"{key} -> {uri}")
    return missing


def require_datasets_for(cfg, *keys: str) -> None:
    """Skip the calling test unless every store named by `cfg` is genuinely openable."""
    missing = missing_datasets_for(cfg, *keys)
    if missing:
        pytest.skip("dataset mount not available: " + "; ".join(missing))


def missing_datasets(*keys: str) -> list[str]:
    """Which of `keys` name a local store that is not on disk. Empty == all available."""
    if not OPERATOR_CONFIG.exists():
        return ["config.yaml absent (load_config would fall back to config.example.yaml placeholders)"]

    from app.config import load_config

    return missing_datasets_for(load_config("config.yaml"), *keys)


def require_datasets(*keys: str) -> None:
    """Skip the calling test unless every named dataset store is genuinely openable."""
    missing = missing_datasets(*keys)
    if missing:
        pytest.skip("operator dataset mount not available: " + "; ".join(missing))


def require_results_substrate(duckdb_path: str, list_id: str, view: str) -> None:
    """Skip unless `duckdb_path` really carries `view` with rows for `list_id`.

    Testing `Path(duckdb_path).exists()` is NOT this precondition. Any pytest run in the
    repo root can leave an EMPTY `results.duckdb` behind, and an empty file satisfies an
    exists() guard while carrying none of the display substrate — so the guard waves the
    test through and it dies on `Table with name v_post2020_display does not exist`.
    Deleting the stray file is a cleanup, not a fix: the next test run re-creates it.
    """
    import duckdb

    path = pathlib.Path(duckdb_path)
    if not path.exists():
        pytest.skip(f"results DB missing: {duckdb_path}")

    conn = dbconnect.connect(str(path), read_only=True, retry_s=2.0)
    try:
        present = conn.execute(
            "SELECT count(*) FROM duckdb_views() WHERE view_name = ?", [view]
        ).fetchone()[0]
        if not present:
            pytest.skip(f"results DB {duckdb_path} carries no {view} (empty/stale DB)")
        n = conn.execute(
            f"SELECT count(*) FROM {view} WHERE list_id = ?", [list_id]
        ).fetchone()[0]
        if not n:
            pytest.skip(f"results DB {duckdb_path} has no {view} rows for {list_id}")
    finally:
        conn.close()


ALL_SIX = (
    "pixel_area",
    "sbtn_area",
    "jrc_area",
    "int_dist",
    "tcl_drivers",
    "tcl_year",
)
