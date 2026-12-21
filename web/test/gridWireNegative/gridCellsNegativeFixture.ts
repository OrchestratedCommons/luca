// SPDX-License-Identifier: Apache-2.0
//
// The compile-time negative fixtures for the grid-cells wire type.
//
// THIS FILE MUST FAIL `tsc -p web/test/gridWireNegative/tsconfig.json` (exit != 0).
//
// Why it exists: parsing results.ts as text and checking that a field token reads
// `number` cannot prove a compile rejection, and the passing `tsc -b` contains no
// negative fixture. The witness therefore lives in the compile medium: these consts
// construct payloads the Python model rejects: `state:'within'` with an aggregation
// field null (a served response requires non-null requested_agg and served_agg). The
// TS GridCellsResponse discriminated union must reject them at the type layer, exactly
// as Python raises ValidationError at construction.
//
// One invalid property per fixture. tsc reports only the first incompatible property of
// an object-literal-to-union assignment in its elaboration (the second appears only in
// the echoed source-type literal), so a fixture carrying both invalid aggs would let
// tsc's first-error behaviour mask the required assertion. Each export below carries
// exactly one invalid agg field, so each emits its own independent TS2322 diagnostic.
//
// Strict null checking is set in this fixture's own tsconfig (strict + strictNullChecks),
// so the rejection does not depend on ambient configuration. The fixture lives outside
// src/ (web/tsconfig.json includes only src), so the healthy `tsc -b` never sees it.
// gridWireNegativeFixture.test.ts drives this file through the real compiler and asserts the
// non-zero exit and that the reported error names the agg fields (the right failure, not a
// syntax slip).
//
// No `@ts-expect-error` here: that directive would make the file compile, which is
// exactly the false positive this witness exists to forbid.
import type { GridCellsResponse } from '../../src/types/results';

export const invalidWithinNullRequestedAgg: GridCellsResponse = {
  state: 'within',
  crs: 'EPSG:4326',
  grid_resolution: null,
  bounds: null,
  cells: [],
  layers: [],
  est_bytes: 1,
  budget_bytes: 2,
  downsampled: false,
  requested_agg: null, // invalid: a served response requires a non-null requested_agg
  served_agg: 4, // legal
  unservable_reason: null,
  unservable_message: null,
  render_budget_bytes: 402653184,  // required on every response
  binding_term: 'max_cells',       // always present
  binding_cells: 2073394,          // the binding limit in cells, > 0
  est_render_cells: null,          // legal here; the only defect is the null agg
};

export const invalidWithinNullServedAgg: GridCellsResponse = {
  state: 'within',
  crs: 'EPSG:4326',
  grid_resolution: null,
  bounds: null,
  cells: [],
  layers: [],
  est_bytes: 1,
  budget_bytes: 2,
  downsampled: false,
  requested_agg: 4, // legal
  served_agg: null, // invalid: a served response requires a non-null served_agg
  unservable_reason: null,
  unservable_message: null,
  render_budget_bytes: 402653184,  // required on every response
  binding_term: 'max_cells',       // always present
  binding_cells: 2073394,          // the binding limit in cells, > 0
  est_render_cells: null,          // legal here; the only defect is the null agg
};
