// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import MapLayers from '../components/MapLayers';
import { LATTICE_PITCH_DEG } from './renderBands';
import { decodeWireWords, type DecodedChunk } from './vizgridWire';
import { mountMap, MapProbe, waitFor, type MapHandle } from './compositeGrid.browserTestHelpers';

const PITCH = LATTICE_PITCH_DEG;

export interface Cell {
  row: number;
  col: number;
  west: number;
  east: number;
  north: number;
  south: number;
  lat: number;
  lng: number;
}

export function cellGeo(factor: number, row: number, col: number): Cell {
  const west = -180 + col * factor * PITCH;
  const east = -180 + (col + 1) * factor * PITCH;
  const north = 90 - row * factor * PITCH;
  const south = 90 - (row + 1) * factor * PITCH;
  return { row, col, west, east, north, south, lat: (north + south) / 2, lng: (west + east) / 2 };
}

export function cellOf(lat: number, lng: number, factor: number): { row: number; col: number } {
  return {
    row: Math.floor((90 - lat) / (factor * PITCH)),
    col: Math.floor((lng + 180) / (factor * PITCH)),
  };
}

export function mkChunk(factor: number, row0: number, col0: number, h: number, w: number, words: number[]): DecodedChunk {
  const dec = decodeWireWords(Uint16Array.from(words), factor);
  return { ...dec, factor, R: Math.floor(row0 / 512), C: Math.floor(col0 / 512), row0, col0, h, w };
}

/** word = state | (highest ? 8 : 0) | coverage << 4 */
export const w = (state: number, coverage = 0, highest = false): number => (state & 7) | (highest ? 8 : 0) | (coverage << 4);

export async function mountViz(
  center: [number, number],
  zoom: number,
  vizgrid: { factor: number; chunks: Record<string, DecodedChunk[]>; showDensity: boolean; veil?: unknown },
  opts: { boundaries?: boolean; geometry?: unknown } = {},
): Promise<MapHandle> {
  localStorage.clear();
  if (opts.boundaries) localStorage.setItem('lucanalytics.showPixelBoundaries', 'true');
  // Only the layers the prop actually carries are visible: a visible layer with no
  // chunk is ABSENT, so leaving the other layers on would turn a neutral cell
  // into neutral+absent = NOTHING.
  const layerVisibility: Record<string, boolean> = {
    'pixel-sbtn': false,
    'pixel-jrc': false,
    'pixel-tcl': false,
    'pixel-alerts': false,
  };
  for (const k of Object.keys(vizgrid.chunks)) layerVisibility[`pixel-${k}`] = true;
  return mountMap(center, zoom, (onMap) =>
    React.createElement(
      React.Fragment,
      null,
      React.createElement(MapProbe, { onMap }),
      React.createElement(MapLayers, {
        surface: 'location',
        parityState: 'alerts_validated',
        vizgrid: vizgrid as never,
        geometry: opts.geometry,
        initialLayerVisibility: layerVisibility,
      }),
    ),
  );
}

export interface CanvasInfo {
  canvas: HTMLCanvasElement;
  buf: Uint8ClampedArray;
  offX: number;
  offY: number;
}

export function canvasInfo(h: MapHandle): CanvasInfo | null {
  const pane = h.container.querySelector('.leaflet-luc-composite-grid-pane');
  const canvas = pane?.querySelector('canvas') as HTMLCanvasElement | null;
  if (!canvas) return null;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const buf = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const cRect = canvas.getBoundingClientRect();
  const mRect = h.container.getBoundingClientRect();
  return { canvas, buf, offX: cRect.left - mRect.left, offY: cRect.top - mRect.top };
}

function bufferPoint(info: CanvasInfo, h: MapHandle, lat: number, lng: number): { x: number; y: number } {
  const cp = h.map.latLngToContainerPoint([lat, lng]);
  return { x: cp.x - info.offX, y: cp.y - info.offY };
}

export interface Px {
  r: number;
  g: number;
  b: number;
  a: number;
  x: number;
  y: number;
}

export function pixelAt(info: CanvasInfo, h: MapHandle, lat: number, lng: number): Px | null {
  const { x: fx, y: fy } = bufferPoint(info, h, lat, lng);
  const x = Math.round(fx);
  const y = Math.round(fy);
  if (x < 0 || y < 0 || x >= info.canvas.width || y >= info.canvas.height) return null;
  const i = (y * info.canvas.width + x) * 4;
  return { r: info.buf[i], g: info.buf[i + 1], b: info.buf[i + 2], a: info.buf[i + 3], x, y };
}

/** Painted pixels within `radius` px of a lat/lng, with their bounding box. */
export function blockAround(info: CanvasInfo, h: MapHandle, lat: number, lng: number, radius = 5) {
  const { x: cx, y: cy } = bufferPoint(info, h, lat, lng);
  let count = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const colors = new Set<string>();
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const x = Math.round(cx) + dx;
      const y = Math.round(cy) + dy;
      if (x < 0 || y < 0 || x >= info.canvas.width || y >= info.canvas.height) continue;
      const i = (y * info.canvas.width + x) * 4;
      if (info.buf[i + 3] === 0) continue;
      count++;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      colors.add(`#${[info.buf[i], info.buf[i + 1], info.buf[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`);
    }
  }
  return {
    count,
    width: count ? maxX - minX + 1 : 0,
    height: count ? maxY - minY + 1 : 0,
    centerX: count ? (minX + maxX) / 2 : 0,
    centerY: count ? (minY + maxY) / 2 : 0,
    colors,
    cx,
    cy,
  };
}

export function hexOf(p: Px): string {
  return `#${[p.r, p.g, p.b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export const hexRgb = (r: number, g: number, b: number): string =>
  `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;

/**
 * The max alpha of the painted pixels on the cell's OWN edges. A canvas-wide
 * maximum is satisfied by any other cell's full-opacity fill, so it cannot tell a
 * stroked gray cell from an unstroked one. Several points along each edge are probed
 * with a perpendicular band, because a 1 device-px stroke centred on the boundary can
 * be split across two pixels and a single rounded sample under-reads it.
 */
export function edgeMaxAlpha(info: CanvasInfo, h: MapHandle, cell: Cell): number {
  const zoom = h.map.getZoom();
  const nw = h.map.project([cell.north, cell.west], zoom);
  const se = h.map.project([cell.south, cell.east], zoom);
  const probes: Array<{ p: [number, number]; axis: 'h' | 'v' }> = [];
  for (let t = 1; t <= 9; t++) {
    const f = t / 10;
    const x = nw.x + (se.x - nw.x) * f;
    const y = nw.y + (se.y - nw.y) * f;
    probes.push({ p: [x, nw.y], axis: 'h' }); // top edge
    probes.push({ p: [x, se.y], axis: 'h' }); // bottom edge
    probes.push({ p: [nw.x, y], axis: 'v' }); // left edge
    probes.push({ p: [se.x, y], axis: 'v' }); // right edge
  }
  let m = 0;
  for (const { p, axis } of probes) {
    const ll = h.map.unproject(p, zoom);
    const px = pixelAt(info, h, ll.lat, ll.lng);
    if (!px) continue;
    for (let d = -2; d <= 2; d++) {
      const x = px.x + (axis === 'h' ? 0 : d);
      const y = px.y + (axis === 'h' ? d : 0);
      if (x < 0 || y < 0 || x >= info.canvas.width || y >= info.canvas.height) continue;
      const i = (y * info.canvas.width + x) * 4;
      if (info.buf[i + 3] > m) m = info.buf[i + 3];
    }
  }
  return m;
}

/** Max painted alpha ON the line `from`->`to`, sampled at points ALONG the line. The
 *  probe: the shared edge between two adjacent positive cells
 *  lies exactly on that line, so a sample ON the line is painted only when the two
 *  fills meet. (A perpendicular band would reach a neighbouring square glyph across the
 *  gap and could not tell the two geometries apart.) */
export function sharedEdgeMaxAlpha(
  info: CanvasInfo,
  h: MapHandle,
  from: [number, number],
  to: [number, number],
): number {
  const zoom = h.map.getZoom();
  const a = h.map.project(from, zoom);
  const b = h.map.project(to, zoom);
  let m = 0;
  for (let i = 1; i <= 9; i++) {
    const f = i / 10;
    const ll = h.map.unproject([a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f], zoom);
    const px = pixelAt(info, h, ll.lat, ll.lng);
    if (px && px.a > m) m = px.a;
  }
  return m;
}

export function maxAlpha(info: CanvasInfo): number {
  let m = 0;
  for (let i = 3; i < info.buf.length; i += 4) if (info.buf[i] > m) m = info.buf[i];
  return m;
}

const SLATE = [0x64, 0x74, 0x8b];
function slateDist(hex: string): number {
  const p = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  return Math.max(...[0, 1, 2].map((i) => Math.abs(p[i] - SLATE[i])));
}

function hasSlate(inf: CanvasInfo): boolean {
  for (let i = 0; i < inf.buf.length; i += 4) {
    if (inf.buf[i + 3] === 0) continue;
    const c = `#${[inf.buf[i], inf.buf[i + 1], inf.buf[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    if (slateDist(c) <= 30) return true;
  }
  return false;
}

export async function waitForSlate(h: MapHandle): Promise<void> {
  await waitFor(() => {
    const inf = canvasInfo(h);
    return !!inf && hasSlate(inf);
  }, 5000, 50);
}

/** The closest-to-slate painted pixel within `radius` px of a point (the
 *  1.5 CSS px stroke is antialiased, so a single rounded sample is not enough). */
export function minSlateDistNear(info: CanvasInfo, h: MapHandle, lat: number, lng: number, radius = 2): number {
  const { x: cx, y: cy } = bufferPoint(info, h, lat, lng);
  let best = Infinity;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const x = Math.round(cx) + dx;
      const y = Math.round(cy) + dy;
      if (x < 0 || y < 0 || x >= info.canvas.width || y >= info.canvas.height) continue;
      const i = (y * info.canvas.width + x) * 4;
      if (info.buf[i + 3] === 0) continue;
      best = Math.min(best, slateDist(`#${[info.buf[i], info.buf[i + 1], info.buf[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`));
    }
  }
  return best;
}

/** The closest-to-slate painted pixel PERPENDICULAR to a run (dy for an 'h' run, dx
 *  for a 'v' run) — scanning along the run would pick up the neighbouring dash across
 *  a 4 px gap. */
export function minSlateDistPerp(
  info: CanvasInfo,
  h: MapHandle,
  lat: number,
  lng: number,
  axis: 'h' | 'v',
  radius = 2,
): number {
  const { x: cx, y: cy } = bufferPoint(info, h, lat, lng);
  let best = Infinity;
  for (let d = -radius; d <= radius; d++) {
    const x = Math.round(cx) + (axis === 'v' ? d : 0);
    const y = Math.round(cy) + (axis === 'h' ? d : 0);
    if (x < 0 || y < 0 || x >= info.canvas.width || y >= info.canvas.height) continue;
    const i = (y * info.canvas.width + x) * 4;
    if (info.buf[i + 3] === 0) continue;
    best = Math.min(best, slateDist(`#${[info.buf[i], info.buf[i + 1], info.buf[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`));
  }
  return best;
}
