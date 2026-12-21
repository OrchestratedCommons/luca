# SPDX-License-Identifier: Apache-2.0

"""The permanent history of every billed S3 read (`s3_metering`): per day, list, phase and dataset, with the price each
read was billed at. Read-only: it sums what was STORED (app/results/s3cost.py prices only the rows that carry no price,
at the current model, and marks them estimated). A deleted list stays named (the name stored with its rows) and is
flagged `deleted`; a read that belongs to no list (manifest / probe / size check / download) has a null list."""

from __future__ import annotations

from app.results import s3cost
from app.s3_ops import CACHE_OP


def history(conn, cost_model) -> dict:
    """{rows: [{day, list_id, list_name, deleted, phase, dataset, requests_by_op, cache_requests, bytes, cost_usd,
    estimated, price_label, price_labels}], totals: {requests, bytes, cost_usd, estimated, price_label, price_labels}},
    newest day first. Each row carries the label(s) it was billed under; a legacy row (no stored label) reports the
    current label and is estimated."""
    if not s3cost._has_table(conn):
        return {"rows": [], "totals": {"requests": 0, "bytes": 0, "cost_usd": 0.0, "estimated": False,
                                                                 **s3cost.label_fields([])}}
    cols = s3cost.s3_metering_columns(conn)
    name_sql = "MAX(m.list_name)" if "list_name" in cols else "NULL"
    has_lists = conn.execute("SELECT 1 FROM duckdb_tables() WHERE table_name = 'lists'").fetchone() is not None
    join = "LEFT JOIN lists l ON l.list_id = m.list_id" if has_lists else "LEFT JOIN (SELECT NULL AS list_id, NULL AS name) l ON FALSE"
    stored = s3cost._stored_cost_sql(conn, "m.")
    label = s3cost.label_sql(conn, "m.")
    rows = conn.execute(f"""
        SELECT CAST(m.recorded_at AS DATE), m.list_id, {name_sql}, MAX(l.name), BOOL_OR(l.list_id IS NOT NULL),
               m.phase, m.dataset, m.op, {label}, SUM(m.requests), SUM(m.bytes), {stored}
        FROM s3_metering m {join}
        GROUP BY 1, m.list_id, m.phase, m.dataset, m.op, {label}
        ORDER BY 1 DESC, m.list_id NULLS LAST, m.phase, m.dataset, m.op
    """).fetchall()
    out: dict[tuple, dict] = {}
    for day, list_id, stored_name, live_name, live, phase, dataset, op, stored_label, requests, nbytes, st, null_req, null_bytes in rows:
        cost, estimated = s3cost._row_cost(cost_model, op, st, int(null_req), int(null_bytes))
        lb, label_est = s3cost.row_label(cost_model, stored_label)
        key = (day, list_id, phase, dataset)
        r = out.setdefault(key, {
            "day": str(day), "list_id": list_id,
            "list_name": None if list_id is None else (stored_name or live_name or list_id),
            "deleted": list_id is not None and not live,
            "phase": phase, "dataset": dataset, "requests_by_op": {}, "cache_requests": 0, "bytes": 0,
            "cost_usd": 0.0, "estimated": False, "_labels": set()})
        if op == CACHE_OP:
            r["cache_requests"] += int(requests)
            continue
        r["requests_by_op"][op] = r["requests_by_op"].get(op, 0) + int(requests)
        r["bytes"] += int(nbytes)
        r["cost_usd"] += cost
        r["estimated"] = r["estimated"] or estimated or label_est
        r["_labels"].add(lb)
    items = list(out.values())
    for r in items:
        r.update(s3cost.label_fields(r.pop("_labels")))
    totals = {"requests": sum(sum(r["requests_by_op"].values()) for r in items),
              "bytes": sum(r["bytes"] for r in items), "cost_usd": sum(r["cost_usd"] for r in items),
              "estimated": any(r["estimated"] for r in items),
              **s3cost.label_fields(lb for r in items for lb in r["price_labels"])}
    return {"rows": items, "totals": totals}
