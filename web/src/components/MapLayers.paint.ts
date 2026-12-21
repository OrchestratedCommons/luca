// SPDX-License-Identifier: Apache-2.0

import type * as L from 'leaflet';
import { GRID_LAYER_IDS, type GridLayerId } from '../lib/layerRegistry';
import { nativeTexels, type EfYearPaint } from '../lib/compositeGrid';
import { getEfLookback } from '../lib/lossConfig';
import type { DecodedChunk } from '../lib/vizgridWire';
import { LATTICE_PITCH_DEG } from '../lib/renderBands';

// Global-grid paint geometry helpers.
// A tier cell's geographic bounds (west, south, east, north) at `factor`; the same
// origin + index * pitch arithmetic as `tier_contract.cell_bounds`, on INTEGER indices.
export const cellGeoBounds = (factor: number, row: number, col: number): [number, number, number, number] => {
  const west = -180 + col * factor * LATTICE_PITCH_DEG;
  const east = -180 + (col + 1) * factor * LATTICE_PITCH_DEG;
  const north = 90 - row * factor * LATTICE_PITCH_DEG;
  const south = 90 - (row + 1) * factor * LATTICE_PITCH_DEG;
  return [west, south, east, north];
};

export const leafletBounds = (geo: [number, number, number, number]): [[number, number], [number, number]] => [
  [geo[1], geo[0]],
  [geo[3], geo[2]],
];

/** A glyph is a square in PIXEL space, centred on the cell; the map's own projection is the oracle, so the side
 *  is exact in CSS px at the live zoom. */
export const glyphLeafletBounds = (
  map: L.Map,
  factor: number,
  row: number,
  col: number,
  side: number,
): [[number, number], [number, number]] => {
  const geo = cellGeoBounds(factor, row, col);
  const zoom = map.getZoom();
  const nw = map.project([geo[3], geo[0]], zoom);
  const se = map.project([geo[1], geo[2]], zoom);
  const cx = (nw.x + se.x) / 2;
  const cy = (nw.y + se.y) / 2;
  const nwLL = map.unproject([cx - side / 2, cy - side / 2], zoom);
  const seLL = map.unproject([cx + side / 2, cy + side / 2], zoom);
  return [
    [seLL.lat, nwLL.lng],
    [nwLL.lat, seLL.lng],
  ];
};

/** The world-CSS-px intervals where the mapped-area dash is ON: (u mod 10) < 6. */
const dashOnIntervals = (u0: number, u1: number): Array<[number, number]> => {
  const out: Array<[number, number]> = [];
  const kEnd = Math.floor(u1 / 10);
  for (let k = Math.floor(u0 / 10); k <= kEnd; k++) {
    const a = Math.max(u0, k * 10);
    const b = Math.min(u1, k * 10 + 6);
    if (b > a) out.push([a, b]);
  }
  return out;
};

/** The solid segments of one edge run, anchored to the map's absolute `project` at the
 *  current zoom: a pan does not move the dashes because the world coordinate does
 *  not. The canvas renderer ignores `dashOffset`, so the phase is realised as segments. */
export const dashSegments = (
  map: L.Map,
  factor: number,
  row0: number,
  col0: number,
  run: { axis: 'h' | 'v'; line: number; from: number; to: number },
  zoom: number,
): number[][][] => {
  const out: number[][][] = [];
  if (run.axis === 'h') {
    const lat = 90 - (row0 + run.line) * factor * LATTICE_PITCH_DEG;
    const lonFrom = -180 + (col0 + run.from) * factor * LATTICE_PITCH_DEG;
    const lonTo = -180 + (col0 + run.to) * factor * LATTICE_PITCH_DEG;
    const p0 = map.project([lat, lonFrom], zoom);
    const p1 = map.project([lat, lonTo], zoom);
    const y = p0.y;
    for (const [a, b] of dashOnIntervals(Math.min(p0.x, p1.x), Math.max(p0.x, p1.x))) {
      out.push([
        [lat, map.unproject([a, y], zoom).lng],
        [lat, map.unproject([b, y], zoom).lng],
      ]);
    }
  } else {
    const lon = -180 + (col0 + run.line) * factor * LATTICE_PITCH_DEG;
    const latFrom = 90 - (row0 + run.from) * factor * LATTICE_PITCH_DEG;
    const latTo = 90 - (row0 + run.to) * factor * LATTICE_PITCH_DEG;
    const p0 = map.project([latFrom, lon], zoom);
    const p1 = map.project([latTo, lon], zoom);
    const x = p0.x;
    for (const [a, b] of dashOnIntervals(Math.min(p0.y, p1.y), Math.max(p0.y, p1.y))) {
      out.push([
        [map.unproject([x, a], zoom).lat, lon],
        [map.unproject([x, b], zoom).lat, lon],
      ]);
    }
  }
  return out;
};

/** The eftcl year-palette inputs from the served pool: latest year = max(meta years). The anchor is the server default
 *  'absolute' here; a `latest` anchor needs the meta value carried to this seam by the caller (`style.efYear`). */
export const efYearFromMeta = (): EfYearPaint | undefined => {
  const m = getEfLookback();
  if (!m || !m.years.length) return undefined;
  return { anchor: m.palette_anchor, latestYear: Math.max(...m.years), windowYears: m.window_years };
};

/**
 * The one native compositing path. Every native pixel's colour and alpha is decided by `nativeTexels`
 * (compositeGrid.ts); this helper only groups the caller's decoded store chunks by store chunk (R, C) -- all
 * layers of one store chunk share one window (the wire contract) -- and blits the RGBA `nativeTexels` returns
 * into the union window. No colour decision is made here, so the function under test IS the one that renders.
 */
export const nativeWindowRgba = (
  chunks: Partial<Record<GridLayerId, DecodedChunk[]>>,
  row0: number,
  col0: number,
  h: number,
  w: number,
  style: {
    hues: Record<GridLayerId, string>;
    opacity: Record<GridLayerId, number>;
    visible: Partial<Record<GridLayerId, boolean>>;
    /** The eftcl per-cell hue override. Absent: derived from the served meta pool (`getEfLookback`), which is
     *  null (so no override) on every surface without the EF look-back layer. */
    efYear?: EfYearPaint;
  },
): Uint8ClampedArray => {
  const efYear = style.efYear ?? efYearFromMeta();
  const out = new Uint8ClampedArray(h * w * 4);
  // A layer absent from the visibility map is INVISIBLE (the same reading as
  // `cellReadout`), so `nativeTexels` gets one explicit boolean per layer.
  const visible = Object.fromEntries(GRID_LAYER_IDS.map((id) => [id, style.visible[id] === true])) as Record<
    GridLayerId,
    boolean
  >;
  const groups = new Map<string, { win: DecodedChunk; chunks: Partial<Record<GridLayerId, DecodedChunk>> }>();
  for (const id of GRID_LAYER_IDS) {
    for (const ch of chunks[id] ?? []) {
      const key = `${ch.R}:${ch.C}`;
      const g = groups.get(key);
      if (g) g.chunks[id] = ch;
      else groups.set(key, { win: ch, chunks: { [id]: ch } });
    }
  }
  for (const { win, chunks: groupChunks } of groups.values()) {
    const sub = nativeTexels(groupChunks, { h: win.h, w: win.w }, { hues: style.hues, opacity: style.opacity, visible, efYear });
    for (let r = 0; r < win.h; r++) {
      const gr = win.row0 - row0 + r;
      if (gr < 0 || gr >= h) continue;
      for (let c = 0; c < win.w; c++) {
        const gc = win.col0 - col0 + c;
        if (gc < 0 || gc >= w) continue;
        const si = (r * win.w + c) * 4;
        const ti = (gr * w + gc) * 4;
        if (sub[si + 3] === 0) continue;
        out[ti] = sub[si];
        out[ti + 1] = sub[si + 1];
        out[ti + 2] = sub[si + 2];
        out[ti + 3] = sub[si + 3];
      }
    }
  }
  return out;
};
