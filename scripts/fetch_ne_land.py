#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Fetch/simplify Natural Earth 1:10m land polygons.

Developer utility only (not called by CI/build/runtime): downloads the upstream
ne_10m_land archive, unions/simplifies geometries, and writes a bundled GeoJSON
at app/ingest/assets/ne_10m_land.geojson.
"""
from __future__ import annotations

import argparse
import json
import os
import tempfile
import urllib.request
import zipfile
from pathlib import Path


def _download(url: str, dst: Path) -> None:
    with urllib.request.urlopen(url) as resp, dst.open("wb") as out:
        out.write(resp.read())


def main() -> int:
    ap = argparse.ArgumentParser(description="Fetch/simplify Natural Earth land polygons")
    ap.add_argument(
        "--url",
        default="https://naturalearth.s3.amazonaws.com/10m_physical/ne_10m_land.zip",
        help="Natural Earth source zip URL",
    )
    ap.add_argument(
        "--output",
        default="app/ingest/assets/ne_10m_land.geojson",
        help="Output GeoJSON path",
    )
    ap.add_argument(
        "--simplify-tolerance",
        type=float,
        default=0.035,
        help="Shapely simplify tolerance in degrees",
    )
    args = ap.parse_args()

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="ne_land_") as td:
        td_path = Path(td)
        zip_path = td_path / "ne_10m_land.zip"
        _download(args.url, zip_path)

        with zipfile.ZipFile(zip_path) as zf:
            zf.extractall(td_path)

        shp_files = sorted(td_path.glob("*.shp"))
        if not shp_files:
            raise FileNotFoundError("No .shp found in downloaded archive")

        import pyogrio
        import shapely
        from shapely.geometry import mapping
        from shapely.ops import unary_union

        geoms = []
        for wkb in pyogrio.raw.read(shp_files[0], columns=[])[2]:
            if wkb is None:
                continue
            shp = shapely.from_wkb(wkb)
            if shp.is_empty:
                continue
            geoms.append(shp)

        if not geoms:
            raise RuntimeError("Downloaded dataset contained no geometries")

        merged = unary_union(geoms)
        simplified = merged.simplify(args.simplify_tolerance, preserve_topology=True)

        fc = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": {"source": "Natural Earth 1:10m Land"},
                    "geometry": mapping(simplified),
                }
            ],
        }
        out_path.write_text(json.dumps(fc, separators=(",", ":")), encoding="utf-8")

    size_mb = out_path.stat().st_size / (1024 * 1024)
    print(f"wrote {out_path} ({size_mb:.2f} MB)")
    if size_mb >= 3.0:
        print("WARNING: output is >= 3MB; increase --simplify-tolerance")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
