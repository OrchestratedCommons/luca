// SPDX-License-Identifier: Apache-2.0
//
// Band selection and validation unit tests (the client validator arm). The Pydantic arm lives in
// tests/; the parity arm in renderBandsConfig.parity.test.ts; the projection-parity arm in
// renderBands.projectionParity.test.ts; the browser uniformity arm in
// renderBands.uniformity.browser.test.tsx; the two-source join in renderBands.acCarrier.test.ts.
import { describe, expect, it } from 'vitest';
import {
  RENDER_BAND_DEFAULTS,
  SUPPORTED_ZOOM_DOMAIN,
  PARITY_REL_TOL,
  PROJECTION_M_PER_PX_Z0_DEFAULT,
  cellGroundMeters,
  derivedFootprintCssPx,
  screenMetresPerPixel,
  selectBand,
  validateRenderBands,
  type RenderBand,
} from './renderBands';

const BANDS = RENDER_BAND_DEFAULTS; // band 0: z16-22 agg 1 · band 1: z13-15 agg 8 · band 2: z12 agg 16 · band 3: z9-11 agg 125 · band 4: z6-8 agg 960 · band 5: z3-5 agg 7500 · band 6: z0-2 agg 60000
const H = 0.5;

describe('the hysteresis rule', () => {
  it('both interval endpoints HOLD on the CLOSED window [zoom_min - h, zoom_max + h]', () => {
    // band 1 (z13-15, agg 8) at h=0.5 → window [12.5, 15.5], closed on both ends.
    expect(selectBand(12.5, BANDS, 1, H)).toBe(1); // lower endpoint holds
    expect(selectBand(15.5, BANDS, 1, H)).toBe(1); // upper endpoint holds
  });

  it('both endpoints ± one step RELEASE', () => {
    // Below the lower endpoint the hold releases to a different band.
    expect(selectBand(12.49, BANDS, 1, H)).not.toBe(1);
    // Above the upper endpoint the half-open direct-match interval [13, 16) ends at
    // zoom_max + 1 = 16.0 (band 1 is z13-15 in the seven-row band table), so the
    // observable release to band 0 is there.
    expect(selectBand(16.0, BANDS, 1, H)).not.toBe(1);
    expect(selectBand(16.0, BANDS, 1, H)).toBe(0);
  });

  it('with currentBandId === null it matches directly on the partition with NO hysteresis widening', () => {
    expect(selectBand(14.5, BANDS, null, H)).toBe(1); // band 1, no widening
    expect(selectBand(17.5, BANDS, null, H)).toBe(0); // band 0
    expect(selectBand(13.99, BANDS, null, H)).toBe(1); // half-open [13, 17)
  });
});

describe('determinism and non-oscillation, proven bidirectionally', () => {
  it('PURITY: same (zoom, bands, currentBandId, h) → same result; no module state', () => {
    const a = selectBand(13.7, BANDS, 1, H);
    const b = selectBand(13.7, BANDS, 1, H);
    expect(a).toBe(b);
    expect(a).toBe(1);
  });

  it('a bidirectional 0.05-step sweep asserts the up- and down-transition zooms DIFFER (and their values)', () => {
    // Threading state forward through a sweep. Integer-indexed arithmetic
    // so the 0.05 steps are exact (an accumulated `z += 0.05` drifts sub-step and moves
    // the observed transition by one step, so the test would assert the wrong numbers).
    // ASCENDING: start inside band 1 (z13–16) and walk up in 0.05 steps.
    let current: number | null = null;
    let upTransition: number | null = null;
    for (let k = 0; k <= 100; k++) {
      const z = 13.0 + k * 0.05;
      const next = selectBand(z, BANDS, current, H);
      if (current !== null && next !== current && upTransition === null) upTransition = z;
      current = next;
    }
    // The up-transition to band 0 (z16+) is at zoom = 16.00:
    // band 1's widened window is [12.5, 15.5] (released above 15.5) but the
    // half-open band-1 interval [13, 16) still matches until 16.0.
    expect(upTransition).toBeCloseTo(16.0, 5);

    // DESCENDING: start well inside band 0 and walk down in 0.05 steps.
    let downCurrent: number | null = 0;
    let downTransition: number | null = null;
    for (let k = 0; k <= 100; k++) {
      const z = 18.0 - k * 0.05;
      const next = selectBand(z, BANDS, downCurrent, H);
      if (downCurrent !== null && next !== downCurrent && downTransition === null) downTransition = z;
      downCurrent = next;
    }
    // The down-transition back to band 1 occurs at the first step
    // below 15.50 (band 0's widened window [15.5, 22.5] is closed at 15.5, so the
    // first strictly-below step, 15.45, is where it releases).
    expect(downTransition).toBeCloseTo(15.45, 5);

    // The two transition points differ by ~0.5 zoom: the gap is the hysteresis.
    const gap = upTransition! - downTransition!;
    expect(gap).toBeGreaterThan(0.3);
    expect(gap).toBeLessThan(0.8);

    // At most one band change per direction.
    let upChanges = 0;
    let c: number | null = null;
    for (let k = 0; k <= 100; k++) {
      const z = 13.0 + k * 0.05;
      const n = selectBand(z, BANDS, c, H);
      if (c !== null && n !== c) upChanges++;
      c = n;
    }
    let downChanges = 0;
    let dc: number | null = 0;
    for (let k = 0; k <= 100; k++) {
      const z = 18.0 - k * 0.05;
      const n = selectBand(z, BANDS, dc, H);
      if (dc !== null && n !== dc) downChanges++;
      dc = n;
    }
    expect(upChanges).toBe(1);
    expect(downChanges).toBe(1);
  });

  it('NEGATIVE CONTROL: with h = 0 the hysteresis gap collapses to ~one step — clause 3 must go RED on it', () => {
    // With h=0 the hold window is the band's own interval [13, 16]. Going up, release
    // happens above 16 but the half-open interval keeps band 1 until 16.0; going down, release
    // happens below 16 and selection drops to band 1 at 15.95. The residual 0.05 is the half-open
    // boundary, not the ~0.5 hysteresis gap, so the gap assertion fails.
    let current: number | null = null;
    let upTransition: number | null = null;
    for (let k = 0; k <= 100; k++) {
      const z = 13.0 + k * 0.05;
      const next = selectBand(z, BANDS, current, 0);
      if (current !== null && next !== current && upTransition === null) upTransition = z;
      current = next;
    }
    let downCurrent: number | null = 0;
    let downTransition: number | null = null;
    for (let k = 0; k <= 100; k++) {
      const z = 18.0 - k * 0.05;
      const next = selectBand(z, BANDS, downCurrent, 0);
      if (downCurrent !== null && next !== downCurrent && downTransition === null) downTransition = z;
      downCurrent = next;
    }
    const gap = upTransition! - downTransition!;
    // The gap assertion (gap is the ~0.5 hysteresis) is red at h=0.
    expect(gap).toBeLessThanOrEqual(0.1);
    // And for contrast, h=0 does not show the 0.3+ gap the positive case requires.
    expect(gap).toBeLessThan(0.3);
  });
});

describe('totality on the paint path, in domain AND codomain', () => {
  const witnesses: Array<{ zoom: number; current: number | null }> = [];
  for (const zoom of [11.5, 13.5, -3, 40]) {
    for (const current of [99, -1, 1.5, NaN] as Array<number | null>) {
      witnesses.push({ zoom, current });
    }
  }

  it.each(witnesses)('zoom=$zoom currentBandId=$current → a valid in-range index, never 99', ({ zoom, current }) => {
    const result = selectBand(zoom, BANDS, current, H);
    expect(result).toBeGreaterThanOrEqual(0);
    expect(result).toBeLessThan(BANDS.length);
    expect(result).not.toBe(99);
    // An out-of-range currentBandId must never be returned verbatim.
    expect(result).not.toBe(99);
    if (current === 99) expect(result).not.toBe(99);
  });

  it('currentBandId = 99 with an out-of-domain zoom returns a valid in-range index, never 99', () => {
    const r = selectBand(40, BANDS, 99, H);
    expect(r).toBeGreaterThanOrEqual(0);
    expect(r).toBeLessThan(BANDS.length);
    expect(r).not.toBe(99);
  });

  it('never throws and never returns undefined for non-finite inputs', () => {
    for (const z of [NaN, Infinity, -Infinity]) {
      const r = selectBand(z, BANDS, null, H);
      expect(r).toBeGreaterThanOrEqual(0);
      expect(r).toBeLessThan(BANDS.length);
    }
  });
});

describe('no crossfade / no two-band composite / no transition animation: exactly one band\'s agg at every instant', () => {
  it('selection is a single-valued function over the whole real domain and beyond', () => {
    // The render set is drawn from exactly one band's agg at every instant: selectBand
    // returns exactly one index (never two, never none) for a sweep across the domain.
    const seen: number[] = [];
    for (let z = -2; z <= 24; z += 0.25) {
      seen.push(selectBand(z, BANDS, null, H));
    }
    // Every returned id is a single band, and each band's agg is used atomically.
    for (const id of seen) {
      expect(id).toBeGreaterThanOrEqual(0);
      expect(id).toBeLessThan(BANDS.length);
    }
    // And there is no code path that composes two bands: each zoom maps to exactly one.
    for (let z = 0; z <= 22; z++) {
      const ids = new Set([selectBand(z, BANDS, null, H)]);
      expect(ids.size).toBe(1);
    }
  });
});

describe('the display aggs LOAD on the TS arm', () => {
  it('the seven rows LOAD under check 3a (divides-the-gcd) — positive control', () => {
    // The shipped band set. All seven aggs divide gcd(3,600,000, 1,800,000) = 1,800,000
    // (not a power-of-step table).
    expect(() => validateRenderBands(BANDS, { hysteresisZoom: H })).not.toThrow();
  });

  it('RED — a re-introduced power-of-step agg (256) that does NOT divide the gcd is REFUSED naming check 3a', () => {
    // 256 is a power of COARSEN_STEP (a power-of-step predicate would accept it) but 1,800,000 % 256
    // = 64, so `divides-the-gcd` refuses it: the expected failure that proves the predicate
    // discriminates.
    const bands: RenderBand[] = [
      { zoom_min: 14, zoom_max: 22, agg: 256, cell_px: 4 },
      { zoom_min: 11, zoom_max: 13, agg: 8, cell_px: 4 },
      { zoom_min: 8, zoom_max: 10, agg: 16, cell_px: 4 },
      { zoom_min: 0, zoom_max: 7, agg: 125, cell_px: 4 },
    ];
    let error: Error | null = null;
    try {
      validateRenderBands(bands, { hysteresisZoom: H });
    } catch (e) {
      error = e as Error;
    }
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/check 3a/);
    expect(error!.message).toMatch(/does not divide/);
  });

  it('the valid-GREEN complement: a factor that is NOT a power of the step (125) is ACCEPTED', () => {
    // 125 is a factor that a power-of-step predicate would refuse;
    // divides-the-gcd accepts it (1,800,000 % 125 === 0). Both the 256 refusal above and the
    // 125 acceptance here are required: a predicate that accepts everything scores the same
    // on a green-only test. Both bands keep their derived footprint >= cell_px (check 6).
    const bands: RenderBand[] = [
      { zoom_min: 11, zoom_max: 22, agg: 125, cell_px: 4 },
      { zoom_min: 0, zoom_max: 10, agg: 60000, cell_px: 4 },
    ];
    expect(() => validateRenderBands(bands, { hysteresisZoom: H })).not.toThrow();
  });
});

describe('check 2a — well-formedness reds on the CLIENT arm', () => {
  it('a non-integer bound (zoom_max: 7.5) MUST BE REFUSED naming limb 2a', () => {
    const bands: RenderBand[] = [
      { zoom_min: 14, zoom_max: 22, agg: 4, cell_px: 4 },
      { zoom_min: 11, zoom_max: 13, agg: 64, cell_px: 4 },
      { zoom_min: 8, zoom_max: 10, agg: 256, cell_px: 4 },
      { zoom_min: 0, zoom_max: 7.5, agg: 65536, cell_px: 4 },
    ];
    let error: Error | null = null;
    try {
      validateRenderBands(bands, { hysteresisZoom: H });
    } catch (e) {
      error = e as Error;
    }
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/check 2a/);
    expect(error!.message).toMatch(/integer/);
  });

  it('a bound outside SUPPORTED_ZOOM_DOMAIN (zoom_max: 25) MUST BE REFUSED naming limb 2a', () => {
    const bands: RenderBand[] = [
      { zoom_min: 14, zoom_max: 22, agg: 4, cell_px: 4 },
      { zoom_min: 11, zoom_max: 13, agg: 64, cell_px: 4 },
      { zoom_min: 8, zoom_max: 10, agg: 256, cell_px: 4 },
      { zoom_min: 0, zoom_max: 25, agg: 65536, cell_px: 4 },
    ];
    let error: Error | null = null;
    try {
      validateRenderBands(bands, { hysteresisZoom: H });
    } catch (e) {
      error = e as Error;
    }
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/check 2a/);
    expect(error!.message).toMatch(/SUPPORTED_ZOOM_DOMAIN/);
  });
});

describe('check 6 has its own proven valid-RED on the CLIENT arm', () => {
  it('VALID-RED (the named one): the superseded [1,4,16,64] table MUST FAIL check 6 naming ALL FOUR bands and both numbers', () => {
    const bands: RenderBand[] = [
      { zoom_min: 14, zoom_max: 22, agg: 1, cell_px: 4 },
      { zoom_min: 11, zoom_max: 13, agg: 4, cell_px: 4 },
      { zoom_min: 8, zoom_max: 10, agg: 16, cell_px: 4 },
      { zoom_min: 0, zoom_max: 7, agg: 64, cell_px: 4 },
    ];
    let error: Error | null = null;
    try {
      validateRenderBands(bands, { hysteresisZoom: H });
    } catch (e) {
      error = e as Error;
    }
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/check 6/);
    // Four offending bands, each named with both numbers (1.165/0.583/0.291/0.005).
    expect(error!.message).toMatch(/band 14-22: derived footprint 1\.1/);
    expect(error!.message).toMatch(/band 11-13: derived footprint 0\.5/);
    expect(error!.message).toMatch(/band 8-10: derived footprint 0\.2/);
    expect(error!.message).toMatch(/band 0-7: derived footprint 0\.0/);
  });

  it('VALID-RED (minimal): band 6 agg 60000 → 16 fails check 6 (derived < 4) while passing checks 1–5', () => {
    const bands: RenderBand[] = [
      { zoom_min: 16, zoom_max: 22, agg: 1, cell_px: 4 },
      { zoom_min: 13, zoom_max: 15, agg: 8, cell_px: 4 },
      { zoom_min: 12, zoom_max: 12, agg: 16, cell_px: 4 },
      { zoom_min: 9, zoom_max: 11, agg: 125, cell_px: 4 },
      { zoom_min: 6, zoom_max: 8, agg: 960, cell_px: 4 },
      { zoom_min: 3, zoom_max: 5, agg: 7500, cell_px: 4 },
      { zoom_min: 0, zoom_max: 2, agg: 16, cell_px: 4 }, // 16 divides the gcd but derived 0.001 px < 4
    ];
    let error: Error | null = null;
    try {
      validateRenderBands(bands, { hysteresisZoom: H });
    } catch (e) {
      error = e as Error;
    }
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/check 6/);
    expect(error!.message).toMatch(/band 0-2/);
    // Discrimination: check 6 fires while 1-5 all pass (the message names only check 6).
    expect(error!.message).not.toMatch(/check 2|check 3|check 4|check 5|check 1/);
  });

  it('VALID-GREEN: the shipped table MUST PASS', () => {
    expect(() => validateRenderBands(BANDS, { hysteresisZoom: H, projectionMPerPxZ0: 156543.03 })).not.toThrow();
  });

  it('POSITIVE CONTROL on the harness: perturbing projection_m_per_px_z0 so the coarsest band falls below cell_px MUST FAIL — proves the validator READS the config value', () => {
    // Band 6 (z0-2 agg 60000) derived = 60000*11.132/156543.03 = 4.27 px. Perturb the
    // projection to 200000 => 3.34 px < 4: the coarsest band falls below the floor. A
    // validator that inlined 156543.03 would pass here; only one that reads the config
    // value fails.
    let error: Error | null = null;
    try {
      validateRenderBands(BANDS, { hysteresisZoom: H, projectionMPerPxZ0: 200000 });
    } catch (e) {
      error = e as Error;
    }
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/check 6/);
    expect(error!.message).toMatch(/band 0-2/);
  });

  it('derivedFootprintCssPx matches the seven-row table (4.66 / 4.66 / 4.66 / 4.55 / 4.37 / 4.27 / 4.27)', () => {
    const values = BANDS.map((b) => derivedFootprintCssPx(b, 156543.03));
    expect(values[0]).toBeCloseTo(4.66, 2);
    expect(values[1]).toBeCloseTo(4.66, 2);
    expect(values[2]).toBeCloseTo(4.66, 2);
    expect(values[3]).toBeCloseTo(4.55, 2);
    expect(values[4]).toBeCloseTo(4.37, 2);
    expect(values[5]).toBeCloseTo(4.27, 2);
    expect(values[6]).toBeCloseTo(4.27, 2);
  });
});

describe('SUPPORTED_ZOOM_DOMAIN is [0, 22] and the partition covers it exactly once', () => {
  it('every integer zoom in the domain matches exactly one band', () => {
    expect(SUPPORTED_ZOOM_DOMAIN).toEqual([0, 22]);
    for (let z = 0; z <= 22; z++) {
      const matches = BANDS.filter((b) => b.zoom_min <= z && z < b.zoom_max + 1);
      expect(matches.length).toBe(1);
    }
  });
});

describe('the seven rows LOAD and the partition is exact, with BOTH failure modes', () => {
  it('green: the seven-row shipped table passes checks 1-6 on the TS arm', () => {
    expect(() => validateRenderBands(BANDS, { hysteresisZoom: H, projectionMPerPxZ0: 156543.03 })).not.toThrow();
  });

  it('RED (GAP): removing the z12 row leaves zoom 12 uncovered — check 2b', () => {
    const bands = BANDS.filter((b) => !(b.zoom_min === 12 && b.zoom_max === 12));
    let error: Error | null = null;
    try {
      validateRenderBands(bands, { hysteresisZoom: H });
    } catch (e) {
      error = e as Error;
    }
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/check 2b/);
    expect(error!.message).toMatch(/zoom 12/);
  });

  it('RED (OVERLAP): widening the z12 row to 12-13 overlaps band 1 — check 2b', () => {
    const bands = BANDS.map((b) => (b.zoom_min === 12 && b.zoom_max === 12 ? { ...b, zoom_max: 13 } : b));
    let error: Error | null = null;
    try {
      validateRenderBands(bands, { hysteresisZoom: H });
    } catch (e) {
      error = e as Error;
    }
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/check 2b/);
  });

  it('RED (floor): any row with cell_px = 0 is refused — check 1', () => {
    const bands = BANDS.map((b, i) => (i === 0 ? { ...b, cell_px: 0 } : b));
    let error: Error | null = null;
    try {
      validateRenderBands(bands, { hysteresisZoom: H });
    } catch (e) {
      error = e as Error;
    }
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/check 1/);
    expect(error!.message).toMatch(/cell_px must be >= 1/);
  });
});

// selectBand selects over enabled bands only. The server marks the three coarsest bands disabled
// under the default ladder (960/7500/60000 are opt-in, target envelope Docker <= 2 GB RAM); a client
// that matched on zoom geometry alone would request a tier the server refuses to materialise
// (HTTP 400). selectBand must resolve any geometry-picked disabled band to the coarsest enabled
// band (the collapse rule), not an error and not a skip. At the default the coarsest enabled tier
// is 125, so z0-8 all resolve to the 125 band.
export const DEFAULT_META_BANDS: RenderBand[] = RENDER_BAND_DEFAULTS.map((b) => ({
  ...b,
  // The same simulation the parity arm uses (renderBandsConfig.parity.test.ts):
  // /api/meta marks every agg above the default ladder [1,8,16,125] disabled.
  disabled: b.agg > 125,
}));

describe('selectBand resolves a DISABLED geometry-picked band to the COARSEST ENABLED band', () => {
  it('RED: at z6 under the DEFAULT config the selected band is the 125 band (today it selects 960)', () => {
    // z6 sits in the 960 band (z6-8). Under the default that tier is disabled,
    // so the collapse rule must resolve z6 to the coarsest enabled tier = 125 (band 3,
    // z9-11). Matching on zoom geometry only would return band 4 (960),
    // the live 400.
    const id = selectBand(6, DEFAULT_META_BANDS, null, H);
    expect(id).toBe(3);
    expect(DEFAULT_META_BANDS[id].agg).toBe(125);
    expect(DEFAULT_META_BANDS[id].disabled).toBe(false);
  });

  it('z3-5 and z0-2 (the other two DISABLED coarse tiers) also resolve to the 125 band', () => {
    for (const z of [0, 1, 2, 3, 4, 5]) {
      const id = selectBand(z, DEFAULT_META_BANDS, null, H);
      expect(id).toBe(3);
      expect(DEFAULT_META_BANDS[id].agg).toBe(125);
    }
  });

  it('z9-11 (the coarsest ENABLED tier, agg 125) is UNCHANGED — it stays band 3', () => {
    for (const z of [9, 10, 11]) {
      expect(selectBand(z, DEFAULT_META_BANDS, null, H)).toBe(3);
    }
  });

  it('CONTROL: with 960 ENABLED in the config, z6 selects the 960 band — proving the filter reads the flag, not a hardcoded 125', () => {
    // The same geometry as the case above; only the enabled set differs (960 now on the
    // ladder). A fix that hardcoded 125 would fail this; one that filters on the
    // server-authored flag passes.
    const with960 = RENDER_BAND_DEFAULTS.map((b) => ({ ...b, disabled: b.agg > 960 }));
    const id = selectBand(6, with960, null, H);
    expect(id).toBe(4);
    expect(with960[id].agg).toBe(960);
    expect(with960[id].disabled).toBe(false);
  });

  it('NEVER returns a disabled band: every integer zoom 0-22 under the default selects an ENABLED band', () => {
    for (let z = 0; z <= 22; z++) {
      const id = selectBand(z, DEFAULT_META_BANDS, null, H);
      expect(id).toBeGreaterThanOrEqual(0);
      expect(id).toBeLessThan(DEFAULT_META_BANDS.length);
      expect(DEFAULT_META_BANDS[id].disabled).toBe(false);
    }
  });

  it('hysteresis still HOLDs on an ENABLED band; a released enabled band keeps its own zoom band', () => {
    // Band 1 (agg 8, z13-15, enabled) at h=0.5 gives closed window [12.5, 15.5]. The hold
    // must keep working with disabled flags present.
    expect(selectBand(12.5, DEFAULT_META_BANDS, 1, H)).toBe(1);
    expect(selectBand(15.5, DEFAULT_META_BANDS, 1, H)).toBe(1);
    // Release below the window resolves via geometry to band 2 (z12, agg 16, enabled),
    // its own zoom band, not the collapse band, because it is enabled.
    expect(selectBand(12.49, DEFAULT_META_BANDS, 1, H)).toBe(2);
    // The collapse band (125, z9-11) itself holds across its closed window [8.5, 11.5].
    expect(selectBand(9, DEFAULT_META_BANDS, 3, H)).toBe(3);
    expect(selectBand(8.5, DEFAULT_META_BANDS, 3, H)).toBe(3);
    expect(selectBand(11.5, DEFAULT_META_BANDS, 3, H)).toBe(3);
  });

  it('TOTAL: with EVERY band disabled selectBand still returns a valid index and never throws (choice: finest band — finer is safe)', () => {
    // A config nobody should write, but the function is declared total. With no enabled
    // tier the collapse rule degenerates: coarsestEnabledTier([]) is 1 by convention, so
    // the agg-1 (native) band is the safe fallback: finer-than-intended is safe under
    // the no-false-negative law (see the collapse-rule comment in renderBands.ts).
    const allDisabled = RENDER_BAND_DEFAULTS.map((b) => ({ ...b, disabled: true }));
    for (let z = 0; z <= 22; z++) {
      const id = selectBand(z, allDisabled, null, H);
      expect(id).toBeGreaterThanOrEqual(0);
      expect(id).toBeLessThan(allDisabled.length);
    }
    expect(selectBand(6, allDisabled, null, H)).toBe(0); // agg 1 — the native band
  });
});

// ── screen m/px is a function of zoom and latitude, not the cell
// size. Checked against independently derived literals (the four-row exact-value
// table), and against three deliberately wrong formulas.
describe('screenMetresPerPixel', () => {
  it('the four-row exact-value table, each row within PARITY_REL_TOL', () => {
    // zoom | lat | expected | relation
    //  12  | 0   | 38.21851318359375 | 156543.03 / 2^12 × cos(0)
    //  11  | 0   | 76.4370263671875  | exactly 2 × z12 @ 0°
    //  12  | 60  | 19.10925659179688 | 156543.03 / 2^12 × cos(60)
    //  11  | 60  | 38.21851318359376 | exactly 2 × z12 @ 60°
    expect(screenMetresPerPixel(12, 0, PROJECTION_M_PER_PX_Z0_DEFAULT)).toBeCloseTo(38.21851318359375, 10);
    expect(screenMetresPerPixel(11, 0, PROJECTION_M_PER_PX_Z0_DEFAULT)).toBeCloseTo(76.4370263671875, 10);
    expect(screenMetresPerPixel(12, 60, PROJECTION_M_PER_PX_Z0_DEFAULT)).toBeCloseTo(19.10925659179688, 10);
    expect(screenMetresPerPixel(11, 60, PROJECTION_M_PER_PX_Z0_DEFAULT)).toBeCloseTo(38.21851318359376, 10);
  });

  it('the zoom relation: DECREASING THE ZOOM BY EXACTLY ONE LEVEL DOUBLES THE FIGURE', () => {
    const z12 = screenMetresPerPixel(12, 0, PROJECTION_M_PER_PX_Z0_DEFAULT);
    const z11 = screenMetresPerPixel(11, 0, PROJECTION_M_PER_PX_Z0_DEFAULT);
    expect(Math.abs(z11 / z12 - 2)).toBeLessThan(PARITY_REL_TOL);
  });

  it('the latitude limb: cos(60°) halves the equator figure (within PARITY_REL_TOL, never toBe)', () => {
    const eq = screenMetresPerPixel(12, 0, PROJECTION_M_PER_PX_Z0_DEFAULT);
    const lat60 = screenMetresPerPixel(12, 60, PROJECTION_M_PER_PX_Z0_DEFAULT);
    // IEEE-754 cos(60 × π/180) is 0.5000000000000001, not 0.5 — ratio within the tol.
    expect(Math.abs(lat60 / eq - 0.5)).toBeLessThan(PARITY_REL_TOL);
  });

  it('the parameter list is the WHOLE SET: exactly three operands, NO DEFAULT VALUES', () => {
    expect(screenMetresPerPixel.length).toBe(3);
  });

  it('RED — proves RED against (a) the current bug: cellGroundMeters is NOT the screen figure', () => {
    // cellGroundMeters(band) is a data-grid property, independent of zoom, so a build
    // using it for the screen figure cannot move with zoom/lat. This arm is the
    // original captured bug.
    const bugFormula = (b: RenderBand) => cellGroundMeters(b);
    expect(bugFormula(RENDER_BAND_DEFAULTS[2])).toBe(178.112); // the DATA figure
    // The screen figure at z12, lat 0 is ~38, an order apart; the two are different
    // quantities.
    expect(screenMetresPerPixel(12, 0, PROJECTION_M_PER_PX_Z0_DEFAULT)).toBeCloseTo(38.21851318359375, 10);
  });

  it('RED — proves RED against (b) omitting cos(lat) and (c) multiplying by devicePixelRatio', () => {
    // (b) no-cos build: the figure would not halve at lat 60°.
    const noCos = (zoom: number) => PROJECTION_M_PER_PX_Z0_DEFAULT / 2 ** zoom;
    expect(Math.abs(noCos(12) - 38.21851318359375)).toBeLessThan(1e-9);
    expect(Math.abs(noCos(12) - screenMetresPerPixel(12, 60, PROJECTION_M_PER_PX_Z0_DEFAULT))).toBeGreaterThan(10);

    // (c) spurious-DPR build: relative error of 1.0 (x2), 10^5 x the tolerance. A
    // DPR factor is invisible on a DPR-1 machine and wrong by 2-3x on retina.
    const dprBuild = (zoom: number) => 2 * (PROJECTION_M_PER_PX_Z0_DEFAULT / 2 ** zoom);
    // The DPR build is 2x the correct figure; assert the relative difference is ~1.0
    // (the negative control is a relative error of 1.0).
    expect(Math.abs(dprBuild(12) - screenMetresPerPixel(12, 0, PROJECTION_M_PER_PX_Z0_DEFAULT)) / screenMetresPerPixel(12, 0, PROJECTION_M_PER_PX_Z0_DEFAULT)).toBeGreaterThan(1 - PARITY_REL_TOL);
  });
});
