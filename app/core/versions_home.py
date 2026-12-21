# SPDX-License-Identifier: Apache-2.0

"""The version home of one dataset: its versions joined from registry rows, cached copies and the Lists' recorded versions.

Pure functions (the API route reads the inputs). `app.core.versions` re-exports everything here."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path

from app.results.vintage import VersionDate, version_date_of


# ── the version home: one dataset's versions, joined from rows, copies and the Lists' recorded versions ─────────
# Pure: the route reads the inputs.

_COPY_RANK = {"shared": 0, "download": 1, "manual": 2}


def entry_identity(entry: dict) -> str:
    """The identity of one inventory entry: a shared store's folder name, an edition's `identity_for("local", path)`."""
    from app.core.cache_identity import identity_for

    if entry.get("kind") == "shared":
        return Path(str(entry["path"])).name
    return identity_for("local", str(entry["path"]))


def _row_identity(row: dict) -> str | None:
    from app.core.cache_identity import identity_for

    if row.get("origin") == "upstream":
        return identity_for("s3", row.get("upstream_location") or "", row.get("hash") or None) \
            if row.get("upstream_location") else None
    return identity_for("local", row["local_path"]) if row.get("local_path") else None


def _edition_row_id(entry: dict) -> str:
    return str(entry["id"]).split(":", 2)[2]


def _ref(list_id: str, name: str) -> dict:
    return {"list_id": str(list_id), "name": str(name)}


def _sorted_refs(refs) -> list[dict]:
    return sorted(refs, key=lambda r: (r["name"], r["list_id"]))


def _instant(text) -> tuple:
    """Sort key putting ISO strings of mixed forms (`Z`, `+00:00`, offsets, fractions) in chronological order; a value
    that does not parse sorts after every parsable one, by its text."""
    try:
        raw = str(text)
        dt = datetime.fromisoformat(raw[:-1] + "+00:00" if raw.endswith("Z") else raw)
    except ValueError:
        return (1, 0.0, str(text))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return (0, dt.timestamp(), str(text))


def _lists_date(recs: list[dict]) -> VersionDate:
    return version_date_of(min((r["date"] for r in recs if r.get("date_kind") == "manifest_updatetime"), default=None, key=_instant),
                           min((r["date"] for r in recs if r.get("date_kind") == "copied"), default=None, key=_instant))


def version_home(cfg_key: str, rows: list[dict], entries: list[dict], records: list[tuple[str, str, dict]],
                 selected_row: dict | None, current_identity: str | None, snapshot_entry: dict | None,
                 read_at: str | None) -> dict:
    """One dataset's version home (the numbered steps below).

    `rows` are the registry rows, `entries` the inventory entries of this dataset (each carrying its `identity`),
    `records` the `(list_id, name, recorded_version(...))` of every List. Returns `{cfg_key, current_listed,
    versions, lists_unrecorded, users}`, where `users` maps an entry id to its per-copy users (step 7)."""
    vs: dict[str, dict] = {}

    def version(key: str) -> dict:
        return vs.setdefault(key, {"key": key, "rows": [], "copies": [], "lists": [], "idents": set()})

    row_version: dict[str, str] = {}
    for row in rows:  # steps 1-2
        cid = row.get("hash") or row.get("local_fingerprint")
        v = version(f"content:{cid}" if cid else f"row:{row['version_id']}")
        v["rows"].append(row)
        row_version[row["version_id"]] = v["key"]
        ident = _row_identity(row)
        if ident:
            v["idents"].add(ident)

    pending: list[tuple[str, str, dict]] = []
    unrecorded: list[dict] = []
    for list_id, name, rec in records:
        if rec.get("state") != "recorded":
            unrecorded.append(_ref(list_id, name))  # step 6
            continue
        cid = rec.get("content_id")
        key = row_version.get(rec.get("version_id") or "") or (f"content:{cid}" if cid else None)
        if key is None:
            pending.append((list_id, name, rec))
            continue
        v = version(key)
        v["lists"].append((list_id, name, rec))
        v["idents"].add(rec["identity"])

    ordered = sorted(entries, key=lambda e: (_COPY_RANK.get(e["kind"], 9), _instant(e.get("first_cached") or ""), e["id"]))
    for e in ordered:  # step 4
        ident = e["identity"]
        if e["kind"] != "shared":
            key = row_version.get(_edition_row_id(e))
        else:
            holders = [v["key"] for v in vs.values() if ident in v["idents"]]
            key = holders[0] if len(holders) == 1 else None
        if key is None:
            key = f"store:{ident}"
        v = version(key)
        v["copies"].append(e)
        if e["kind"] == "shared":
            v["idents"].add(ident)

    for list_id, name, rec in pending:  # step 5
        ident = rec["identity"]
        holders = [v for v in vs.values() if ident in v["idents"]]
        store = vs.get(f"store:{ident}")
        v = store or (holders[0] if len(holders) == 1 else version(f"identity:{ident}"))
        v["lists"].append((list_id, name, rec))
        v["idents"].add(ident)

    users: dict[str, list[dict]] = {}  # step 7, the per-copy users
    for e in entries:
        vid = _edition_row_id(e) if e["kind"] != "shared" else None
        users[e["id"]] = _sorted_refs(
            _ref(lid, name) for lid, name, rec in records
            if rec.get("state") == "recorded"
            and (rec["identity"] == e["identity"] or (vid is not None and rec.get("version_id") == vid)))

    snap_loc = ((snapshot_entry or {}).get("location") or "").rstrip("/")
    snap_hash = (snapshot_entry or {}).get("hash")
    current_key = None  # step 9
    if selected_row is not None:
        current_key = row_version.get(selected_row["version_id"])
    elif current_identity:
        holders = [v["key"] for v in vs.values() if current_identity in v["idents"]]
        current_key = f"store:{current_identity}" if f"store:{current_identity}" in vs else (
            holders[0] if len(holders) == 1 else None)

    out: list[dict] = []
    for v in vs.values():
        d = version_date_of(min((r["updatetime"] for r in v["rows"] if r.get("updatetime")), default=None, key=_instant),
                            min((r["copied_at"] for r in v["rows"] if r.get("copied_at")), default=None, key=_instant))  # step 8
        if d.date is None:
            d = _lists_date([rec for _l, _n, rec in v["lists"]])
        if d.date is None:
            firsts = [c["first_cached"] for c in v["copies"] if c["kind"] == "shared" and c.get("first_cached")]
            d = VersionDate(min(firsts, key=_instant), "first_cached") if firsts else VersionDate(None, None)
        up = [r for r in v["rows"] if r.get("origin") == "upstream"]
        wri = None
        if up:
            latest = [r for r in up if snapshot_entry and (r.get("upstream_location") or "").rstrip("/") == snap_loc
                      and (r.get("hash") or None) == (snap_hash or None)]
            row = latest[0] if latest else min(up, key=lambda r: _instant(r.get("copied_at") or ""))
            wri = {"latest": bool(latest), "listed_at": read_at if latest else row.get("copied_at")}
        out.append({"key": v["key"], "date": d.date, "date_kind": d.date_kind, "current": v["key"] == current_key,
                    "wri": wri, "lists": _sorted_refs(_ref(lid, n) for lid, n, _r in v["lists"]),
                    "copies": [c["id"] for c in v["copies"]]})
    out.sort(key=lambda r: r["key"])  # step 10: key, then newest date first (the sort is stable), undated last
    parsable = [r for r in out if r["date"] and _instant(r["date"])[0] == 0]
    rest = [r for r in out if not (r["date"] and _instant(r["date"])[0] == 0)]
    out = sorted(parsable, key=lambda r: _instant(r["date"]), reverse=True) + rest
    return {"cfg_key": cfg_key, "current_listed": current_key is not None, "versions": out,
            "lists_unrecorded": _sorted_refs(unrecorded), "users": users}
