<!-- SPDX-License-Identifier: Apache-2.0 -->

# Test fixtures

Every file in this directory is synthetic or hand-written. None comes from a real list. The
location files describe five invented "Synthetic Plot NN" polygons (and a 14-row "fields"
table with IDs such as `SYN-0001`) placed on land inside one made-up inland region on the
central Asian steppe (about lon 66.8 to 68.2, lat 47.6 to 48.9).

## Regenerating

From the repository root:

```
python tests/fixtures/generate_synthetic_fixtures.py            # rewrite the fixtures
python tests/fixtures/generate_synthetic_fixtures.py --check    # compare with disk, write nothing
python tests/fixtures/generate_synthetic_fixtures.py --goldens  # also rewrite the web golden JSON
python tests/fixtures/generate_synthetic_web_fixtures.py        # rewrite the 278-row web fixtures
```

Output is deterministic: a seeded RNG, fixed zip timestamps and fixed workbook properties,
so a re-run reproduces the files byte for byte. The generators need shapely, pyproj, pyogrio
and openpyxl; `--goldens` also imports the app. `--goldens` rewrites
`web/src/test/fixtures/inspectIntrinsic.generated.json` and
`web/src/test/fixtures/sourceCrsRequired.generated.json` from the live ingest responses.
The web generator writes `web/src/components/fixtures/synthetic278.{post2020,alerts,vizStatus}.json` and `synthetic5.ef.json` (the emissions-factor responses and upload proposals; `ef_seed()` gives the API tests the same list as stored rows).

Do not edit the generated files by hand. Change the generator and re-run it.

## Generated files

Point and polygon files (`generate_synthetic_fixtures.py`):

| File | What it is | Used by |
| --- | --- | --- |
| `04_SYN_4326_XY_Area_Centroids.geojson` | 5 centroid points, CRS84, properties `fid/Plot/Lat/Lon/Area` | `test_ingest_s3_sizing.py`, `test_field_map_intrinsic_formats.py`, `test_ingest.py` |
| `04_SYN_3857_XY_Area_Centroids.geojson` | The same 5 points as Web-Mercator metres with a declared EPSG:3857 | `test_ingest.py` |
| `analysis_radius_002_km.csv` | 3 points with an `Analysis Radius` column of 0.002 (LF, 15 decimals) | `test_ingest_s3_sizing.py` |
| `mapped_values/A1_SYN_4326_XY.csv` | `Plot,Lat,Lon`, 5 rows, CRLF | `test_mapped_values_match_source.py`, `test_source_crs_reproject.py` |
| `source_crs/A1_SYN_4326_XY.csv` | Same content as the `mapped_values` file | `test_source_crs_reproject.py` |
| `source_crs/A1_SYN_3857_XY.csv` | The same 5 points as `Plot,Lon,Lat` in Web-Mercator metres | `test_source_crs_reproject.py` |
| `source_crs/A2_SYN_4326_XY_Area.csv` | `Plot,Lat,Lon,Area`, 5 rows | `test_source_crs_reproject.py` |
| `source_crs/A2_SYN_3857_XY_Area.csv` | `Plot,Lon,Lat,Area` in metres, CRLF | `test_source_crs_reproject.py` |
| `source_crs/A2_SYN_3857_XY_Area_lf.csv` | Same as the previous file with LF line endings | `test_source_crs_reproject.py` |
| `source_crs/A5_SYN_3857_Points.geojson` | One point in metres, no CRS member | `test_source_crs_reproject.py`, `test_geometry_source_carrier.py`, `test_field_map_intrinsic_formats.py` |
| `source_crs/SYN_4326_Polygons.kml` | 5 placemarks with extended data (Location_N, Latitude, Longitude, Analysis_A, Commodity, Country, State, Sub_State, gadmid) | `test_source_crs_reproject.py`, `test_field_map_intrinsic_formats.py` |
| `source_crs/A4_SYN_UTM_Polygons.kml` | One 5-point polygon in projected metres (about 500 km), refused without a declared CRS | `test_source_crs_reproject.py` |
| `source_crs/05_SYN_4326.zip` | Shapefile (`.dbf .prj .shp .shx`) in EPSG:4326 | `test_source_crs_reproject.py`, `test_field_map_intrinsic_formats.py` |
| `source_crs/05_SYN_3857.zip` | Shapefile (`.prj .qmd .shp .shx .cpg .dbf`) in EPSG:3857 | `test_source_crs_reproject.py` |

Spreadsheet files (`generate_synthetic_fixtures.py`):

| File | What it is | Used by |
| --- | --- | --- |
| `xlsx/00_SYN_4326_3857_XY_Area_Polygon.csv` | 5 rows with both 4326 and 3857 columns, polygon WKT, 8-decimal numbers | `test_ingest_xlsx.py` |
| `xlsx/00_SYN_4326_3857_XY_Area_Polygon.xlsx` | The same table as a workbook with full-precision numbers | `test_ingest_xlsx.py` |
| `xlsx/01_synthetic_fields_XY_Centroid_Polygon.csv` | 14 field rows (`Field_ID, Farmer_ID, Field_Name, Longitude, Latitude, Centroid, Geometry`), UTF-8 BOM, CRLF, 8-decimal numbers | `test_ingest_xlsx.py` |
| `xlsx/01_synthetic_fields_XY_Centroid_Polygon.xlsx` | The same 14 rows as a workbook with full-precision numbers | `test_ingest_xlsx.py` |
| `xlsx/A2_SYN_4326_XY_Radius.xlsx` | 5 points with a `Radius` column, sheet `SyntheticSites4326_Point` | `test_ingest_xlsx.py`, `test_ingest_s3_sizing.py` |
| `xlsx/A2_SYN_3857_XY_Radius.xlsx` | The same points in metres | `test_ingest_xlsx.py` |
| `xlsx/RC_rowcount_twin.csv` | Row-count twin: 3 rows in the file, 2 parsed, 1 dropped | `test_ingest_xlsx.py` |
| `xlsx/RC_rowcount_twin.xlsx` | The workbook twin with empty rows injected | `test_ingest_xlsx.py` |

Width-bound workbooks (`xlsx/generate_width_bound_fixtures.py`, called by the main generator):

| File | What it is | Used by |
| --- | --- | --- |
| `xlsx/N_narrow.xlsx` | Narrow control sheet (`Plot, Lat, Lon`) | `test_ingest_xlsx.py` |
| `xlsx/W_honest.xlsx` | 16000 columns with an honest declared dimension | `test_ingest_xlsx.py` |
| `xlsx/W_absent.xlsx` | The same 16000-column shape with the dimension element removed | `test_ingest_xlsx.py` |
| `xlsx/W_forged.xlsx` | The same shape with a forged small dimension (`A1:A2`) | `test_ingest_xlsx.py` |
| `xlsx/W_header_only.xlsx` | A 16000-column header followed by three narrow data rows | `test_ingest_xlsx.py` |
| `xlsx/W_late.xlsx` | A 4000-column row that appears late in the stream (row 7) | `test_ingest_xlsx.py` |
| `xlsx/W_positional.xlsx` | 4000 columns written without cell references, with a forged dimension | `test_ingest_xlsx.py` |

The generators themselves: `generate_synthetic_fixtures.py`, `generate_synthetic_web_fixtures.py`
and `xlsx/generate_width_bound_fixtures.py`.

## Hand-written files

| File | What it is | Used by |
| --- | --- | --- |
| `geometry_source/GS_discriminator.csv` | 3 rows: point only, WKT only, both | `test_geometry_source_carrier.py` |
| `geometry_source/GS_dual_source.csv` | 2 rows with both coordinates and WKT | `test_geometry_source_carrier.py`, `test_point_declaration_partial_characterization.py` |
| `mini.csv` | 3-row results table (two ok, one error) | not referenced by a test |
| `api_meta_golden_default.json` | Captured `/api/meta` payload with default settings | `web/src/lib/presenceFloorExcised.guard.test.ts` |
| `api_meta_golden_nondefault.json` | Captured `/api/meta` payload with non-default settings | `web/src/lib/presenceFloorExcised.guard.test.ts` |
| `preserved_unit_absence_functions.json` | Source text of preserved test functions | `test_aoi_units_conformance.py` |
| `csv_body_baseline_20261027.json` | The data rows (table only) of the three unified CSV exports of a deterministically seeded list, captured by `scripts/capture_csv_body_baseline.py` on 2026-10-27 (the operator ruling that adds the standard `error_number` column; the earlier capture was at commit `56d74c1`) | `tests/results/test_csv_comment_cells.py` |
| `vizgrid_wire_v1.json` | Visualisation grid wire-format sample | `test_vizgrid_wire_fixture.py`, the vizgrid web tests and `tests/e2e/vizgridWire.mjs` |
