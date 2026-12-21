# SPDX-License-Identifier: Apache-2.0

"""CSV export of a run: the unified CSV builders and the DuckDB COPY export.

DuckDB COPY ... TO '<literal path>'. COPY takes the target as a literal, so the path (built
from the configured csv_dir) is quoted with embedded single quotes doubled; the run_id filter
is a bound parameter.
"""
from __future__ import annotations
import os
import re
import math
import duckdb
from app import i18n
from app.results import attribution, queries
from app.results.csv_format import (
    BOM as _BOM,
    COMMA as _DEFAULT_DIALECT,
    CsvDialect,
    comment_cell,
    csv_cell,
    stamp_line,
    to_csv,
)  # noqa: F401
from app.results.version_stamp import dataset_version_stamp
from app.results.alerts_dates import iso_from_alert_day_number
from app.results.drivers import DRIVER_KEYS
from app.results.export_gate import require_list_export_permitted
from app.results.integrity import (
    COMPLETE,
    NOT_COMPUTED,
    assert_detail_export_finished,
    assert_export_scope_finished,
    finished_state_map,
    list_completeness,
    to_wire,
)

# The cell writer (`csv_cell`) and the row joiner (`to_csv`) live in app/results/csv_format.py, which owns the
# dialect (separator + decimal mark) and the machine header; they are imported here so every caller keeps reaching
# them through this module.


def csv_bytes_have_body(payload: bytes | None) -> bool:
    """True when a unified CSV bytes payload includes at least one body row.

    Coupled to to_csv() emitting CRLF separators with no trailing terminator and to
    unified_csv_bytes() encoding UTF-8 bytes with a BOM prefix and the attribution block.
    """
    if payload is None:
        return False
    table = attribution.strip_csv_block(payload.decode("utf-8"))
    return "\r\n" in table


def csv_ha(v):
    """Round ha/share to 4dp with JS Math.round (half-UP) semantics. Mirrors format.ts::csvHa.
    None/non-finite → None (renders as '' via csv_cell)."""
    if v is None or not math.isfinite(v):
        return None
    return math.floor(round(v * 1e4, 9) + 0.5) / 1e4

def _area_flag(v) -> bool:
    """Flag predicate: area>0 (NOT loss>0)."""
    return (v or 0) > 0

def _date_str(v) -> str:
    """window_start/end: datetime.date (alerts) OR str (detail) OR None → ''."""
    return str(v) if v is not None else ""

def build_post2020_csv(
    conn, list_id: str, years: list[int], *, lang: str = "en", dialect: CsvDialect = _DEFAULT_DIALECT
) -> str:
    assert_export_scope_finished(conn, list_id, None, analysis="post2020")

    data = queries.get_post2020_results(conn, list_id, gate_display=False)   # rows exclude aggregate(-1)
    states = finished_state_map(conn, list_id, analysis="post2020")
    list_status, list_computed, list_total = list_completeness(conn, list_id)
    pd = data.get("post2020_analysis_date") or ""
    dv = dataset_version_stamp(data.get("post2020_dataset_version"))
    header = (
        ["location_id", "location_name", "load_order", "status",
         "centroid_lat", "centroid_lon",
         "post2020_analysis_date", "post2020_dataset_version",
         "total_area_ha", "sbtn_area_ha", "jrc_area_ha",
         "sbtn_flag", "jrc_flag",
         "sbtn_loss_ha_post2020"] + [f"sbtn_loss_ha_{y}" for y in years] +
        ["jrc_loss_ha_post2020"]  + [f"jrc_loss_ha_{y}"  for y in years] +
        [f"driver_{k}_ha" for k in DRIVER_KEYS] +
        ["dominant_driver", "dominant_share", "dominant_is_mixed", "dominant_is_none",
         "error_code", "error_number", "explanation", "finished_state",
         "list_status", "list_locations_computed", "list_locations_total"]
    )
    body = []
    for r in data["rows"]:
        loc_id = int(r.get("location_id"))
        state = states.get(loc_id, NOT_COMPUTED)
        finished = state == COMPLETE
        finished_state = to_wire(state)

        sbtn_by_year = [csv_ha(r.get(f"sbtn_loss_{y}") or 0.0) if finished else "" for y in years]
        jrc_by_year = [csv_ha(r.get(f"jrc_loss_{y}") or 0.0) if finished else "" for y in years]

        code = r.get("error_code")
        explanation = _error_explanation_cell(
            code, r.get("error_codes"), r.get("explanation") if code is not None else "", None, lang
        )

        body.append(
            [r.get("location_id"), r.get("name"), r.get("load_order"), r.get("status"),
             r.get("centroid_lat"), r.get("centroid_lon"),          # RAW
             pd, dv,
             csv_ha(r.get("total_area_ha")) if finished else "",
             csv_ha(r.get("sbtn_area_ha")) if finished else "",
             csv_ha(r.get("jrc_area_ha")) if finished else "",
             _area_flag(r.get("sbtn_area_ha")) if finished else "",
             _area_flag(r.get("jrc_area_ha")) if finished else "",
             csv_ha(r.get("sbtn_loss_ha")) if finished else ""]
            + sbtn_by_year
            + [csv_ha(r.get("jrc_loss_ha")) if finished else ""]
            + jrc_by_year
            + [csv_ha(r.get(f"driver_{k}_ha")) if finished else "" for k in DRIVER_KEYS]
            + [
                r.get("dominant_driver") if finished else "",
                csv_ha(r.get("dominant_share")) if finished else "",
                bool(r.get("is_mixed")) if finished else "",
                bool(r.get("is_none")) if finished else "",
                code or "",
                _error_number_cell(code),
                explanation,
                finished_state,
                list_status,
                list_computed,
                list_total,
            ]
        )
    return to_csv([header, *body], dialect)

_EF_UNIT = "MgCO2e_per_Mg_production"


def build_ef_csv(
    conn, list_id: str, year: int | None = None, *, lang: str = "en", dialect: CsvDialect = _DEFAULT_DIALECT, cfg=None
) -> str:
    """One file per reporting year (default: the latest). A location with no yield has empty factor cells and its
    explanation says so; an errored one carries its error code, number and explanation, as the sibling CSVs do."""
    assert_export_scope_finished(conn, list_id, None, analysis="ef")

    data = queries.get_ef_results(conn, list_id, cfg, year=year)
    year = data["year"]
    states = finished_state_map(conn, list_id, analysis="ef")
    centroids = queries.get_ef_centroids(conn, list_id)
    list_status, list_computed, list_total = list_completeness(conn, list_id)
    ed = data.get("ef_analysis_date") or ""
    dv = dataset_version_stamp(data.get("ef_dataset_version"), ef=True)
    header = (
        ["location_id", "location_name", "load_order", "status",
         "centroid_lat", "centroid_lon",
         "ef_analysis_date", "ef_dataset_version",
         "total_area_ha",
         "reporting_year", "commodity", "commodity_code", "yield_kg_ha", "production_Mg",
         f"ef_total_{_EF_UNIT}", f"ef_co2_{_EF_UNIT}", f"ef_ch4_{_EF_UNIT}", f"ef_n2o_{_EF_UNIT}",
         "error_code", "error_number", "explanation", "finished_state",
         "list_status", "list_locations_computed", "list_locations_total"]
    )
    body = []
    for r in data["rows"]:
        loc_id = int(r["location_id"])
        state = states.get(loc_id, NOT_COMPUTED)
        finished = state == COMPLETE
        ef = r.get("ef") or {}
        code = r.get("error_code")
        if r["status"] == "yield_needed":
            explanation = i18n.t(lang, "ef.yieldNeeded", year=year)
        else:
            explanation = _error_explanation_cell(
                code, r.get("error_codes"), r.get("explanation") if code is not None else "", None, lang
            )
        lat, lon = centroids.get(loc_id, (None, None))
        body.append(
            [loc_id, r.get("name"), r.get("load_order"), r.get("status"),
             lat, lon,
             ed, dv,
             csv_ha(r.get("total_area_ha")) if finished else "",
             year if finished else "", r.get("commodity") or "", r.get("commodity_code") or "",
             r.get("yield_kg_ha") if r.get("yield_kg_ha") is not None else "",
             csv_ha(r.get("production_mg")) if r.get("production_mg") is not None else "",
             ef.get("total", ""), ef.get("co2", ""), ef.get("ch4", ""), ef.get("n2o", ""),
             code or "", _error_number_cell(code), explanation, to_wire(state),
             list_status, list_computed, list_total]
        )
    return to_csv([header, *body], dialect)


def _ef_detail_columns(conn, list_id: str, loc_id: int) -> tuple[list[str], list]:
    """The columns a location detail export of an ef list appends: the area, then per processed year the yield, the
    production and the four factors. Empty for a list that did not opt in."""
    row = conn.execute("SELECT analyses FROM lists WHERE list_id = ?", [list_id]).fetchone()
    if row is None or "ef" not in (row[0] or []):
        return [], []
    years = queries.ef_years(conn, list_id)
    names, values = ["ef_total_area_ha"], []
    area = None
    per_year = []
    for y in years:
        r = queries.get_ef_results(conn, list_id, year=y, location_id=loc_id)["rows"]
        r = r[0] if r else {}
        area = r.get("total_area_ha") if area is None else area
        ef = r.get("ef") or {}
        per_year.append([r.get("yield_kg_ha") if r.get("yield_kg_ha") is not None else "",
                         csv_ha(r.get("production_mg")) if r.get("production_mg") is not None else "",
                         ef.get("total", ""), ef.get("co2", ""), ef.get("ch4", ""), ef.get("n2o", "")])
        names += [f"yield_kg_ha_{y}", f"production_Mg_{y}", f"ef_total_{_EF_UNIT}_{y}", f"ef_co2_{_EF_UNIT}_{y}",
                  f"ef_ch4_{_EF_UNIT}_{y}", f"ef_n2o_{_EF_UNIT}_{y}"]
    if area is None:
        area = (conn.execute("SELECT total_area_ha FROM ef_results WHERE list_id = ? AND location_id = ?",
                             [list_id, loc_id]).fetchone() or [None])[0]
    values = [csv_ha(area) if area is not None else ""] + [c for cells in per_year for c in cells]
    return names, values


def build_alerts_csv(
    conn,
    list_id: str,
    years: list[int] | None = None,
    start_day: int | None = None,
    end_day: int | None = None,
    *,
    lang: str = "en",
    dialect: CsvDialect = _DEFAULT_DIALECT,
) -> str:
    assert_export_scope_finished(conn, list_id, None, analysis="alerts")
    states = finished_state_map(conn, list_id, analysis="alerts")
    list_status, list_computed, list_total = list_completeness(conn, list_id)

    # The no-range path intentionally preserves bytes when all rows are finished.
    if start_day is None and end_day is None:
        data = queries.get_alerts_results(conn, list_id)     # rows exclude aggregate(-1)
        ad = data.get("alerts_analysis_date") or ""
        dv = dataset_version_stamp(data.get("alerts_dataset_version"))
        header = ["location_id", "location_name", "load_order", "status",
                  "centroid_lat", "centroid_lon",
                  "alerts_analysis_date", "alerts_dataset_version",
                  "total_area_ha", "sbtn_area_ha", "jrc_area_ha",
                  "sbtn_flag", "jrc_flag",
                  "alert_area_ha", "alert_sbtn_area_ha", "alert_jrc_area_ha",
                  "window_start", "window_end",
                  "error_code", "error_number", "explanation", "finished_state",
                  "list_status", "list_locations_computed", "list_locations_total"]
        body = []
        export_rows = queries.alerts_consumer_rows(list(data["rows"]))
        for r in export_rows:
            loc_id = int(r.get("location_id"))
            state = states.get(loc_id, NOT_COMPUTED)
            finished = state == COMPLETE
            finished_state = to_wire(state)
            code = r.get("error_code")
            explanation = _error_explanation_cell(
                code, r.get("error_codes"), r.get("explanation") if code is not None else "", None, lang
            )
            body.append(
                [r.get("location_id"), r.get("name"), r.get("load_order"), r.get("status"),
                 r.get("centroid_lat"), r.get("centroid_lon"),
                 ad, dv,
                 csv_ha(r.get("total_area_ha")) if finished else "",
                 csv_ha(r.get("sbtn_area_ha")) if finished else "",
                 csv_ha(r.get("jrc_area_ha")) if finished else "",
                 _area_flag(r.get("sbtn_area_ha")) if finished else "",
                 _area_flag(r.get("jrc_area_ha")) if finished else "",
                 csv_ha(r.get("alert_area_ha")) if finished else "",
                 csv_ha(r.get("sbtn_alert_area_ha")) if finished else "",
                 csv_ha(r.get("jrc_alert_area_ha")) if finished else "",
                 _date_str(r.get("window_start")) if finished else "",
                 _date_str(r.get("window_end")) if finished else "",
                 code or "",
                 _error_number_cell(code),
                 explanation,
                 finished_state,
                 list_status,
                 list_computed,
                 list_total]
            )
        return to_csv([header, *body])

    if start_day is None or end_day is None:
        raise ValueError("start_day/end_day must be provided together")

    re = queries.reaggregate_from_bins(conn, list_id, start_day, end_day)
    prov = conn.execute(
        "SELECT processed_date, dataset_version FROM lists WHERE list_id = ?",
        [list_id],
    ).fetchone()
    ad = str(prov[0]) if prov and prov[0] is not None else ""
    dv = dataset_version_stamp(prov[1] if prov else None)
    window_start = iso_from_alert_day_number(start_day)
    window_end = iso_from_alert_day_number(end_day)

    header = ["location_id", "location_name", "load_order", "status",
              "centroid_lat", "centroid_lon",
              "alerts_analysis_date", "alerts_dataset_version",
              "total_area_ha", "sbtn_area_ha", "jrc_area_ha",
              "sbtn_flag", "jrc_flag",
              "alert_area_ha", "alert_sbtn_area_ha", "alert_jrc_area_ha",
              "window_start", "window_end",
              "error_code", "error_number", "explanation", "finished_state",
              "list_status", "list_locations_computed", "list_locations_total"]
    body = []
    export_rows = queries.alerts_consumer_rows(list(re["rows"]))
    for r in export_rows:
        loc_id = int(r.get("location_id"))
        state = states.get(loc_id, NOT_COMPUTED)
        finished = state == COMPLETE
        finished_state = to_wire(state)
        code = r.get("error_code")
        explanation = _error_explanation_cell(
            code, r.get("error_codes"), r.get("explanation") if code is not None else "", None, lang
        )
        body.append(
            [r.get("location_id"), r.get("name"), r.get("load_order"), r.get("status"),
             r.get("centroid_lat"), r.get("centroid_lon"),
             ad, dv,
             csv_ha(r.get("total_area_ha")) if finished else "",
             csv_ha(r.get("sbtn_area_ha")) if finished else "",
             csv_ha(r.get("jrc_area_ha")) if finished else "",
             _area_flag(r.get("sbtn_area_ha")) if finished else "",
             _area_flag(r.get("jrc_area_ha")) if finished else "",
             csv_ha(r.get("alert_area_ha")) if finished else "",
             csv_ha(r.get("sbtn_alert_area_ha")) if finished else "",
             csv_ha(r.get("jrc_alert_area_ha")) if finished else "",
             window_start if finished else "",
             window_end if finished else "",
             code or "",
             _error_number_cell(code),
             explanation,
             finished_state,
             list_status,
             list_computed,
             list_total]
        )
    return to_csv([header, *body])

def build_location_detail_csv(
    conn,
    list_id: str,
    loc_id: int,
    years: list[int],
    *,
    start_day: int | None = None,
    end_day: int | None = None,
    dialect: CsvDialect = _DEFAULT_DIALECT,
):
    d = queries.get_location_detail(
        conn,
        list_id,
        loc_id,
        years,
        start_day=start_day,
        end_day=end_day,
    )
    if d is None:
        return None                                       # caller → 404 / ClickException

    # Preserve 404 precedence: check finished state only after existence is confirmed.
    assert_detail_export_finished(conn, list_id, loc_id)
    list_status, list_computed, list_total = list_completeness(conn, list_id)

    header = (
        ["location_id", "location_name", "load_order", "status",
         "centroid_lat", "centroid_lon",
         "post2020_analysis_date", "post2020_dataset_version",
         "total_area_ha", "sbtn_area_ha", "jrc_area_ha",
         "sbtn_flag", "jrc_flag",
         "sbtn_loss_ha_post2020"] + [f"sbtn_loss_ha_{y}" for y in years] +
        ["jrc_loss_ha_post2020"]  + [f"jrc_loss_ha_{y}"  for y in years] +
        [f"driver_{k}_ha" for k in DRIVER_KEYS] +
        ["dominant_driver", "dominant_share", "dominant_is_mixed", "dominant_is_none",
         "alerts_analysis_date", "alerts_dataset_version",
         "alert_area_ha", "alert_sbtn_area_ha", "alert_jrc_area_ha",
         "window_start", "window_end", "annotation",
         "list_status", "list_locations_computed", "list_locations_total"]
    )
    lby_s = d.get("loss_by_year_sbtn") or {}
    lby_j = d.get("loss_by_year_jrc") or {}
    drv   = d.get("drivers") or {}
    sbtn_post = sum((lby_s.get(y) or 0) for y in years)
    jrc_post  = sum((lby_j.get(y) or 0) for y in years)
    def _alert(v):                                        # '' if None else csv_ha
        return "" if v is None else csv_ha(v)
    row = (
        [d.get("location_id"), d.get("name"), d.get("load_order"), d.get("status"),
         d.get("centroid_lat"), d.get("centroid_lon"),
         d.get("post2020_analysis_date"), dataset_version_stamp(d.get("post2020_dataset_version")),
         csv_ha(d.get("total_area_ha")), csv_ha(d.get("sbtn_area_ha")), csv_ha(d.get("jrc_area_ha")),
         _area_flag(d.get("sbtn_area_ha")), _area_flag(d.get("jrc_area_ha")),
         csv_ha(sbtn_post)] + [csv_ha(lby_s.get(y) or 0.0) for y in years] +
        [csv_ha(jrc_post)]  + [csv_ha(lby_j.get(y) or 0.0) for y in years] +
        [csv_ha(drv.get(k) or 0.0) for k in DRIVER_KEYS] +
        [d.get("dominant_driver"), csv_ha(d.get("dominant_share")),
         d.get("is_mixed"), d.get("is_none"),             # RAW (null-preserving)
         d.get("alerts_analysis_date"), dataset_version_stamp(d.get("alerts_dataset_version")),
         _alert(d.get("alert_area_ha")), _alert(d.get("sbtn_alert_area_ha")), _alert(d.get("jrc_alert_area_ha")),
         _date_str(d.get("window_start")), _date_str(d.get("window_end")),
         d.get("annotation"),
         list_status, list_computed, list_total]
    )
    ef_names, ef_values = _ef_detail_columns(conn, list_id, loc_id)
    return to_csv([header + ef_names, row + ef_values], dialect)

IMPORT_ERROR_CSV_COLUMNS = (
    "columnOrder",
    "columnName",
    "columnPhase",
    "columnStatus",
    "columnErrorCode",
    "columnErrorNumber",
    "columnExplanation",
)


def _error_number_cell(code: str | None):
    """The `error_number` cell: the standard number of the code (queries.ERROR_CODES), blank when the code
    carries none, so the machine number always sits next to the unchanged machine `error_code`."""
    number = queries.error_number(code)
    return "" if number is None else number


def _error_codes_for(code: str | None, codes) -> list[str]:
    """The ordered codes of one row: its list when it has one, else the legacy single `error_code`."""
    if isinstance(codes, list):
        ordered = [str(c) for c in codes if c]
        if ordered:
            return ordered
    return [code] if code else []


def _error_explanation_cell(
    code: str | None, codes, server_text: str | None, row_number: int | None, lang: str
) -> str:
    """The one explanation cell: each code as `<number> - <text>`, joined by `; `.

    A row with one code reads exactly as before (known code: its localized sentence led by its number;
    unknown code: the server's English text unchanged). A row with several codes lists every one, in
    order, so an item with several issues is not reduced to its first code in the file either."""
    ordered = _error_codes_for(code, codes)
    if not ordered:
        return ""
    if len(ordered) == 1:
        return queries.with_error_number(
            ordered[0], _localized_explanation(ordered[0], server_text, row_number, lang)
        )
    parts = []
    for one in ordered:
        parts.append(queries.with_error_number(
            one, _localized_explanation(one, None, row_number, lang)
        ))
    return "; ".join(parts)


def _record_value(record, field):
    """One record field from a JobRecordRow (attribute) or a mapping. The import CSV reads both shapes so
    it is testable without constructing the pydantic row, and the route passes the real rows unchanged."""
    if isinstance(record, dict):
        return record.get(field)
    return getattr(record, field, None)


# The row lead of a localized error sentence ("Row 2: ", "Ligne 2 : "), which a list export drops: a
# list's rows are locations, not lines of an uploaded file, so there is no row to name.
_ROW_LEAD_RE = re.compile(r"^.*\{row\}\s*:\s*")


def _localized_explanation(
    code: str | None, server_text: str | None, row_number: int | None, lang: str
) -> str:
    """The explanation from the error CODE (app/results/queries.py:ERROR_CODES) in `lang`: the ONE
    translation path every CSV export with an explanation cell goes through.

    With a `row_number` (the import review, whose rows are lines of the uploaded file) the sentence keeps
    its row lead: "Row 2: the location geometry could not be read.". Without one (a list export, whose rows
    are locations) the lead is dropped and the sentence stands alone, so the list CSV reads
    "The location geometry could not be read." - the same sentence the help page gives for that number.
    An unknown code falls back to the server's English text, never to a blank cell."""
    key = f"importCsv.error.{code}" if code else ""
    if key:
        try:
            if row_number is None:
                return _sentence_without_row_lead(i18n.t(lang, key))
            return i18n.t(lang, key, row=row_number)
        except KeyError:
            pass
    return str(server_text or code or "")


def _sentence_without_row_lead(template: str) -> str:
    """A localized error sentence that stands on its own: the `{row}` lead is dropped and the sentence is
    capitalized, so the list CSV cell is `1001 - The location geometry could not be read.` in English."""
    text = _ROW_LEAD_RE.sub("", template).strip()
    return text[:1].upper() + text[1:]


def build_import_errors_csv(
    records,
    *,
    total: int,
    lang: str = "en",
    dialect: CsvDialect = _DEFAULT_DIALECT,
) -> str:
    """The import review's error rows as a CSV table (no BOM, no preamble): localized header, 1-based
    Order, the stable machine `error_code` column with its standard number beside it, and the explanation
    rendered from that code in `lang` (with its row lead) and led by the same number (`1001 - <text>`).

    Extends the one export module (csv_format's quoting + formula guard); it is NOT a second CSV writer.
    """
    errors = [r for r in records if _record_value(r, "status") == "error"]
    header = [i18n.t(lang, f"importCsv.{column}") for column in IMPORT_ERROR_CSV_COLUMNS]
    body = []
    for record in errors:
        order = int(_record_value(record, "load_order") or 0) + 1
        code = _record_value(record, "error_code")
        phase = _record_value(record, "phase")
        status = _record_value(record, "status")
        body.append(
            [
                order,
                _record_value(record, "name") or "",
                i18n.t(lang, f"importCsv.phase{str(phase).capitalize()}"),
                i18n.t(lang, f"importCsv.status{str(status).capitalize()}"),
                code or "",
                _error_number_cell(code),
                _error_explanation_cell(
                    code,
                    _record_value(record, "error_codes"),
                    _record_value(record, "explanation"),
                    order,
                    lang,
                ),
            ]
        )
    return to_csv([header, *body], dialect)


def import_errors_csv_bytes(
    records,
    *,
    total: int,
    lang: str = "en",
    dialect: CsvDialect = _DEFAULT_DIALECT,
) -> bytes:
    """The import error CSV as UTF-8 bytes: BOM, the machine header, the localized denominator comment
    ("8 errors of 278"), then the table. F-1: only a FINISHED import reaches this function (the route
    refuses any other state), so the denominator is the finished analysis's own total."""
    errors = [r for r in records if _record_value(r, "status") == "error"]
    body = build_import_errors_csv(records, total=total, lang=lang, dialect=dialect)
    stamp = stamp_line(dialect, preamble=2, lang=lang)
    denominator = i18n.t(lang, "importCsv.denominator", errors=len(errors), total=total)
    block = (
        comment_cell(stamp) + "\r\n"
        + comment_cell("# " + denominator) + "\r\n"
    )
    return (_BOM + block + body).encode("utf-8")


def build_unified_csv(
    conn,
    list_id,
    analysis,
    years,
    loc_id=None,
    start_day: int | None = None,
    end_day: int | None = None,
    *,
    lang: str = "en",
    dialect: CsvDialect = _DEFAULT_DIALECT,
    year: int | None = None,
    cfg=None,
):
    """The export entry point every CSV export (API routes, CLI) goes through.

    A whole-list export is permitted only once the list is COMPLETE (else `ExportRefused`); a
    location export only once that location's analyses are finished (else `ExportBlocked`,
    raised inside `build_location_detail_csv`). `lang` is the language of the export: it reaches the
    explanation cell of a list CSV, which is the one translated value in the table.
    """
    if analysis in ("post2020", "alerts", "ef"):
        require_list_export_permitted(conn, list_id, analysis=analysis)
    if analysis == "post2020":
        return build_post2020_csv(conn, list_id, years, lang=lang, dialect=dialect)
    if analysis == "ef":
        return build_ef_csv(conn, list_id, year, lang=lang, dialect=dialect, cfg=cfg)
    if analysis == "alerts":
        return build_alerts_csv(
            conn, list_id, years, start_day=start_day, end_day=end_day, lang=lang, dialect=dialect
        )
    if analysis == "detail":
        return build_location_detail_csv(
            conn,
            list_id,
            loc_id,
            years,
            start_day=start_day,
            end_day=end_day,
            dialect=dialect,
        )
    raise ValueError(f"Unknown analysis '{analysis}' (expected post2020|alerts|ef|detail)")

def unified_csv_bytes(
    conn,
    list_id,
    analysis,
    years,
    loc_id=None,
    start_day: int | None = None,
    end_day: int | None = None,
    *,
    lang: str = "en",
    dialect: CsvDialect = _DEFAULT_DIALECT,
    year: int | None = None,
    cfg=None,
):
    """The CSV export as UTF-8 bytes: a byte-order mark, the machine header and the attribution block in `lang`,
    then the table in `dialect`. The column names and values stay machine-readable, except the error
    explanation cell, which is rendered in `lang` from the error code and led by its standard number."""
    body = build_unified_csv(
        conn,
        list_id,
        analysis,
        years,
        loc_id=loc_id,
        start_day=start_day,
        end_day=end_day,
        lang=lang,
        dialect=dialect,
        year=year,
        cfg=cfg,
    )
    if body is None:
        return None
    block = attribution.csv_block(
        "detail_ef" if analysis == "detail" and _list_has_ef(conn, list_id) else analysis,
        attribution.accessed_on(_list_meta(conn, list_id)),
        synthetic=attribution.is_synthetic(_list_dataset_version(conn, list_id)),
        lang=lang,
        dialect=dialect,
    )
    return (_BOM + block + body).encode("utf-8")


def _list_has_ef(conn, list_id) -> bool:
    row = conn.execute("SELECT analyses FROM lists WHERE list_id = ?", [list_id]).fetchone()
    return row is not None and "ef" in (row[0] or [])


def _list_meta(conn, list_id) -> dict | None:
    row = conn.execute(
        "SELECT run_started_at, run_finished_at, last_run FROM lists WHERE list_id = ?", [list_id]
    ).fetchone()
    return None if row is None else dict(zip(("run_started_at", "run_finished_at", "last_run"), row))


def _list_dataset_version(conn, list_id) -> str | None:
    row = conn.execute("SELECT dataset_version FROM lists WHERE list_id = ?", [list_id]).fetchone()
    return None if row is None else row[0]


def _safe_name(run_id: str) -> str:
    # ULID is [0-9A-Z]; defensively strip anything else before path interpolation.
    return re.sub(r"[^0-9A-Za-z_-]", "", run_id)


def _sql_string(value: str) -> str:
    """A SQL string literal for `value`, with embedded single quotes doubled."""
    return "'" + value.replace("'", "''") + "'"


def export_csv(con: duckdb.DuckDBPyConnection, run_id: str, csv_dir: str) -> dict[str, str]:
    os.makedirs(csv_dir, exist_ok=True)
    rid = _safe_name(run_id)
    post_path = os.path.join(csv_dir, f"post2020_{rid}.csv")
    alert_path = os.path.join(csv_dir, f"alerts_{rid}.csv")
    con.execute(
        f"COPY (SELECT * EXCLUDE (run_id) FROM run_post2020_results "
        f"WHERE run_id = ? ORDER BY location_id) TO {_sql_string(post_path)} (HEADER, DELIMITER ',')",
        [run_id],
    )
    con.execute(
        f"COPY (SELECT * EXCLUDE (run_id) FROM run_alerts_results "
        f"WHERE run_id = ? ORDER BY location_id) TO {_sql_string(alert_path)} (HEADER, DELIMITER ',')",
        [run_id],
    )
    return {"post2020": post_path, "alerts": alert_path}