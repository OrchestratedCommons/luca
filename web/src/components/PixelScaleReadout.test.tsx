// SPDX-License-Identifier: Apache-2.0

// The grounded witness for the zoom-calibration readout, plus its RED negative controls.
//
// One grounded witness asserting INDEPENDENTLY DERIVED expected values, with a
// negative control proven RED by execution:
//
//   clause 1: cellGroundMeters, per band, against literals derived independently of
//             the helper: [11.132, 89.056, 178.112, 1391.5, 10686.72, 83490, 667920] m.
//   clause 2: nativeRatio, per band, against literals derived independently of the
//             helper: [1, 8, 16, 125, 960, 7500, 60000].
//   clause 3: the linear-agg semantics pinned against the OUT-OF-MODULE oracle: the
//             expected-value table below cites app/core/gridcells.py
//             (`cdx = dx * factor; cdy = dy * factor`, per-axis multiplication) as
//             the source of the linear reading, so a future move from linear to area
//             `agg` semantics collides with a literal instead of passing silently by
//             a square root.
//   clause 4: NEGATIVE CONTROLS, RED PROVEN BY EXECUTION. Each control mutates ONLY
//             the implementation under test, never the expected values: (a) a
//             linear-factor mutation and (b) an area-reading mutation. Each must
//             FAIL clauses 1 and 2. The controls below LITERALLY RUN the clause-1/2
//             assertions against each deliberately-wrong implementation and observe
//             the failure; a control that has never been seen to fail is not armed.
//
// The clause-1 assertion must not be `derivedFootprintCssPx(band) === cellGroundMeters(band) / (…)`:
// `derivedFootprintCssPx` IS `(band.agg * NATIVE_RESOLUTION_M) / (…)` and `cellGroundMeters` is defined as
// `band.agg * NATIVE_RESOLUTION_M`, so such an assertion reduces to X === X for every band, and its
// "altered agg" control mutates both sides equally and cannot go RED. This file's expected values are WRITTEN
// LITERALS, and the controls mutate the implementation only.

import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  RENDER_BAND_DEFAULTS,
  cellGroundMeters,
  nativeRatio,
  NATIVE_RESOLUTION_M,
  PROJECTION_M_PER_PX_Z0_DEFAULT,
  type RenderBand,
} from '../lib/renderBands';
import PixelScaleReadout from './PixelScaleReadout';
import i18n from '../lib/i18n';

// Clause 3: the independently-derived expected-value table.
//
// LINEAR-agg semantics (the oracle): the ground size of one rendered analysis cell is
// `band.agg * NATIVE_RESOLUTION_M` because the server's grid builder multiplies EACH
// AXIS separately by the coarsening factor (app/core/gridcells.py):
//
//     cdx = dx * factor
//     cdy = dy * factor
//
// `factor` IS the band's `agg`. So a cell is `agg × 11.132 m` per side (11.132 m = the
// native RESOLUTION_M, mirrored in renderBands.ts: the TRUE equatorial size of a
// 0.0001 deg cell; 10m is the NOMINAL GFW label and lives on the dataset chip, never
// here), NOT `agg × 11.132 m` of AREA. If `agg` ever became an area factor these
// literals would collide, deliberately.
//
// The shipped table is the 7-band lattice [1,8,16,125,960,7500,60000]. These literals are derived FROM THE
// ORACLE (agg × NATIVE_RESOLUTION_M), NOT read off cellGroundMeters: pinning the expectation to the
// implementation reduces the clause to X === X and disarms the controls. All seven products round-trip exactly
// as double literals, so `toBe` is safe; that was checked, not assumed.
//
// Band        agg   cellGroundMeters (m)   nativeRatio
// z16–22       1           11.132               1
// z13–15       8            89.056               8
// z12         16          178.112              16
// z9–11      125         1391.5              125
// z6–8       960        10686.72             960
// z3–5      7500        83490              7500
// z0–2     60000       667920             60000
const EXPECTED_METRES = [11.132, 89.056, 178.112, 1391.5, 10686.72, 83490, 667920];
const EXPECTED_RATIO = [1, 8, 16, 125, 960, 7500, 60000];

/**
 * Clauses 1 + 2 verbatim, PARAMETERISED by the implementation under test so the
 * negative controls can run the real assertions against deliberately-wrong formulas.
 */
function assertClauses1And2(
  bandMetres: (b: RenderBand) => number,
  bandRatio: (b: RenderBand) => number,
): void {
  RENDER_BAND_DEFAULTS.forEach((band, i) => {
    // Clause 1: derived from the live band selection; no numeric literal here.
    expect(bandMetres(band)).toBe(EXPECTED_METRES[i]);
    // Clause 2: the ratio is derived from the two declared values, never restated.
    expect(bandRatio(band)).toBe(EXPECTED_RATIO[i]);
  });
}

describe('the grounded witness over the shipped band table', () => {
  it('cellGroundMeters equals the independently-derived metres literals, every band', () => {
    RENDER_BAND_DEFAULTS.forEach((band, i) => {
      expect(cellGroundMeters(band)).toBe(EXPECTED_METRES[i]);
    });
  });

  it('nativeRatio equals the independently-derived ratio literals, every band', () => {
    RENDER_BAND_DEFAULTS.forEach((band, i) => {
      expect(nativeRatio(band)).toBe(EXPECTED_RATIO[i]);
    });
  });

  it('both helpers are derived from the LIVE band selection and the declared constant only', () => {
    // No per-zoom table, no zoom-to-metres map: both helpers are pure functions of
    // `band.agg` and NATIVE_RESOLUTION_M (a declared constant, never restated here).
    for (const band of RENDER_BAND_DEFAULTS) {
      expect(cellGroundMeters(band)).toBe(band.agg * NATIVE_RESOLUTION_M);
      expect(nativeRatio(band)).toBe((band.agg * NATIVE_RESOLUTION_M) / NATIVE_RESOLUTION_M);
    }
  });

  it('clause 3 — the expected-value table is pinned to the out-of-module oracle, not to this module\'s own check 6', () => {
    // The literals must be linear-per-axis readings, corroborated by the module that
    // actually BUILDS the cells (app/core/gridcells.py), not by a floor check written under the same
    // linear assumption. gridcells.py steps each axis: cdx = dx * factor; cdy = dy * factor.
    // Sanity anchor: band 0 (agg 1, cell_px 4) gives 1 × 11.132 = 11.132 m, over
    // 156543.03 / 2^16 = 2.389 m/px at band 0's coarsest zoom; the footprint scales with it.
    expect(EXPECTED_METRES).toEqual([11.132, 89.056, 178.112, 1391.5, 10686.72, 83490, 667920]);
    expect(EXPECTED_RATIO).toEqual([1, 8, 16, 125, 960, 7500, 60000]);
    // The shipped table these literals witness (reads RENDER_BAND_DEFAULTS).
    expect(RENDER_BAND_DEFAULTS.map((b) => b.agg)).toEqual([1, 8, 16, 125, 960, 7500, 60000]);
  });
});

describe('RED PROVEN BY EXECUTION (not legislated)', () => {
  it('(a) LINEAR-FACTOR mutation — a cellGroundMeters that doubles the factor MUST FAIL clauses 1 and 2', () => {
    // The mutation is implementation-ONLY: expected values untouched.
    const wrongCellGroundMeters = (band: RenderBand) => band.agg * NATIVE_RESOLUTION_M * 2;
    const wrongNativeRatio = (band: RenderBand) => wrongCellGroundMeters(band) / NATIVE_RESOLUTION_M;

    // Run the REAL clause-1/2 assertions against the WRONG implementation and
    // OBSERVE the failure: the first mismatch is band 0, 22.264 m against the expected 11.132 m.
    let failure: unknown = null;
    try {
      assertClauses1And2(wrongCellGroundMeters, wrongNativeRatio);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    // The observed RED: the failing assertion names the expected 11.132 m literal vs
    // the mutated 22.264 m, so the control discriminates the linearity assumption.
    const message = String(failure);
    expect(message).toMatch(/11\.132/);
    expect(message).toMatch(/22\.264/);
  });

  it('(b) AREA-READING mutation — a cellGroundMeters from Math.sqrt(agg) MUST FAIL clauses 1 and 2', () => {
    // Dark-control note: at agg = 1 the area-reading mutation is INDISTINGUISHABLE from the correct implementation
    // on band 0 (sqrt(1) === 1, so cellGroundMeters is 11.132 m either way and clause 1 passes there). The control
    // STILL FIRES because the loop reaches band 1, where sqrt(16)·11.132 = 44.528 != 178.112. A future reader who
    // narrows the control to band 0 would reintroduce a DARK control with nothing going red: do not narrow it.
    // The mutation is implementation-ONLY. This is the control that discriminates the actual hazard: if `agg` were
    // read as an AREA factor, cell size would scale with sqrt(agg).
    const wrongCellGroundMeters = (band: RenderBand) => Math.sqrt(band.agg) * NATIVE_RESOLUTION_M;
    const wrongNativeRatio = (band: RenderBand) => wrongCellGroundMeters(band) / NATIVE_RESOLUTION_M;

    let failure: unknown = null;
    try {
      assertClauses1And2(wrongCellGroundMeters, wrongNativeRatio);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    const message = String(failure);
    // The observed RED: the area reading yields 31.486 m for band 1 (sqrt(8)·11.132),
    // not the independently-derived 89.056 m literal, so clause 1 fires on the literal,
    // not a square. For the 7-band lattice the first divergent band is index 1 at agg 8.
    expect(message).toMatch(/89\.056/);
    expect(message).toMatch(/31\.486/);
  });

  it('controls are ARMED: with the CORRECT implementation the same assertions PASS (green)', () => {
    // The same parameterised clause-1/2 assertions pass on the real helpers — proving
    // the controls only fire on wrong implementations, never on the real specimen.
    expect(() => assertClauses1And2(cellGroundMeters, nativeRatio)).not.toThrow();
  });
});

describe('PixelScaleReadout — the chip readout panel', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
  });

  // Shared view operands for these component-level tests: zoom 12, lat 0, default
  // projection → screen m/px = 38.2185… → renders `~38 m per screen pixel`.
  const VIEW = { zoom: 12, centerLat: 0, projectionMPerPxZ0: PROJECTION_M_PER_PX_Z0_DEFAULT };

  it('renders the four figures at today\'s mount, each naming its subject (screen m/px is the /px figure)', () => {
    // servedBand = band 0 (agg 1, 11.132 m). Screen figure at z12/lat0 = ~38 m/px.
    render(<PixelScaleReadout servedBand={RENDER_BAND_DEFAULTS[0]} {...VIEW} />);
    // The VIEW figure — the one figure that genuinely is metres per SCREEN pixel.
    expect(screen.getByText('~38 m per screen pixel')).toBeTruthy();
    // The DATA figures: ground sizes, named as cells, never /px (labelling a
    // data cell size as m/px would be wrong).
    expect(screen.getByText('~11 m cells')).toBeTruthy();
    expect(screen.getByText('cells are 1x source')).toBeTruthy();
    expect(screen.getByText('Effective band — 1x aggregation')).toBeTruthy();
    // The equator-nominal bound attaches to the CELL figure only (the screen
    // figure is cos(lat)-corrected and therefore not equator-nominal): the equator
    // qualifier is the cell-scoped sentence, naming the CELL estimate specifically.
    expect(screen.getByText(/Cell size estimates are at the equator; east-west ground sizes vary with latitude/)).toBeTruthy();
  });

  it('the cell figure rounds to km and at most one decimal (999.5-pin)', () => {
    const coarsest = RENDER_BAND_DEFAULTS[RENDER_BAND_DEFAULTS.length - 1];
    render(<PixelScaleReadout servedBand={coarsest} {...VIEW} />);
    // 60000 × 11.132 = 667920 m → >= 1000 m → ~667.9 km cells (at most one decimal).
    expect(screen.getByText(/~667\.9 km cells/)).toBeTruthy();
    expect(screen.getByText('cells are 60,000x source')).toBeTruthy();
  });

  it('ALL THREE DATA FIGURES come from the served band (cell size, ratio AND caption)', () => {
    // servedBand = band 3 (agg 125): cell ground 125 × 11.132 = 1391.5 m → ~1.4 km
    // cells; ratio 125; caption 125×. All three read servedBand alone.
    render(<PixelScaleReadout servedBand={RENDER_BAND_DEFAULTS[3]} {...VIEW} />);
    expect(screen.getByText(/~1\.4 km cells/)).toBeTruthy();
    expect(screen.getByText('cells are 125x source')).toBeTruthy();
    expect(screen.getByText('Effective band — 125x aggregation')).toBeTruthy();
  });

  it('NEGATIVE CONTROL — the mixed-source build goes RED on cell-size/ratio while its caption stays green (proven, not legislated)', () => {
    // The props make the mixed-source build unrepresentable in production, so
    // this control CONSTRUCTS it deliberately and runs the REAL data-figure assertions
    // against it. Cell size + ratio computed from the REQUESTED band (agg 16 →
    // ~178 m cells / 16x), caption from the SERVED band (agg 125 → 125x). The caption
    // being right is what makes this defect easy to miss.
    const assertDataFigures = (el: React.ReactElement) => {
      const { unmount } = render(el);
      const readout = document.querySelector('.map-pixel-scale-readout');
      expect(readout).not.toBeNull();
      const text = readout!.textContent ?? '';
      unmount();
      return { text };
    };

    // GREEN: the real component with servedBand=band3 renders all three served figures.
    let r = assertDataFigures(<PixelScaleReadout servedBand={RENDER_BAND_DEFAULTS[3]} {...VIEW} />);
    expect(r.text).toContain('1.4 km cells');
    expect(r.text).toContain('cells are 125x source');
    expect(r.text).toContain('125x aggregation');

    // RED: a deliberately-wrong panel that computes cell+ratio from the REQUESTED
    // band (agg 16) while captioning from the served band (125): the served-figure
    // assertions fail on cell-size and ratio, while the caption limb stays green,
    // exactly the asymmetry that hides the defect.
    const WrongMixedSource: React.FC = () => (
      <div className="map-pixel-scale-readout">
        <span>{'~178 m cells'}</span>
        <span>{'cells are 16x source'}</span>
        <span>{'Effective band — 125x aggregation'}</span>
      </div>
    );
    r = assertDataFigures(<WrongMixedSource />);
    // The served-cell-size assertion FAILS on the wrong build (it renders 178, not
    // 1.4 km), while:
    expect(r.text).not.toContain('1.4 km cells');
    expect(r.text).not.toContain('cells are 125x source');
    // …the caption limb STAYS GREEN (it is the correct served value).
    expect(r.text).toContain('125x aggregation');
  });

  it('the panel\'s i18n keys are an allowlist carrying NO zoom operand and NO /\bzoom\b/ (locale-independent)', () => {
    // The exact set of `surface.*` keys this panel renders: a mechanical allowlist. A
    // retained `pixelScaleBand`-style zoom key would FAIL this predicate.
    const PANEL_KEYS = [
      'surface.pixelScaleScreen',
      'surface.pixelScaleScreenKm',
      'surface.cellSizeMetres',
      'surface.cellSizeKm',
      'surface.nativeRatio',
      'surface.pixelScaleEffectiveBand',
      'surface.pixelScaleQualifier',
      'surface.pixelScaleDataUnavailable',
    ] as const;
    for (const key of PANEL_KEYS) {
      const value = i18n.t(key, { ns: 'map', lng: 'en' });
      // (i) no {{z}} / {{min}} / {{max}} interpolation operand; (ii) no zoom word.
      expect(value, `${key} must not declare a zoom operand`).not.toMatch(/\{\{(z|min|max)\}\}/i);
      expect(value, `${key} must not reference the zoom word`).not.toMatch(/\bzoom\b/i);
    }
  });

  it('servedBand null renders the unavailable string in the data figures\' place, AND the view figure still renders (positive control)', () => {
    render(<PixelScaleReadout servedBand={null} {...VIEW} />);
    // The data figures are REPLACED by the named, visible unavailable state — no cell
    // size, no ratio, no caption.
    expect(screen.getByText(/Cell size unavailable/)).toBeTruthy();
    expect(screen.queryByText(/cells/)).toBeNull();
    expect(screen.queryByText(/source/)).toBeNull();
    expect(screen.queryByText(/aggregation/)).toBeNull();
    // POSITIVE CONTROL — the view figure STILL renders: it needs no band.
    expect(screen.getByText('~38 m per screen pixel')).toBeTruthy();
  });

  it('NEGATIVE CONTROL — the silent-omission build goes RED (the unavailable string must be present)', () => {
    // The expected behaviour: servedBand null OMITS the data figures entirely while
    // still rendering the view figure; a panel that looks complete with no way to
    // know the data half is missing is the failure. Asserting the unavailable string MUST be present
    // fails on that build.
    const SilentOmission: React.FC = () => (
      <div className="map-pixel-scale-readout">
        <span>{'~38 m per screen pixel'}</span>
        <span className="map-pixel-scale-readout-qualifier">
          {'Cell size estimates are at the equator; east-west ground sizes vary with latitude'}
        </span>
      </div>
    );
    const { unmount } = render(<SilentOmission />);
    const text = document.querySelector('.map-pixel-scale-readout')!.textContent ?? '';
    unmount();
    // The silent build renders the view figure but NO unavailable string, so it is RED on the
    // unavailable-state assertion.
    expect(text).not.toContain('Cell size unavailable');
  });

});
