# SPDX-License-Identifier: Apache-2.0

"""Re-running a list on current data, and the "Newer data available" marker.

A rerun uses the list's stored locations, processed by the normal job pipeline on today's sources.
`mode="copy"` (the default, and what an absent `mode` means) makes a NEW list named "<name> (2)"/" (3)" (never a
date) and never writes the original, so old analyses stay retained and exportable for comparison;
`mode="in_place"` re-runs the SAME list id and swaps its display rows atomically at completion, so the list keeps
its name, created_at and notes and shows only the previous run until the swap.
`app/core/refresh.recompute_list` is NOT used: it rewrites a list's tables outside the one display commit lock and
without the per-run history/measurement rules the in-place swap keeps.

ONE comparison function (`compare`) serves both the preview and the Lists marker: per dataset, what the list's run
RECORDED against what the dataset reads NOW.
- recorded `source_identity` vs `cache_identity.source_identity` now;
- an older run carries only {uri, root}: its source kind + location vs the effective source's;
- nothing recorded for the dataset -> `changed` None: unknown is never claimed as changed or unchanged.
Everything is local (the source store, the manifest SNAPSHOT, the version registry): no request, nothing billed.
"""

from __future__ import annotations

import json
import os
import re

from app.config import AppConfig

# The English UI names of the datasets (web/src/locales/en/common.json settings.datasetName; a test keeps the two equal).
FRIENDLY_NAMES = {
    "pixel_area": "Pixel area",
    "sbtn_area": "SBTN natural forests",
    "jrc_area": "JRC global forest cover 2020",
    "int_dist": "Disturbance alerts",
    "tcl_drivers": "Tree-cover loss drivers",
    "tcl_year": "Tree-cover loss year",
    "filtered_tcl_year": "Tree-cover loss for emissions accounting (2001-2025)",
    "emis_co2": "Gross CO2 emissions from tree-cover loss",
    "emis_ch4": "Gross CH4 emissions from tree-cover loss (CO2e)",
    "emis_n2o": "Gross N2O emissions from tree-cover loss (CO2e)",
}

COST_NOT_ACKNOWLEDGED = "RERUN_COST_NOT_ACKNOWLEDGED"
ALREADY_RUNNING = "RERUN_ALREADY_RUNNING"
EF_ALREADY_PRESENT = "RERUN_EF_ALREADY_PRESENT"
ADD_NEEDS_IN_PLACE = "RERUN_ADD_ANALYSES_NEEDS_IN_PLACE"
LIST_NOT_COMPLETE = "RERUN_ADD_EF_LIST_NOT_COMPLETE"
LIST_CHECK_FAILED = "RERUN_LIST_CHECK_FAILED"
MAX_NAME = 200


def _kind_of(location: str) -> str:
    if location.startswith("s3://"):
        return "s3"
    if location.startswith(("http://", "https://")):
        return "https"
    return "local"


def current_sources(cfg: AppConfig, *, with_versions: bool = True, ef: bool = False) -> dict[str, dict | None]:
    """What each dataset reads NOW: {cfg_key: {kind, location, origin, version, updatetime, identity}} (None when the
    dataset has no configured source). `with_versions` False (the Lists marker, which only compares identities) skips the
    version-registry read. The date goes through the one rule (`vintage.version_date_of`), so there is no second
    copy of it here. `ef`: the list's analyses include ef, so its source layers are read too (`datasets.dataset_keys`)."""
    from app.core import cache_identity, sourceconfig, versions
    from app.core.datasets import dataset_keys
    from app.results.vintage import version_date_of

    out: dict[str, dict | None] = {}
    for cfg_key in dataset_keys(ef):
        try:
            source = sourceconfig.effective_source(cfg, cfg_key)
            identity = cache_identity.source_identity(cfg, cfg_key)
        except KeyError:
            out[cfg_key] = None
            continue
        prov: dict = {}
        if with_versions:
            try:
                prov = versions.provenance_for(cfg, cfg_key, source)
            except Exception:  # noqa: BLE001 - an unreadable registry leaves the version unknown, never guessed
                prov = {}
        out[cfg_key] = {
            "kind": source.source_kind,
            "location": source.location,
            "origin": source.location_origin,
            "version": prov.get("version_id"),
            "updatetime": version_date_of(prov.get("upstream_updatetime"), prov.get("version_copied_at")).date,
            "identity": identity,
        }
    return out


def ef_pass_sources(cfg: AppConfig, *, with_versions: bool = True) -> dict[str, dict | None]:
    """What the ef-only pass reads NOW: `current_sources` for the keys `datasets.ef_only_keys` names (the pixel area and
    the ef layers), never the other main-set sources."""
    from app.core.datasets import ef_only_keys

    keys = ef_only_keys()
    return {k: v for k, v in current_sources(cfg, with_versions=with_versions, ef=True).items() if k in keys}


def _ef_kw(ef: bool) -> dict:
    """`current_sources` keyword arguments for a list's analyses: `ef=True` only for a list that opted in, so a non-ef
    list calls it exactly as before."""
    return {"ef": True} if ef else {}


def _recorded(dataset_version, cfg_key: str) -> dict | None:
    """The List's record for ONE dataset, read through the ONE reader (`vintage.recorded_version`), or None when the
    record carries no location for it — `compare`'s kind/location branch needs one, and `changed` None is "unknown",
    never a claim.

    The kind fallback (`_kind_of`) and the location order (`uri` before `upstream_location`) belong to this reader;
    the recorded fields come from `recorded_version`.
    """
    from app.results.vintage import recorded_version

    recorded = recorded_version(dataset_version, cfg_key)
    if recorded["state"] == "not_captured":
        return None
    location = recorded["uri"] or recorded["upstream_location"]
    if not location:
        return None
    return {
        "kind": recorded["source_kind"] or _kind_of(location),
        "location": location,
        "version": recorded["version_id"],
        "updatetime": recorded["date"],
        "identity": recorded["identity"],
    }


def compare(dataset_version, current: dict[str, dict | None]) -> list[dict]:
    """Per dataset (in the fixed dataset order): {cfg_key, name, original, current, changed, billed}."""
    rows = []
    for cfg_key, now in current.items():
        orig = _recorded(dataset_version, cfg_key)
        if orig is None or now is None:
            changed = None
        elif orig["identity"]:
            changed = orig["identity"] != now["identity"]
        else:
            changed = (orig["kind"], orig["location"].rstrip("/")) != (now["kind"], now["location"].rstrip("/"))
        public = lambda d: None if d is None else {k: d[k] for k in ("kind", "location", "version", "updatetime")}  # noqa: E731
        rows.append({
            "cfg_key": cfg_key,
            "name": FRIENDLY_NAMES.get(cfg_key, cfg_key),
            "original": public(orig),
            "current": public(now),
            "changed": changed,
            "billed": bool(now and now["kind"] == "s3"),
        })
    return rows


def newer_data_available(dataset_version, current: dict[str, dict | None]) -> bool:
    return any(row["changed"] is True for row in compare(dataset_version, current))


# ── naming ──────────────────────────────────────────────────────────────────────────────────────────────────────────
def new_name(conn, original: str) -> str:
    """"<original> (2)", "<original> (3)" ... (the first name no list has); the original part is shortened so the
    whole stays within the list-name limit. Never a date: the `date_label` request field is accepted and ignored.
    ANY trailing " (n)" is treated as a series suffix and stripped once to form the BASE, so a copy of "Farm A (2)"
    is "Farm A (3)", never "Farm A (2) (2)", and a copy of a name that merely ends in "(n)" continues that series
    too (a copy of "Harvest (2025)" is "Harvest (2)"; a copy of "X (2) (3)" keeps the earlier suffix and is
    "X (2) (2)"). A taken name compares trimmed and case-folded, so "x (2)" blocks "X (2)". Existing list names
    are NEVER renamed. A copy never carries a locale date; the collision suffix keeps it distinguishable from the
    list it copies."""
    base = original.strip()
    suffix = re.search(r" \(([0-9]+)\)$", base)
    if suffix:
        base = base[: suffix.start()].rstrip()
    taken = {str(r[0]).strip().casefold() for r in conn.execute("SELECT name FROM lists").fetchall()}
    n = 2
    while True:
        tail = f" ({n})"
        candidate = base[: MAX_NAME - len(tail)].rstrip() + tail
        if candidate.strip().casefold() not in taken:
            return candidate
        n += 1


# ── preview ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def _estimate(conn, cfg: AppConfig, billed: list[str], location_count: int) -> dict | None:
    """The most recent measured reads per location of each billed dataset x this list's location count ("about").
    None when nothing is billed or any billed dataset was never measured (a partial estimate would understate)."""
    from app.results import s3cost

    if not billed or location_count <= 0:
        return None
    datasets, total_bytes, by_op = [], 0.0, {}
    for cfg_key in billed:
        m = s3cost.latest_measurement(conn, cfg_key)
        if m is None:
            return None
        nbytes = m["bytes_per_location"] * location_count
        reqs = {op: n * location_count for op, n in m["requests_per_location"].items()}
        datasets.append({"cfg_key": cfg_key, "bytes": nbytes, "requests": sum(reqs.values()),
                         "basis_list_id": m["basis_list_id"], "bytes_per_location": m["bytes_per_location"]})
        total_bytes += nbytes
        for op, n in reqs.items():
            by_op[op] = by_op.get(op, 0) + n
    cm = cfg.datasets.cost_model
    return {"bytes": total_bytes, "requests": sum(by_op.values()), "by_op": by_op,
            "cost_usd": s3cost.cost_usd(cm, {k: round(v) for k, v in by_op.items()}, round(total_bytes)),
            "price_label": cm.label, "datasets": datasets}


def _list_row(conn, list_id: str):
    return conn.execute(
        "SELECT name, commodity, dataset_version FROM lists WHERE list_id = ?", [list_id]).fetchone()


def _location_rows(conn, list_id: str) -> list[tuple]:
    return conn.execute(
        "SELECT location_id, load_order, name, geometry_geojson, area_ha_target, annotation "
        "FROM post2020_results WHERE list_id = ? AND location_id >= 0 ORDER BY load_order NULLS LAST, location_id",
        [list_id],
    ).fetchall()


def _ef_yields(conn, list_id: str) -> dict[int, dict[int, float]]:
    """{location_id: {year: yield_kg_ha}} stored for the list (display input state); {} when there is none."""
    import duckdb

    try:
        rows = conn.execute("SELECT location_id, year, yield_kg_ha FROM ef_yield "
                            "WHERE list_id = ? AND yield_kg_ha IS NOT NULL", [list_id]).fetchall()
    except duckdb.CatalogException:   # a display DB written before the ef tables existed
        return {}
    out: dict[int, dict[int, float]] = {}
    for loc, year, y in rows:
        out.setdefault(int(loc), {})[int(year)] = float(y)
    return out


def _ef_state(conn, list_id: str) -> tuple[bool, dict[int, dict]]:
    """(whether the list opted in to the emissions-factor analysis, {location_id: {display, code}} stored for it).
    A display DB written before the ef tables existed is (False, {})."""
    import duckdb

    row = conn.execute("SELECT analyses FROM lists WHERE list_id = ?", [list_id]).fetchone()
    if row is None or "ef" not in (row[0] or []):
        return False, {}
    try:
        rows = conn.execute("SELECT location_id, commodity, commodity_code FROM ef_results "
                            "WHERE list_id = ? AND commodity IS NOT NULL", [list_id]).fetchall()
    except duckdb.CatalogException:
        return True, {}
    return True, {int(loc): {"display": d, "code": c} for loc, d, c in rows}


_NOT_COMPLETE_MSG = "Emissions factors can only be added to a list whose analysis has finished."


def _is_complete(conn, list_id: str) -> bool:
    """Adding emissions factors needs a finished list (the one completeness carrier, `integrity.list_completeness`)."""
    from app.results import integrity

    return integrity.list_completeness(conn, list_id)[0] == integrity.LIST_COMPLETE


def list_check_cost(cfg: AppConfig) -> dict:
    """The most a list check can cost, from configuration: one GET per list file, each bounded by
    `manifest_max_bytes`, priced with the configured cost model. An upper bound, never an exact price."""
    from app.core import upstream
    from app.results import s3cost

    requests = len(upstream.manifest_uris(cfg))
    max_bytes = requests * (int(cfg.datasets.upstream.manifest_max_bytes) + 1)
    model = cfg.datasets.cost_model
    return {"requests": requests, "max_bytes": max_bytes,
            "max_cost_usd": s3cost.cost_usd(model, {"GET": requests}, max_bytes),
            "price_label": model.label}


def last_list_read_at(cfg: AppConfig) -> str | None:
    """The last successful WRI list read recorded locally (never a request); None when none has succeeded."""
    from app.core import upstream

    snapshot = upstream.load_snapshot(cfg)
    at = snapshot.get("read_at") if isinstance(snapshot, dict) else None
    return at if isinstance(at, str) and at else None


def run_setup(cfg: AppConfig) -> dict:
    """The setup a run will use, as the client states it before consent: Latest (manifest), a saved setup's name,
    "modified" after a hand edit since loading, or none. Read from the active pointer only; no request."""
    from app.core import profiles

    active = profiles.run_profile(cfg)
    name = active.get("name")
    state = active.get("state")
    if state == "none" or not name:
        return {"kind": "none", "name": None}
    if state == "modified":
        return {"kind": "modified", "name": name}
    if name == profiles.LATEST:
        return {"kind": "latest", "name": name}
    return {"kind": "saved", "name": name}


def dataset_rows(cfg: AppConfig, keys: list[str], *, dataset_version=None,
                 will_read: bool = False) -> list[dict]:
    """One row per dataset the run reads: group, whether the switch marks it, why not when unmarked, the edition
    read today and the edition the last saved WRI list names, plus what the original run recorded and what this run
    reads. Local files, folders and downloaded copies are never marked; an S3 source is marked only when the saved
    list names an edition for it. No request, no write."""
    from app.core import datasets, profiles, sourceconfig, upstream, versions
    from app.results.vintage import edition_date_of, recorded_version

    saved = upstream.load_snapshot(cfg)
    ef_keys = set(datasets.dataset_keys(ef=True)) - set(datasets.dataset_keys(ef=False))
    rows: list[dict] = []
    for cfg_key in keys:
        try:
            source = sourceconfig.effective_source(cfg, cfg_key)
        except KeyError:
            source = None
        target = _edition_named(saved, cfg, cfg_key)
        is_s3 = source is not None and source.source_kind == "s3"
        marked = bool(is_s3 and target)
        reason = None if marked else ("not_in_list" if is_s3 else "local")
        recorded = recorded_version(dataset_version, cfg_key) if dataset_version is not None else None
        original = None
        if recorded is not None and recorded["state"] != "not_captured":
            original = recorded["upstream_location"] or recorded["uri"]
        last_edition = original or None
        last_from = None
        if (recorded is not None and recorded["state"] != "not_captured"
                and recorded["source_kind"] in ("s3", "local")):
            last_from = recorded["source_kind"]
        last_updatetime = (recorded["date"] if recorded and recorded["date_kind"] == "manifest_updatetime" else None)
        last_date = edition_date_of(last_updatetime, last_edition)
        this_edition = source.location if source is not None else None
        this_date = None
        from_kind = source.source_kind if source is not None and source.source_kind in ("s3", "local") else None
        if source is not None:
            entry = (upstream.find_entry(saved, upstream.entry_name(cfg, cfg_key))
                     if will_read else None)
            try:
                row = versions.selected_version(cfg, cfg_key, source)
            except Exception:  # noqa: BLE001 - an unreadable registry leaves the edition date unknown
                row = None
            if will_read and source.source_kind == "s3":
                if target and entry is not None:
                    this_edition = target
                    this_date = edition_date_of(entry.get("updatetime"), target)
                else:
                    this_date = edition_date_of((row or {}).get("updatetime"), this_edition)
            elif will_read and source.source_kind == "local" and entry is not None and target:
                if isinstance(row, dict) and profiles._is_copy_of(row, entry):
                    this_date = edition_date_of(row.get("updatetime"), this_edition)
                else:
                    this_edition = target
                    from_kind = "s3"
                    this_date = edition_date_of(entry.get("updatetime"), target)
            else:
                this_date = edition_date_of((row or {}).get("updatetime"), this_edition)
        newer = None
        if last_edition and this_edition:
            newer = last_edition.rstrip("/") != this_edition.rstrip("/")
        rows.append({
            "dataset": cfg_key,
            "group": "emissions_factor" if cfg_key in ef_keys else "main",
            "marked": marked,
            "reason": reason,
            "current_edition": source.location if source is not None else None,
            "list_edition": target,
            "last_edition": last_edition,
            "last_date": last_date,
            "this_edition": this_edition,
            "this_date": this_date,
            "newer": newer,
            "from_": from_kind,
            "last_from": last_from,
        })
    return rows


def _marked_sources(cfg: AppConfig, keys: list[str], snapshot: dict | None) -> dict[str, str]:
    """The run-only source choice after a WRI list read: an S3 source gets the edition the list names; a local copy
    that is not WRI's current edition gets WRI's current S3 location for this run only. A current copy stays local
    and a dataset the list names no entry for stays as Settings says."""
    from app.core import profiles, sourceconfig, upstream, versions

    out: dict[str, str] = {}
    for cfg_key in keys:
        try:
            source = sourceconfig.effective_source(cfg, cfg_key)
        except KeyError:
            continue
        target = _edition_named(snapshot, cfg, cfg_key)
        if source.source_kind == "s3":
            if target:
                out[cfg_key] = target
            continue
        if source.source_kind != "local":
            continue
        entry = upstream.find_entry(snapshot, upstream.entry_name(cfg, cfg_key))
        if entry is None or not target:
            continue
        try:
            row = versions.selected_version(cfg, cfg_key, source)
        except Exception:  # noqa: BLE001 - an unreadable registry cannot prove the copy is current
            row = None
        if isinstance(row, dict) and profiles._is_copy_of(row, entry):
            continue
        out[cfg_key] = target
    return out


def _read_wri_list(cfg: AppConfig) -> dict:
    """The one reader of WRI's list on a switch-on run: reads once into memory and writes nothing. Tests may replace
    this seam to keep a fixture offline."""
    from app.core import upstream

    return upstream.read_manifest_for_run(cfg)


def _edition_named(snapshot: dict | None, cfg: AppConfig, cfg_key: str) -> str | None:
    from app.core import upstream

    return upstream.edition_named(snapshot, cfg, cfg_key)


def run_sources(cfg: AppConfig, *, analyses_ef: bool, add_ef: bool) -> dict[str, dict | None]:
    """The sources a run reads: the ef-only pass when adding ef, else the list's datasets."""
    if add_ef:
        return ef_pass_sources(cfg, with_versions=False)
    return current_sources(cfg, with_versions=False, **_ef_kw(analyses_ef))


def latest_run_config(cfg: AppConfig, *, keys: list[str], snapshot: dict | None,
                      switch_to_latest: bool) -> AppConfig:
    """The run-only config after a WRI list read: the editions the list names for the marked sources."""
    from app.core import sourceconfig

    return sourceconfig.run_scoped_config(cfg, switch_to_latest=switch_to_latest,
                                          sources=_marked_sources(cfg, keys, snapshot), snapshot=snapshot)


def advance_after_read(cfg: AppConfig, list_check: dict | None) -> None:
    """Advance Settings to the list just read, only under applied Latest and only after a successful read."""
    if run_setup(cfg)["kind"] == "latest" and list_check is not None and list_check.get("ok") is True:
        from app.core import upstream

        upstream.advance_latest(cfg)


def will_read_list(cfg: AppConfig, *, switch_to_latest: bool) -> bool:
    """The ONE rule for whether a run reads WRI's list: the switch is on, or the applied setup is Latest."""
    return bool(switch_to_latest) or run_setup(cfg)["kind"] == "latest"


def needs_ack(*, billed: list[str], will_read_list: bool) -> bool:
    """The ONE acknowledgement rule: a billed run or any run that will read WRI's list."""
    return bool(billed) or bool(will_read_list)


def billed_datasets(cfg: AppConfig, *, ef: bool = False) -> list[str]:
    """The datasets this run would read from S3 (the S3 keys of `run_sources`)."""
    sources = run_sources(cfg, analyses_ef=ef, add_ef=False)
    return [cfg_key for cfg_key, now in sources.items() if now and now["kind"] == "s3"]


def check_wri_list(cfg: AppConfig, *, billed: list[str], use_list_from: str | None, origin: str
                   ) -> tuple[dict | None, dict | None]:
    """Read WRI's list once for a run and return (check record, snapshot). Under Latest (`origin == "latest"`) the
    persisting reader writes the read record; a switch-on run under another setup reads in memory and writes nothing.

    A failed read refuses by name unless `use_list_from` names the previous list's read time exactly; that request
    then runs with the editions that earlier list names and records the failure and the branch that attempted it."""
    from app.core import upstream

    previous = upstream.load_snapshot(cfg)
    earlier = previous.get("read_at") if isinstance(previous, dict) else None
    earlier = earlier if isinstance(earlier, str) and earlier else None
    try:
        snapshot = upstream.read_manifest(cfg) if origin == "latest" else _read_wri_list(cfg)
        checked_at = snapshot.get("read_at") if isinstance(snapshot, dict) else None
        ok, cause, used = True, None, checked_at
    except upstream.UpstreamReadFailed as exc:
        if earlier is None or use_list_from != earlier:
            raise RerunRefused(
                LIST_CHECK_FAILED,
                "Could not read WRI's list of current data" + (f" ({exc.cause})" if exc.cause else "") +
                (f"; the last list was read at {earlier}. Run again with that list to use it." if earlier else "."),
                cause=exc.cause, used_list_from=earlier) from exc
        snapshot = previous
        checked_at, ok, cause, used = None, False, exc.cause, earlier
    check = {"checked_at": checked_at, "ok": ok, "cause": cause, "used_list_from": used,
             "origin": origin, "moved": []}
    return check, snapshot


def preview(cfg: AppConfig, conn, list_id: str, *, add_ef: bool = False,
            switch_to_latest: bool = False) -> dict | None:
    """`add_ef`: the preview of ADDING emissions factors in place: the datasets and the cost are those of the ef-only
    pass (`ef_pass_sources`), through the same `compare` and `_estimate`. Raises RerunRefused (by name) when the
    list already has ef. `switch_to_latest`: the run reads WRI's list first; only then does the preview state the
    list-check cost and an estimate for the marked editions (both from local data only; no request)."""
    from app.core import viz_status

    row = _list_row(conn, list_id)
    if row is None:
        return None
    name, _commodity, dataset_version = row
    count = len(_location_rows(conn, list_id))
    has_ef = _ef_state(conn, list_id)[0]
    if add_ef and has_ef:
        raise RerunRefused(EF_ALREADY_PRESENT, "This list already has emissions factors.")
    if add_ef:
        if not _is_complete(conn, list_id):
            raise RerunRefused(LIST_NOT_COMPLETE, _NOT_COMPLETE_MSG)
    datasets = compare(dataset_version, ef_pass_sources(cfg) if add_ef else current_sources(cfg, **_ef_kw(has_ef)))
    sources = run_sources(cfg, analyses_ef=has_ef, add_ef=add_ef)
    will_read = will_read_list(cfg, switch_to_latest=switch_to_latest)
    billed = [cfg_key for cfg_key, now in sources.items() if now and now["kind"] == "s3"]
    local_may_bill = will_read and any(now and now["kind"] == "local" for now in sources.values())
    rows = dataset_rows(cfg, [d["cfg_key"] for d in datasets], dataset_version=dataset_version,
                        will_read=will_read)
    marked = [r["dataset"] for r in rows if r["marked"]]
    # The count of tags a copy would carry. It uses the SAME selector the carry uses (`present_in`), so it
    # matches the rows the carry tags.
    viz_tags = len(viz_status.carried_tags(conn, list_id, present_in=list_id))
    return {
        "list_id": list_id,
        "name": name,
        "new_name": new_name(conn, name),
        "location_count": count,
        "datasets": datasets,
        "billed": billed,
        "estimate": _estimate(conn, cfg, billed, count),
        "price_label": cfg.datasets.cost_model.label,
        "viz_tags": viz_tags,
        # The preview reads only the local snapshot: when the list was last read, and (when the run will read it)
        # the most the check can cost and an estimate for the marked editions.
        "list_checked_at": last_list_read_at(cfg),
        "list_check_cost": list_check_cost(cfg) if will_read else None,
        "marked_estimate": _estimate(conn, cfg, marked, count) if will_read else None,
        "will_read_list": will_read,
        "local_may_bill": local_may_bill,
        # Which setup the run uses, and one row per dataset the run reads.
        "setup": run_setup(cfg),
        "dataset_rows": rows,
    }


# ── start ───────────────────────────────────────────────────────────────────────────────────────────────────────────
class RerunRefused(Exception):
    def __init__(self, code: str, message: str, **detail):
        super().__init__(message)
        self.code = code
        self.detail = detail


def start(cfg: AppConfig, list_id: str, *, acknowledge_cost: bool, use_list_from: str | None = None,
          mode: str = "copy", carry_viz_tags: bool = False, add_analyses: tuple[str, ...] = (),
          switch_to_latest: bool = False) -> dict | None:
    """Start a rerun of `list_id`.

    `mode="copy"` (the default, and what an absent `mode` means): a NEW list seeded in the normal processing
    state, named "<name> (2)"/" (3)" (never a date), the original untouched.

    `mode="in_place"`: the SAME list id is re-run on current data. Nothing of the list's display rows is seeded or
    touched while the run proceeds; the swap happens atomically at completion (contract.run_rerun_job).

    `carry_viz_tags` asks a COPY to carry the origin's visualization tags to the new list; an in-place update
    always re-queues its carried set (there is no choice to make for the same list).

    `add_analyses=("ef",)` (in place only): add the emissions-factor analysis to a list that has none, with the ef-only
    run (contract_rerun._run_ef_only); the list keeps showing everything it showed, plus ef.

    `switch_to_latest`: this run only reads the edition WRI's list names for each marked dataset. Settings never
    change. With the switch on, a billed run reads WRI's list once, after the acknowledgement and the row checks,
    before any job or list is created; with it off, the run reads Settings and makes no list read.

    `use_list_from` is the previous list read's instant; it is the only way to run after a failed check, on that
    earlier list.

    Returns None when the list does not exist. Raises RerunRefused (by name) when a run of this list is already in
    flight, the billed run was not acknowledged, or the list has no stored locations."""
    import threading

    from ulid import ULID

    from app.ingest import contract, jobstore
    from app.ingest.reader import Feature
    from app.results import bridge, dbconnect

    # One update at a time per list, refused BY NAME before anything is created or written. A job of this list
    # that is stuck in a worker state with no worker thread left is reclaimed first, so it cannot block forever.
    jobstore.sweep_stale_active(cfg, _stale_ceiling_s(cfg), list_id=list_id)
    active = jobstore.active_job_for_list(cfg, list_id)
    if active is not None:
        raise RerunRefused(ALREADY_RUNNING,
                           "A run of this list is already in progress; wait for it to finish or discard it.",
                           job_id=active["job_id"])

    con = dbconnect.connect(cfg.output.duckdb_path, read_only=True, retry_s=cfg.output.connect_retry_s)
    try:
        row = _list_row(con, list_id)
        if row is None:
            return None
        name, commodity, _dv = row
        rows = _location_rows(con, list_id)
        yields = _ef_yields(con, list_id)
        analyses_ef, ef_commodity = _ef_state(con, list_id)
        list_complete = _is_complete(con, list_id)
    finally:
        con.close()
    add_ef = "ef" in add_analyses
    if add_ef and mode != "in_place":
        raise RerunRefused(ADD_NEEDS_IN_PLACE, "Adding an analysis updates the list in place; choose the in-place mode.")
    if add_ef and analyses_ef:
        raise RerunRefused(EF_ALREADY_PRESENT, "This list already has emissions factors.")
    if add_ef and not list_complete:
        raise RerunRefused(LIST_NOT_COMPLETE, _NOT_COMPLETE_MSG)
    sources = run_sources(cfg, analyses_ef=analyses_ef, add_ef=add_ef)
    will_read = will_read_list(cfg, switch_to_latest=switch_to_latest)
    billed = [cfg_key for cfg_key, now in sources.items() if now and now["kind"] == "s3"]
    local_may_bill = will_read and any(now and now["kind"] == "local" for now in sources.values())
    if needs_ack(billed=billed, will_read_list=will_read) and acknowledge_cost is not True:
        raise RerunRefused(COST_NOT_ACKNOWLEDGED,
                           "This run reads from WRI online, billed to your AWS account: acknowledge the cost to start it.",
                           billed=billed)
    if not rows:
        raise RerunRefused("RERUN_NO_LOCATIONS", "This list has no stored locations to run again.")

    # Every step that can raise and does not need the list read runs before the read.
    feats = [
        Feature(
            location_id=int(r[0]),
            name=r[2] or "",
            geometry=json.loads(r[3]) if r[3] else None,
            # the stored analytic target carried forward, as refresh does: a rerun never un-marks an unreconciled area
            attrs=({"_aoi_derived": {"area_ha_target": r[4]}} if r[4] is not None else {})
            | ({"_ef_yield": yields[int(r[0])]} if int(r[0]) in yields else {})   # a stored yield is carried forward
            | ({"_ef_commodity": ef_commodity[int(r[0])]} if int(r[0]) in ef_commodity else {}),
        )
        for r in rows
    ]
    annotations = {int(r[0]): r[5] for r in rows if r[5] is not None}
    if add_ef:
        from app.ingest import ef_inputs

        # the list's stored commodity, through the one attach (no yield column: the stored yields are already carried)
        ef_inputs.attach_ef_inputs(feats, {"by_year": {}}, None, commodity)

    # Read WRI's list once after every refusal check. Under applied Latest the persisting reader records the read;
    # a switch-on run under any other setup reads in memory and writes nothing. A failed read refuses by name.
    is_latest = run_setup(cfg)["kind"] == "latest"
    list_check, snapshot = (None, None)
    run_cfg = cfg
    if will_read:
        origin = "latest" if is_latest else "switch"
        list_check, snapshot = check_wri_list(cfg, billed=billed, use_list_from=use_list_from, origin=origin)
        run_cfg = latest_run_config(cfg, keys=list(sources), snapshot=snapshot,
                                    switch_to_latest=bool(switch_to_latest))

    # The rerun request is ACCEPTED here: this instant is the new list's run_started_at, carried on the
    # placeholder now and in the run record until the commit. Settings move only after this instant.
    run_started_at = contract.run_clock()
    advance_after_read(cfg, list_check)

    if mode == "in_place":
        # The list's own rows are NOT seeded and NOT touched: it keeps showing the previous run until the swap.
        job_id = str(ULID())
        jobstore.create_job(cfg, job_id=job_id, list_id=list_id, list_name=name, commodity=commodity, tmp_path=None)
        try:
            threading.Thread(
                target=contract.run_rerun_job,
                args=(run_cfg,),
                kwargs={"job_id": job_id, "list_id": list_id, "list_name": name, "commodity": commodity,
                        "feats": feats, "annotations": annotations, "origin_list_id": list_id,
                        "run_started_at": run_started_at, "mode": "in_place",
                        "carry_viz_tags": not add_ef, "analyses_ef": analyses_ef or add_ef, "ef_only": add_ef,
                        "list_check": list_check},
                daemon=True,
                name=f"rerun-job-{job_id}",
            ).start()
        except RuntimeError:
            contract.fail_rerun(cfg, job_id, list_id, "THREAD_START_FAILED",
                                "Could not start the rerun worker.", remove_placeholder=False)
            raise
        return {"list_id": list_id, "job_id": job_id, "name": name, "billed": billed, "list_check": list_check}

    new_id, job_id = str(ULID()), str(ULID())
    with contract._DISPLAY_COMMIT_LOCK:
        con = dbconnect.connect(cfg.output.duckdb_path, retry_s=cfg.output.connect_retry_s)
        try:
            title = new_name(con, name)
            bridge.seed_pending_list(con, new_id, title, commodity, rows, run_started_at=run_started_at,
                                     ef_commodity=ef_commodity if analyses_ef else None)
        finally:
            con.close()
    jobstore.create_job(cfg, job_id=job_id, list_id=new_id, list_name=title, commodity=commodity, tmp_path=None)
    try:
        threading.Thread(
            target=contract.run_rerun_job,
            args=(run_cfg,),
            kwargs={"job_id": job_id, "list_id": new_id, "list_name": title, "commodity": commodity,
                    "feats": feats, "annotations": annotations, "origin_list_id": list_id,
                    "run_started_at": run_started_at, "mode": "copy",
                    "carry_viz_tags": bool(carry_viz_tags), "analyses_ef": analyses_ef,
                    "list_check": list_check},
            daemon=True,
            name=f"rerun-job-{job_id}",
        ).start()
    except RuntimeError:
        contract.fail_rerun(cfg, job_id, new_id, "THREAD_START_FAILED", "Could not start the rerun worker.")
        raise
    return {"list_id": new_id, "job_id": job_id, "name": title, "billed": billed, "list_check": list_check}


def _stale_ceiling_s(cfg: AppConfig) -> int:
    return int(getattr(cfg.ingest.async_upload, "job_stale_active_s", 3600))


# Job states after which a rerun placeholder can no longer be committed by its job.
_ENDED_JOB_STATES = ("interrupted", "error", "discarded", "expired")


def sweep_orphan_placeholders(cfg: AppConfig) -> list[str]:
    """Remove the rerun placeholders no job can still commit (startup, after `sweep_interrupted`).

    A crash between seeding a placeholder and its commit leaves an INCOMPLETE list of identity rows whose job is
    interrupted (or that never got a job row). Such a list never finishes, so it is removed like a rerun that
    failed before its commit. A placeholder whose list still has a live or done job is kept.
    """
    from app.ingest import contract, jobstore
    from app.results import bridge, dbconnect

    if not os.path.exists(cfg.output.duckdb_path):
        return []
    keep = jobstore.list_ids_with_jobs(cfg, exclude_states=_ENDED_JOB_STATES)
    removed: list[str] = []
    with contract._DISPLAY_COMMIT_LOCK:
        con = dbconnect.connect(cfg.output.duckdb_path, retry_s=cfg.output.connect_retry_s)
        try:
            for list_id in bridge.placeholder_list_ids(con):
                if list_id not in keep:
                    bridge.remove_pending_list(con, list_id)
                    removed.append(list_id)
        finally:
            con.close()
    return removed
