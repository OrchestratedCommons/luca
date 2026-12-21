# SPDX-License-Identifier: Apache-2.0
"""Tests for the upload ingest contract in app.ingest.

Covers the error taxonomy, file-level and feature-level validation, registration into the
results database, upload preview with row reconciliation, and the advisory
validators (field mapping, coordinate, self-intersection and land/water warnings).
KML reader tests live in test_ingest_contract_kml.py.
"""

import csv, json, os, pathlib, re, zipfile
import pytest
from app.config import AppConfig, DatasetConfig, IngestConfig, OutputConfig
from app.ingest.reader import Feature, _normalize_geometry, read_csv_features, read_features
from app.ingest import (
    validate_and_read, ingest_and_register, preview_and_report,
    _validate_file_gates, _validate_feature_gates,
    UnsupportedFormatError, FileTooLargeError, TooManyLocationsError,
    EmptyListError, CorruptArchiveError, CSVMissingColumnsError, NoValidGeometryError,
    SourceCRSRequiredError,
)

pytestmark = pytest.mark.register
ROOT = pathlib.Path(__file__).resolve().parents[2]

def _cfg(**ingest_overrides) -> AppConfig:
    """AppConfig with a DatasetConfig stub + IngestConfig overrides.
    DatasetConfig requires `root` and `uris`; give dummy values (never opened in these tests)."""
    return AppConfig(
        datasets=DatasetConfig(
            root="/tmp/none",
            uris={
                "pixel_area": "pixel_area.zarr",
                "sbtn_area":  "sbtn_area.zarr",
                "jrc_area":   "jrc_area.zarr",
                "int_dist":   "int_dist.zarr",
                "tcl_drivers": "tcl_drivers.zarr",
                "tcl_year":   "tcl_year.zarr",
            }
        ),
        ingest=IngestConfig(**ingest_overrides)
    )

def _write_text(tmp_path, name: str, text: str) -> str:
    p = tmp_path / name; p.write_text(text, encoding="utf-8"); return str(p)

def _write_bytes(tmp_path, name: str, data: bytes) -> str:
    p = tmp_path / name; p.write_bytes(data); return str(p)

def _write_geojson(tmp_path, features: list[dict], name: str = "in.geojson") -> str:
    """features: list of {"geometry": <geom|None>, "properties": {...}} dicts."""
    fc = {"type": "FeatureCollection",
          "features": [{"type": "Feature",
                        "geometry": f.get("geometry"),
                        "properties": f.get("properties", {})} for f in features]}
    return _write_text(tmp_path, name, json.dumps(fc))

def _write_geojson_bytes(tmp_path, n_bytes: int, name: str = "big.geojson") -> str:
    """A syntactically-valid GeoJSON padded (via a properties string) to >= n_bytes."""
    pad = "x" * max(0, n_bytes)
    feats = [{"geometry": {"type": "Point", "coordinates": [0, 0]},
              "properties": {"Location_Name": "L1", "pad": pad}}]
    return _write_geojson(tmp_path, feats, name)

def _write_csv(tmp_path, rows: list[list], header: list[str], name: str = "in.csv") -> str:
    p = tmp_path / name
    with open(p, "w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh); w.writerow(header); w.writerows(rows)
    return str(p)

def _n_points(n: int) -> list[dict]:
    return [{"geometry": {"type": "Point", "coordinates": [i, i]},
             "properties": {"Location_Name": f"L{i}"}} for i in range(n)]

def _all_null_geoms(n: int) -> list[dict]:
    return [{"geometry": None, "properties": {"Location_Name": f"L{i}"}} for i in range(n)]


# --- Error taxonomy: one test per error class ---

def test_unsupported_format_raises(tmp_path):
    with pytest.raises(UnsupportedFormatError) as e:
        validate_and_read(_write_text(tmp_path, "x.txt", "hi"), _cfg())
    assert e.value.code == "UNSUPPORTED_FORMAT" and e.value.http_status == 415

def test_file_too_large_raises(tmp_path):            # 413 class; the cap comes from config
    big = _write_geojson_bytes(tmp_path, n_bytes=2048)
    with pytest.raises(FileTooLargeError) as e:
        validate_and_read(big, _cfg(max_upload_bytes=1024))
    assert e.value.code == "FILE_TOO_LARGE" and e.value.http_status == 413

def test_zip_bomb_uncompressed_raises(tmp_path):
    zip_p = tmp_path / "bomb.zip"
    with zipfile.ZipFile(zip_p, "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr("huge.geojson", b"0" * 5000)
    
    assert zip_p.stat().st_size < 2048
    with pytest.raises(FileTooLargeError) as e:
        validate_and_read(str(zip_p), _cfg(max_upload_bytes=2048))
    
    assert e.value.code == "FILE_TOO_LARGE"
    assert e.value.detail["compressed"] == zip_p.stat().st_size
    assert e.value.detail["uncompressed"] == 5000
    assert e.value.detail["cap"] == 2048

def test_too_many_locations_raises(tmp_path):        # 413 class; the cap comes from config
    with pytest.raises(TooManyLocationsError) as e:
        validate_and_read(_write_geojson(tmp_path, _n_points(3)), _cfg(max_locations=2))
    assert e.value.code == "TOO_MANY_LOCATIONS" and e.value.http_status == 413

def test_empty_list_raises(tmp_path):
    with pytest.raises(EmptyListError) as e:
        validate_and_read(_write_geojson(tmp_path, []), _cfg())
    assert e.value.code == "EMPTY_LIST"

def test_corrupt_archive_raises(tmp_path):
    with pytest.raises(CorruptArchiveError) as e:
        validate_and_read(_write_bytes(tmp_path, "x.zip", b"not a zip"), _cfg())
    assert e.value.code == "CORRUPT_ARCHIVE"

def test_csv_missing_columns_raises(tmp_path):
    with pytest.raises(CSVMissingColumnsError) as e:
        validate_and_read(_write_csv(tmp_path, [["A"]], header=["name"]), _cfg())
    assert e.value.code == "CSV_MISSING_COLUMNS"

def test_no_valid_geometry_raises(tmp_path):
    with pytest.raises(NoValidGeometryError) as e:
        validate_and_read(_write_geojson(tmp_path, _all_null_geoms(2)), _cfg())
    assert e.value.code == "NO_VALID_GEOMETRY"

def test_missing_file_raises_precondition(tmp_path):  # precondition error, outside the error taxonomy
    with pytest.raises(FileNotFoundError):
        validate_and_read(str(tmp_path / "nope.geojson"), _cfg())

def test_csv_header_only_is_empty(tmp_path):
    # valid columns, zero data rows -> EmptyListError
    with pytest.raises(EmptyListError):
        validate_and_read(_write_csv(tmp_path, [], header=["latitude", "longitude", "name"]), _cfg())

def test_csv_zero_byte_is_missing_columns(tmp_path):
    with pytest.raises(CSVMissingColumnsError):
        validate_and_read(_write_bytes(tmp_path, "empty.csv", b""), _cfg())


# --- Positive-path acceptance and parity unit checks ---

def test_geojson_valid_accepts(tmp_path):
    feats = validate_and_read(_write_geojson(tmp_path, _n_points(2)), _cfg())
    assert len(feats) == 2 and feats[0].geometry["type"] == "Point"

def test_csv_points_valid_accepts(tmp_path):
    csvp = _write_csv(tmp_path, [["1.0", "2.0", "L1"]],
                      header=["latitude", "longitude", "Location_Name"])
    feats = validate_and_read(csvp, _cfg())
    assert len(feats) == 1 and feats[0].geometry == {"type": "Point", "coordinates": (2.0, 1.0)}

def test_csv_wkt_valid_accepts(tmp_path):
    wkt = "POLYGON ((0 0, 0 1, 1 1, 1 0, 0 0))"
    csvp = _write_csv(tmp_path, [[wkt, "L1"]], header=["geometry", "Location_Name"])
    feats = validate_and_read(csvp, _cfg())
    assert len(feats) == 1 and feats[0].geometry["type"] == "Polygon"

def test_normalize_geometry_identity_and_none():      # unit check
    g, r = _normalize_geometry({"type": "Point", "coordinates": [1, 2]})
    assert g["type"] == "Point" and r is None
    g2, r2 = _normalize_geometry({"type": "Bogus"})
    assert g2 is None and r2 is not None

def test_geometry_parity_csv_vs_geojson(tmp_path):
    """Same point via CSV and via GeoJSON -> byte-identical geometry_geojson."""
    gj = validate_and_read(_write_geojson(tmp_path,
            [{"geometry": {"type": "Point", "coordinates": [2.0, 1.0]},
              "properties": {"Location_Name": "L1"}}], name="a.geojson"), _cfg())
    cv = validate_and_read(_write_csv(tmp_path, [["1.0", "2.0", "L1"]],
            header=["latitude", "longitude", "Location_Name"], name="a.csv"), _cfg())
    assert json.dumps(gj[0].geometry) == json.dumps(cv[0].geometry)


# --- Registration and DB-level byte parity ---

def test_ingest_and_register_lands_rows_and_parity(tmp_path, monkeypatch):
    from app.core.models import Post2020Result, AlertsResult
    import app.core.engine as engine_mod
    src_geom = {"type": "Polygon", "coordinates": [[[0.0,0.0],[0.0,1.0],[1.0,1.0],[1.0,0.0],[0.0,0.0]]]}

    def _fake_process(feats, datasets, cfg, window):
        rows = [Post2020Result(location_id=f.location_id, name=f.name, status="ok",
                               geometry_geojson=f.geometry) for f in feats]
        alerts = [AlertsResult(location_id=f.location_id, name=f.name, status="ok") for f in feats]
        return rows, alerts, []          # (post_rows, alert_rows, alert_bins)
    monkeypatch.setattr(engine_mod, "process_features", _fake_process)

    gj = _write_geojson(tmp_path, [{"geometry": src_geom,
                                    "properties": {"Location_Name": "L1"}}])
    display_db = str(tmp_path / "results.duckdb")
    cfg = _cfg()
    cfg.output.duckdb_path = display_db
    window = {"start_date": "2024-01-01", "start_mode": "auto", "end_date": "2024-12-31", "end_mode": "auto", "confidence_min": 3}

    manifest = ingest_and_register(gj, cfg, list_id="l1", list_name="List One",
                                   datasets=None, window=window)
    assert manifest.run_id and manifest.locations_ok == 1

    import duckdb
    con = duckdb.connect(display_db)
    assert con.execute("SELECT COUNT(*) FROM lists WHERE list_id='l1'").fetchone()[0] == 1
    n = con.execute("SELECT COUNT(*) FROM post2020_results").fetchone()[0]
    assert n == 1
    cell = con.execute("SELECT geometry_geojson FROM post2020_results LIMIT 1").fetchone()[0]
    con.close()
    assert cell == json.dumps(src_geom)          # DB-level byte parity


# --- Static import fence on contract.py, with negative control ---

def _fence_hits(src: str) -> list[str]:
    patterns = (
        r"from\s+app\.results\.seed\s+import",
        r"from\s+app\.results\.\w+\s+import\s+_",
        r"from\s+app\.results\.schema\s+import",   # bridge owns schema
        r"import\s+app\.results\.schema",
    )
    return [m.group(0) for pat in patterns if (m := re.search(pat, src))]


def test_contract_no_private_or_seed_imports():
    from tests.source_scan import read_py_module
    src = read_py_module("app/ingest/contract.py")
    assert _fence_hits(src) == []


def test_fence_reads_siblings_negative_control(tmp_path, monkeypatch):
    from tests import source_scan
    from tests.source_scan import read_py_module
    ingest = tmp_path / "app" / "ingest"
    ingest.mkdir(parents=True)
    (ingest / "contract.py").write_text("def clean():\n    return 1\n", encoding="utf-8")
    (ingest / "contract_gates.py").write_text(
        "from app.results.seed import seed_synthetic\n", encoding="utf-8"
    )
    monkeypatch.setattr(source_scan, "ROOT", tmp_path)
    assert _fence_hits(read_py_module("app/ingest/contract.py")) != []
    assert _fence_hits((ingest / "contract.py").read_text(encoding="utf-8")) == []

def test_grep_fence_negative_control():
    bad = "from app.results.seed import seed_synthetic\n"
    assert re.search(r"from\s+app\.results\.seed\s+import", bad)          # fence fires on a violation


def test_contract_import_graph_fence():
    """Import-graph form of the public-API fence: importing app.ingest.contract must NOT
    drag app.results.seed or app.results.schema into sys.modules (catches importlib/__import__/
    split evasion the source regex cannot see)."""
    from tests.importgraph import modules_after_import, forbidden_hits
    hits = forbidden_hits(
        modules_after_import("app.ingest.contract"), ["app.results.seed", "app.results.schema"]
    )
    assert not hits, f"contract.py import graph reaches forbidden results internals: {hits}"


def test_contract_import_graph_fence_negative_control(tmp_path):
    """Negative control: a contract-shaped module reaching app.results.seed via importlib string-split
    PASSES the source regex but MUST fail the import-graph fence."""
    import json, os, subprocess, sys
    from tests.importgraph import forbidden_hits, REPO_ROOT
    evader = tmp_path / "evader_contract.py"
    evader.write_text(
        "import importlib\n"
        "_m = importlib.import_module('app.results.' + 'seed')\n",
        encoding="utf-8",
    )
    src = evader.read_text()
    assert not re.search(r"from\s+app\.results\.seed\s+import", src)   # regex cannot see it
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join(
        [str(REPO_ROOT), str(tmp_path)]
        + ([env["PYTHONPATH"]] if env.get("PYTHONPATH") else [])
    )
    code = ("import sys, json; import evader_contract; "
            "print(json.dumps(sorted(sys.modules.keys())))")
    r = subprocess.run([sys.executable, "-c", code], cwd=str(REPO_ROOT), env=env,
                       capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    hits = forbidden_hits(json.loads(r.stdout.strip()), ["app.results.seed", "app.results.schema"])
    assert "app.results.seed" in hits, (
        "import-graph fence FAILED to catch importlib evasion of app.results.seed"
    )


# --- The upload size cap comes from config, not a literal ---

def test_cap_is_config_sourced_not_literal(tmp_path):
    payload = _write_geojson_bytes(tmp_path, n_bytes=1500)
    validate_and_read(payload, _cfg(max_upload_bytes=8192))               # high cap -> accepts
    with pytest.raises(FileTooLargeError):
        validate_and_read(payload, _cfg(max_upload_bytes=1024))           # low cap -> raises

def _cap_hits(src: str) -> list[str]:
    return re.findall(r">\s*\d{6,}", src)


def test_cap_no_magic_literal_in_source():
    from tests.source_scan import read_py_module
    src = read_py_module("app/ingest/contract.py")
    assert "cfg.ingest.max_upload_bytes" in src                           # reads config, in code
    assert _cap_hits(src) == []                                           # no big byte literal compare


def test_cap_reads_siblings_negative_control(tmp_path, monkeypatch):
    from tests import source_scan
    from tests.source_scan import read_py_module
    ingest = tmp_path / "app" / "ingest"
    ingest.mkdir(parents=True)
    (ingest / "contract.py").write_text("if size > cfg.ingest.max_upload_bytes:\n    pass\n", encoding="utf-8")
    (ingest / "contract_gates.py").write_text("if size > 10485760:\n    pass\n", encoding="utf-8")
    monkeypatch.setattr(source_scan, "ROOT", tmp_path)
    assert _cap_hits(read_py_module("app/ingest/contract.py")) != []
    assert _cap_hits((ingest / "contract.py").read_text(encoding="utf-8")) == []


# --- File-level and feature-level validation ---

def test_file_gates_accepts_valid_small_file(tmp_path):
    path = _write_geojson(tmp_path, _n_points(1))
    assert _validate_file_gates(path, _cfg()) is None

def test_file_gates_missing_raises(tmp_path):
    nonexistent = tmp_path / "does_not_exist.geojson"
    with pytest.raises(FileNotFoundError):
        _validate_file_gates(str(nonexistent), _cfg())

def test_file_gates_too_large_raises(tmp_path):
    path = _write_geojson_bytes(tmp_path, n_bytes=1500)
    with pytest.raises(FileTooLargeError):
        _validate_file_gates(path, _cfg(max_upload_bytes=1024))
    _validate_file_gates(path, _cfg(max_upload_bytes=8192))

def test_file_gates_zip_bomb_raises(tmp_path):
    zip_p = tmp_path / "bomb.zip"
    with zipfile.ZipFile(zip_p, "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr("huge.geojson", b"0" * 5000)
    assert zip_p.stat().st_size < 2048
    with pytest.raises(FileTooLargeError) as exc:
        _validate_file_gates(str(zip_p), _cfg(max_upload_bytes=2048))
    assert set(exc.value.detail.keys()) == {"compressed", "uncompressed", "cap"}

def test_feature_gates_accepts_valid_list():
    feats = [Feature(location_id=1, name="a", geometry={"type": "Point", "coordinates": [0, 0]})]
    assert _validate_feature_gates(feats, _cfg()) is feats

def test_feature_gates_empty_raises():
    with pytest.raises(EmptyListError) as exc:
        _validate_feature_gates([], _cfg())
    assert exc.value.args[0] == "no valid features"

def test_feature_gates_count_cap_boundary():
    feats_3 = [
        Feature(location_id=1, name="a", geometry={"type": "Point", "coordinates": [0, 0]}),
        Feature(location_id=2, name="b", geometry={"type": "Point", "coordinates": [0, 0]}),
        Feature(location_id=3, name="c", geometry={"type": "Point", "coordinates": [0, 0]}),
    ]
    feats_4 = feats_3 + [Feature(location_id=4, name="d", geometry={"type": "Point", "coordinates": [0, 0]})]
    assert _validate_feature_gates(feats_3, _cfg(max_locations=3)) is feats_3
    with pytest.raises(TooManyLocationsError) as exc:
        _validate_feature_gates(feats_4, _cfg(max_locations=3))
    assert set(exc.value.detail.keys()) == {"count", "cap"}

def test_feature_gates_all_null_geometry_raises():
    feats = [
        Feature(location_id=1, name="a", geometry=None),
        Feature(location_id=2, name="b", geometry=None),
    ]
    with pytest.raises(NoValidGeometryError):
        _validate_feature_gates(feats, _cfg())

def test_feature_gates_partial_geometry_accepts():
    feats = [
        Feature(location_id=1, name="a", geometry=None),
        Feature(location_id=2, name="b", geometry={"type": "Point", "coordinates": [0, 0]}),
    ]
    assert _validate_feature_gates(feats, _cfg()) is feats

def test_gates_reusable_from_preview_context(tmp_path):
    path = _write_geojson(tmp_path, _n_points(3))
    cfg = _cfg()
    _validate_file_gates(path, cfg)
    feats = read_features(path)
    out = _validate_feature_gates(feats, cfg)
    assert out == feats and len(out) == 3
    assert out == validate_and_read(path, cfg)

def test_reuse_negative_control():
    feats = [
        Feature(location_id=1, name="a", geometry={"type": "Point", "coordinates": [0, 0]}),
        Feature(location_id=2, name="b", geometry={"type": "Point", "coordinates": [0, 0]}),
    ]
    with pytest.raises(TooManyLocationsError):
        _validate_feature_gates(feats, _cfg(max_locations=1))

def test_missing_file_not_swallowed_by_gate4(tmp_path):
    nonexistent = tmp_path / "does_not_exist.geojson"
    with pytest.raises(FileNotFoundError):
        validate_and_read(str(nonexistent), _cfg())


# --- Preview and row reconciliation ---

def test_csv_blank_line_reports_dropped_pre_parse(tmp_path):
    """A blank line is reported as a row dropped before parsing."""
    path = _write_text(
        tmp_path,
        "blank.csv",
        "latitude,longitude,name\n1.0,2.0,A\n\n3.0,4.0,B\n",
    )
    preview = preview_and_report(path, _cfg())
    assert preview.rows_parsed == 2
    assert preview.rows_in_file == 3
    assert preview.rows_dropped_pre_parse == 1


def test_csv_no_blank_lines_zero_dropped(tmp_path):
    path = _write_text(
        tmp_path,
        "clean.csv",
        "latitude,longitude,name\n1.0,2.0,A\n3.0,4.0,B\n",
    )
    preview = preview_and_report(path, _cfg())
    assert preview.rows_in_file == preview.rows_parsed == 2
    assert preview.rows_dropped_pre_parse == 0


def test_csv_quoted_embedded_newline_counts_logical_rows(tmp_path):
    """An embedded newline inside a quoted field is ONE logical CSV row."""
    path = _write_text(
        tmp_path,
        "quoted-newline.csv",
        'latitude,longitude,name\n1.0,2.0,"Farm\nNorth"\n3.0,4.0,B\n',
    )
    preview = preview_and_report(path, _cfg())
    assert preview.rows_in_file == 2
    assert preview.rows_parsed == 2
    assert preview.rows_dropped_pre_parse == 0


def test_preview_reports_per_record_status(tmp_path):
    path = _write_text(
        tmp_path,
        "mixed.csv",
        "latitude,longitude,name\n1.0,2.0,Good\nNaN,x,Bad\n",
    )
    preview = preview_and_report(path, _cfg())
    assert preview.rows_parsed == 2
    assert len(preview.records) == 2
    assert preview.locations_ok == 1
    assert preview.locations_error == 1
    bad = next(r for r in preview.records if r.status == "error")
    assert bad.error_code == "GEOMETRY_INVALID"
    assert bad.explanation


def test_preview_writes_no_db_rows(tmp_path):
    cfg = _cfg()
    cfg.output = OutputConfig(duckdb_path=str(tmp_path / "preview.never.duckdb"), csv_dir="exports")
    path = _write_text(tmp_path, "single.csv", "latitude,longitude,name\n1.0,2.0,A\n")
    preview_and_report(path, cfg)
    assert not os.path.exists(cfg.output.duckdb_path)


def test_preview_header_only_csv_empty(tmp_path):
    with pytest.raises(EmptyListError):
        preview_and_report(_write_text(tmp_path, "header.csv", "latitude,longitude,name\n"), _cfg())


def test_preview_zero_byte_csv(tmp_path):
    with pytest.raises(CSVMissingColumnsError):
        preview_and_report(_write_text(tmp_path, "zero.csv", ""), _cfg())


def test_parse_dispatch_still_list_typed(tmp_path):
    from app.ingest.contract import _parse_dispatch

    path = _write_text(tmp_path, "list.csv", "latitude,longitude,name\n1.0,2.0,A\n")
    out = _parse_dispatch("csv", path, _cfg())
    assert isinstance(out, list)
    assert out and isinstance(out[0], Feature)


def test_geojson_zero_dropped(tmp_path):
    preview = preview_and_report(_write_geojson(tmp_path, _n_points(3)), _cfg())
    assert preview.rows_in_file == 3
    assert preview.rows_parsed == 3
    assert preview.rows_dropped_pre_parse == 0


# --- Advisory validators and warning surfacing ---

def test_fuzzy_field_map_synonym_headers_parse_and_note(tmp_path):
    path = _write_csv(tmp_path, [["1.0", "2.0", "plot-a"]], header=["Lat", "LONG", "PlotID"])
    cfg = _cfg(csv_wkt_column="geometry")
    preview = preview_and_report(path, cfg)
    assert preview.rows_parsed == 1
    assert preview.records[0].warnings
    assert any(w["code"] == "FIELD_MAP_APPLIED" for w in preview.records[0].warnings)


def test_fuzzy_field_map_exact_headers_no_note(tmp_path):
    path = _write_csv(
        tmp_path,
        [["50.0", "10.0", "POINT (10 50)", "plot-a"]],
        header=["latitude", "longitude", "geometry", "id"],
    )
    preview = preview_and_report(path, _cfg())
    assert preview.rows_parsed == 1
    assert preview.records[0].warnings is None


def test_coord_out_of_range_flags_warning(tmp_path):
    path = _write_csv(tmp_path, [["95.0", "120.0", "A"]], header=["latitude", "longitude", "id"])
    preview = preview_and_report(path, _cfg())
    warns = preview.records[0].warnings or []
    assert any(w["code"] == "COORD_OUT_OF_RANGE" for w in warns)


def test_coord_clean_no_warning(tmp_path):
    path = _write_csv(tmp_path, [["50.0", "10.0", "A"]], header=["latitude", "longitude", "id"])
    preview = preview_and_report(path, _cfg())
    assert preview.records[0].warnings is None


def test_latlon_swap_suggested(tmp_path):
    path = _write_csv(tmp_path, [["120.0", "45.0", "A"]], header=["latitude", "longitude", "id"])
    preview = preview_and_report(path, _cfg())
    warns = preview.records[0].warnings or []
    hit = next(w for w in warns if w["code"] == "LATLON_SWAP")
    assert "latitude=45.0" in (hit.get("suggestion") or "")


def test_self_intersection_is_a_row_error(tmp_path):
    bowtie = {"type": "Polygon", "coordinates": [[[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]]]}
    square = {"type": "Polygon", "coordinates": [[[10, 10], [10, 11], [11, 11], [11, 10], [10, 10]]]}
    path = _write_geojson(tmp_path, [
        {"geometry": bowtie, "properties": {"Location_Name": "bad"}},
        {"geometry": square, "properties": {"Location_Name": "ok"}},
    ])
    preview = preview_and_report(path, _cfg())
    bad, ok = preview.records
    assert bad.status == "error"
    assert bad.error_code == "GEOMETRY_SELF_INTERSECTION"
    assert bad.explanation == "Self-intersection"
    assert ok.status == "ok"


def test_valid_polygon_no_warning(tmp_path):
    poly = {"type": "Polygon", "coordinates": [[[10, 50], [10, 51], [11, 51], [11, 50], [10, 50]]]}
    path = _write_geojson(tmp_path, [{"geometry": poly, "properties": {"Location_Name": "ok"}}])
    preview = preview_and_report(path, _cfg())
    assert preview.records[0].warnings is None


def _write_land_fixture(tmp_path, name: str = "land.geojson") -> str:
    land = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [[[-1.0, -1.0], [-1.0, 1.0], [1.0, 1.0], [1.0, -1.0], [-1.0, -1.0]]],
                },
            }
        ],
    }
    return _write_text(tmp_path, name, json.dumps(land))


def test_land_water_ocean_flagged(tmp_path):
    fixture = _write_land_fixture(tmp_path)
    path = _write_csv(tmp_path, [["0.0", "-30.0", "A"]], header=["latitude", "longitude", "id"])
    cfg = _cfg(land_polygons_path=fixture)
    preview = preview_and_report(path, cfg)
    warns = preview.records[0].warnings or []
    assert any(w["code"] == "IN_WATER" for w in warns)


def test_land_water_land_point_clean(tmp_path):
    fixture = _write_land_fixture(tmp_path)
    path = _write_csv(tmp_path, [["0.0", "0.0", "A"]], header=["latitude", "longitude", "id"])
    cfg = _cfg(land_polygons_path=fixture)
    preview = preview_and_report(path, cfg)
    assert preview.records[0].warnings is None


def test_validation_disabled_no_warnings(tmp_path):
    cfg = _cfg(validation_enabled=False)

    # lat=95.0 would warn (LATLON_SWAP/IN_WATER) when validation is on, so the
    # suppression assertion below is not vacuous. It is below
    # crs_projected_magnitude_threshold (360), so it does not trip the source-CRS
    # refusal, which depends on source_crs_enabled rather than validation_enabled.
    # Source-CRS independence is covered by the next test.
    path = _write_csv(tmp_path, [["95.0", "2.0", "A"]], header=["latitude", "longitude", "id"])
    preview = preview_and_report(path, cfg)
    assert preview.records[0].warnings is None

    # A polygon with a crossing or a misplaced hole is an ingest error, so use a valid
    # polygon whose centroid is in water: the advisory land/water validator still flags
    # it, while the off leg suppresses every warning.
    land = _write_land_fixture(tmp_path)
    water_polygon = {
        "type": "Polygon",
        "coordinates": [[[10, 10], [10, 11], [11, 11], [11, 10], [10, 10]]],
    }
    gpath = _write_geojson(tmp_path, [{"geometry": water_polygon, "properties": {"Location_Name": "sea"}}], name="sea.geojson")
    disabled = _cfg(validation_enabled=False, land_polygons_path=land)
    preview2 = preview_and_report(gpath, disabled)
    assert preview2.records[0].warnings is None

    # Control: the same config apart from validation_enabled, so the suppression above is real.
    enabled = preview_and_report(gpath, _cfg(validation_enabled=True, land_polygons_path=land))
    assert any(
        warning["code"] == "IN_WATER"
        for warning in (enabled.records[0].warnings or [])
    )


def test_source_crs_gate_fires_regardless_of_validation_flag(tmp_path):
    """The source-CRS refusal depends on source_crs_enabled, not validation_enabled:
    projected or undeclared coordinates are refused even when the advisory validators
    are turned off. If it depended on validation_enabled, this would not raise."""
    cfg = _cfg(validation_enabled=False)
    path = _write_csv(tmp_path, [["999.0", "2.0", "A"]], header=["latitude", "longitude", "id"])
    with pytest.raises(SourceCRSRequiredError):
        preview_and_report(path, cfg)


def test_validation_disabled_suppresses_fuzzy_field_map_notes(tmp_path):
    path = _write_csv(tmp_path, [["1.0", "2.0", "plot-a"]], header=["Lat", "LONG", "PlotID"])
    off = preview_and_report(path, _cfg(validation_enabled=False))
    on = preview_and_report(path, _cfg(validation_enabled=True))
    assert off.records[0].warnings is None
    assert any(w["code"] == "FIELD_MAP_APPLIED" for w in (on.records[0].warnings or []))


def test_empty_header_csv_regression(tmp_path):
    with pytest.raises(CSVMissingColumnsError):
        preview_and_report(_write_text(tmp_path, "zero-header.csv", ""), _cfg())


def test_preview_writes_no_db_rows_still_holds(tmp_path):
    cfg = _cfg()
    cfg.output = OutputConfig(duckdb_path=str(tmp_path / "preview.never.duckdb"), csv_dir="exports")
    path = _write_text(tmp_path, "single.csv", "latitude,longitude,name\n1.0,2.0,A\n")
    preview_and_report(path, cfg)
    assert not os.path.exists(cfg.output.duckdb_path)


def test_validators_no_core_results_api_import():
    src = (ROOT / "app/ingest/validators.py").read_text(encoding="utf-8")
    assert not re.search(r"^\s*(from|import)\s+app\.core", src, re.M)
    assert not re.search(r"^\s*(from|import)\s+app\.results", src, re.M)
    assert not re.search(r"^\s*(from|import)\s+app\.api", src, re.M)


def test_no_magic_coord_literal():
    import ast

    src = (ROOT / "app/ingest/validators.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    bad = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Compare):
            continue
        values = [node.left, *node.comparators]
        for v in values:
            if isinstance(v, ast.Constant) and isinstance(v.value, (int, float)) and float(v.value) in (90.0, 180.0):
                bad.append((v.value, node.lineno))
    assert not bad, f"magic coord literal(s) in comparisons: {bad}"



# --- Upload errors never name the server's temporary upload file ---

def _upload_client(tmp_path, monkeypatch, **ingest_overrides):
    import duckdb
    from fastapi.testclient import TestClient
    from app.api import deps
    from app.api.main import create_app
    from app.api.routers import lists as lists_mod
    from app.results import schema as result_schema

    db = str(tmp_path / "display.duckdb")
    con = duckdb.connect(db)
    result_schema.init_db(con, [2021, 2022])
    con.close()

    cfg = _cfg(upload_enabled=True, **ingest_overrides)
    cfg.output.duckdb_path = db
    orig_deps_get_config = deps.get_config
    orig_lists_get_config = lists_mod.get_config
    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    monkeypatch.setattr(lists_mod, "get_config", lambda: cfg)
    app = create_app()
    app.dependency_overrides[orig_deps_get_config] = lambda: cfg
    app.dependency_overrides[orig_lists_get_config] = lambda: cfg
    return TestClient(app), cfg


def _stub_upload_datasets(monkeypatch):
    import app.core.datasets as datasets_mod

    monkeypatch.setattr(datasets_mod, "open_datasets", lambda cfg: {})
    monkeypatch.setattr(
        datasets_mod,
        "read_dataset_meta",
        lambda ds: {"derived_floor": None, "derived_stamp": None},
    )


def test_upload_error_unsupported_format_hides_temp_name(tmp_path, monkeypatch):
    from app.ingest.readers import supported_extensions

    client, _ = _upload_client(tmp_path, monkeypatch)
    _stub_upload_datasets(monkeypatch)

    r = client.post(
        "/api/lists",
        files={"file": ("bad.txt", b"hello", "text/plain")},
        data={"list_name": "Test List", "commodity": "cocoa"},
    )
    assert r.status_code == 415
    body = r.json()
    assert body["code"] == "UNSUPPORTED_FORMAT"
    assert "luc_upload_" not in body["message"]
    assert "luc_upload_" not in json.dumps(body["detail"])
    assert "no extension" not in body["message"].lower()
    assert "path" not in body["detail"]
    assert body["detail"]["supported"] == sorted(supported_extensions())


def test_upload_error_corrupt_archive_hides_temp_name(tmp_path):
    zip_p = _write_bytes(tmp_path, "luc_upload_TEST.zip", b"placeholder")
    with zipfile.ZipFile(zip_p, "w") as z:
        z.writestr("bad.shp", b"not a shapefile")

    with pytest.raises(CorruptArchiveError) as exc:
        validate_and_read(zip_p, _cfg())
    assert exc.value.code == "CORRUPT_ARCHIVE"
    assert exc.value.http_status == 422
    assert "luc_upload_TEST" not in str(exc.value)
    assert "luc_upload_TEST" not in json.dumps(exc.value.detail)


def test_upload_error_codes_and_statuses_unchanged(tmp_path, monkeypatch):
    client, _ = _upload_client(tmp_path, monkeypatch)
    _stub_upload_datasets(monkeypatch)

    bad = client.post(
        "/api/lists",
        files={"file": ("bad.txt", b"hello", "text/plain")},
        data={"list_name": "Test List", "commodity": "cocoa"},
    )
    assert bad.status_code == 415
    assert bad.json()["code"] == "UNSUPPORTED_FORMAT"

    zip_p = _write_text(tmp_path, "corrupt.zip", "placeholder")
    with zipfile.ZipFile(zip_p, "w") as z:
        z.writestr("bad.shp", b"not a shapefile")
    corrupt = client.post(
        "/api/lists",
        files={"file": ("corrupt.zip", pathlib.Path(zip_p).read_bytes(), "application/zip")},
        data={"list_name": "Test List", "commodity": "cocoa"},
    )
    assert corrupt.status_code == 422
    assert corrupt.json()["code"] == "CORRUPT_ARCHIVE"


def test_upload_error_no_readable_layer_hides_temp_name(tmp_path):
    zip_p = tmp_path / "luc_upload_EMPTY.zip"
    with zipfile.ZipFile(zip_p, "w") as z:
        z.writestr("readme.txt", b"no shapefile here")

    with pytest.raises(CorruptArchiveError) as exc:
        validate_and_read(str(zip_p), _cfg())
    assert exc.value.code == "CORRUPT_ARCHIVE"
    assert "luc_upload_EMPTY" not in str(exc.value)


def test_upload_error_no_reader_registered_hides_temp_name(tmp_path):
    from app.ingest.contract import _parse_dispatch_counted

    path = _write_text(tmp_path, "luc_upload_NOREADER.geojson", "{}")
    with pytest.raises(UnsupportedFormatError) as exc:
        _parse_dispatch_counted("unknown-format", path, _cfg())
    assert exc.value.code == "UNSUPPORTED_FORMAT"
    assert "luc_upload_NOREADER" not in str(exc.value)
    assert "path" not in exc.value.detail
    assert exc.value.detail == {"format": "unknown-format"}
