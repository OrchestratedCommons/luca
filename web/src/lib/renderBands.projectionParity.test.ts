// SPDX-License-Identifier: Apache-2.0
//
// The renderer's arithmetic reads the same projection value as the derived footprint.
// The parity is stated in CSS pixels and asserted at devicePixelRatio in {1, 2, 3}:
//
//   cellDeviceFootprintPx({ cellWidthDeg, zoom, devicePixelRatio: D }) / D
//     ~= derived_footprint_css_px(band)      for every band, for D in {1, 2, 3}
//
// This is a unit test over the two pure functions, not a browser test, precisely so it is not bound
// by the `devicePixelRatio 1` pin in compositeGrid.browserTestHelpers.tsx, which is the one value at
// which a DPR error cannot appear (a DPR-parity test run only there sweeps the single member of the
// population that cannot fail).
//
// The two forms reconcile through METERS_PER_DEGREE (app/core/footprint.py, Python-only: no TS
// consumer is required). The renderer's degrees-based form therefore reads that value, exactly as
// the cross-runtime parity arm reads the Python declarations from source.
//
// Negative control: a fixture giving the footprint form a spurious `* DPR` factor must make D = 2
// and D = 3 fail while D = 1 still passes. A DPR-parity test that cannot distinguish the two forms
// at D = 1 would miss that defect.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cellDeviceFootprintPx } from './compositeGrid';
import {
  NATIVE_RESOLUTION_M,
  PARITY_REL_TOL,
  PROJECTION_M_PER_PX_Z0_DEFAULT,
  RENDER_BAND_DEFAULTS,
  derivedFootprintCssPx,
} from './renderBands';

const REPO_ROOT = resolve(process.cwd(), '..');

function pyFloat(src: string, name: string): number {
  const re = new RegExp(`^${name}\\s*(?::\\s*[^=]+)?\\s*=\\s*([^\\s#]+)`, 'm');
  const m = src.match(re);
  if (!m) throw new Error(`PY declaration ${name} not found in source`);
  // Python numeric literals may carry `_` thousand separators (111_320.0) — JS parseFloat
  // stops at the underscore, so strip them.
  return Number.parseFloat(m[1].replace(/_/g, ''));
}

const PY_FOOTPRINT = readFileSync(resolve(REPO_ROOT, 'app/core/footprint.py'), 'utf-8');
// METERS_PER_DEGREE is Python-only (no TS mirror). Read from source, never restated.
const METERS_PER_DEGREE = pyFloat(PY_FOOTPRINT, 'METERS_PER_DEGREE');

// The band's cell width in degrees: `agg` native cells of NATIVE_RESOLUTION_M each.
function cellWidthDeg(band: { agg: number }): number {
  return (band.agg * NATIVE_RESOLUTION_M) / METERS_PER_DEGREE;
}

describe('CSS-px projection parity at DPR ∈ {1, 2, 3}', () => {
  const DP = [1, 2, 3] as const;

  it('the renderer\'s degrees-based form equals invariant 4\'s metre-based form within PARITY_REL_TOL, for every band and every D', () => {
    for (const band of RENDER_BAND_DEFAULTS) {
      const cwDeg = cellWidthDeg(band);
      const invariant = derivedFootprintCssPx(band, PROJECTION_M_PER_PX_Z0_DEFAULT);
      for (const D of DP) {
        const renderer = cellDeviceFootprintPx({
          cellWidthDeg: cwDeg,
          zoom: band.zoom_min,
          devicePixelRatio: D,
        }) / D;
        const relErr = Math.abs(renderer - invariant) / invariant;
        // The measured disagreement is 4.599374e-6 relative; PARITY_REL_TOL = 1e-5 is the next
        // decade above. Exact equality cannot hold, so the tolerance is derived from the
        // measured disagreement, never picked to pass.
        expect(relErr, `band ${band.zoom_min}-${band.zoom_max} at DPR ${D}: renderer ${renderer} vs invariant ${invariant}`).toBeLessThanOrEqual(PARITY_REL_TOL);
      }
    }
  });

  it('NEGATIVE CONTROL: a spurious `· DPR` factor in invariant 4\'s form MUST fail at D = 2 and D = 3 while D = 1 still passes', () => {
    // The spurious form multiplies derived footprint by DPR, the defect this negative control
    // exists to catch (a DPR-dependent agg would re-create the founding defect across devices
    // instead of across zooms).
    for (const band of RENDER_BAND_DEFAULTS) {
      const cwDeg = cellWidthDeg(band);
      const invariant = derivedFootprintCssPx(band, PROJECTION_M_PER_PX_Z0_DEFAULT);
      for (const D of DP) {
        const renderer = cellDeviceFootprintPx({ cellWidthDeg: cwDeg, zoom: band.zoom_min, devicePixelRatio: D }) / D;
        const spurious = invariant * D;
        const relErr = Math.abs(renderer - spurious) / spurious;
        if (D === 1) {
          expect(relErr).toBeLessThanOrEqual(PARITY_REL_TOL); // D=1 cannot distinguish the forms
        } else {
          // D=2 / D=3: the spurious factor is a relative error of ~0.5 / ~0.67 —
          // orders of magnitude above the tolerance, so the assertion MUST fail.
          expect(relErr).toBeGreaterThan(PARITY_REL_TOL);
        }
      }
    }
  });

  it('the projection constant the renderer reconciles to is the ONE declared value (no inline literal)', () => {
    // The renderer's 256/360 literals reconcile to PROJECTION_M_PER_PX_Z0_DEFAULT through
    // the parity above. This asserts the declared value is the one the parity used, and
    // that the degrees-form constant (256 px tile / 360°) implies it: m-per-px at z0 =
    // METERS_PER_DEGREE · 360 / 256 = 156543.75, vs the declared 156543.03 — within the
    // derived tolerance (the K-3 rounding disagreement the tolerance exists to absorb).
    const implied = (METERS_PER_DEGREE * 360) / 256;
    const relErr = Math.abs(implied - PROJECTION_M_PER_PX_Z0_DEFAULT) / PROJECTION_M_PER_PX_Z0_DEFAULT;
    expect(relErr).toBeLessThanOrEqual(PARITY_REL_TOL);
  });
});
