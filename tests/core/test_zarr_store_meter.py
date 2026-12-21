# SPDX-License-Identifier: Apache-2.0
"""The meter split (cache hits are unbilled) and the re-run measurement."""
from __future__ import annotations

import duckdb
import pytest

from app.config import CostModelConfig
from app.core import s3meter, zarr_store
from app.results import schema, s3cost
from tests.zarr_store_support import KEY, make_cfg, make_source, read_band

pytestmark = pytest.mark.register

GIB = 1024 ** 3


@pytest.fixture(autouse=True)
def _clean_store_state():
    zarr_store.reset_outcomes()
    zarr_store.release_leases()
    yield
    zarr_store.release_leases()


def _chunk_gets(srv) -> int:
    return len([r for r in srv.requests if r["method"] == "GET" and "/c/" in r["path"]])


def _metadata_requests(srv) -> int:
    markers = ("zarr.json", ".zgroup", ".zarray", ".zattrs", ".zmetadata")
    return len([r for r in srv.requests if any(m in r["path"] for m in markers)])


def test_hits_unbilled(tmp_path):
    srv, _src = make_source(tmp_path)
    cfg = make_cfg(tmp_path, srv)

    with s3meter.metering("L1", "analysis") as run1:
        read_band(cfg)
    assert _chunk_gets(srv) > 0
    assert all(op != s3meter.CACHE_OP for _ds, op, _n, _b in run1.rows())

    srv.requests.clear()
    with s3meter.metering("L1", "analysis") as run2:
        read_band(cfg)

    assert _chunk_gets(srv) == 0, "a hit makes no S3 request"
    cache_rows = [row for row in run2.rows() if row[1] == s3meter.CACHE_OP]
    assert cache_rows, "a hit is recorded as its own operation"
    assert sum(row[2] for row in cache_rows) > 0
    assert sum(row[3] for row in cache_rows) > 0, "the cached bytes are measured"


def test_estimate_excludes_hits(tmp_path):
    con = duckdb.connect()
    con.execute(schema.DDL_S3_METERING)
    con.execute("CREATE TABLE lists (list_id TEXT, location_count INTEGER)")
    con.execute("INSERT INTO lists VALUES ('L1', 2)")
    con.executemany(
        "INSERT INTO s3_metering (list_id, run_id, phase, dataset, op, requests, bytes) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
            ["L1", "run1", "analysis", KEY, "GET", 10, 1024],
            ["L1", "run1", "analysis", KEY, "CACHE", 5, 512],
        ],
    )
    cost_model = CostModelConfig()

    reads = s3cost.list_reads(con, cost_model)
    entry = reads["L1"]
    assert entry["requests"] == 10, "cache hits are excluded from billed requests"
    assert entry["bytes"] == 1024, "cache hits are excluded from billed bytes"
    assert entry["cache"] == {"requests": 5, "bytes": 512}
    expected = 10 * cost_model.get_per_1000 / 1000.0 + 1024 / GIB * cost_model.transfer_per_gb
    assert entry["cost_usd"] == pytest.approx(expected), "cache hits are excluded from cost"
    assert entry["analysis"]["cache"] == {"requests": 5, "bytes": 512}

    measured = s3cost.latest_measurement(con, KEY)
    assert measured is not None
    assert measured["bytes_per_location"] == 512.0
    assert "CACHE" not in measured["requests_per_location"]
    con.close()


def test_rerun_billed_near_zero(tmp_path):
    srv, _src = make_source(tmp_path)
    cfg = make_cfg(tmp_path, srv)

    with s3meter.metering("L1", "analysis") as run1:
        read_band(cfg)
    assert _chunk_gets(srv) > 0, "run 1 reads the chunks from S3"
    assert sum(n for _ds, op, n, _b in run1.rows() if op == "GET") > 0

    srv.requests.clear()
    with s3meter.metering("L1", "analysis") as run2:
        read_band(cfg)

    assert _chunk_gets(srv) == 0, "run 2 on the same version makes no billed chunk GET"
    billed = [(ds, op, n, b) for ds, op, n, b in run2.rows() if op != s3meter.CACHE_OP]
    get_requests = sum(n for _ds, op, n, _b in billed if op == "GET")
    assert get_requests <= _metadata_requests(srv), "run 2's billed requests are metadata keys only"
