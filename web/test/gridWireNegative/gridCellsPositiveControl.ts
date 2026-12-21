// SPDX-License-Identifier: Apache-2.0
//
// The compile-time positive control for the grid-cells wire type.
//
// This file MUST PASS `tsc -p web/test/gridWireNegative/tsconfig.positive.json` (exit 0)
// under the same strict-null settings as the negative fixture. It proves the fixture's
// tsconfig is a working compiler harness that accepts what the wire legitimately
// produces, not one that rejects everything (which would make the negative fixture's
// failure meaningless). The served payload carries number aggs, and the processing
// payload carries null aggs and null reason/message.
import type { GridCellsResponse } from '../../src/types/results';

export const validWithin: GridCellsResponse = {
  state: 'within',
  crs: 'EPSG:4326',
  grid_resolution: [0.00025, 0.00025],
  bounds: [
    [0, 0],
    [1, 1],
  ],
  cells: [{ index: 0, col: 0, row: 0, bounds: [0, 0, 1, 1] }],
  layers: [],
  est_bytes: 1,
  budget_bytes: 2,
  downsampled: false,
  requested_agg: 4, // legal: a served response requires non-null aggs
  served_agg: 4, // legal
  unservable_reason: null,
  unservable_message: null,
  render_budget_bytes: 402653184,  // required on every response
  binding_term: 'max_cells',       // always present
  binding_cells: 2073394,          // the binding limit in cells, > 0
  est_render_cells: 1,             // == len(cells) on a served response
};

export const validComputing: GridCellsResponse = {
  state: 'computing',
  crs: 'EPSG:4326',
  grid_resolution: null,
  bounds: null,
  cells: [],
  layers: [],
  est_bytes: 0,
  budget_bytes: 2,
  downsampled: false,
  requested_agg: null, // legal: a non-served response requires null aggs
  served_agg: null, // legal
  unservable_reason: null,
  unservable_message: null,
  render_budget_bytes: 402653184,  // required on every response
  binding_term: 'max_cells',       // always present
  binding_cells: 2073394,          // the binding limit in cells, > 0
  est_render_cells: null,          // None where no request grid exists
};

// A substituted positive control. `substituted` is a served-family state (both aggs
// non-null) and a substituted response is valid. The only thing that could make it
// invalid (equal or finer aggs) is a runtime predicate (served_agg > requested_agg)
// that TS cannot express, so its witness is a Python negative control, not a type
// fixture (see tests/test_grid_admission.py). This fixture carries a strictly coarser
// served_agg than requested.
export const validSubstituted: GridCellsResponse = {
  state: 'substituted',
  crs: 'EPSG:4326',
  grid_resolution: [0.0005, 0.0005],
  bounds: [
    [0, 0],
    [1, 1],
  ],
  cells: [{ index: 0, col: 0, row: 0, bounds: [0, 0, 1, 1] }],
  layers: [],
  est_bytes: 1,
  budget_bytes: 2,
  downsampled: false,
  requested_agg: 4, // legal: a served response requires non-null requested_agg
  served_agg: 8, // legal; served is strictly coarser than requested
  unservable_reason: null,
  unservable_message: null,
  render_budget_bytes: 402653184,  // required on every response
  binding_term: 'max_cells',       // always present
  binding_cells: 2073394,          // the binding limit in cells, > 0
  est_render_cells: 1,             // == len(cells) on a served response
};
