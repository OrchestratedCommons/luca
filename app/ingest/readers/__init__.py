# SPDX-License-Identifier: Apache-2.0

"""app.ingest.readers — format reader registry and per-format adapters.

The single source of truth mapping input-file extensions to a reader callable.
contract.py delegates format detection and reader dispatch here so format identity
lives in one place.
"""
from __future__ import annotations

from typing import Callable

from app.ingest.reader import Feature
from app.ingest.readers.geojson_reader import read_geojson
from app.ingest.readers.kml_reader import read_kml
from app.ingest.readers.shapefile_reader import read_shapefile

_EXTENSIONS: dict[str, tuple[str, ...]] = {
    "shapefile": (".zip",),
    "geojson": (".geojson", ".json"),
    "csv": (".csv",),
    "kml": (".kml",),
    "xlsx": (".xlsx",),
}

_FORMAT_LABELS: dict[str, str] = {
    "shapefile": "shapefile-ZIP",
    "geojson": "GeoJSON",
    "csv": "CSV",
    "kml": "KML",
    "xlsx": "XLSX",
}

FORMAT_READERS: dict[str, Callable[..., list[Feature]]] = {
    "shapefile": read_shapefile,
    "geojson": read_geojson,
    "kml": read_kml,
}


def format_labels() -> list[str]:
    """Display labels for every registered format.

    Iterates _EXTENSIONS so format registration remains the single source of truth.
    """
    return [_FORMAT_LABELS[fmt] for fmt in _EXTENSIONS]


def detect_format(path: str) -> str:
    """Format detection by file suffix (case-insensitive)."""
    from app.ingest.contract import UnsupportedFormatError  # lazy: break readers<->contract cycle

    low = path.lower()
    for fmt, exts in _EXTENSIONS.items():
        if low.endswith(exts):
            return fmt
    supported = sorted(supported_extensions())
    labels = format_labels()
    raise UnsupportedFormatError(
        f"unsupported input format — supported formats: "
        f"{', '.join(labels)} ({', '.join(supported)})",
        detail={"supported": supported},
    )


def supported_extensions() -> frozenset[str]:
    """All registered upload extensions."""
    return frozenset(ext for exts in _EXTENSIONS.values() for ext in exts)
