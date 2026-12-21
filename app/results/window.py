# SPDX-License-Identifier: Apache-2.0

"""The alerts date window of a list: derive its floor and stamp from stored data, and validate a custom window
against them.

ONE resolver for every surface (the alerts tab, the Location Map, the all-locations map, the grid's
`alert_end`/edition end, and the CSV/PDF captions): `resolve_window` below. A run's default end is the data
coverage date it stored, so a list stamp is MAX(window_end), never a later alert day. Only when every stored
row is an OPEN run AND that stored end still equals the current coverage date is it captioned as the latest
available data; an older stored end is 'config'. A list with no results yet falls back to the publisher's
content date for the int_dist version in use, else the run date. No caller resolves a window from
`AnalysisConfig()` alone: that drops the publisher tier and drifts from the end a new run stores.
"""

from __future__ import annotations

import logging
from datetime import date as _date
from typing import Literal, NamedTuple

from fastapi import HTTPException

from app.results.alerts_dates import iso_from_alert_day_number

logger = logging.getLogger(__name__)

Source = Literal["alerts_results", "alerts_stored", "day_bins", "config_default"]


class ListWindow(NamedTuple):
    floor: str
    stamp: str
    source: Source


class ResolvedWindow(NamedTuple):
    """The ONE resolved alerts window of a list: the bounds the run holds (`floor`/`stamp`), the window the
    operator sees (`start`/`end`, the configured override on top), and where each bound came from."""
    start: str
    end: str
    floor: str
    stamp: str
    start_mode: str
    end_mode: str
    # The wire vocabulary is unchanged so every existing reader keeps its honest caption: 'declared'
    # is the current coverage date (every stored row open and the stored end still matches the chain;
    # only then may a surface say "latest available data"), 'config' is any non-data bound (an older
    # stored end, day bins only, a pending list, or the run date), and 'custom' is an explicit
    # configured end.
    stamp_source: Literal["declared", "config", "custom"]
    source: Source


def publisher_stamp(cfg) -> str | None:
    """Tier 2.5 for a list with NO stored window: the publisher's declared content end date for the int_dist
    version this config opens. Total by construction — a missing source/URI/token or an unreadable answer is
    None, and the caller falls through to the run date (which `stamp_source` then captions as config).

    This is the tier a bare `AnalysisConfig()` cannot see; asking it here keeps a list-level window (the
    all-locations map, a list with no alerts rows, the grid's edition end) on the same end a new run stores.
    """
    if cfg is None:
        return None
    try:
        from app.core import publisher_dates, sourceconfig  # lazy: keeps this module's import closure small

        return publisher_dates.declared_end_date(
            cfg, sourceconfig.effective_source(cfg, "int_dist").location
        )
    except Exception as exc:  # noqa: BLE001 - a total function: never turn a readable list into a failed one
        logger.warning("list window: the publisher content date tier could not run (%s)", type(exc).__name__)
        return None


def _run_date_iso() -> str:
    """The run date (UTC calendar date) — the open window's end before any list has results."""
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).date().isoformat()


def _coverage_stamp(cfg) -> str | None:
    """The current coverage date visible from config alone: the manifest override, else the cached
    publisher date. None when neither answers (a store-attrs-only chain needs an opened dataset, which
    a list reader must not open); an unknown coverage date is NOT a match, so the list is captioned
    config rather than risk calling a stale stored end the latest available data."""
    declared = getattr(getattr(cfg, "datasets", None), "declared_constants", None) or {}
    raw = declared.get("max_alert_day") if isinstance(declared, dict) else None
    if raw is not None:
        try:
            return iso_from_alert_day_number(int(float(raw)))
        except (TypeError, ValueError, OverflowError):
            pass
    return publisher_stamp(cfg)


def resolve_list_window(conn, cfg, list_id: str) -> ListWindow:
    """Derive (floor_str, stamp_str) for a list's alerts window — the per-list source.

    MIN(window_start)/MAX(window_end) from alerts_results. The stamp is the stored coverage end, never
    a later alert day. When every stored row is an 'open' run AND the stored end still equals the
    current coverage date, the chain supplied that end (`alerts_stored`, captioned declared); a stale
    stored end, or any older/run-date row, makes the list's end a non-data bound (`alerts_results`,
    captioned config). Only when no results exist: MIN/MAX(day_number) from alert_day_bins; else the
    configured floor and the publisher's content date (tier 2.5), then the run date. All alerts
    consumers share this one window source (no drift).
    """
    win_row = conn.execute(
        "SELECT MIN(window_start), MAX(window_end), COUNT(*), "
        "SUM(CASE WHEN window_end_mode = 'open' THEN 1 ELSE 0 END), "
        "SUM(CASE WHEN window_end_mode = 'open_run_date' THEN 1 ELSE 0 END) "
        "FROM alerts_results WHERE list_id = ?",
        [list_id],
    ).fetchone()
    if win_row and win_row[0] is not None and win_row[1] is not None:
        floor, stored_end = str(win_row[0]), str(win_row[1])
        n_open = win_row[3] or 0
        if win_row[4]:
            # Rows a run ended at the run date: read their end as the last day of the version the run recorded.
            stored_end, n_open = _corrected_list_end(conn, cfg, list_id, n_open)
        all_open = bool(win_row[2]) and n_open == win_row[2]
        coverage = _coverage_stamp(cfg) if all_open else None
        # An unknown coverage date is not a match: only a known, equal coverage date may caption the
        # stored end as the latest available data.
        current = all_open and coverage is not None and stored_end == coverage
        return ListWindow(floor, stored_end,
                          "alerts_stored" if current else "alerts_results")
    bin_row = conn.execute(
        "SELECT MIN(day_number), MAX(day_number) FROM alert_day_bins WHERE list_id = ?",
        [list_id],
    ).fetchone()
    if bin_row and bin_row[0] is not None and bin_row[1] is not None:
        return ListWindow(
            iso_from_alert_day_number(int(bin_row[0])),
            iso_from_alert_day_number(int(bin_row[1])),
            "day_bins",
        )
    return ListWindow(
        cfg.analysis.alerts_start_floor,
        publisher_stamp(cfg) or _run_date_iso(),
        "config_default",
    )


def recorded_version_end(conn, cfg, list_id: str) -> str | None:
    """The last available day of the int_dist version the list's run RECORDED (`lists.dataset_version`): the
    publisher's declared end for that version when a run (or `publisher_stamp`) already cached it, else the date in
    its version name, through `declared_end_date`'s read seam. The seam here never touches the network, so showing an
    already-run list makes no publisher request, and the name date is never cached. None when the run recorded no
    int_dist location with a version token. Total: any failure is None."""
    try:
        from app.core import publisher_dates  # lazy: keeps this module's import closure small
        from app.results import vintage

        if cfg is None:
            from app.config import load_config

            cfg = load_config()

        def _cached_only(token: str) -> str:
            """A stored publisher answer only; a miss is a named failure, never a request (and never cached)."""
            entry = publisher_dates._load_cache(cfg).get(token)
            if isinstance(entry, dict) and isinstance(entry.get("end_date"), str):
                return entry["end_date"]
            raise publisher_dates.PublisherReadFailed("not_cached")

        row = conn.execute("SELECT dataset_version FROM lists WHERE list_id = ?", [list_id]).fetchone()
        rec = vintage.recorded_version(row[0] if row else None, "int_dist")
        return publisher_dates.declared_end_date(
            cfg, rec["upstream_location"] or rec["uri"], read=_cached_only
        )
    except Exception as exc:  # noqa: BLE001 - a total function: never turn a readable list into a failed one
        logger.warning("list window: the recorded alerts version could not be read (%s)", type(exc).__name__)
        return None


def corrected_end(stored_end, mode, recorded_end: str | None):
    """THE one rule for a stored end the run took from the run date (mode 'open_run_date'): it reads as the last day
    of the recorded version, when that day is known and not after the stored end. Any other end is unchanged. Counts
    are unchanged: no alert lies past the last day of the version that was counted."""
    if mode == "open_run_date" and recorded_end is not None and stored_end is not None \
            and recorded_end <= str(stored_end):
        return recorded_end
    return stored_end


def correct_row_ends(conn, cfg, list_id: str, rows: list[dict]) -> None:
    """In place: each row whose `window_end_mode` is 'open_run_date' gets `corrected_end`. The recorded version is
    looked up once, and only when such a row exists."""
    if not any(r.get("window_end_mode") == "open_run_date" for r in rows):
        return
    recorded = recorded_version_end(conn, cfg, list_id)
    if recorded is None:
        return
    for r in rows:
        r["window_end"] = corrected_end(r.get("window_end"), r.get("window_end_mode"), recorded)


def _corrected_list_end(conn, cfg, list_id: str, n_open: int) -> tuple[str, int]:
    """The list end with every run-date row corrected, and the open count with the corrected rows counted as open (their
    end now comes from the data). Unchanged when the recorded version is unknown."""
    rows = conn.execute(
        "SELECT window_end, window_end_mode, COUNT(*) FROM alerts_results "
        "WHERE list_id = ? AND window_end IS NOT NULL GROUP BY window_end, window_end_mode",
        [list_id],
    ).fetchall()
    recorded = recorded_version_end(conn, cfg, list_id)
    ends = []
    for end, mode, count in rows:
        fixed = corrected_end(end, mode, recorded)
        if mode == "open_run_date" and fixed != end:
            n_open += count
        ends.append(str(fixed))
    return max(ends), n_open


def stamp_source(source: Source, cfg) -> Literal["declared", "config", "custom"]:
    """WHERE a list's alerts end bound came from — the one rule every caption reads.

    'custom'   — the operator configured an explicit end date (alerts_end_date is a date).
    'declared' — every stored row is an open run and the stored end still equals the current coverage
                 date (`resolve_list_window` has already checked both). Only this value means
                 "latest available data".
    'config'   — any non-data bound: a stale/older stored end, a list with day bins only (its MAX is
                 the last counted alert day, not the coverage date), or no results yet (the
                 publisher's date or the run date). It is NOT evidence of the latest alert date and
                 must never be captioned as such (F-1 honesty). The wire keeps this existing value so
                 every current caption reader stays honest without a UI change.
    """
    if cfg.analysis.alerts_end_date not in ("auto", None):
        return "custom"
    return "declared" if source == "alerts_stored" else "config"


def resolve_window(conn, cfg, list_id: str) -> ResolvedWindow:
    """THE one resolved alerts window of a list — what every surface shows and clamps against.

    `resolve_list_window` supplies the bounds the data holds (the list's stored window when it has one, so a
    pre-fix run keeps its stored end); `resolve_alerts_window` applies the operator's configured override on top
    and returns the modes. `end` is the window's end every surface must use for its seed, its calendar maximum
    and any clamp — never the raw stored stamp, and never a second resolution.
    """
    from app.config import resolve_alerts_window  # lazy: app.config pulls the whole config model

    lw = resolve_list_window(conn, cfg, list_id)
    w = resolve_alerts_window(cfg.analysis, lw.floor, lw.stamp)
    return ResolvedWindow(
        start=w["start_date"],
        end=w["end_date"],
        floor=lw.floor,
        stamp=lw.stamp,
        start_mode=w["start_mode"],
        # The stored mode keeps 'open'/'open_run_date'; a reader gets 'auto' for any non-custom end.
        end_mode="custom" if w["end_mode"] == "custom" else "auto",
        stamp_source=stamp_source(lw.source, cfg),
        source=lw.source,
    )


def validate_custom_window(start: str, end: str, floor_str: str, stamp_str: str):
    """Parse + bounds-check a custom [start,end] against [floor,stamp].
    parse failure -> 'start/end must be ISO YYYY-MM-DD'; out-of-bounds -> 'window out of
    bounds: ...'. Shared by all alerts consumers.
    """
    try:
        s = _date.fromisoformat(start)
        e = _date.fromisoformat(end)
    except ValueError:
        raise HTTPException(400, "start/end must be ISO YYYY-MM-DD")
    floor = _date.fromisoformat(floor_str)
    stamp = _date.fromisoformat(stamp_str)
    if not (floor <= s <= e <= stamp):
        raise HTTPException(400,
            f"window out of bounds: floor={floor} start={s} end={e} stamp={stamp}")
    return s, e
