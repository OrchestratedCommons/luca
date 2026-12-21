// SPDX-License-Identifier: Apache-2.0

// The cell-details TOOLTIP and the keyboard READOUT.
//
// The cells are canvas paths, so there is no DOM cell to hover: the hovered cell comes from the map's own
// `mousemove` and the keyboard readout describes the cell at the map CENTRE. Both read the DECODED CHUNKS
// only; this file also asserts that reading a cell makes no request.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import MapLayers from './MapLayers';
import { MapContext } from '../lib/rleaflet/context';
import { LATTICE_PITCH_DEG } from '../lib/renderBands';
import { floatingMinWidth } from '../lib/floatingPlacement';
import { decodeWireWords, type DecodedChunk } from '../lib/vizgridWire';
import type { GridLayerId } from '../lib/layerRegistry';
import { wireWord } from '../test/vizgridCellsFixture';
import { getVizCells } from '../api/endpoints';

// The map's own event surface. MapLayers registers `mousemove` / `mouseout` / `moveend` /
// `zoomend`; the test calls the handler the app would call.
const mapState: {
  zoom: number;
  center: { lat: number; lng: number };
  handlers: Record<string, Array<(e: any) => void>>;
} = { zoom: 12, center: { lat: 0, lng: 0 }, handlers: {} };

const fakeMap = {
  on: (events: any, fn?: any) => {
    if (typeof events === 'string') {
      (mapState.handlers[events] ??= []).push(fn);
      return fakeMap;
    }
    for (const [key, value] of Object.entries(events)) {
      (mapState.handlers[key] ??= []).push(value as any);
    }
    return fakeMap;
  },
  off: () => fakeMap,
  getZoom: () => mapState.zoom,
  getCenter: () => mapState.center,
  getBounds: () => ({ getSouth: () => -1, getWest: () => -1, getNorth: () => 1, getEast: () => 1 }),
  project: (ll: any) => ({ x: ll[1] * 1000, y: ll[0] * 1000 }),
  // Leaflet accepts an L.Point OR a [x, y] array; the line code passes arrays.
  unproject: (p: any) => (Array.isArray(p)
    ? { lat: p[1] / 1000, lng: p[0] / 1000 }
    : { lat: p.y / 1000, lng: p.x / 1000 }),
  addLayer: vi.fn(),
  removeLayer: vi.fn(),
};

vi.mock('../lib/rleaflet', () => ({
  useMapZoom: () => mapState.zoom,
  useDevicePixelRatio: () => 1,
  Pane: ({ children }: any) => <div>{children}</div>,
  GeoJSON: () => <div />,
  Circle: () => <div />,
  Rectangle: ({ pathOptions }: any) => (
    <div className="rectangle" data-fill={pathOptions?.fillColor} />
  ),
}));

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return { ...actual, getVizCells: vi.fn(), postVizEnsure: vi.fn() };
});

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'map', ...opts });

/** The centre of tier cell (row, col) at `factor`, in degrees. */
function cellCentre(row: number, col: number, factor: number) {
  const north = 90 - row * factor * LATTICE_PITCH_DEG;
  const west = -180 + col * factor * LATTICE_PITCH_DEG;
  return { lat: north - (factor * LATTICE_PITCH_DEG) / 2, lng: west + (factor * LATTICE_PITCH_DEG) / 2 };
}

function chunkAt(factor: number, words: number[], h: number, w: number): DecodedChunk {
  return { ...decodeWireWords(Uint16Array.from(words), factor), factor, R: 1, C: 1, row0: 512, col0: 512, h, w };
}

/** Every grid layer gets the SAME chunk, so the composite over the visible layers is exactly
 *  the word under test (a cell is determined only when EVERY visible layer is). */
function allLayers(chunk: DecodedChunk): Partial<Record<GridLayerId, DecodedChunk[]>> {
  return { sbtn: [chunk], jrc: [chunk], tcl: [chunk], alerts: [chunk] };
}

function renderReadout(chunks: Partial<Record<GridLayerId, DecodedChunk[]>>, factor: number) {
  return render(
    <I18nextProvider i18n={i18n}>
      <MapContext.Provider value={fakeMap as any}>
        <MapLayers surface="location" parityState="alerts_validated" vizgrid={{ factor, chunks, layers: [] }} />
      </MapContext.Provider>
    </I18nextProvider>,
  );
}

function hoverCell(row: number, col: number, factor: number): void {
  const latlng = cellCentre(row, col, factor);
  act(() => {
    for (const handler of mapState.handlers.mousemove ?? []) {
      handler({ latlng, containerPoint: { x: 10, y: 20 } });
    }
  });
}

function tooltipLines(): string[] {
  const tip = document.querySelector('[data-vizgrid-tooltip="true"]');
  if (!tip) return [];
  return Array.from(tip.querySelectorAll('.map-vizgrid-tooltip-line')).map((el) => el.textContent ?? '');
}

function readoutText(): string {
  return document.querySelector('[data-vizgrid-readout="true"]')?.textContent ?? '';
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  mapState.handlers = {};
  mapState.zoom = 12;
  mapState.center = { lat: 0, lng: 0 };
});

describe('tooltip and readout', () => {
  it('tooltip and readout', () => {
    // A coarse chunk holding every text case, one cell each:
    //   0 neutral · 1 partial 37 · 2 coverage 0 · 3 re-checking · 4 absent
    const coarse = chunkAt(
      64,
      [
        wireWord(2, 100), // all neutral -> the neutral sentence
        wireWord(1, 37), // partial 37 % -> partial + the zoom hint
        wireWord(1, 0), // coverage 0 -> not calculated yet
        wireWord(6, 50), // re-checking
        wireWord(0), // absent in every layer -> not mapped
      ],
      1,
      5,
    );
    const view = renderReadout(allLayers(coarse), 64);

    // an undrawn cell (in NO chunk at all)
    hoverCell(512, 520, 64);
    expect(tooltipLines()).toEqual([t('vizgrid.cell.notMapped')]);

    // an all-neutral cell
    hoverCell(512, 512, 64);
    expect(tooltipLines()).toEqual([t('vizgrid.cell.neutral')]);

    // TCL coverage 0 -> "not calculated yet" (every visible layer is in that state here)
    hoverCell(512, 514, 64);
    expect(tooltipLines()).toContain(t('vizgrid.cell.layer', { layer: t('vizgrid.layer.tcl'), phrase: t('vizgrid.cell.phrase.notCalculated') }));

    // Alerts partial 37 at f64 -> the partial phrase AND the zoom hint
    hoverCell(512, 513, 64);
    expect(tooltipLines()).toContain(
      t('vizgrid.cell.layer', {
        layer: t('vizgrid.layer.alerts'),
        phrase: t('vizgrid.cell.phrase.partial', { pct: 37 }),
      }),
    );
    expect(tooltipLines()).toContain(t('vizgrid.cell.phrase.zoomHint'));

    // state 6 -> re-checking
    hoverCell(512, 515, 64);
    expect(tooltipLines()).toContain(
      t('vizgrid.cell.layer', { layer: t('vizgrid.layer.tcl'), phrase: t('vizgrid.cell.phrase.rechecking') }),
    );

    // Every cell in the chunk's all-absent cell is NOT a claim about a layer: the composite
    // is NOTHING, so the cell reads "not mapped".
    hoverCell(512, 516, 64);
    expect(tooltipLines()).toEqual([t('vizgrid.cell.notMapped')]);

    // The keyboard READOUT describes the cell at the map CENTRE and starts with its position.
    // One request: none at all — reading a cell is a read of the decoded chunks.
    expect(getVizCells).not.toHaveBeenCalled();
    expect(document.querySelector('[data-vizgrid-readout="true"]')?.getAttribute('aria-live')).toBe('polite');
    view.unmount();

    // Native Alerts with bit 3 -> "highest confidence"; without bit 3 -> "high confidence".
    mapState.center = cellCentre(512, 512, 1);
    const native = renderReadout(
      { alerts: [chunkAt(1, [wireWord(5, 0, true), wireWord(5, 0, false)], 1, 2)] },
      1,
    );
    hoverCell(512, 512, 1);
    expect(tooltipLines()).toEqual([
      t('vizgrid.cell.layer', { layer: t('vizgrid.layer.alerts'), phrase: t('vizgrid.cell.phrase.alertsHighest') }),
    ]);
    hoverCell(512, 513, 1);
    expect(tooltipLines()).toEqual([
      t('vizgrid.cell.layer', { layer: t('vizgrid.layer.alerts'), phrase: t('vizgrid.cell.phrase.alertsHigh') }),
    ]);
    native.unmount();

    // f64 Alerts state 5 with bit 3 -> the density band AND the confidence.
    const alertsOnly = renderReadout(
      { alerts: [chunkAt(64, [wireWord(5, 60, true)], 1, 1)] },
      64,
    );
    hoverCell(512, 512, 64);
    expect(tooltipLines()).toEqual([
      t('vizgrid.cell.layer', {
        layer: t('vizgrid.layer.alerts'),
        phrase: t('vizgrid.cell.phrase.alertsDensityHighest', { band: t('vizgrid.cell.phrase.band.3') }),
      }),
    ]);
    expect(tooltipLines()[0]).toBe('Alerts: density high \u00b7 highest confidence present');
    alertsOnly.unmount();

    // The readout: "Cell <row> / <col>" then the CENTRE cell's own lines.
    mapState.center = cellCentre(512, 514, 64);
    const centred = renderReadout(allLayers(coarse), 64);
    const text = readoutText();
    expect(text.startsWith(t('vizgrid.cell.position', { row: 512, col: 514 }))).toBe(true);
    expect(text).toContain(t('vizgrid.cell.phrase.notCalculated'));
    expect(getVizCells).not.toHaveBeenCalled();
    centred.unmount();

    // A hover does NOT change the readout's subject: the keyboard readout is the CENTRE.
    mapState.center = cellCentre(512, 512, 64);
    renderReadout(allLayers(coarse), 64);
    hoverCell(512, 514, 64);
    expect(readoutText().startsWith(t('vizgrid.cell.position', { row: 512, col: 512 }))).toBe(true);
    expect(getVizCells).not.toHaveBeenCalled();
  });

  it('the hover tooltip floats: portalled to <body> at the shared readable minimum width', () => {
    const coarse = chunkAt(64, [wireWord(2, 100)], 1, 1);
    renderReadout(allLayers(coarse), 64);
    hoverCell(512, 512, 64);

    const tip = document.querySelector<HTMLElement>('[data-vizgrid-tooltip="true"]');
    expect(tip).not.toBeNull();
    // The shared helper, not a second placement mechanism: the same class pair on the same surface.
    expect(tip!.classList.contains('floating-hint')).toBe(true);
    expect(tip!.classList.contains('map-vizgrid-tooltip')).toBe(true);
    // Outside the map's clipping box entirely.
    expect(tip!.parentElement).toBe(document.body);
    // The width is STATED by the placement (never the room left of the pointer), so the text cannot
    // collapse into a one-to-three-character column.
    expect(parseFloat(tip!.style.width)).toBeGreaterThanOrEqual(floatingMinWidth(window.innerWidth));
  });

  it('a hidden layer is not named by the tooltip', () => {
    const coarse = chunkAt(64, [wireWord(5, 60), wireWord(2, 100)], 1, 2);
    render(
      <I18nextProvider i18n={i18n}>
        <MapContext.Provider value={fakeMap as any}>
          <MapLayers
            surface="location"
            parityState="alerts_validated"
            vizgrid={{ factor: 64, chunks: allLayers(coarse), layers: [] }}
            initialLayerVisibility={{ 'pixel-sbtn': false, 'pixel-jrc': false, 'pixel-alerts': false }}
          />
        </MapContext.Provider>
      </I18nextProvider>,
    );
    hoverCell(512, 512, 64);
    const lines = tooltipLines();
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain(t('vizgrid.layer.tcl'));
    expect(lines[0]).not.toContain(t('vizgrid.layer.alerts'));
  });
});
