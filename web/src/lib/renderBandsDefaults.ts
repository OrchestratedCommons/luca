// SPDX-License-Identifier: Apache-2.0

// Render-band schema and the defaults used before `/api/meta` arrives.
//
// Re-exported from `renderBands.ts`.

export interface RenderBand {
  zoom_min: number;
  zoom_max: number;
  agg: number;
  cell_px: number;
  /** Set by `/api/meta` only: true when this band's agg is not in the enabled ladder
   * (the coarse tiers are opt-in). The client derives the collapse rule from this flag
   * rather than duplicating the ladder default. Absent means "not disabled". */
  disabled?: boolean;
}

// The default enabled ladder, mirrored from app/config.py (the parity test checks the two
// agree). The default is the four finest factors; [960, 7500, 60000] are opt-in (target
// envelope: Docker with <= 2 GB RAM). Never restate it elsewhere.
//
// Declared above `RENDER_BAND_DEFAULTS` so the defaults can derive their per-row `disabled`
// flags from it; declaring it below the table would be a temporal-dead-zone error at
// module load.
export const TIER_FACTOR_LADDER_DEFAULT: readonly number[] = [1, 8, 16, 125];

// The band table: seven rows partitioning the zoom domain, with agg values
// [1, 8, 16, 125, 960, 7500, 60000] and cell_px = 4 (CSS px) on every row. Rows are
// finest-first (ascending agg). Native resolution is reached in the top band (z16-22).
//
// Each row's `disabled` flag is derived from `TIER_FACTOR_LADDER_DEFAULT`: a row is
// disabled exactly when its agg is not in that ladder, so under [1, 8, 16, 125] the 960,
// 7500 and 60000 rows are disabled, matching what the server ships via /api/meta. The
// load behaviour in meta.tsx is unchanged (absent: use these defaults; present and valid:
// use meta; present and invalid: refuse), and /api/meta corrects the flags on arrival.
export const RENDER_BAND_DEFAULTS: RenderBand[] = [
  { zoom_min: 16, zoom_max: 22, agg: 1, cell_px: 4, disabled: !TIER_FACTOR_LADDER_DEFAULT.includes(1) },
  { zoom_min: 13, zoom_max: 15, agg: 8, cell_px: 4, disabled: !TIER_FACTOR_LADDER_DEFAULT.includes(8) },
  { zoom_min: 12, zoom_max: 12, agg: 16, cell_px: 4, disabled: !TIER_FACTOR_LADDER_DEFAULT.includes(16) },
  { zoom_min: 9, zoom_max: 11, agg: 125, cell_px: 4, disabled: !TIER_FACTOR_LADDER_DEFAULT.includes(125) },
  { zoom_min: 6, zoom_max: 8, agg: 960, cell_px: 4, disabled: !TIER_FACTOR_LADDER_DEFAULT.includes(960) },
  { zoom_min: 3, zoom_max: 5, agg: 7500, cell_px: 4, disabled: !TIER_FACTOR_LADDER_DEFAULT.includes(7500) },
  { zoom_min: 0, zoom_max: 2, agg: 60000, cell_px: 4, disabled: !TIER_FACTOR_LADDER_DEFAULT.includes(60000) },
];

export const HYSTERESIS_ZOOM_DEFAULT = 0.5;
