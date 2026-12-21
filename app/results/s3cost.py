# SPDX-License-Identifier: Apache-2.0

"""The read side of a run's S3 measurement (`s3_metering`, written by app/core/s3meter.py) and the cost
arithmetic: requests x config price + bytes x config $/GB (`datasets.cost_model`). Lives in app.results (no app.core
import) so the lists router may read it."""

from __future__ import annotations

from app.s3_ops import CACHE_OP

GIB = 1024 ** 3


def cost_usd(cost_model, by_op: dict[str, int], nbytes: int) -> float:
    """GET, HEAD and OTHER at the GET price; LIST at the LIST price; bytes at the transfer price per GB (1024^3)."""
    get_like = sum(int(by_op.get(op, 0)) for op in ("GET", "HEAD", "OTHER"))
    lists = int(by_op.get("LIST", 0))
    return (get_like * cost_model.get_per_1000 / 1000.0
            + lists * cost_model.list_per_1000 / 1000.0
            + int(nbytes) / GIB * cost_model.transfer_per_gb)


def price_columns(cost_model, op: str, requests: int, nbytes: int) -> list:
    """[get_per_1000, list_per_1000, transfer_per_gb, cost_usd, price_label] to STORE with one metered row (the price
    and label it is billed under, set where the row is first written). A CACHE row was never billed: cost 0. No model ->
    five NULLs (priced and marked estimated by the reader)."""
    if cost_model is None:
        return [None] * 5
    cost = 0.0 if op == CACHE_OP else cost_usd(cost_model, {op: requests}, nbytes)
    return [cost_model.get_per_1000, cost_model.list_per_1000, cost_model.transfer_per_gb, cost, cost_model.label]


def _has_table(conn) -> bool:
    return conn.execute("SELECT 1 FROM duckdb_tables() WHERE table_name = 's3_metering'").fetchone() is not None


def _summaries(rows) -> dict[str, dict]:
    """Per list: BILLED requests/bytes/cost (CACHE_OP rows are split out) plus the cache amounts. `cost` is the sum of
    the STORED per-row cost; `estimated` is True when any row had no stored price (priced by `_row_cost`)."""
    out: dict[str, dict] = {}
    for list_id, dataset, op, requests, nbytes, cost, estimated, label in rows:
        s = out.setdefault(list_id, {"requests": 0, "bytes": 0, "cost": 0.0, "estimated": False,
                                     "cache_requests": 0, "cache_bytes": 0, "datasets": {}, "labels": set()})
        if op == CACHE_OP:
            s["cache_requests"] += int(requests)
            s["cache_bytes"] += int(nbytes)
            continue
        d = s["datasets"].setdefault(dataset, {"dataset": dataset, "requests": 0, "bytes": 0, "by_op": {}})
        s["requests"] += int(requests)
        s["bytes"] += int(nbytes)
        s["cost"] += cost
        s["estimated"] = s["estimated"] or estimated
        s["labels"].add(label)
        d["requests"] += int(requests)
        d["bytes"] += int(nbytes)
        d["by_op"][op] = d["by_op"].get(op, 0) + int(requests)
    return out


def label_fields(labels) -> dict:
    """{price_labels: sorted distinct labels, price_label: the sole label, None when mixed (or none)}. Never a joined string."""
    got = sorted({lb for lb in labels if lb is not None})
    return {"price_labels": got, "price_label": got[0] if len(got) == 1 else None}


def row_label(cost_model, label) -> tuple[str, bool]:
    """(label, estimated) of one stored row: its own label; a row with none (from before the column) reports the
    CURRENT label and is marked estimated. Nothing is backfilled."""
    return (label, False) if label is not None else (cost_model.label, True)


def _row_cost(cost_model, op: str, stored, null_requests: int, null_bytes: int) -> tuple[float, bool]:
    """(cost, estimated) of one grouped row: the stored cost of the rows billed at a recorded price, plus the rows with
    no stored price (a legacy row, or a run DB from an older build) priced at the CURRENT model and marked estimated.
    Nothing is backfilled: the legacy row stays unpriced in the table."""
    cost = float(stored or 0.0)
    if op == CACHE_OP or not (null_requests or null_bytes):
        return cost, False
    return cost + cost_usd(cost_model, {op: null_requests}, null_bytes), True


def reading_kind(phase: str) -> str:
    """What a stored `s3_metering.phase` counts as for the user: the list's analysis ('analysis'),
    or viewing its maps (every other phase: 'precompute' = the viz tiers prepared for the map, 'hydrate' = an
    on-demand map window). The stored phase names are kept as written; this is the one place that groups them."""
    return "analysis" if phase == "analysis" else "map"


def _costed(s: dict) -> dict:
    datasets = [s["datasets"][k] for k in sorted(s["datasets"])]
    return {"requests": s["requests"], "bytes": s["bytes"], "cost_usd": s["cost"], "estimated": s["estimated"],
            "datasets": datasets, **label_fields(s["labels"]),
            # Reads served from the shared local zarr store: never billed, shown as their own amount
            "cache": {"requests": int(s.get("cache_requests", 0)), "bytes": int(s.get("cache_bytes", 0))}}


def s3_metering_columns(conn) -> set[str]:
    return {r[0] for r in conn.execute(
        "SELECT column_name FROM duckdb_columns() WHERE table_name = 's3_metering'").fetchall()}


def label_sql(conn, alias: str = "") -> str:
    """The stored price label column, or NULL for a display DB from before it existed."""
    return f"{alias}price_label" if "price_label" in s3_metering_columns(conn) else "NULL"


def _stored_cost_sql(conn, alias: str = "") -> str:
    """SELECT terms: the stored cost, and the requests / bytes of the rows with NO stored price. A display DB from before
    the price columns existed has none: every row is then unpriced (estimated)."""
    c, q, b = (f"{alias}{n}" for n in ("cost_usd", "requests", "bytes"))
    if "cost_usd" in s3_metering_columns(conn):
        return (f"SUM({c}), SUM(CASE WHEN {c} IS NULL THEN {q} ELSE 0 END), "
                f"SUM(CASE WHEN {c} IS NULL THEN {b} ELSE 0 END)")
    return f"NULL, SUM({q}), SUM({b})"


def current_run_ids(conn) -> dict[str, str | None]:
    """Each list's `current_run_id`: which run's rows it now shows. `{}` when the column does not exist
    yet (an older display DB): every list then keeps the legacy whole-list sums."""
    try:
        return {r[0]: r[1] for r in conn.execute("SELECT list_id, current_run_id FROM lists").fetchall()}
    except Exception:  # noqa: BLE001 - an absent column leaves every list on the legacy sum
        return {}


def list_reads(conn, cost_model) -> dict[str, dict]:
    """Per list: everything read from S3 for it so far (every phase), costed, plus the same split into its
    analysis and its map viewing. Lists that read nothing are absent.

    An in-place update keeps the superseded run's analysis rows (they stay stored under their run id),
    but they are not this list's current analysis: `analysis` counts only rows whose run_id is the list's
    `current_run_id` (a list with no recorded run id keeps today's sum — the legacy behaviour). The map viewing is
    unchanged."""
    if not _has_table(conn):
        return {}
    # list_id NULL = a read that belongs to no list (manifest / probe / size check / download): never a list's.
    rows = conn.execute(
        f"SELECT list_id, run_id, phase, dataset, op, {label_sql(conn)}, SUM(requests), SUM(bytes), {_stored_cost_sql(conn)} "
        f"FROM s3_metering WHERE list_id IS NOT NULL GROUP BY list_id, run_id, phase, dataset, op, {label_sql(conn)}"
    ).fetchall()
    current = current_run_ids(conn)
    by_kind: dict[str, list] = {"analysis": [], "map": []}
    served: list = []
    for list_id, run_id, phase, dataset, op, stored_label, requests, nbytes, stored, null_req, null_bytes in rows:
        cost, estimated = _row_cost(cost_model, op, stored, int(null_req), int(null_bytes))
        label, label_est = row_label(cost_model, stored_label)
        estimated = estimated or (label_est and op != CACHE_OP)
        kind = reading_kind(phase)
        if kind == "analysis":
            recorded = current.get(list_id)
            if recorded is not None and run_id != recorded:
                continue   # a superseded run's reads are kept, never served as this list's current analysis
        row = (list_id, dataset, op, requests, nbytes, cost, estimated, label)
        by_kind[kind].append(row)
        served.append(row)
    totals = _summaries(served)
    kinds = {kind: _summaries(kind_rows) for kind, kind_rows in by_kind.items()}
    out = {}
    for list_id, s in totals.items():
        entry = _costed(s)
        for kind in ("analysis", "map"):
            part = kinds[kind].get(list_id)
            entry[kind] = _costed(part) if part else {"requests": 0, "bytes": 0, "cost_usd": 0.0,
                                                                  "estimated": False, "datasets": [],
                                                                  "price_labels": [], "price_label": None,
                                                                  "cache": {"requests": 0, "bytes": 0}}
        out[list_id] = entry
    return out


def latest_measurement(conn, dataset: str) -> dict | None:
    """The most recent ANALYSIS measurement of `dataset`, per location of the list it was measured on:
    {basis_list_id, locations, bytes_per_location, requests_per_location: {op: n}}. None when never measured (or the
    measured list is gone, so it has no location count)."""
    if not _has_table(conn):
        return None
    # Only the basis list's current run is measured (a list that was updated in place keeps its
    # superseded run's rows, and summing them would double the per-location basis). A list with no recorded
    # run id keeps the legacy whole-list sum.
    try:
        has_current = conn.execute(
            "SELECT 1 FROM duckdb_columns() WHERE table_name = 'lists' AND column_name = 'current_run_id'"
        ).fetchone() is not None
    except Exception:  # noqa: BLE001
        has_current = False
    current_clause = "AND (l.current_run_id IS NULL OR m.run_id = l.current_run_id)" if has_current else ""
    row = conn.execute(
        f"""
        SELECT m.list_id, l.location_count
        FROM s3_metering m JOIN lists l ON l.list_id = m.list_id
        WHERE m.list_id IS NOT NULL AND m.dataset = ? AND m.phase = 'analysis' AND l.location_count > 0 {current_clause}
        ORDER BY m.recorded_at DESC, m.list_id DESC
        LIMIT 1
        """,
        [dataset],
    ).fetchone()
    if row is None:
        return None
    list_id, locations = row[0], int(row[1])
    current_run = None
    if has_current:
        cur = conn.execute("SELECT current_run_id FROM lists WHERE list_id = ?", [list_id]).fetchone()
        current_run = cur[0] if cur else None
    per_op = conn.execute(
        "SELECT op, SUM(requests), SUM(bytes) FROM s3_metering WHERE list_id = ? AND dataset = ? AND phase = 'analysis' "
        "AND op != ? "
        + ("AND run_id = ? " if current_run is not None else "")
        + "GROUP BY op",
        [list_id, dataset, CACHE_OP, *([current_run] if current_run is not None else [])],
    ).fetchall()
    nbytes = sum(int(r[2]) for r in per_op)
    return {"basis_list_id": list_id, "locations": locations, "bytes_per_location": nbytes / locations,
            "requests_per_location": {r[0]: int(r[1]) / locations for r in per_op}}
