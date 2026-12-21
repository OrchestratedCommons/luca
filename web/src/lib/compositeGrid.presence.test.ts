// SPDX-License-Identifier: Apache-2.0

// The cell appearance primitive: pure, no layout. A cell is a fill at the authored colour and
// the map-key opacity, honoured verbatim; the only stroke is the user's "show pixel boundaries"
// toggle. Nothing about the cell's size, the zoom or the device decides its appearance (there is
// no floor, snap, structural stroke, lift or shift), so the primitive takes exactly one option.
import { describe, expect, it } from 'vitest';
import {
  buildCellDisplay,
  cellPathAppearance,
  PIXEL_BOUNDARY_WEIGHT,
  type CellDisplay,
  type GridLayerValues,
} from './compositeGrid';

const layer = (
  id: 'jrc' | 'sbtn' | 'tcl' | 'alerts',
  values: Record<string, number>,
  hue: string,
): GridLayerValues => ({
  id,
  label: id.toUpperCase(),
  hue,
  validated: true,
  empty: false,
  values,
  dated: null,
});

const stackOrderZ = { jrc: 12, sbtn: 13, alerts: 14, tcl: 15 };

describe('compositeGrid cell appearance (true-geometry paint)', () => {
  // With the toggle off a cell paints solid, with no stroke, whatever the payload's tier: the
  // tier is conveyed by the Overview banner alone, never by the pixels.
  it('showPixelBoundaries:false ⇒ the cell paints SOLID — no stroke', () => {
    const display: CellDisplay = {
      color: '#c0299b',
      alpha: 0.6,
      layerId: 'tcl',
    };

    // `showPixelBoundaries` is the only option, so a size/zoom/tier input is unrepresentable.
    const appearance = cellPathAppearance(display, {
      showPixelBoundaries: false,
    });

    expect(appearance.stroke).toBe(false);
    expect(appearance.fillColor).toBe('#c0299b');
    expect(appearance.fillOpacity).toBe(0.6);
  });

  it('no present cell renders empty — non-zero footprint independent of toggle and cell size', () => {
    // Mixed fixture: present cells (index 0..2) and an absent cell (index 8 has no
    // value in any visible layer → display === null). An assertion that only ever sees
    // present cells cannot detect a false negative, so prove absent == nothing
    // while present == a non-zero-alpha fill.
    const layers = [
      layer('tcl', { '0': 1, '1': 1, '2': 1 }, '#c0299b'),
      layer('sbtn', { '1': 1, '2': 1 }, '#177e4e'),
    ];

    const displayMap = buildCellDisplay(
      [
        { index: 0 },
        { index: 1 },
        { index: 2 },
        { index: 8 }, // absent — no values in any visible layer
      ],
      layers,
      stackOrderZ,
      { 'pixel-jrc': false, 'pixel-sbtn': true, 'pixel-alerts': false, 'pixel-tcl': true },
      { 'pixel-jrc': 0, 'pixel-sbtn': 1, 'pixel-alerts': 0, 'pixel-tcl': 1 },
    );

    for (const toggle of [false, true]) {
      const present = [0, 1, 2];
      for (const index of present) {
        const display = displayMap.get(index);
        expect(display, `present cell ${index} must have a display`).toBeTruthy();
        // The stroke is exactly the user toggle; the fill alpha is the authored alpha.
        const appearance = cellPathAppearance(display!, {
          showPixelBoundaries: toggle,
        });
        expect(
          appearance.stroke === toggle && appearance.weight >= 1 && appearance.opacity > 0,
          `present cell ${index} (toggle=${toggle}): stroke must equal toggle, weight/opacity non-zero`,
        ).toBe(true);
      }

      // The absent cell must render nothing.
      expect(displayMap.has(8)).toBe(false);
    }
  });

  // `showPixelBoundaries: true` is a sufficient condition for a stroke at any display.alpha
  // down to 1e-9 — the user's toggle is never overridden.
  it('unit: a present cell paints a stroke at every user alpha down to 1e-9 WHEN the toggle is on', () => {
    // Drawn from the real path: display.alpha is the user's map-key opacity. Even at
    // a low (non-zero) opacity the ON toggle must still produce a stroke.
    const display: CellDisplay = { color: '#a3134f', alpha: 1e-9, layerId: 'alerts' };
    const appearance = cellPathAppearance(display, {
      showPixelBoundaries: true,
    });
    expect(appearance.stroke).toBe(true);
    expect(appearance.weight).toBeGreaterThanOrEqual(1);
    expect(appearance.opacity).toBeGreaterThan(0);
  });

  // The opacity half of the solid-fill contract: solid must not become opaque.
  // The tier does not matter.
  it('opacity half: map-key opacity honoured verbatim — no forced full opacity', () => {
    // A non-default layerOpacity gives a non-default display.alpha; it passes through verbatim
    // to both opacity and fillOpacity. No coverage/size-derived alpha, no lift.
    const display: CellDisplay = { color: '#6366f1', alpha: 0.37, layerId: 'jrc' };
    const appearance = cellPathAppearance(display, {
      showPixelBoundaries: false,
    });
    expect(appearance.opacity).toBe(0.37);
    expect(appearance.fillOpacity).toBe(0.37);
    expect(appearance.color).toBe('#6366f1');
    expect(appearance.fillColor).toBe('#6366f1');
  });

  // The ON/OFF equality holds on every field except stroke: off gives stroke === false, on gives
  // stroke === true; colour/opacity identical.
  it('toggle OFF ⇒ no stroke, toggle ON ⇒ stroke — colour/opacity identical across both', () => {
    const display: CellDisplay = { color: '#177e4e', alpha: 0.5, layerId: 'sbtn' };
    const off = cellPathAppearance(display, { showPixelBoundaries: false });
    const on = cellPathAppearance(display, { showPixelBoundaries: true });
    expect(off.stroke).toBe(false);
    expect(on.stroke).toBe(true);
    expect(on.color).toBe(off.color);
    expect(on.opacity).toBe(off.opacity);
    expect(on.fillColor).toBe(off.fillColor);
    expect(on.fillOpacity).toBe(off.fillOpacity);
  });

  // The appearance is the plain inline path options, at every tier and every zoom.
  it('the appearance equals the plain inline options', () => {
    const display: CellDisplay = { color: '#c0299b', alpha: 0.4, layerId: 'tcl' };

    // Toggle off: stroke is showPixelBoundaries (false), weight 1.
    const off = cellPathAppearance(display, { showPixelBoundaries: false });
    expect(off).toEqual({
      stroke: false,
      color: '#c0299b',
      weight: 1,
      opacity: 0.4,
      fillColor: '#c0299b',
      fillOpacity: 0.4,
    });

    // Toggle on: stroke is true, weight 1.
    const on = cellPathAppearance(display, { showPixelBoundaries: true });
    expect(on.stroke).toBe(true);
    expect(on.weight).toBe(1);
    expect(on.opacity).toBe(0.4);
    expect(on.fillOpacity).toBe(0.4);
    expect(on.color).toBe('#c0299b');
    expect(on.fillColor).toBe('#c0299b');
  });

  it('the pixel-boundary stroke weight is one whole device pixel', () => {
    expect(PIXEL_BOUNDARY_WEIGHT).toBe(1);
    for (const toggle of [false, true]) {
      const appearance = cellPathAppearance(
        { color: '#000000', alpha: 1, layerId: 'tcl' },
        { showPixelBoundaries: toggle },
      );
      expect(appearance.weight).toBe(PIXEL_BOUNDARY_WEIGHT);
    }
  });
});
