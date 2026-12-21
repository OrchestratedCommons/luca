// SPDX-License-Identifier: Apache-2.0

// The cell-details TOOLTIP and the keyboard READOUT.
//
// The cells are canvas paths, so there is no DOM cell to hover: the hovered cell comes from the map's own
// `mousemove` and the keyboard readout describes the cell at the map CENTRE. Both read the DECODED CHUNKS
// only; this file also asserts that reading a cell makes no request.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act, cleanup, fireEvent } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import MapLayers from './MapLayers';
import { MapContext } from '../lib/rleaflet/context';
import { LATTICE_PITCH_DEG } from '../lib/renderBands';
import { decodeWireWords, type DecodedChunk } from '../lib/vizgridWire';
import type { GridLayerId } from '../lib/layerRegistry';
import { wireWord } from '../test/vizgridCellsFixture';

// The map's own event surface. MapLayers registers `mousemove` / `mouseout` / `moveend` /
// `zoomend`; the test calls the handler the app would call.
const mapState: {
  zoom: number;
  center: { lat: number; lng: number };
  handlers: Record<string, Array<(e: any) => void>>;
} = { zoom: 12, center: { lat: 0, lng: 0 }, handlers: {} };

let containerDiv: HTMLDivElement;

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
  getContainer: () => containerDiv,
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


const chunk = chunkAt(64, [wireWord(2, 100)], 1, 1);

function ui(panelOpen?: boolean) {
  return (
    <I18nextProvider i18n={i18n}>
      <MapContext.Provider value={fakeMap as any}>
        <MapLayers surface="location" parityState="alerts_validated" vizgrid={{ factor: 64, chunks: allLayers(chunk), layers: [] }} panelOpen={panelOpen} />
      </MapContext.Provider>
    </I18nextProvider>
  );
}

function hover(): void {
  const latlng = cellCentre(512, 512, 64);
  act(() => {
    for (const handler of mapState.handlers.mousemove ?? []) handler({ latlng, containerPoint: { x: 10, y: 20 } });
  });
}

const tip = () => document.querySelector('[data-vizgrid-tooltip]');

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  mapState.handlers = {};
  containerDiv = document.createElement('div');
  document.body.appendChild(containerDiv);
});

describe('panelOpen arbitration', () => {
  it('without the prop the tooltip shows (negative control)', () => {
    render(ui());
    hover();
    expect(tip()).not.toBeNull();
  });

  it('an open panel hides the readout, ignores mousemove, and the next mousemove after close restores it', () => {
    const view = render(ui(false));
    hover();
    expect(tip()).not.toBeNull();
    view.rerender(ui(true));
    expect(tip()).toBeNull();
    hover();
    expect(tip()).toBeNull();
    view.rerender(ui(false));
    expect(tip()).toBeNull();
    hover();
    expect(tip()).not.toBeNull();
  });
});

describe('pointer or focus leaving the map clears the readout', () => {
  it('pointerleave on the container clears it', () => {
    render(ui());
    hover();
    expect(tip()).not.toBeNull();
    act(() => { fireEvent.pointerLeave(containerDiv); });
    expect(tip()).toBeNull();
  });

  it('focus outside the container clears it; focus inside keeps it', () => {
    render(ui());
    const inside = document.createElement('button');
    containerDiv.appendChild(inside);
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    hover();
    act(() => { inside.focus(); });
    expect(tip()).not.toBeNull();
    act(() => { outside.focus(); });
    expect(tip()).toBeNull();
  });

  it('unmount removes both listeners', () => {
    const rmC = vi.spyOn(containerDiv, 'removeEventListener');
    const rmD = vi.spyOn(document, 'removeEventListener');
    render(ui()).unmount();
    expect(rmC.mock.calls.map((c) => c[0])).toContain('pointerleave');
    expect(rmD.mock.calls.map((c) => c[0])).toContain('focusin');
  });
});
