// SPDX-License-Identifier: Apache-2.0
//
// The MAX state's request target: the finest enabled band, independent of zoom.
//
// The key properties are the two `null` returns, not the happy path. The helper asks "the
// finest enabled band"; zoom is never an admission criterion, in either direction, and the
// server does not refuse a tuple for its zoom. Two `null` returns remain and are load-bearing:
//   1. a non-finite zoom is not a position: `null` keeps the caller on the server's
//      selection rather than inventing a tuple from a number that is not a position;
//   2. an all-disabled table has no band to name: `null` falls back to the server's own
//      selection, never index 0.
// A helper that degraded to index 0 in either case would invent a tuple from a non-position
// (or from a table that cannot serve), so both are asserted first.
//
// The fixtures use the default ladder, not the raw table. `analysis.tier_factor_ladder`
// ships `[1, 8, 16, 125]`, so the z0-8 bands (960 / 7500 / 60000) arrive from `/api/meta`
// marked `disabled`, and are already flagged in `RENDER_BAND_DEFAULTS` (the boot-window
// default). A test over the raw seven-band table would answer a question the product never asks.

import { describe, it, expect } from 'vitest';
import {
  finestAdmissibleBand,
  RENDER_BAND_DEFAULTS,
  HYSTERESIS_ZOOM_DEFAULT,
  TIER_FACTOR_LADDER_DEFAULT,
  type RenderBand,
} from './renderBands';

const H = HYSTERESIS_ZOOM_DEFAULT; // 0.5

/** The shipped table with the default ladder applied, exactly as `/api/meta` delivers it. */
function ruledBands(): RenderBand[] {
  const enabled = new Set(TIER_FACTOR_LADDER_DEFAULT);
  return RENDER_BAND_DEFAULTS.map((b) => ({ ...b, disabled: !enabled.has(b.agg) }));
}

describe('finestAdmissibleBand: what MAX may legally ask for', () => {
  it('CONTROL: the fixture is the shipped ladder — exactly the z0-8 bands are disabled', () => {
    // Without this the whole file could be measuring a table the product never sees.
    const bands = ruledBands();
    expect(bands.map((b) => b.agg)).toEqual([1, 8, 16, 125, 960, 7500, 60000]);
    expect(bands.filter((b) => !b.disabled).map((b) => b.agg)).toEqual([1, 8, 16, 125]);
    expect(bands.filter((b) => b.disabled).map((b) => b.agg)).toEqual([960, 7500, 60000]);
  });

  it('the answer is the FINEST ENABLED band, zoom-independent', () => {
    // The finest enabled band is index 0 / agg 1 (native) at every finite zoom; the
    // answer does not consult the zoom or any hold window. A zoom inside
    // the coarse z0-8 window (where 960 is disabled) must NOT pull the answer down to
    // 125: the helper asks "what may MAX ask for", and MAX may ask for native whenever
    // native is enabled, regardless of where the camera is.
    for (const z of [5, 0, 8, 12, 17, 20, 15.4, 15.5]) {
      const got = finestAdmissibleBand(ruledBands(), z, H);
      expect(got, `zoom ${z} must name the finest enabled band`).not.toBeNull();
      expect(got!.index).toBe(0);
      expect(got!.band.agg).toBe(1);
    }
  });

  it('zoom-independence holds across the OLD hold-window boundaries', () => {
    // 15.4 is outside band 0's hold window [15.5, 22.5]; 15.5 is on it. Both must give
    // the same answer (finest enabled = agg 1): the hold window is not consulted.
    expect(finestAdmissibleBand(ruledBands(), 15.4, H)!.band.agg).toBe(1);
    expect(finestAdmissibleBand(ruledBands(), 15.5, H)!.band.agg).toBe(1);
    expect(finestAdmissibleBand(ruledBands(), 15.49, H)!.band.agg).toBe(1);
  });

  it('★ a DISABLED finest band is skipped — a disabled native resolves to agg 8, at ANY zoom', () => {
    // Proves the `disabled` flag is honoured rather than index 0 being handed back
    // verbatim. With native (band 0) switched off, the finest enabled band is agg 8
    // (band 1) at every finite zoom, including z17. A function that ignored `disabled` entirely
    // would fail this.
    const bands = ruledBands();
    bands[0] = { ...bands[0], disabled: true };
    for (const z of [17, 14, 12]) {
      const got = finestAdmissibleBand(bands, z, H);
      expect(got, `zoom ${z} must resolve to the finest ENABLED band`).not.toBeNull();
      expect(got!.band.agg).toBe(8);
    }
  });

  it('SURVIVING NULL #1 — a non-finite zoom is not a position, so it admits nothing', () => {
    expect(finestAdmissibleBand(ruledBands(), Number.NaN, H)).toBeNull();
    expect(finestAdmissibleBand(ruledBands(), Number.POSITIVE_INFINITY, H)).toBeNull();
  });

  it('SURVIVING NULL #2 — an all-disabled table returns null rather than falling back to the finest band', () => {
    const bands = ruledBands().map((b) => ({ ...b, disabled: true }));
    expect(finestAdmissibleBand(bands, 17, H)).toBeNull();
  });

  it('the index is returned because the wire needs the TUPLE — agg alone is refused', () => {
    // `_admission_band` returns `parameter_missing` for a partial (zoom, band, agg). The
    // index IS the `band` member, so returning it here is what makes a legal request
    // expressible at the call site.
    const got = finestAdmissibleBand(ruledBands(), 20, H);
    expect(got).toEqual({ index: 0, band: ruledBands()[0] });
  });
});
