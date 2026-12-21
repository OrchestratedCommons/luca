// SPDX-License-Identifier: Apache-2.0

// The global grid's Map key rows: the density note, the Alerts rows by tier and the key's
// texts, the "Show density" preference and the whole-view row.
//
// Everything asserted here is TEXT and STATE the reader can see; the colours are asserted
// against the map's own functions (`alertsHighTint`), never against restated literals, so the
// key and the map cannot drift apart without failing this file.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import MapKey, { type MapKeyVizgrid } from './MapKey';
import MapLayers from './MapLayers';
import { alertsHighTint, parseHexColor, positiveColor } from '../lib/compositeGrid';
import { getShowDensity } from '../lib/prefs';
import type { MapLayer } from '../lib/layerRegistry';
import { decodeWireWords, type DecodedChunk } from '../lib/vizgridWire';
import { syntheticLayer, wireWord } from '../test/vizgridCellsFixture';

// The Alerts layer's colour in this file. The high swatch is pinned through
// `alertsHighTint`; a CUSTOM hue (`#0000ff`) keeps the 0.5 white mix (`#8080ff`), so the
// oracle stays readable.
const ALERTS_HUE = '#0000ff';

// jsdom has no 2D context; the paint is not what these rows assert (the browser lane owns
// the pixels). This mock mirrors the one in the MapLayers suite so the SAME component
// renders here without a map.
vi.mock('../lib/rleaflet', () => ({
  useMapZoom: () => null,
  useDevicePixelRatio: () => 1,
  Pane: ({ name, style, children }: any) => (
    <div data-testid="pane" data-pane={name} data-zindex={style?.zIndex}>
      {children}
    </div>
  ),
  GeoJSON: () => <div data-testid="map-el" />,
  Circle: () => <div data-testid="map-el" />,
  Rectangle: ({ bounds, pathOptions }: any) => (
    <div
      data-testid="rectangle"
      className={pathOptions?.className}
      data-bounds={JSON.stringify(bounds)}
      data-fill={pathOptions?.fillColor}
    />
  ),
}));

// "Off -> MapLayers paints with density off": the paint op is the only place
// that decision becomes visible, so the test reads it at the ONE function that makes it.
vi.mock('../lib/compositeGrid', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/compositeGrid')>();
  return { ...actual, coarseCellPaint: vi.fn(actual.coarseCellPaint) };
});

import { coarseCellPaint } from '../lib/compositeGrid';

const layers: MapLayer[] = [
  {
    id: 'pixel-tcl',
    labelKey: 'layer.pixelTcl',
    type: 'pixel-window',
    hue: '#ff1db4',
    visible: true,
    z: 12,
    source: { kind: 'api', value: '/api/tcl' },
    validated: true,
    fillOpacity: 0.7,
  },
  {
    id: 'pixel-alerts',
    labelKey: 'layer.pixelAlerts',
    type: 'pixel-window',
    hue: ALERTS_HUE,
    visible: true,
    z: 14,
    source: { kind: 'api', value: '/api/alerts' },
    validated: true,
    fillOpacity: 0.8,
  },
  {
    id: 'parcels',
    labelKey: 'layer.parcels',
    type: 'vector',
    hue: '#c6ec6a',
    visible: true,
    z: 20,
    source: { kind: 'api', value: '/api/parcels' },
    validated: true,
  },
];

const visible = { 'pixel-tcl': true, 'pixel-alerts': true, parcels: true };
const opacity = { 'pixel-tcl': 0.7, 'pixel-alerts': 0.8 };

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'map', ...opts });

/** jsdom stores an inline colour as `rgb(r, g, b)`; compare through the same conversion. */
function cssRgb(hex: string): string {
  const [r, g, b] = parseHexColor(hex);
  return `rgb(${r}, ${g}, ${b})`;
}

function renderKey(extra: Record<string, unknown> = {}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <MapKey
        layers={layers}
        visible={visible}
        opacity={opacity}
        onToggle={() => {}}
        onOpacityChange={() => {}}
        {...(extra as any)}
      />
    </I18nextProvider>,
  );
}

function renderLayers(extra: Record<string, unknown> = {}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <MapLayers surface="location" parityState="alerts_validated" {...(extra as any)} />
    </I18nextProvider>,
  );
}

/** A coarse chunk at `factor` with one positive TCL cell and one gray cell. */
function coarseChunk(factor = 64): DecodedChunk {
  const dec = decodeWireWords(Uint16Array.from([wireWord(5, 40), wireWord(1, 0), wireWord(2, 100), wireWord(0)]), factor);
  return { ...dec, factor, R: 1, C: 1, row0: 512, col0: 512, h: 2, w: 2 };
}

const densityNote = (layerWord: string) => t('vizgrid.densityNote', { layers: layerWord });

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe('density note (the last-data row is retired)', () => {
  it('density note, and no last-data row at any tier', () => {
    // The "Last data included" row is REMOVED from the key: it conflicted with the Dataset versions list. These
    // ranges and tiers are exactly where the row used to render, so the absence assertion runs on the path that
    // produced it.
    const ranges = [
      { start: '2026-01-01', end: '2026-12-31' }, // the Post TCL / whole-edition preset
      { start: '2026-01-10', end: '2026-03-14' }, // a custom range
    ];
    for (const factor of [1, 64]) {
      for (const alertRange of ranges) {
        const view = renderKey({
          extras: { alertRange },
          vizgridKey: { factor, densityNote: null, wholeViewMapped: false },
        });
        expect(screen.queryByText(/Last data included/)).toBeNull();
        view.unmount();
      }
    }

    // (b) the density note names exactly the VISIBLE inexact layers, at coarse tiers only.
    const tclOnly = densityNote(t('vizgrid.densityLayers.tcl'));
    const both = densityNote(t('vizgrid.densityLayers.both'));
    const alertsOnly = densityNote(t('vizgrid.densityLayers.alerts'));

    const cases: Array<{ layers: ReturnType<typeof syntheticLayer>[]; hidden?: boolean; factor: number; note: string | null }> = [
      { layers: [syntheticLayer({ id: 'tcl', density_exact: false }), syntheticLayer({ id: 'alerts', density_exact: true })], factor: 64, note: tclOnly },
      { layers: [syntheticLayer({ id: 'tcl', density_exact: false }), syntheticLayer({ id: 'alerts', density_exact: false })], factor: 64, note: both },
      { layers: [syntheticLayer({ id: 'tcl', density_exact: true }), syntheticLayer({ id: 'alerts', density_exact: false })], factor: 64, note: alertsOnly },
      // a hidden inexact layer is not named
      { layers: [syntheticLayer({ id: 'tcl', density_exact: false }), syntheticLayer({ id: 'alerts', density_exact: true })], hidden: true, factor: 64, note: null },
      // at f1, or with both exact -> no note
      { layers: [syntheticLayer({ id: 'tcl', density_exact: false }), syntheticLayer({ id: 'alerts', density_exact: false })], factor: 1, note: null },
      { layers: [syntheticLayer({ id: 'tcl', density_exact: true }), syntheticLayer({ id: 'alerts', density_exact: true })], factor: 64, note: null },
    ];

    for (const c of cases) {
      const r = renderLayers({
        vizgrid: { factor: c.factor, chunks: {}, layers: c.layers, view: null },
        initialLayerVisibility: c.hidden ? { 'pixel-tcl': false } : undefined,
      });
      if (c.note == null) {
        expect(screen.queryByText(tclOnly)).toBeNull();
        expect(screen.queryByText(both)).toBeNull();
        expect(screen.queryByText(alertsOnly)).toBeNull();
      } else {
        expect(screen.getByText(c.note)).toBeTruthy();
      }
      r.unmount();
    }
  });
});

describe('alerts rows', () => {
  it('alerts rows', () => {
    // f1: the two confidence rows. The HIGH swatch is `alertsHighTint` (for this CUSTOM
    // hue the 0.5 white mix the native texel uses, pinned at #8080ff), and Highest is the layer
    // colour: the key and the texel are one value.
    const native = renderKey({
      vizgridKey: { factor: 1, densityNote: null, wholeViewMapped: false },
    });
    const highestLabel = screen.getByText(t('vizgrid.key.alertsHighest'));
    const highLabel = screen.getByText(t('vizgrid.key.alertsHigh'));
    const highestSwatch = highestLabel.parentElement!.querySelector('.map-key-confidence-swatch') as HTMLElement;
    const highSwatch = highLabel.parentElement!.querySelector('.map-key-confidence-swatch') as HTMLElement;

    expect(highestSwatch.style.backgroundColor).toBe(cssRgb(ALERTS_HUE));
    expect(highSwatch.style.backgroundColor).toBe(cssRgb(alertsHighTint(ALERTS_HUE)));
    expect(alertsHighTint(ALERTS_HUE)).toBe('#8080ff');
    // The native texel for the same cell is the same value (the one function).
    expect(positiveColor('alerts', ALERTS_HUE, 1, false)).toBe(alertsHighTint(ALERTS_HUE));
    // The coarse square-size row is NOT a native row.
    expect(screen.queryByText(t('vizgrid.key.squareSize'))).toBeNull();
    native.unmount();

    // f8 — ONE row in the layer colour, plus the square-size row.
    const coarse = renderKey({
      vizgridKey: { factor: 8, densityNote: null, wholeViewMapped: false },
    });
    const coarseLabel = screen.getByText(t('vizgrid.key.alertsCoarse'));
    const coarseSwatch = coarseLabel.parentElement!.querySelector('.map-key-confidence-swatch') as HTMLElement;
    expect(coarseSwatch.style.backgroundColor).toBe(cssRgb(ALERTS_HUE));
    expect(screen.queryByText(t('vizgrid.key.alertsHighest'))).toBeNull();
    expect(screen.queryByText(t('vizgrid.key.alertsHigh'))).toBeNull();
    expect(screen.getByText(t('vizgrid.key.squareSize'))).toBeTruthy();
    coarse.unmount();
  });
});

describe('default alerts key swatches', () => {
  it('default alerts key swatches', () => {
    // With the DEFAULT Alerts colour the key shows the three values: highest #c92a6d, high #dc6699, coarse density #cf2f74.
    const defaultLayers = layers.map((l) => (l.id === 'pixel-alerts' ? { ...l, hue: '#c92a6d' } : l));

    const native = renderKey({
      layers: defaultLayers,
      vizgridKey: { factor: 1, densityNote: null, wholeViewMapped: false },
    });
    const highestSwatch = screen
      .getByText(t('vizgrid.key.alertsHighest'))
      .parentElement!.querySelector('.map-key-confidence-swatch') as HTMLElement;
    const highSwatch = screen
      .getByText(t('vizgrid.key.alertsHigh'))
      .parentElement!.querySelector('.map-key-confidence-swatch') as HTMLElement;
    expect(highestSwatch.style.backgroundColor).toBe(cssRgb('#c92a6d'));
    expect(highSwatch.style.backgroundColor).toBe(cssRgb('#dc6699'));
    native.unmount();

    const coarse = renderKey({
      layers: defaultLayers,
      vizgridKey: { factor: 8, densityNote: null, wholeViewMapped: false },
    });
    const coarseSwatch = screen
      .getByText(t('vizgrid.key.alertsCoarse'))
      .parentElement!.querySelector('.map-key-confidence-swatch') as HTMLElement;
    expect(coarseSwatch.style.backgroundColor).toBe(cssRgb('#cf2f74'));
    coarse.unmount();
  });
});

describe('key rows', () => {
  it('key rows', () => {
    // (a) the key's rows, the "Show density" toggle (default ON) and "Show cell boundaries";
    // and NO ruling row (the neutral ruling was removed, so a row for it must not exist).
    const onShowDensityChange = vi.fn();
    const view = renderKey({
      showDensity: true,
      onShowDensityChange,
      showPixelBoundaries: false,
      onShowPixelBoundariesChange: () => {},
      vizgridKey: { factor: 64, densityNote: null, wholeViewMapped: false },
    });

    for (const key of [
      'vizgrid.key.showDensity',
      'vizgrid.key.gray',
      'vizgrid.key.edgeLine',
      'vizgrid.key.insideNeutral',
      'vizgrid.key.hoverHint',
      'key.showPixelBoundaries',
    ]) {
      expect(screen.getAllByText(t(key)).length).toBeGreaterThan(0);
    }
    expect(screen.queryByText(/Ruled:/i)).toBeNull();
    expect(screen.queryByText(/ruling/i)).toBeNull();

    const densityToggle = screen.getByRole('checkbox', { name: t('vizgrid.key.showDensity') }) as HTMLInputElement;
    expect(densityToggle.checked).toBe(true);
    fireEvent.click(densityToggle);
    expect(onShowDensityChange).toHaveBeenCalledTimes(1);
    view.unmount();

    // "off -> MapLayers paints with density off; the choice survives a remount".
    const first = renderLayers({ vizgrid: { factor: 64, chunks: { tcl: [coarseChunk()] }, layers: [] } });
    const toggle = screen.getByRole('checkbox', { name: t('vizgrid.key.showDensity') }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    expect(getShowDensity()).toBe(true);
    fireEvent.click(toggle);
    expect(getShowDensity()).toBe(false);
    expect(vi.mocked(coarseCellPaint).mock.calls.length).toBeGreaterThan(0);
    const lastStyle = vi.mocked(coarseCellPaint).mock.calls.at(-1)![1];
    expect(lastStyle.showDensity).toBe(false);
    first.unmount();

    renderLayers({ vizgrid: { factor: 64, chunks: { tcl: [coarseChunk()] }, layers: [] } });
    const remounted = screen.getByRole('checkbox', { name: t('vizgrid.key.showDensity') }) as HTMLInputElement;
    expect(remounted.checked).toBe(false);

    // (b) "This whole view is inside the mapped area." iff every cell in view is determined.
    // A cell is determined when the COMPOSITE over the visible layers is POSITIVE or
    // NEUTRAL, so the fixture gives every visible layer a chunk (a "calculated block").
    const at = (state: number, coverage: number): DecodedChunk => ({
      ...decodeWireWords(Uint16Array.from([wireWord(state, coverage)]), 64),
      factor: 64, R: 1, C: 1, row0: 512, col0: 512, h: 1, w: 1,
    });
    const block = { sbtn: [at(2, 100)], jrc: [at(2, 100)], tcl: [at(2, 100)], alerts: [at(2, 100)] };
    const view1: [number, number, number, number] = [512, 512, 513, 513];

    const inside = renderLayers({ vizgrid: { factor: 64, chunks: block, layers: [], view: { row0: view1[0], col0: view1[1], row1: view1[2], col1: view1[3] } } });
    expect(screen.getByText(t('vizgrid.key.wholeViewMapped'))).toBeTruthy();
    inside.unmount();

    // One gray cell in view -> gone.
    const gray = renderLayers({
      vizgrid: {
        factor: 64,
        chunks: { ...block, tcl: [at(1, 0)] },
        layers: [],
        view: { row0: 512, col0: 512, row1: 513, col1: 513 },
      },
    });
    expect(screen.queryByText(t('vizgrid.key.wholeViewMapped'))).toBeNull();
    gray.unmount();

    // One UNDRAWN cell in view (the view is wider than the chunks) -> gone.
    const undrawn = renderLayers({
      vizgrid: { factor: 64, chunks: block, layers: [], view: { row0: 512, col0: 512, row1: 513, col1: 514 } },
    });
    expect(screen.queryByText(t('vizgrid.key.wholeViewMapped'))).toBeNull();
    undrawn.unmount();
  });
});

describe('MapKeyVizgrid shape', () => {
  it('is the one carrier the key reads for the tier, the note and the view', () => {
    const value: MapKeyVizgrid = {
      factor: 1,
      densityNote: null,
      wholeViewMapped: false,
    };
    expect(Object.keys(value).sort()).toEqual(['densityNote', 'factor', 'wholeViewMapped']);
  });
});

// The Alerts confidence block sits INDENTED directly under the "Alerts pixel
// window" row in the LAYERS sheet, and NOT in the Style sheet. The block is the tier's rows (two at native,
// one at a coarse factor), and it is the SAME `.map-key-alerts-rows` node the floating key already rendered,
// moved, not duplicated, so the key and the sheet cannot show different colours.
describe('alerts confidence block under the Alerts row', () => {
  const stroke = { boundaryWidth: 2, haloWidth: 6, haloOpacity: 0.4 };
  const styleProps = {
    onColorChange: () => {},
    stroke,
    onStrokeChange: () => {},
    themePack: ['#ffffff'],
    onThemePackChange: () => {},
  };

  it('renders under the Alerts row in the Layers sheet, once, with two rows at native and one at a coarse factor', () => {
    for (const [factor, expectedRows] of [[1, 2], [8, 1]] as const) {
      const { container, unmount } = renderKey({
        section: 'layers',
        vizgridKey: { factor, densityNote: null, wholeViewMapped: false },
      });

      const blocks = container.querySelectorAll('.map-key-alerts-rows');
      expect(blocks.length, 'exactly one confidence block').toBe(1);
      const block = blocks[0] as HTMLElement;
      expect(block.parentElement!.classList.contains('map-key-sheet--layers')).toBe(true);
      expect(container.querySelectorAll('.map-key-confidence-row').length).toBe(expectedRows);

      // DIRECTLY under the Alerts row: the block's previous element sibling is that layer row.
      const alertsRow = block.previousElementSibling as HTMLElement;
      expect(alertsRow.classList.contains('map-key-row')).toBe(true);
      expect(alertsRow.textContent).toContain(t('layer.pixelAlerts'));

      unmount();
    }
  });

  it('is absent from the Style sheet with the grid on, while the boundary controls remain', () => {
    const { container, unmount } = renderKey({
      section: 'style',
      vizgridKey: { factor: 1, densityNote: null, wholeViewMapped: false },
      ...styleProps,
    });
    expect(container.querySelectorAll('.map-key-confidence-row').length).toBe(0);
    expect(screen.queryByText(t('vizgrid.key.alertsHighest'))).toBeNull();
    expect(screen.queryByText(t('vizgrid.key.alertsCoarse'))).toBeNull();
    // Style still shows its boundary (parcels) controls.
    expect(container.querySelector('.map-style-controls')).not.toBeNull();
    unmount();
  });

  it('leaves the grid-OFF Style sheet unchanged (the hue & confidence subkey stays there)', () => {
    const { container, unmount } = renderKey({ section: 'style', ...styleProps });
    expect(screen.getByText(t('key.confidenceSubkeyTitle'))).toBeTruthy();
    expect(container.querySelectorAll('.map-key-confidence-row').length).toBe(2);
    unmount();
  });
});
