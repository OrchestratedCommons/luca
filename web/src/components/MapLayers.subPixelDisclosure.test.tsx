// SPDX-License-Identifier: Apache-2.0

// The GLOBAL-GRID prop feeds the PDF export's sub-pixel presence disclosure its SERVED cell width.
//
// Why this test exists: `MapLayers` fed the disclosure `cellWidthDeg` only from the legacy `/grid`
// payload (`renderData.grid_resolution[0]`). The served page reads the GLOBAL grid
// (`viz-status -> viz/ensure -> viz/cells`), whose prop carries `servedFactor` (the factor the
// SERVER served, `null` while a refresh supersedes it) and never a `renderData`. On that path
// `cellWidthDeg` would always be null, so the disclosure (lib/subPixelPresence.ts: Max AND served
// pitch < 1 device px) could NEVER fire, and the exported PDF would silently lose a statement the rule
// says it must carry.
//
// The rule is the product's own: the served cell's width in degrees is `servedFactor x
// LATTICE_PITCH_DEG` (the one declared lattice pitch), fed through `cellDeviceFootprintPx` at
// the live zoom / printed pitch scale by `subPixelPresenceDisclosed`. This test does not restate
// the arithmetic; it reads the THUNK the component publishes on `MapKeyLiveState`, the exact
// function `buildLegendSnapshot` calls at the export instant.
//
// jsdom has no 2D context, so the `/grid` Rectangles and the vizgrid canvas are mocked away
// exactly as `MapLayers.vizgrid.test.tsx` does; the disclosure thunk reads only zoom / printed
// pitch scale / served pitch / cell-detail mode, none of which touches paint.

import { describe, expect, it, vi, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import MapLayers from './MapLayers';
import type { MapKeyLiveState, PdfResolutionLine } from '../lib/pdfLegend';
import { resetCellDetailModeForTests, setCellDetailMode } from '../lib/cellDetailMode';

// The live map at Max zoom 13 on a 1x display: the parameters the disclosure rule is evaluated
// with at the export instant.
vi.mock('../lib/rleaflet', () => ({
  useMapZoom: () => 13,
  useDevicePixelRatio: () => 1,
  Pane: ({ children }: any) => <div>{children}</div>,
  GeoJSON: () => <div />,
  Circle: () => <div />,
  Rectangle: () => <div />,
}));

/** The legacy `/grid` payload: its `grid_resolution[0]` is the ONE native cell width (1x). */

/** Render MapLayers and read the disclosure thunk from the state it PUBLISHES (the export path). */
function readPublishedThunk(props: Record<string, unknown>): boolean {
  return publishAndRead(props).readSubPixelPresenceDisclosed();
}

/** Render MapLayers and read the RESOLUTION-LINE thunk from the state it publishes (the export path). */
function readPublishedResolution(props: Record<string, unknown>): PdfResolutionLine | null {
  return publishAndRead(props).readResolutionAtCapture!();
}

function publishAndRead(props: Record<string, unknown>): MapKeyLiveState {
  const published: MapKeyLiveState[] = [];
  render(
    <I18nextProvider i18n={i18n}>
      <MapLayers
        surface="location"
        parityState="alerts_validated"
        onMapKeyState={(s) => published.push(s)}
        {...(props as any)}
      />
    </I18nextProvider>,
  );
  expect(published.length, 'MapLayers must publish the live map-key state (the thunks ride on it)').toBeGreaterThan(0);
  return published[published.length - 1];
}

afterEach(() => resetCellDetailModeForTests());

describe('the global-grid prop feeds the disclosure its served cell width', () => {
  it('servedFactor 1 at Max zoom 13, DPR 1 (0.583 px) — the thunk reads TRUE', () => {
    expect(
      readPublishedThunk({ vizgrid: { factor: 1, servedFactor: 1, chunks: {} } }),
      'servedFactor 1 x LATTICE_PITCH_DEG at z13 / DPR 1 is 0.583 px < 1 px, so Max must disclose',
    ).toBe(true);
  });

  it('servedFactor 8 at Max zoom 13 (4.66 px) — the thunk reads FALSE', () => {
    expect(
      readPublishedThunk({ vizgrid: { factor: 8, servedFactor: 8, chunks: {} } }),
      'a coarse served factor is NOT sub-pixel at z13, so Max must not disclose',
    ).toBe(false);
  });

  it('servedFactor null (a refresh supersedes the response) — the thunk reads FALSE', () => {
    expect(
      readPublishedThunk({ vizgrid: { factor: 1, servedFactor: null, chunks: {} } }),
      'a null served factor withholds the claim; it never substitutes one',
    ).toBe(false);
  });

});

// The PDF legend's resolution claim, as the export reads it.
//
// The claim is the HOOK'S STAMP for the cells actually drawn (`merged`/`forcedReason`, taken with
// `servedFactor`/`servedZoom`/`servedMode`), so the PDF line and the on-screen chip cannot disagree. The live map
// this harness pins is zoom 13 at DPR 1, a zoom where a live-zoom RECOMPUTE would call an 8x view merged with a
// sub-pixel reason. A stamp that says native must therefore WIN over that recompute; that case is the discriminator.
describe('the published resolution claim is the drawn cells\u2019 own', () => {
  it('an unmerged MAX view claims Max resolution with the served factor', () => {
    expect(
      readPublishedResolution({ vizgrid: { factor: 1, servedFactor: 1, merged: false, forcedReason: null, chunks: {} } }),
    ).toEqual({ kind: 'max', ratio: 1, merged: false, reason: null });
  });

  it('a merged view reads Auto resolution with the hook\u2019s forced reason', () => {
    expect(
      readPublishedResolution({ vizgrid: { factor: 8, servedFactor: 8, merged: true, forcedReason: 'sub_pixel', chunks: {} } }),
    ).toEqual({ kind: 'auto', ratio: 8, merged: true, reason: 'sub_pixel' });
  });

  it('the STAMP wins: a native stamp at a zoom where a recompute would say merged is not recomputed', () => {
    // The live map is z13 (0.583 px native) and the drawn ratio is 8, so a recompute at the LIVE zoom would answer
    // `merged: true, reason: 'sub_pixel'`. The stamp says the drawn cells ARE native, and the export must say so.
    expect(
      readPublishedResolution({ vizgrid: { factor: 8, servedFactor: 8, merged: false, forcedReason: null, chunks: {} } }),
    ).toEqual({ kind: 'max', ratio: 8, merged: false, reason: null });
  });

  it('a user-chosen Auto whose drawn cells are native is Auto AND native (never merged)', () => {
    setCellDetailMode('auto');
    expect(
      readPublishedResolution({ vizgrid: { factor: 1, servedFactor: 1, merged: false, forcedReason: null, chunks: {} } }),
    ).toEqual({ kind: 'auto', ratio: 1, merged: false, reason: null });
  });

  it('a refresh that supersedes the response WITHHOLDS the line (null), never substitutes one', () => {
    expect(
      readPublishedResolution({ vizgrid: { factor: 1, servedFactor: null, merged: false, forcedReason: null, chunks: {} } }),
    ).toBeNull();
  });

  it('a vizgrid prop with NO stamp WITHHOLDS the line rather than recomputing it from the live zoom', () => {
    // The live map is z13, where an 8x view is merged with a sub-pixel reason, but the prop carries no stamp of the
    // drawn cells' native-ness, so there is no grounded claim to state and the export states NOTHING.
    expect(readPublishedResolution({ vizgrid: { factor: 8, servedFactor: 8, chunks: {} } })).toBeNull();
  });
});
