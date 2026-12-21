// SPDX-License-Identifier: Apache-2.0
//
// The sub-pixel note's predicate and the threshold arithmetic behind it.
//
// The note and its predicate are kept. What the note compares is the printed pitch
// (`cell pitch x pdfCaptureScale(dpr)`), stated once at `SubPixelPresenceInputs`, and on the vizgrid
// path at DPR <= 2 it can no longer fire, because Max draws only native cells that are at least one
// device pixel. The cases below assert both, with the negative controls that keep them from being
// vacuous.

import { describe, expect, it } from 'vitest';
import {
  resolutionClaim,
  servedCellPitchDevicePx,
  subPixelPresenceDisclosed,
  SUB_PIXEL_PITCH_DEVICE_PX,
} from './subPixelPresence';
import {
  HYSTERESIS_ZOOM_DEFAULT,
  LATTICE_PITCH_DEG,
  nativeFactorOf,
  RENDER_BAND_DEFAULTS,
  vizgridCellCssPx,
  vizgridFactorForZoom,
} from './renderBands';
import { pdfCaptureScale, PDF_CAPTURE_MAX_SCALE } from './pdfCapture';
import i18n from './i18n';

const LADDER = [1, 8, 16, 64];
const NATIVE = nativeFactorOf(LADDER) ?? 1;

/** The one-device-pixel floor in CSS px, exactly as the client computes it. */
const floorFor = (dpr: number) => SUB_PIXEL_PITCH_DEVICE_PX / dpr;

/**
 * What Max draws at this zoom / ratio: native when its own cell clears one device
 * pixel, otherwise Auto's own tier answer (`vizgridFactorForZoom`, cold open). This test only needs
 * the size the note is evaluated at.
 */
function maxDrawFactor(zoom: number, dpr: number): number | null {
  if (NATIVE != null && vizgridCellCssPx(NATIVE, zoom) >= floorFor(dpr)) return NATIVE;
  return vizgridFactorForZoom({
    zoom,
    factors: LADDER,
    current: null,
    hysteresisZoom: HYSTERESIS_ZOOM_DEFAULT,
    switchCssPx: RENDER_BAND_DEFAULTS[0].cell_px,
  });
}

describe('the sub-pixel note cannot fire on the vizgrid path at DPR <= 2', () => {
  it('every Max zoom at DPR 1 and 2 draws a cell at or above one printed pixel, so the note is FALSE', () => {
    let fired = 0;
    let evaluated = 0;
    for (const dpr of [1, 2]) {
      for (let zoom = 8; zoom <= 18; zoom += 1) {
        // What Max draws at this zoom / ratio. `null` means the zoom-in state (no cells requested), which is not a
        // disclosure case.
        const factor = maxDrawFactor(zoom, dpr);
        if (factor === null) continue;
        evaluated += 1;
        const disclosed = subPixelPresenceDisclosed({
          cellDetailMode: 'max',
          zoom,
          // The map images are rasterised at min(dpr, 2): the one capture-scale declaration.
          printedPitchScale: pdfCaptureScale(dpr),
          cellWidthDeg: factor * LATTICE_PITCH_DEG,
        });
        if (disclosed) fired += 1;
        expect(disclosed, `dpr ${dpr} zoom ${zoom} factor ${factor}`).toBe(false);
      }
    }
    // The control that the loop is not vacuous: it evaluated real zooms, and the only case that could fire is the
    // native one it exists for.
    expect(evaluated).toBeGreaterThan(10);
    expect(fired).toBe(0);
  });

  it('the legacy /grid Max ask at zoom 13 STILL fires: it serves aggregation 1, whose pitch is under one printed pixel', () => {
    // The legacy `/grid` path asks the finest admissible band (agg 1) and the budget walk is the only thing that
    // coarsens it, so at zoom 13 a small Location is served at 1 (no 2 CSS px floor exists on that route). Its
    // printed pitch at DPR 1 is 0.583 px, so the disclosure still fires.
    expect(servedCellPitchDevicePx({ cellWidthDeg: NATIVE * LATTICE_PITCH_DEG, zoom: 13, printedPitchScale: 1 })).toBeLessThan(1);
    expect(
      subPixelPresenceDisclosed({
        cellDetailMode: 'max',
        zoom: 13,
        printedPitchScale: 1,
        cellWidthDeg: NATIVE * LATTICE_PITCH_DEG,
      }),
    ).toBe(true);
    // Negative control in the same invocation: the same scene at zoom 14 (1.17 px) does not disclose.
    expect(
      subPixelPresenceDisclosed({
        cellDetailMode: 'max',
        zoom: 14,
        printedPitchScale: 1,
        cellWidthDeg: NATIVE * LATTICE_PITCH_DEG,
      }),
    ).toBe(false);
  });

  it('the predicate compares the PRINTED pitch: at DPR 3 the capped capture decides', () => {
    // A fractional zoom where the two readings DIVERGE: pitch x 2 is under one pixel, pitch x 3 is not.
    const zoom = 12.5;
    const cellWidthDeg = NATIVE * LATTICE_PITCH_DEG;
    const cssPitch = servedCellPitchDevicePx({ cellWidthDeg, zoom, printedPitchScale: 1 });
    expect(cssPitch * 2).toBeLessThan(1);
    expect(cssPitch * 3).toBeGreaterThanOrEqual(1);

    // The export's reading (the capture is capped at PDF_CAPTURE_MAX_SCALE): true.
    expect(PDF_CAPTURE_MAX_SCALE).toBe(2);
    expect(pdfCaptureScale(3)).toBe(2);
    expect(subPixelPresenceDisclosed({ cellDetailMode: 'max', zoom, printedPitchScale: pdfCaptureScale(3), cellWidthDeg })).toBe(true);
    // The uncapped on-screen reading would say false: the two are not interchangeable above the cap, which is why the
    // field is named for what it is.
    expect(subPixelPresenceDisclosed({ cellDetailMode: 'max', zoom, printedPitchScale: 3, cellWidthDeg })).toBe(false);
  });

  it('the note’s copy names the two resolutions in all five locales', () => {
    for (const lng of ['en', 'es', 'fr', 'id', 'pt']) {
      const copy = i18n.t('report.subPixelPresenceLegend', { ns: 'map', lng });
      expect(copy, `${lng} names a resolution`).not.toContain('cell detail');
      const namesMax = /Max|Máx|Maks|maximale|máxima|maksimum/i.test(copy);
      const namesAuto = /Auto|Otomatis|automatique|automática|otomatis/i.test(copy);
      expect(namesMax, `${lng} names Max resolution`).toBe(true);
      expect(namesAuto, `${lng} names Auto resolution`).toBe(true);
    }
  });
});

describe('the forced claim, from the ONE declaration', () => {
  it('a view whose drawn ratio is above native is forced, and the reason follows the one threshold', () => {
    // zoom 13 at DPR 1: the native cell is 0.58 device px, so a merge there is the zoom's doing.
    expect(
      resolutionClaim({
        mode: 'max',
        servedRatio: 8,
        nativeRatio: 1,
        nativeCellCssPx: 0.583,
        devicePixelRatio: 1,
      }),
    ).toEqual({ merged: true, reason: 'sub_pixel' });
    // The same merged view with the user's choice at AUTO: still merged (no surface may claim Max), but no reason,
    // since nothing was forced on the reader.
    expect(
      resolutionClaim({
        mode: 'auto',
        servedRatio: 8,
        nativeRatio: 1,
        nativeCellCssPx: 0.583,
        devicePixelRatio: 1,
      }),
    ).toEqual({ merged: true, reason: null });
    // zoom 14 at DPR 1: native is drawable (1.17 px), so the same merge came from the request's size.
    expect(
      resolutionClaim({
        mode: 'max',
        servedRatio: 8,
        nativeRatio: 1,
        nativeCellCssPx: 1.165,
        devicePixelRatio: 1,
      }),
    ).toEqual({ merged: true, reason: 'envelope' });
    // Native drawn: not forced, and no reason.
    expect(
      resolutionClaim({ mode: 'max', servedRatio: 1, nativeRatio: 1, nativeCellCssPx: 1.165, devicePixelRatio: 1 }),
    ).toEqual({ merged: false, reason: null });
    // Non-evaluable inputs claim nothing rather than guessing.
    expect(
      resolutionClaim({ mode: 'max', servedRatio: null, nativeRatio: 1, nativeCellCssPx: 1.165, devicePixelRatio: 1 }),
    ).toEqual({ merged: false, reason: null });
  });
});
