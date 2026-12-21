// SPDX-License-Identifier: Apache-2.0

// Single source of post-2020 display years on the client. Hydrated from GET /api/meta
// at app bootstrap. NO hardcoded year list lives here — it starts empty and
// is filled by setLossYears() before results components render.
import type { EfPaletteAnchor } from './efPalette';
let _lossYears: number[] = [];

/** Current display years (ascending). Empty until the app has fetched /api/meta. */
export function getLossYears(): number[] {
  return _lossYears;
}

/** Set once at bootstrap from the API. Copies + sorts defensively. */
export function setLossYears(years: number[]): void {
  _lossYears = [...years].sort((a, b) => a - b);
}

/** The EF look-back layer's published pool and window, from GET /api/meta `ef_lookback`.
 *  null = not configured (the EF tab offers no Map). NO year list is held client-side. */
export interface EfLookbackConfig { years: number[]; window_years: number; palette_anchor: EfPaletteAnchor }
let _efLookback: EfLookbackConfig | null = null;

export function getEfLookback(): EfLookbackConfig | null {
  return _efLookback;
}

type EfLookbackRaw = Omit<EfLookbackConfig, 'palette_anchor'> & { palette_anchor?: string };

/** The ONE normalizer of the published `ef_lookback`: years sorted, palette_anchor defaulted to 'absolute'.
 *  Null-safe: an absent or null field (an older /api/meta) yields null. */
export function normalizeEfLookback(v: EfLookbackRaw | null | undefined): EfLookbackConfig | null {
  return v ? { years: [...v.years].sort((a, b) => a - b), window_years: v.window_years, palette_anchor: v.palette_anchor === 'latest' ? 'latest' : 'absolute' } : null;
}

export function setEfLookback(v: EfLookbackRaw | null | undefined): void {
  _efLookback = normalizeEfLookback(v);
}
