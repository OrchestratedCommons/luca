// SPDX-License-Identifier: Apache-2.0

import {
  registryIdOfGrid,
  LAYER_HUE,
  GRID_LAYER_IDS,
  ALERTS_HIGH_HUE,
  ALERTS_DENSITY_HUE,
  isDefaultAlertsHue,
  type GridLayerId,
} from './layerRegistry';
import { EF_YEAR_BASE, efBandIndex, efYearColor, type EfPaletteAnchor } from './efPalette';
import { VIZGRID_DRAW_FLOOR_CSS_PX } from './renderBands';
import type { DecodedChunk, DrawnValue } from './vizgridWire';

export interface GridLayerValues {
  id: string;
  label: string;
  hue: string;
  validated: boolean;
  empty: boolean;
  values: Record<string, number>;
  dated?: Record<string, number> | null;
}

export interface CellDisplay {
  color: string;
  alpha: number;
  layerId: string;
}

export const S_STEPS = 5;

// A fixed map-gray backdrop for the composite accumulator.
// A perceptibility floor applies to SOURCE colour only (shared floor constant, applied on
// the alerts confidence ramp — the only graded channel in the current data pipeline).
// OVER math and backdrop basis are independent of the floor.
export const BACKDROP_HEX = '#dddddd';

export const MIN_LUMA_DELTA = 40;
export const S_FLOOR = 0.8;
// alertsHue is DERIVED from the single palette source (LAYER_HUE.alerts),
// never re-declared — a second declaration of a palette value would be duplicated
// source of truth and could break the PDF colour-equality property.
export const FLOOR_DERIVATION_INPUTS = Object.freeze({
  alertsHue: LAYER_HUE.alerts,
});

export const MAP_KEY_SWATCH_BACKDROP_HEX = '#ffffff';

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

export const parseHexColor = (color: string): [number, number, number] => {
  const clean = color.trim().replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => `${c}${c}`).join('') : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return [0, 0, 0];
  const int = Number.parseInt(full, 16);
  return [(int >> 16) & 255, (int >> 8) & 255, int & 255];
};

export const toHex = (r: number, g: number, b: number): string =>
  `#${[r, g, b]
    .map((v) => clamp01(v / 255) * 255)
    .map((v) => Math.round(v).toString(16).padStart(2, '0'))
    .join('')}`;

export const displaySaturation = (sRaw: number): number => {
  const sRounded = Math.round(clamp01(sRaw) * 1e6) / 1e6;
  if (sRounded <= 0) return 0;
  return Math.min(1, Math.ceil(sRounded * S_STEPS) / S_STEPS);
};

const flooredDisplaySaturation = (sRaw: number, applyFloor: boolean): number => {
  const base = displaySaturation(sRaw);
  if (!applyFloor) return base;
  if (base <= 0) return 0;
  return Math.max(base, S_FLOOR);
};

export const sourceRgbForValue = (
  hue: string,
  sRaw: number,
  applyFloor = true,
): [number, number, number] => {
  const sDisplay = flooredDisplaySaturation(sRaw, applyFloor);
  const [kr, kg, kb] = parseHexColor(hue);
  return [
    255 - sDisplay * (255 - kr),
    255 - sDisplay * (255 - kg),
    255 - sDisplay * (255 - kb),
  ];
};

export const sourceColorForValue = (hue: string, sRaw: number, applyFloor = true): string => {
  const [r, g, b] = sourceRgbForValue(hue, sRaw, applyFloor);
  return toHex(r, g, b);
};

export const compositeRgbOverBackdrop = (
  srcRgb: [number, number, number],
  alpha: number,
  backdropHex = BACKDROP_HEX,
): [number, number, number] => {
  const [backR, backG, backB] = parseHexColor(backdropHex);
  const a = clamp01(alpha);
  return [
    srcRgb[0] * a + backR * (1 - a),
    srcRgb[1] * a + backG * (1 - a),
    srcRgb[2] * a + backB * (1 - a),
  ];
};

export const compositeOverBackdrop = (
  sourceHex: string,
  alpha: number,
  backdropHex = BACKDROP_HEX,
): string => {
  const src = parseHexColor(sourceHex);
  const [r, g, b] = compositeRgbOverBackdrop(src, alpha, backdropHex);
  return toHex(r, g, b);
};

const luma = (hex: string): number => {
  const [r, g, b] = parseHexColor(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export const lumaDelta = (aHex: string, bHex: string): number => Math.abs(luma(aHex) - luma(bHex));

export function cellDisplayColor(
  cellIndex: string,
  layers: GridLayerValues[],
  stackOrderZ: Record<string, number>,
  visible: Record<string, boolean>,
  strength: Record<string, number>,
): CellDisplay | null {
  const contributing: Array<{ layer: GridLayerValues; z: number; alpha: number; sRaw: number }> = [];
  let topLayerId: string | null = null;
  let topZ = Number.NEGATIVE_INFINITY;

  for (const layer of layers) {
    const registryId = registryIdOfGrid(layer.id);
    if (!visible[registryId]) continue;
    if (!Object.prototype.hasOwnProperty.call(layer.values, cellIndex)) continue;

    const z = stackOrderZ[layer.id];
    if (!Number.isFinite(z)) continue;

    const sRaw = clamp01(layer.values[cellIndex] ?? 0);
    if (sRaw <= 0) continue;

    const alpha = clamp01(strength[registryId] ?? 1.0);
    if (alpha <= 0) continue;

    contributing.push({ layer, z, alpha, sRaw });

    if (z > topZ) {
      topZ = z;
      topLayerId = layer.id;
    }
  }

  if (!contributing.length || !topLayerId) return null;

  contributing.sort((a, b) => a.z - b.z);

  // Keep map-pixel accumulation on a transparent origin and return
  // real composite alpha so the renderer performs the final blend over the true basemap.
  // BACKDROP_HEX still applies to legend swatches through confidenceSwatchColor.
  let accR = 0;
  let accG = 0;
  let accB = 0;
  let accA = 0;

  for (const { layer, alpha, sRaw } of contributing) {
    const [srcR, srcG, srcB] = sourceRgbForValue(layer.hue, sRaw, layer.id === 'alerts');

    accR = srcR * alpha + accR * (1 - alpha);
    accG = srcG * alpha + accG * (1 - alpha);
    accB = srcB * alpha + accB * (1 - alpha);
    accA = alpha + accA * (1 - alpha);
  }

  if (accA <= 0) return null;

  return {
    color: toHex(accR / accA, accG / accA, accB / accA),
    alpha: accA,
    layerId: topLayerId,
  };
}

/**
 * The pixel-boundary stroke width, in whole device pixels, when the user turns on
 * "Show pixel boundaries". The ONLY stroke the cell paint path knows.
 */
export const PIXEL_BOUNDARY_WEIGHT = 1;

export interface CellPathAppearance {
  stroke: boolean;
  color: string;
  weight: number;
  opacity: number;
  fillColor: string;
  fillOpacity: number;
}

/**
 * True-geometry paint. Presence is carried by the PAINTED PIXELS ALONE. Every cell paints exactly its
 * projected bounds at every zoom and cell detail: no minimum device footprint, no painted-quad snap, no
 * structural stroke, no render-time alpha lift or luma shift. The canvas rasteriser is used as-is.
 *
 * So a cell is a FILL at the authored colour and the map-key opacity (`display.alpha`, honoured
 * verbatim), and the only stroke is the user's pixel-boundaries toggle. Nothing here reads the zoom,
 * the device pixel ratio or the cell's size: the appearance is a function of the cell's composite
 * display and the user's toggle, nothing else. The VALUE channel (a present
 * cell's authored colour never ramps to near-white) is untouched and lives in
 * the authored ramp above (`S_FLOOR` in `sourceRgbForValue`, guarded by `MIN_LUMA_DELTA` tests).
 */
export function cellPathAppearance(
  display: CellDisplay,
  opts: { showPixelBoundaries: boolean },
): CellPathAppearance {
  return {
    stroke: opts.showPixelBoundaries,
    color: display.color,
    weight: PIXEL_BOUNDARY_WEIGHT,
    opacity: display.alpha,
    fillColor: display.color,
    fillOpacity: display.alpha,
  };
}

/**
 * Web Mercator's x scale is latitude-independent: CSS pixels per degree of longitude at zoom `z`
 * is `tileSize · 2^z / 360`, multiplied by the device pixel ratio for DEVICE pixels. The client-side
 * projection primitive: the on-screen width, in device pixels, of a cell `cellWidthDeg` wide.
 * Consumers: the PDF export's sub-pixel presence disclosure (lib/subPixelPresence.ts — the export
 * states when a served cell is narrower than one device pixel at Max detail) and the render-band
 * projection parity tests. It decides nothing about how a cell is painted.
 */
export function cellDeviceFootprintPx(args: {
  cellWidthDeg: number;
  zoom: number;
  devicePixelRatio: number;
  tileSize?: number; // default 256 — Leaflet CRS.EPSG3857 scale base
}): number {
  const tileSize = args.tileSize ?? 256;
  return args.cellWidthDeg * ((tileSize * 2 ** args.zoom) / 360) * args.devicePixelRatio;
}

export function buildCellDisplay(
  cells: { index: number }[],
  layers: GridLayerValues[],
  stackOrderZ: Record<string, number>,
  visible: Record<string, boolean>,
  strength: Record<string, number>,
): Map<number, CellDisplay> {
  const out = new Map<number, CellDisplay>();

  for (const cell of cells) {
    const display = cellDisplayColor(String(cell.index), layers, stackOrderZ, visible, strength);
    if (display) out.set(cell.index, display);
  }

  return out;
}

/**
 * Legend swatch color for a confidence level.
 * Uses the same source-colour floor and white-mix math as the map pixels.
 */
export function confidenceSwatchColor(
  hue: string,
  saturation: number,
  alpha = 1,
  backdropHex = MAP_KEY_SWATCH_BACKDROP_HEX,
  exactTint = false,
): string {
  if (typeof hue !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hue)) return hue ?? '';

  // exactTint: the Alerts high tint is a WHITE MIX with no
  // quantiser and no floor, so the legend swatch can equal the native texel exactly.
  // Default false keeps every existing caller byte-identical.
  const src = exactTint ? rawWhiteMix(hue, saturation) : sourceRgbForValue(hue, saturation);
  const [r, g, b] = compositeRgbOverBackdrop(src, alpha, backdropHex);
  return toHex(r, g, b);
}

// ═══════════════════════════════════════════════════════════════════════════════════
// The global-grid paint rules. Pure decisions only; MapLayers paints.
// ═══════════════════════════════════════════════════════════════════════════════════

// The "no response yet" veil and the Alerts high tint. One
// declaration each; no token is added to the design system for these.
export const NOT_CALCULATED_HEX = '#9ca3af';
export const NOT_CALCULATED_ALPHA = 0.3;
// The mapped-area line colour; the white-mix fraction for Alerts high.
export const MAPPED_EDGE_HEX = '#64748b';
export const ALERTS_HIGH_TINT_K = 0.5;

/** A white mix at fraction `k`, with NO quantiser and NO floor. */
function rawWhiteMix(hue: string, k: number): [number, number, number] {
  const [kr, kg, kb] = parseHexColor(hue);
  return [255 - k * (255 - kr), 255 - k * (255 - kg), 255 - k * (255 - kb)];
}

/** The Alerts "high, not highest" tint. The DEFAULT Alerts colour has an explicit
 *  constant; any other colour keeps the 0.5 white mix
 *  with no quantiser and no floor. */
export function alertsHighTint(hue: string): string {
  if (isDefaultAlertsHue(hue)) return ALERTS_HIGH_HUE;
  const [r, g, b] = rawWhiteMix(hue, ALERTS_HIGH_TINT_K);
  return toHex(r, g, b);
}

/** The coarse-tier Alerts colour: the DEFAULT density constant, or a custom colour
 *  itself. */
export function alertsCoarseColor(hue: string): string {
  return isDefaultAlertsHue(hue) ? ALERTS_DENSITY_HUE : hue;
}

/** The per-cell layer composite across the visible layers. */
export function compositeDrawn(perVisibleLayer: readonly DrawnValue[]): DrawnValue {
  if (perVisibleLayer.some((v) => v === 3)) return 3; // POSITIVE
  if (perVisibleLayer.some((v) => v === 1)) return 1; // GRAY
  if (perVisibleLayer.length > 0 && perVisibleLayer.every((v) => v === 2)) return 2; // NEUTRAL
  return 0; // NOTHING
}

/** The colour a positive cell paints. Alerts at
 *  native without bit 3 is the high tint; a coarse Alerts cell is the density colour;
 *  every other case is the layer colour itself. The default Alerts colour gets the
 *  explicit constants; a custom colour keeps the derived white mix (native high) and
 *  itself (coarse). */
export function positiveColor(
  layer: GridLayerId,
  hue: string,
  factor: number,
  highest: boolean,
): string {
  if (layer !== 'alerts') return hue;
  if (factor > 1) return alertsCoarseColor(hue);
  return highest ? hue : alertsHighTint(hue);
}

/** Coarse glyph side g = max(VIZGRID_DRAW_FLOOR_CSS_PX, b · s) CSS px. */
export function glyphSideCssPx(state: 3 | 4 | 5, s: number, showDensity: boolean): number {
  const b = !showDensity ? 1 : state === 3 ? 0.5 : state === 4 ? 0.75 : 1.0;
  return Math.max(VIZGRID_DRAW_FLOOR_CSS_PX, b * s);
}

/** The side of a centred square whose AREA is `share` of a cell of side `s`, never under the draw floor. */
export function shareSideCssPx(share: number, s: number): number {
  return Math.max(VIZGRID_DRAW_FLOOR_CSS_PX, Math.sqrt(Math.min(1, Math.max(0, share))) * s);
}

/**
 * The EF rings of ONE summary cell: one nested square per five-year band with loss (`efBandIndex`), OLDEST FIRST
 * (the outermost). The outermost square's area is `share` of the cell; each inner square's area is the share of the
 * loss that is as new as its band or newer, so a ring's visible area is its band's share of the cell. `year` is the
 * band's latest loss year in this cell (it picks the ring's colour).
 *
 * ONE minimum only: the centre (newest) square is never under the draw floor, so the newest loss stays visible. It
 * takes that room from the rings around it, never from outside the mark. A ring gets NO minimum width: a padded ring
 * grows with its perimeter, so a speck of old loss would be drawn as a large share of a small cell (measured: a
 * 0.4 % band drawn as 24 % of a 9 px cell). A band whose ring has no room is omitted.
 */
export function efRingSides(
  share: number,
  yearShares: ReadonlyArray<{ year: number; share: number }>,
  s: number,
): Array<{ year: number; side: number }> {
  const bands = new Map<number, { year: number; share: number }>();
  for (const ys of yearShares) {
    if (!(ys.share > 0)) continue;
    const band = efBandIndex(ys.year);
    const cur = bands.get(band);
    bands.set(band, { year: Math.max(cur?.year ?? ys.year, ys.year), share: (cur?.share ?? 0) + ys.share });
  }
  const newestFirst = [...bands.entries()].sort((a, b) => b[0] - a[0]).map(([, v]) => v);
  const total = newestFirst.reduce((t, b) => t + b.share, 0);
  const out: Array<{ year: number; side: number }> = [];
  let cum = 0;
  let prev = 0;
  for (const band of newestFirst) {
    cum += band.share;
    const raw = s * Math.sqrt(Math.min(1, (share * cum) / total));
    if (out.length === 0) {
      prev = Math.max(VIZGRID_DRAW_FLOOR_CSS_PX, raw);
      out.push({ year: band.year, side: prev });
    } else if (raw > prev) {
      prev = raw;
      out.push({ year: band.year, side: raw });
    }
  }
  return out.reverse();
}

export type PaintOp =
  | { kind: 'veil'; color: string; alpha: number }
  // `holeCssPx`: a centred square of that side is cut out (a ring), so stacked EF bands never blend.
  | { kind: 'glyph'; layer: GridLayerId; sideCssPx: number; holeCssPx?: number; color: string; alpha: number }
  | { kind: 'cell'; layer: GridLayerId; color: string; alpha: number };

export interface CoarseCellInput {
  layer: GridLayerId;
  state: number;
  drawn: DrawnValue;
  highest: boolean;
  /** eftcl only: the cell's loss year - 2000 (0 none). Absent elsewhere. */
  yearCode?: number | null;
  /** The positive share of the cell (0 < share <= 1); null/absent = not known, the density state sizes the square. */
  share?: number | null;
  /** eftcl only: the share per loss year (years with loss). */
  yearShares?: ReadonlyArray<{ year: number; share: number }> | null;
}

/** The ONE optional per-cell hue override: eftcl cells take their colour from the loss-year palette (efPalette.ts).
 *  Absent => every layer paints exactly as before. */
export interface EfYearPaint {
  anchor: EfPaletteAnchor;
  latestYear?: number;
  windowYears?: number;
}

const efCellColor = (code: number, ef: EfYearPaint): string =>
  efYearColor(EF_YEAR_BASE + code, ef.anchor, ef.latestYear, ef.windowYears);

export interface CoarseStyle {
  hues: Record<GridLayerId, string>;
  opacity: Record<GridLayerId, number>;
  factor: number;
  s: number;
  showDensity: boolean;
  efYear?: EfYearPaint;
  /** Size a flat-colour square by the cell's exact share (area = share) instead of the three density steps. The EF
   *  rings always use the share. Off / absent = the three steps, exactly as before. */
  shareSizing?: boolean;
}

/** The paint ops for ONE coarse cell, in draw order: positive glyphs in
 *  descending side, equal sides tied by GRID_LAYER_IDS order (later on top); else the
 *  full-cell veil; else nothing. With "Show density" OFF the share is not encoded, so a
 *  positive op is a `cell` — fill the TRUE cell area — rather
 *  than a square glyph: adjacent positive cells then share their edge. */
export function coarseCellPaint(cell: readonly CoarseCellInput[], style: CoarseStyle): PaintOp[] {
  // With the eftcl year override, a positive eftcl cell without a loss year (code 0) paints nothing.
  const positives = cell.filter(
    (c) => c.drawn === 3 && !(style.efYear && c.layer === 'eftcl' && c.yearCode === 0),
  );
  if (positives.length > 0) {
    const glyphs = positives.map((c) => {
      const ef = style.efYear && c.layer === 'eftcl' ? style.efYear : undefined;
      const share = c.share != null && c.share > 0 ? c.share : null;
      // The EF rings: only where the server sent the cell's share and its per-year shares.
      const ringSides =
        ef && style.showDensity && share != null && c.yearShares && c.yearShares.length > 0
          ? efRingSides(share, c.yearShares, style.s)
          : [];
      const rings = ef && ringSides.length > 0 ? { ef, sides: ringSides } : null;
      return {
        layer: c.layer,
        side: rings
          ? rings.sides[0].side
          : style.showDensity && share != null && (ef || style.shareSizing)
            ? shareSideCssPx(share, style.s)
            : glyphSideCssPx(c.state as 3 | 4 | 5, style.s, style.showDensity),
        color:
          ef && c.yearCode
            ? efCellColor(c.yearCode, ef)
            : positiveColor(c.layer, style.hues[c.layer], style.factor, c.highest),
        alpha: style.opacity[c.layer] ?? 1,
        rings,
      };
    });
    glyphs.sort(
      (a, b) =>
        b.side - a.side || GRID_LAYER_IDS.indexOf(a.layer) - GRID_LAYER_IDS.indexOf(b.layer),
    );
    return glyphs.flatMap((g): PaintOp[] => {
      if (!style.showDensity) return [{ kind: 'cell', layer: g.layer, color: g.color, alpha: g.alpha }];
      if (!g.rings) return [{ kind: 'glyph', layer: g.layer, sideCssPx: g.side, color: g.color, alpha: g.alpha }];
      const { ef, sides } = g.rings;
      return sides.map((ring, i): PaintOp => ({
        kind: 'glyph',
        layer: g.layer,
        sideCssPx: ring.side,
        ...(i + 1 < sides.length ? { holeCssPx: sides[i + 1].side } : {}),
        color: efYearColor(ring.year, ef.anchor, ef.latestYear, ef.windowYears),
        alpha: g.alpha,
      }));
    });
  }
  if (cell.some((c) => c.drawn === 1)) {
    return [{ kind: 'veil', color: NOT_CALCULATED_HEX, alpha: NOT_CALCULATED_ALPHA }];
  }
  return [];
}

/**
 * The native RGBA texels, one per cell. `chunks` carries ONE chunk per layer
 * and all layers share one window per chunk: local (r, c) indexes every
 * chunk at the same offset. Positive wins over gray; the top-most positive layer by
 * GRID_LAYER_IDS order carries the texel; neutral and nothing are transparent.
 */
export function nativeTexels(
  chunks: Partial<Record<GridLayerId, DecodedChunk>>,
  win: { h: number; w: number },
  style: {
    hues: Record<GridLayerId, string>;
    opacity: Record<GridLayerId, number>;
    visible: Record<GridLayerId, boolean>;
    efYear?: EfYearPaint;
  },
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(win.h * win.w * 4);
  for (let r = 0; r < win.h; r++) {
    for (let c = 0; c < win.w; c++) {
      let anyPositive = false;
      let anyGray = false;
      let topLayer: GridLayerId | null = null;
      let topHighest = false;
      let topYear = 0;
      for (const id of GRID_LAYER_IDS) {
        if (!style.visible[id]) continue;
        const ch = chunks[id];
        if (!ch || r >= ch.h || c >= ch.w) continue;
        const idx = r * ch.w + c;
        if (ch.known[idx] !== 1) {
          anyGray = true;
          continue;
        }
        const s = ch.state[idx];
        if (s >= 3 && s <= 5) {
          const yc = style.efYear && id === 'eftcl' && ch.yearCodes ? ch.yearCodes[idx] : 0;
          if (style.efYear && id === 'eftcl' && ch.yearCodes && yc === 0) continue; // no loss year: paints nothing
          anyPositive = true;
          topLayer = id;
          topHighest = ch.highest[idx] === 1;
          topYear = yc;
        } else if (s === 1 || s === 6) {
          anyGray = true;
        }
      }
      const o = (r * win.w + c) * 4;
      if (anyPositive && topLayer) {
        const [rr, gg, bb] = parseHexColor(
          style.efYear && topLayer === 'eftcl' && topYear > 0
            ? efCellColor(topYear, style.efYear)
            : positiveColor(topLayer, style.hues[topLayer], 1, topHighest),
        );
        out[o] = rr;
        out[o + 1] = gg;
        out[o + 2] = bb;
        out[o + 3] = Math.round((style.opacity[topLayer] ?? 1) * 255);
      } else if (anyGray) {
        const [rr, gg, bb] = parseHexColor(NOT_CALCULATED_HEX);
        out[o] = rr;
        out[o + 1] = gg;
        out[o + 2] = bb;
        out[o + 3] = Math.round(NOT_CALCULATED_ALPHA * 255);
      }
    }
  }
  return out;
}

/** One merged collinear run of stroked cell edges, in global tier cells. */
export interface EdgeRun {
  axis: 'h' | 'v';
  line: number;
  from: number;
  to: number;
}

/**
 * The edge set of the mapped-area line: an edge is stroked iff both cells lie
 * inside the window, both are covered by some chunk, and one is determined while the
 * other is undetermined. `composite` carries one DrawnValue per cell, 255 = not covered.
 */
export function mappedEdgeRuns(
  win: { row0: number; col0: number; h: number; w: number },
  composite: Uint8Array,
): EdgeRun[] {
  const { h, w } = win;
  const at = (r: number, c: number): number => composite[r * w + c];
  const determined = (v: number): boolean => v === 3 || v === 2;
  const stroked = (a: number, b: number): boolean => {
    if (a === 255 || b === 255) return false;
    return determined(a) !== determined(b);
  };
  const runs: EdgeRun[] = [];

  for (let line = 1; line < h; line++) {
    let start = -1;
    for (let c = 0; c <= w; c++) {
      const on = c < w && stroked(at(line - 1, c), at(line, c));
      if (on && start < 0) start = c;
      if (!on && start >= 0) {
        runs.push({ axis: 'h', line, from: start, to: c });
        start = -1;
      }
    }
  }
  for (let line = 1; line < w; line++) {
    let start = -1;
    for (let r = 0; r <= h; r++) {
      const on = r < h && stroked(at(r, line - 1), at(r, line));
      if (on && start < 0) start = r;
      if (!on && start >= 0) {
        runs.push({ axis: 'v', line, from: start, to: r });
        start = -1;
      }
    }
  }
  return runs;
}

/** The dash pattern: a world CSS px coordinate `u` is "on" iff (u mod 10) < 6. */
export function dashOn(worldCssPx: number): boolean {
  const m = ((worldCssPx % 10) + 10) % 10;
  return m < 6;
}
