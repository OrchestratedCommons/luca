# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

import inspect
import json
import pathlib
import zipfile

import duckdb
import pytest
from fastapi.testclient import TestClient

import app.api.routers.lists as lists_mod
import app.ingest.reader as reader_mod
import app.ingest.readers as readers_registry
from app.api import deps
from app.api.main import create_app
from app.api.routers import _upload_common
from app.config import AppConfig, DatasetConfig, IngestConfig, OutputConfig
from app.ingest import (
    CSVMissingColumnsError,
    CorruptArchiveError,
    FileTooLargeError,
    UnsupportedFormatError,
    XlsxTooWideError,
    preview_and_report,
    propose_field_map_for_file,
    supported_extensions,
    validate_and_read,
)
from app.ingest.contract import _parse_dispatch_counted, _validate_file_gates
from app.ingest.reader import _count_xlsx_data_rows, _xlsx_sheet_rows, read_xlsx_features
from app.ingest.readers import detect_format, format_labels
from app.results import schema as result_schema

pytestmark = pytest.mark.register

ROOT = pathlib.Path(__file__).resolve().parents[2]
XLSX_FIXTURES = ROOT / "tests" / "fixtures" / "xlsx"
WIDTH_FIXTURES = {
    "honest": XLSX_FIXTURES / "W_honest.xlsx",
    "forged": XLSX_FIXTURES / "W_forged.xlsx",
    "absent": XLSX_FIXTURES / "W_absent.xlsx",
    "header_only": XLSX_FIXTURES / "W_header_only.xlsx",
    "positional": XLSX_FIXTURES / "W_positional.xlsx",
    "late": XLSX_FIXTURES / "W_late.xlsx",
    "narrow": XLSX_FIXTURES / "N_narrow.xlsx",
}


def _cfg(**ingest_overrides) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(
            root="/tmp/none",
            uris={
                "pixel_area": "pixel_area.zarr",
                "sbtn_area": "sbtn_area.zarr",
                "jrc_area": "jrc_area.zarr",
                "int_dist": "int_dist.zarr",
                "tcl_drivers": "tcl_drivers.zarr",
                "tcl_year": "tcl_year.zarr",
            },
        ),
        ingest=IngestConfig(**ingest_overrides),
    )


def _inspect_client(tmp_path, monkeypatch) -> tuple[TestClient, AppConfig]:
    db = str(tmp_path / "display.duckdb")
    con = duckdb.connect(db)
    result_schema.init_db(con, [2021, 2022])
    con.close()

    cfg = AppConfig(
        datasets=DatasetConfig(
            root="/tmp/none",
            uris={
                "pixel_area": "pixel_area.zarr",
                "sbtn_area": "sbtn_area.zarr",
                "jrc_area": "jrc_area.zarr",
                "int_dist": "int_dist.zarr",
                "tcl_drivers": "tcl_drivers.zarr",
                "tcl_year": "tcl_year.zarr",
            },
        ),
        output=OutputConfig(duckdb_path=db),
        ingest=IngestConfig(upload_enabled=True, field_map_ui_enabled=True),
    )

    deps.get_config.cache_clear()
    orig_deps_get_config = deps.get_config
    orig_lists_get_config = lists_mod.get_config
    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    monkeypatch.setattr(lists_mod, "get_config", lambda: cfg)

    app = create_app()
    app.dependency_overrides[orig_deps_get_config] = lambda: cfg
    app.dependency_overrides[orig_lists_get_config] = lambda: cfg
    return TestClient(app), cfg


def _point_coords(feature) -> tuple[float, float]:
    coords = feature.geometry["coordinates"]
    return float(coords[0]), float(coords[1])


def test_detection_and_suffix_plumbing():
    assert detect_format("x.xlsx") == "xlsx"
    assert detect_format("X.XLSX") == "xlsx"
    assert ".xlsx" in supported_extensions()
    assert _upload_common._safe_suffix("sites.xlsx") == ".xlsx"


def test_refusal_message_lists_supported_formats(monkeypatch):
    with pytest.raises(UnsupportedFormatError) as exc:
        detect_format("SYN_4326_Polygons.qmd")
    msg = str(exc.value)

    for label in format_labels():
        assert label in msg

    assert exc.value.detail["supported"] == sorted(supported_extensions())

    # Anti-hardcoding arm: if a format leaves the registry, its label leaves too.
    monkeypatch.delitem(readers_registry._EXTENSIONS, "kml", raising=False)
    with pytest.raises(UnsupportedFormatError) as exc2:
        detect_format("x.qmd")
    assert "KML" not in str(exc2.value)

    monkeypatch.setitem(readers_registry._EXTENSIONS, "newfmt", (".newfmt",))
    with pytest.raises(KeyError):
        format_labels()


def test_gate2_applies_to_xlsx_zip_expansion(tmp_path):
    bomb = tmp_path / "zipbomb.xlsx"
    with zipfile.ZipFile(bomb, "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr("xl/worksheets/sheet1.xml", b"0" * (5 * 1024 * 1024))
        z.writestr("[Content_Types].xml", "<Types/>")

    cap = bomb.stat().st_size + 1024  # pass compressed-size gate, fail uncompressed gate
    with pytest.raises(FileTooLargeError) as exc:
        _validate_file_gates(str(bomb), _cfg(max_upload_bytes=cap))

    assert set(exc.value.detail.keys()) == {"compressed", "uncompressed", "cap"}

    # Non-interference on committed fixtures.
    for name in (
        "00_SYN_4326_3857_XY_Area_Polygon.xlsx",
        "01_synthetic_fields_XY_Centroid_Polygon.xlsx",
        "A2_SYN_3857_XY_Radius.xlsx",
        "A2_SYN_4326_XY_Radius.xlsx",
        "RC_rowcount_twin.xlsx",
    ):
        _validate_file_gates(str(XLSX_FIXTURES / name), _cfg())


def test_rowcount_twin_matches_csv_contract():
    cfg = _cfg()
    csv_path = XLSX_FIXTURES / "RC_rowcount_twin.csv"
    xlsx_path = XLSX_FIXTURES / "RC_rowcount_twin.xlsx"

    feats_csv, counts_csv = _parse_dispatch_counted("csv", str(csv_path), cfg)
    feats_xlsx, counts_xlsx = _parse_dispatch_counted("xlsx", str(xlsx_path), cfg)

    assert (counts_csv.rows_in_file, counts_csv.rows_parsed, counts_csv.rows_dropped_pre_parse) == (3, 2, 1)
    assert (counts_xlsx.rows_in_file, counts_xlsx.rows_parsed, counts_xlsx.rows_dropped_pre_parse) == (3, 2, 1)
    assert len(feats_csv) == len(feats_xlsx) == 2


def test_structural_twin_parity_on_shipped_config():
    cfg = _cfg()
    pairs = [
        ("00_SYN_4326_3857_XY_Area_Polygon.csv", "00_SYN_4326_3857_XY_Area_Polygon.xlsx"),
        ("01_synthetic_fields_XY_Centroid_Polygon.csv", "01_synthetic_fields_XY_Centroid_Polygon.xlsx"),
    ]

    expected_diag = {
        "00_SYN_4326_3857_XY_Area_Polygon.csv": {"_validation_warnings"},
        "01_synthetic_fields_XY_Centroid_Polygon.csv": {"_validation_warnings"},
    }

    for csv_name, xlsx_name in pairs:
        feats_csv, counts_csv = _parse_dispatch_counted("csv", str(XLSX_FIXTURES / csv_name), cfg)
        feats_xlsx, counts_xlsx = _parse_dispatch_counted("xlsx", str(XLSX_FIXTURES / xlsx_name), cfg)

        assert (counts_csv.rows_in_file, counts_csv.rows_parsed) == (counts_xlsx.rows_in_file, counts_xlsx.rows_parsed)
        assert [f.location_id for f in feats_csv] == [f.location_id for f in feats_xlsx]
        assert [f.name for f in feats_csv] == [f.name for f in feats_xlsx]
        assert [f.geometry is None for f in feats_csv] == [f.geometry is None for f in feats_xlsx]
        assert all(f.geometry is not None and f.geometry["type"] == "Point" for f in feats_csv)
        assert all(f.geometry is not None and f.geometry["type"] == "Point" for f in feats_xlsx)
        codes_csv = {
            w.get("code") for f in feats_csv for w in f.attrs.get("_validation_warnings", [])
        }
        codes_xlsx = {
            w.get("code") for f in feats_xlsx for w in f.attrs.get("_validation_warnings", [])
        }
        assert "FIELD_MAP_GEOMETRY_NOT_WKT" in codes_csv
        assert "FIELD_MAP_GEOMETRY_NOT_WKT" in codes_xlsx

        src_keys_csv = {k for k in feats_csv[0].attrs if not k.startswith("_")}
        src_keys_xlsx = {k for k in feats_xlsx[0].attrs if not k.startswith("_")}
        assert src_keys_csv == src_keys_xlsx

        diag_keys_csv = {k for f in feats_csv for k in f.attrs if k.startswith("_")}
        diag_keys_xlsx = {k for f in feats_xlsx for k in f.attrs if k.startswith("_")}
        assert diag_keys_csv == diag_keys_xlsx == expected_diag[csv_name]


def test_crs_reprojection_oracle():
    cfg = _cfg()
    p_4326 = XLSX_FIXTURES / "A2_SYN_4326_XY_Radius.xlsx"
    p_3857 = XLSX_FIXTURES / "A2_SYN_3857_XY_Radius.xlsx"

    feats_4326, counts_4326 = _parse_dispatch_counted("xlsx", str(p_4326), cfg)
    feats_3857, counts_3857 = _parse_dispatch_counted("xlsx", str(p_3857), cfg, source_crs="EPSG:3857")

    assert (counts_4326.rows_in_file, counts_4326.rows_parsed) == (5, 5)
    assert (counts_3857.rows_in_file, counts_3857.rows_parsed) == (5, 5)
    assert all(f.geometry is not None for f in feats_4326)
    assert all(f.geometry is not None for f in feats_3857)

    for left, right in zip(feats_4326, feats_3857):
        lon_l, lat_l = _point_coords(left)
        lon_r, lat_r = _point_coords(right)
        assert abs(lon_l - lon_r) <= 1e-6
        assert abs(lat_l - lat_r) <= 1e-6


def test_xlsx_overrides_are_honored(tmp_path):
    cfg = _cfg()
    path = XLSX_FIXTURES / "A2_SYN_4326_XY_Radius.xlsx"

    feats_plain, _ = _parse_dispatch_counted("xlsx", str(path), cfg)
    feats_swapped, _ = _parse_dispatch_counted(
        "xlsx",
        str(path),
        cfg,
        overrides={"latitude": "Lon", "longitude": "Lat"},
    )

    assert _point_coords(feats_plain[0]) != _point_coords(feats_swapped[0])

    # Override-required arm.
    import openpyxl

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(["Plot", "Norte", "Este", "Radius"])
    ws.append(["A", "48.10", "67.40", "2.0"])
    custom = tmp_path / "norte_este.xlsx"
    wb.save(custom)
    wb.close()

    with pytest.raises(CSVMissingColumnsError):
        _parse_dispatch_counted("xlsx", str(custom), cfg)

    feats_custom, _ = _parse_dispatch_counted(
        "xlsx",
        str(custom),
        cfg,
        overrides={"latitude": "Norte", "longitude": "Este"},
    )
    assert len(feats_custom) == 1
    lon, lat = _point_coords(feats_custom[0])
    assert abs(lon - (67.40)) < 1e-9
    assert abs(lat - 48.10) < 1e-9


def test_xlsx_reaches_proposal_and_size_entry():
    cfg = _cfg()
    proposal = propose_field_map_for_file(str(XLSX_FIXTURES / "A2_SYN_4326_XY_Radius.xlsx"), cfg)

    assert proposal["format"] == "xlsx"
    assert proposal["supported"] is True
    assert proposal["header"] == ["Plot", "Lat", "Lon", "Radius"]

    by_target = {row["target"]: row for row in proposal["targets"]}
    assert by_target["latitude"]["column"] == "Lat"
    assert by_target["longitude"]["column"] == "Lon"
    assert by_target["geometry"]["column"] is None
    assert by_target["latitude"]["sample_values"]
    assert by_target["longitude"]["sample_values"]

    assert proposal["size_entry_enabled"] is True
    assert proposal["size_suggestion"] == {"column": "Radius", "kind": "radius"}


def test_widening_is_not_over_wide(tmp_path):
    cfg = _cfg()

    geojson = tmp_path / "x.geojson"
    geojson.write_text('{"type":"FeatureCollection","features":[]}', encoding="utf-8")
    p_geo = propose_field_map_for_file(str(geojson), cfg)
    assert p_geo["format"] == "geojson"
    assert p_geo["supported"] is True
    assert p_geo["geometry_source"] == "file"
    assert [t["target"] for t in p_geo["targets"]] == ["location_name", "crop_yield", "commodity"]

    csv_path = tmp_path / "x.csv"
    csv_path.write_text("Plot,Lat,Lon\nA,1.0,2.0\n", encoding="utf-8")
    p_csv = propose_field_map_for_file(str(csv_path), cfg)
    assert p_csv["supported"] is True
    assert p_csv["header"] == ["Plot", "Lat", "Lon"]


def test_malformed_xlsx_is_typed_and_http_surface_returns_422(tmp_path, monkeypatch):
    malformed = tmp_path / "malformed.xlsx"
    malformed.write_bytes(b"PK\x03\x04this is not a valid zip")

    with pytest.raises(CorruptArchiveError) as exc:
        propose_field_map_for_file(str(malformed), _cfg())
    assert exc.value.code == "CORRUPT_ARCHIVE"
    assert exc.value.http_status == 422

    # CSV twin of the same hole: mis-encoded CSV is also normalized.
    bad_csv = tmp_path / "bad.csv"
    bad_csv.write_bytes(b"\xff\xfe\x00bad,utf8\n")
    with pytest.raises(CorruptArchiveError):
        propose_field_map_for_file(str(bad_csv), _cfg())

    client, _cfg_obj = _inspect_client(tmp_path, monkeypatch)
    r = client.post(
        "/api/uploads/inspect",
        files={"file": ("malformed.xlsx", malformed.read_bytes(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
    )
    assert r.status_code == 422
    body = r.json()
    assert body["code"] == "CORRUPT_ARCHIVE"
    assert "detail" in body


def test_openpyxl_defusedxml_is_wired():
    import openpyxl

    assert openpyxl.DEFUSEDXML is True


def _record_workbook_lifecycle(monkeypatch):
    import openpyxl

    counts = {"opened": 0, "closed": 0}
    real_load_workbook = openpyxl.load_workbook

    class _TrackedWorkbook:
        def __init__(self, wb):
            self._wb = wb
            counts["opened"] += 1

        def close(self):
            counts["closed"] += 1
            return self._wb.close()

        def __getattr__(self, name):
            return getattr(self._wb, name)

    def _tracked_load_workbook(*args, **kwargs):
        return _TrackedWorkbook(real_load_workbook(*args, **kwargs))

    monkeypatch.setattr(openpyxl, "load_workbook", _tracked_load_workbook)
    return counts


def _assert_too_wide(exc: pytest.ExceptionInfo[XlsxTooWideError], observed: int, cap: int = 512) -> None:
    err = exc.value
    assert err.http_status == 413
    assert err.code == "XLSX_TOO_WIDE"
    assert err.detail == {"observed": observed, "cap": cap}


def test_declaration_has_no_influence_on_refusal():
    cfg = _cfg(xlsx_max_columns=512)

    for key in ("honest", "forged", "absent"):
        with pytest.raises(XlsxTooWideError) as exc:
            read_xlsx_features(str(WIDTH_FIXTURES[key]), cfg.ingest)
        _assert_too_wide(exc, observed=16000)

    feats, counts = read_xlsx_features(str(WIDTH_FIXTURES["narrow"]), cfg.ingest)
    assert len(feats) == 2
    assert (counts.rows_in_file, counts.rows_parsed, counts.rows_dropped_pre_parse) == (2, 2, 0)


def test_row_counter_has_guard_and_covers_header():
    with pytest.raises(XlsxTooWideError) as exc:
        _count_xlsx_data_rows(str(WIDTH_FIXTURES["honest"]), max_columns=512)
    _assert_too_wide(exc, observed=16000)

    with pytest.raises(XlsxTooWideError) as exc:
        _count_xlsx_data_rows(str(WIDTH_FIXTURES["header_only"]), max_columns=512)
    _assert_too_wide(exc, observed=16000)


def test_sheet_row_reader_has_guard_with_direct_invocation():
    with pytest.raises(XlsxTooWideError) as exc:
        with _xlsx_sheet_rows(str(WIDTH_FIXTURES["honest"]), rows_in_file=0, max_columns=512):
            pass
    _assert_too_wide(exc, observed=16000)

    with pytest.raises(XlsxTooWideError) as exc:
        with _xlsx_sheet_rows(str(WIDTH_FIXTURES["header_only"]), rows_in_file=0, max_columns=512):
            pass
    _assert_too_wide(exc, observed=16000)


def test_guard_measures_streamed_tuple_not_declaration():
    for key in ("honest", "forged", "absent"):
        with reader_mod._xlsx_open_guarded(str(WIDTH_FIXTURES[key]), max_columns=512) as ws:
            widths = [
                len(raw_row)
                for raw_row in ws.iter_rows(min_row=1, max_row=2, values_only=True)
            ]
        assert widths == [16000, 16000]
        first_over_cap = next(i for i, width in enumerate(widths) if width > 512)
        assert first_over_cap == 0

    with pytest.raises(XlsxTooWideError) as exc:
        read_xlsx_features(str(WIDTH_FIXTURES["positional"]), _cfg(xlsx_max_columns=512).ingest)
    _assert_too_wide(exc, observed=4000)


def test_refusal_is_typed_413_on_all_paths():
    cfg = _cfg(xlsx_max_columns=512)
    path = str(WIDTH_FIXTURES["honest"])

    with pytest.raises(XlsxTooWideError) as exc:
        validate_and_read(path, cfg)
    _assert_too_wide(exc, observed=16000)

    with pytest.raises(XlsxTooWideError) as exc:
        preview_and_report(path, cfg)
    _assert_too_wide(exc, observed=16000)

    with pytest.raises(XlsxTooWideError) as exc:
        propose_field_map_for_file(path, cfg)
    _assert_too_wide(exc, observed=16000)

    with pytest.raises(XlsxTooWideError) as exc:
        read_xlsx_features(path, cfg.ingest)
    _assert_too_wide(exc, observed=16000)


def test_workbook_lifecycle_is_closed_on_all_exit_paths(monkeypatch):
    cfg = _cfg(xlsx_max_columns=512)

    # (i) Success path.
    counts = _record_workbook_lifecycle(monkeypatch)
    read_xlsx_features(str(WIDTH_FIXTURES["narrow"]), cfg.ingest)
    assert counts["opened"] == counts["closed"]
    assert counts["opened"] > 0

    # (ii) Refusal path.
    counts = _record_workbook_lifecycle(monkeypatch)
    with pytest.raises(XlsxTooWideError):
        read_xlsx_features(str(WIDTH_FIXTURES["honest"]), cfg.ingest)
    assert counts["opened"] == counts["closed"]
    assert counts["opened"] > 0

    # (iii) Mid-stream generator teardown.
    counts = _record_workbook_lifecycle(monkeypatch)
    with _xlsx_sheet_rows(str(WIDTH_FIXTURES["narrow"]), rows_in_file=1, max_columns=512) as (_header, rows):
        next(iter(rows), None)
    assert counts["opened"] == counts["closed"]
    assert counts["opened"] > 0

    # (iv) Pre-yield throw from worksheet access.
    import openpyxl

    real_load_workbook = openpyxl.load_workbook
    counts = {"opened": 0, "closed": 0}

    class _BoomOnWorksheets:
        def __init__(self, wb):
            self._wb = wb
            counts["opened"] += 1

        @property
        def worksheets(self):
            raise RuntimeError("worksheets boom")

        def close(self):
            counts["closed"] += 1
            return self._wb.close()

        def __getattr__(self, name):
            return getattr(self._wb, name)

    def _load_boom(*args, **kwargs):
        return _BoomOnWorksheets(real_load_workbook(*args, **kwargs))

    monkeypatch.setattr(openpyxl, "load_workbook", _load_boom)
    with pytest.raises(RuntimeError, match="worksheets boom"):
        _count_xlsx_data_rows(str(WIDTH_FIXTURES["narrow"]), max_columns=512)
    assert counts["opened"] == counts["closed"]
    assert counts["opened"] > 0


def test_existing_xlsx_corpus_behaviour_is_unchanged():
    cfg = _cfg(xlsx_max_columns=512)

    for name in (
        "00_SYN_4326_3857_XY_Area_Polygon.xlsx",
        "01_synthetic_fields_XY_Centroid_Polygon.xlsx",
        "A2_SYN_3857_XY_Radius.xlsx",
        "A2_SYN_4326_XY_Radius.xlsx",
        "RC_rowcount_twin.xlsx",
    ):
        read_xlsx_features(str(XLSX_FIXTURES / name), cfg.ingest)
        proposal = propose_field_map_for_file(str(XLSX_FIXTURES / name), cfg)
        assert proposal["supported"] is True
        assert proposal["format"] == "xlsx"

    feats, counts = read_xlsx_features(str(XLSX_FIXTURES / "RC_rowcount_twin.xlsx"), cfg.ingest)
    assert (counts.rows_in_file, counts.rows_parsed, counts.rows_dropped_pre_parse) == (3, 2, 1)
    assert len(feats) == 2


def test_xlsx_max_columns_is_config_sourced_and_validated():
    assert IngestConfig().xlsx_max_columns == 512

    feats, _counts = read_xlsx_features(str(WIDTH_FIXTURES["narrow"]), _cfg(xlsx_max_columns=4).ingest)
    assert len(feats) == 2

    with pytest.raises(XlsxTooWideError) as exc:
        read_xlsx_features(str(WIDTH_FIXTURES["narrow"]), _cfg(xlsx_max_columns=2).ingest)
    _assert_too_wide(exc, observed=3, cap=2)

    with pytest.raises(ValueError, match="ingest.xlsx_max_columns must be > 0"):
        IngestConfig(xlsx_max_columns=0)

    assert "xlsx_max_columns: 512" in (ROOT / "config.example.yaml").read_text(encoding="utf-8")


def test_guard_runs_on_every_streamed_tuple():
    cfg = _cfg(xlsx_max_columns=512)

    with pytest.raises(XlsxTooWideError) as exc:
        read_xlsx_features(str(WIDTH_FIXTURES["late"]), cfg.ingest)
    _assert_too_wide(exc, observed=4000)

    with pytest.raises(XlsxTooWideError) as exc:
        _count_xlsx_data_rows(str(WIDTH_FIXTURES["late"]), max_columns=512)
    _assert_too_wide(exc, observed=4000)

    with pytest.raises(XlsxTooWideError) as exc:
        with _xlsx_sheet_rows(str(WIDTH_FIXTURES["late"]), rows_in_file=0, max_columns=512) as (_header, rows):
            list(rows)
    _assert_too_wide(exc, observed=4000)


def test_read_xlsx_features_closes_workbook_on_every_path(tmp_path, monkeypatch):
    import openpyxl

    # Arm 1: early raise before row iteration starts (missing geometry columns).
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(["Plot", "Notes"])
    ws.append(["A", "no geometry"])
    nogeo = tmp_path / "nogeo.xlsx"
    wb.save(nogeo)
    wb.close()

    counts = _record_workbook_lifecycle(monkeypatch)
    with pytest.raises(CSVMissingColumnsError):
        read_xlsx_features(str(nogeo), _cfg().ingest)
    assert counts["opened"] == counts["closed"]

    # Arm 2: raise while reading header, before any row iterator is consumed.
    counts = _record_workbook_lifecycle(monkeypatch)

    def _boom(_value):
        raise RuntimeError("header boom")

    original_cell_to_str = reader_mod._xlsx_cell_to_str
    monkeypatch.setattr(reader_mod, "_xlsx_cell_to_str", _boom)
    with pytest.raises(RuntimeError):
        with _xlsx_sheet_rows(
            str(XLSX_FIXTURES / "A2_SYN_4326_XY_Radius.xlsx"),
            rows_in_file=0,
            max_columns=512,
        ):
            pass
    assert counts["opened"] == counts["closed"]

    # Arm 3: no-behaviour-delta on a committed fixture.
    monkeypatch.setattr(reader_mod, "_xlsx_cell_to_str", original_cell_to_str)
    feats, row_counts = read_xlsx_features(str(XLSX_FIXTURES / "RC_rowcount_twin.xlsx"), _cfg().ingest)
    assert row_counts.rows_in_file == 3
    assert row_counts.rows_parsed == 2
    assert row_counts.rows_dropped_pre_parse == 1
    assert len(feats) == 2


def test_inspect_path_closes_workbook_on_return_and_raise(tmp_path, monkeypatch):
    path = XLSX_FIXTURES / "A2_SYN_4326_XY_Radius.xlsx"

    # Return arm.
    counts = _record_workbook_lifecycle(monkeypatch)
    proposal = propose_field_map_for_file(str(path), _cfg())
    assert proposal["supported"] is True
    assert counts["opened"] == counts["closed"]

    # Raise arm (error taxonomy unchanged + workbook closed).
    counts = _record_workbook_lifecycle(monkeypatch)

    def _boom(_value):
        raise RuntimeError("boom")

    monkeypatch.setattr(reader_mod, "_xlsx_cell_to_str", _boom)
    with pytest.raises(CorruptArchiveError):
        propose_field_map_for_file(str(path), _cfg())
    assert counts["opened"] == counts["closed"]


def test_format_labels_total_over_live_registry():
    assert set(readers_registry._EXTENSIONS) - set(readers_registry._FORMAT_LABELS) == set()
    assert len(format_labels()) == len(readers_registry._EXTENSIONS)


def test_float_form_and_xlsx_dispatch_path():
    src = inspect.getsource(reader_mod._xlsx_cell_to_str)
    assert "if isinstance(value, float):" in src
    assert "return str(value)" in src
    assert "return repr(value)" not in src

    for value in (1.5, 3.0, 0.1 + 0.2, 1e22, 1e16, -0.0, 1e-7):
        text = reader_mod._xlsx_cell_to_str(value)
        assert float(text) == value

    # Prove xlsx does not dispatch through FORMAT_READERS.
    saved = dict(readers_registry.FORMAT_READERS)
    readers_registry.FORMAT_READERS.clear()
    try:
        feats, counts = _parse_dispatch_counted(
            "xlsx",
            str(XLSX_FIXTURES / "A2_SYN_4326_XY_Radius.xlsx"),
            _cfg(),
        )
        assert counts.rows_parsed == 5
        assert len(feats) == 5
    finally:
        readers_registry.FORMAT_READERS.clear()
        readers_registry.FORMAT_READERS.update(saved)
