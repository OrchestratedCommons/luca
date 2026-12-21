# SPDX-License-Identifier: Apache-2.0

"""Provider-neutral tile-response classification.

The three-outcome contract — IMAGERY / NO_COVERAGE / UNAVAILABLE mapped to
404 / 502 on the wire — is PROVIDER-SHAPED: "a blank tile is not a broken tile"
is true of any source. This module is the neutral contract; each provider brings
its OWN detection mechanism.

CDSE's no-coverage signal must be established by probe, not assumed; until
that is done, CDSE consumes this classifier with no no-coverage predicate, so
a non-imagery 200 is honestly UNAVAILABLE rather than a guessed NO_COVERAGE.

The client-visible wire codes are provider-neutral strings compared by equality in
`web/src/lib/basemapProbe.ts`.
"""

from __future__ import annotations

from enum import Enum
from typing import Callable

# Provider-neutral wire codes (client-visible).
NO_COVERAGE_CODE = "NO_COVERAGE"
TILE_UNAVAILABLE_CODE = "TILE_UNAVAILABLE"

# The media type a rendered CDSE tile carries (WMTS FORMAT=image/jpeg).
IMAGERY_MEDIA_TYPE = "image/jpeg"


class TileClass(str, Enum):
    IMAGERY = "IMAGERY"
    NO_COVERAGE = "NO_COVERAGE"
    UNAVAILABLE = "UNAVAILABLE"


TILE_ERROR_HTTP: dict[TileClass, tuple[int, str]] = {
    TileClass.NO_COVERAGE: (404, NO_COVERAGE_CODE),
    TileClass.UNAVAILABLE: (502, TILE_UNAVAILABLE_CODE),
}


def classify_tile_response(
    status: int,
    media_type: str,
    body: bytes,
    *,
    imagery_media_type: str = IMAGERY_MEDIA_TYPE,
    no_coverage_predicate: Callable[[bytes], bool] | None = None,
) -> TileClass:
    """Classify an upstream tile response provider-neutrally.

    Evaluation order is cheapest-first and first-match-wins:
    1) IMAGERY — status 200 and media type == imagery_media_type;
    2) NO_COVERAGE — status 200 and the provider-supplied no_coverage_predicate
       matches the body (None ⇒ this class is unreachable, which is the honest
       state for a provider whose blank-tile signal is not yet probed);
    3) UNAVAILABLE — everything else (non-2xx, non-imagery 2xx, mismatch).

    `media_type` is expected NORMALISED by the caller (see _clean_content_type);
    this classifier never performs media-type normalisation itself.
    """
    if status != 200:
        return TileClass.UNAVAILABLE
    if media_type == imagery_media_type:
        return TileClass.IMAGERY
    if no_coverage_predicate is not None and no_coverage_predicate(body):
        return TileClass.NO_COVERAGE
    return TileClass.UNAVAILABLE
