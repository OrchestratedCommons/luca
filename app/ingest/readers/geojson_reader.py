# SPDX-License-Identifier: Apache-2.0

"""app.ingest.readers.geojson_reader — GeoJSON adapter.

Thin delegation to app.ingest.reader.read_features (pyogrio/shapely path). assume_crs and
reproject are part of the uniform reader signature; read_features yields EPSG:4326 and
applies assume_crs when the file has no readable CRS of its own.
"""
from __future__ import annotations

from app.ingest.reader import Feature, read_features


def read_geojson(
    path: str,
    *,
    assume_crs: str | None = None,
    reproject: bool = True,
    crs_guard=None,
) -> list[Feature]:
    return read_features(path, assume_crs=assume_crs, crs_guard=crs_guard)
