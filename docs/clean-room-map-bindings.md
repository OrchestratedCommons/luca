<!-- SPDX-License-Identifier: Apache-2.0 -->

# Clean-room map bindings provenance (`web/src/lib/rleaflet`)

## Scope

This record covers the React-to-Leaflet bindings written for this project in `web/src/lib/rleaflet/`.
They replaced two packages whose licence is not permissive, which this project no longer uses:

- `react-leaflet@4.2.1`: Hippocratic-2.1
- `@react-leaflet/core@2.1.0`: Hippocratic-2.1

## Allowed materials used to author the bindings

The bindings were authored solely from this allowed-materials set:

1. Public `leaflet` API documentation.
2. Public React API documentation.
3. `@types/leaflet` type definitions.
4. This project's own call sites of the bindings.
5. The project's internal design notes for this change, with their recorded measurements (not published).
6. BSD-2-Clause `leaflet` source code (`leaflet-src.js`) for runtime-behavior verification.

No other materials were used.

## Clean-room attestation

- No `react-leaflet` or `@react-leaflet/core` source was read.
- No code was copied, adapted, translated, or derived from those packages.
- The module is original code written for this project.

## License of the new module

All files in `web/src/lib/rleaflet/` were written for this project (class NEW in PROVENANCE.md) and carry
the header `SPDX-License-Identifier: Apache-2.0` (Apache License 2.0, see LICENSE).

## Public runtime API implemented

The module implements exactly this runtime export surface:

- `MapContainer`
- `TileLayer`
- `Marker`
- `Circle`
- `GeoJSON`
- `Pane`
- `Rectangle`
- `useMap`
- `useMapEvents`

## View-initialisation equivalence decision (`MapContainer`)

When `center` and `zoom` are both supplied, `MapContainer` initializes via `map.setView(center, zoom)`.

When either is `undefined`, `MapContainer` sets a neutral placeholder view (`[0, 0], 2`) before children mount. This avoids Leaflet's runtime error (`Set map center and zoom first`) when child layers mount before `fitBounds` runs. In existing consumers, `FitBounds` executes immediately after mount and replaces the placeholder view.
