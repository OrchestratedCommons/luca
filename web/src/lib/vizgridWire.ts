// SPDX-License-Identifier: Apache-2.0
//
// The browser half of the global-grid u16 wire.
//
// THIS MODULE IS THE ONE TS MIRROR of `app/core/vizgrid.py`'s `decode_wire`. Its
// word-for-word equality is held by tests/fixtures/vizgrid_wire_v1.json, which Python
// writes from the Python encoder and both suites read: any divergence fails a test. There is
// exactly one decoder per language.
//
// The transport is base64 -> zstd -> little-endian u16. The browser has no
// portable zstd, so `fzstd` (MIT) is the runtime decoder.

import { decompress } from 'fzstd';
import { GRID_LAYER_IDS, isLossLayer, type GridLayerId } from './layerRegistry';
import { compositeDrawn } from './compositeGrid';
import { efBandIndex, efBandYears } from './efPalette';

/** Mirror of `app/core/vizgrid.py` CHUNK (held equal by the source-parity arm). */
export const VIZGRID_CHUNK = 512;

/** The map cell's state, wire bits 0-2 (names = Python CellState). */
export const VizCellState = {
  ABSENT: 0,
  PARTIAL: 1,
  NEUTRAL: 2,
  POSITIVE_1: 3,
  POSITIVE_2: 4,
  POSITIVE_3: 5,
  RECHECKING: 6,
  RESERVED: 7,
} as const;

/** The native emittable set is 0/1/2/5. */
export const VIZ_NATIVE_STATES: ReadonlySet<number> = new Set([0, 1, 2, 5]);
export const VIZ_HIGHEST_BIT = 1 << 3;

/** What a decoded word shows (names = Python Drawn). */
export const Drawn = {
  NOTHING: 0,
  GRAY: 1,
  NEUTRAL: 2,
  POSITIVE: 3,
} as const;
export type DrawnValue = 0 | 1 | 2 | 3;

/** A wire or transport error. Never a silent fallback. */
export class VizWireError extends Error {}

export interface VizWireChunk {
  factor: number;
  R: number;
  C: number;
  row0: number;
  col0: number;
  h: number;
  w: number;
  raster: string;
  /** eftcl only: base64 of the zstd frame of h*w u8, value = loss year - 2000, 0 none. null/absent elsewhere. */
  year_raster?: string | null;
  /** Coarse only: base64 of the zstd frame of h*w u8 share codes (`VIZ_SHARE_SCALE`); 0 = share not known. */
  share_raster?: string | null;
  /** eftcl coarse only: the years of `year_share_raster`, ascending. */
  share_years?: number[] | null;
  /** eftcl coarse only: base64 of the zstd frame of h*w*share_years.length u8 share codes, cell-major. */
  year_share_raster?: string | null;
}

/** A served share code `v` (1..255) is the share v / 255 of the cell's calculated pixels, rounded UP by the server so
 *  a present share is never 0; code 0 = the share is not known (the square is then sized from the density state). */
export const VIZ_SHARE_SCALE = 255;

/**
 * One layer's cells-route payload. The wire names are used as served (`id` / `disclosure`),
 * so the client has ONE type and no adapter.
 */
export interface VizCellsLayer {
  id: GridLayerId;
  edition: string | null;
  version_date: string | null;
  date_source: string | null;
  disclosure: 'pinned' | 'latest_unrecorded' | 'not_captured' | 'partly_captured';
  density_exact: boolean;
  last_data_included: string | null;
  non_absent_cells: number;
  chunks: VizWireChunk[];
}

/**
 * The selection the server evaluated the response with — it echoes the pinned defaults when
 * the request carried none, which is what makes it a usable session-memory key.
 */
export interface VizSelection {
  tcl_years: number[];
  /** Echo of the request's `ef_tcl_years`; absent when the request carried none. */
  ef_tcl_years?: number[];
  alert_start: string;
  alert_end: string;
  conf: string[];
}

/** `GET .../viz/cells`. `served_factor` is null on `below_draw_floor`:
 *  the answer carries no cells, so there is no served tier to name. */
export interface VizCellsResponse {
  state: 'served' | 'substituted' | 'below_draw_floor';
  requested_factor: number;
  served_factor: number | null;
  max_cells: number;
  selection: VizSelection;
  job_state: 'computing' | 'ready' | 'failed' | 'expired' | null;
  persist: 'stored' | 'session_only' | null;
  layers: VizCellsLayer[];
}

/** `POST .../viz/ensure`. */
export interface VizEnsureResponse {
  job_id: string;
  job_state: 'computing' | 'ready' | 'failed';
}

/** One decoded u16 raster, the mirror of Python `DecodedWire`. */
export interface DecodedWords {
  state: Uint8Array;
  highest: Uint8Array;
  coverage: Uint8Array;
  known: Uint8Array;
  drawn: Uint8Array;
}

export interface DecodedChunk extends DecodedWords {
  factor: number;
  R: number;
  C: number;
  row0: number;
  col0: number;
  h: number;
  w: number;
  /** eftcl only: one u8 per cell (loss year - 2000, 0 none). Absent on every other chunk. */
  yearCodes?: Uint8Array;
  /** Coarse only: one share code per cell. Absent where the server sent none. */
  shares?: Uint8Array;
  /** eftcl coarse only: the years of `yearShares`, and one share code per (cell, year), cell-major. */
  shareYears?: number[];
  yearShares?: Uint8Array;
}

/** Elementwise: can the encoder emit this (state, highest, coverage) for the tier?
 *  The TS mirror of `vizgrid._emittable`. */
function emittable(state: number, highest: boolean, coverage: number, factor: number): boolean {
  if (factor === 1) {
    if ((state === 0 || state === 1 || state === 2) && coverage === 0 && !highest) return true;
    if (state === 5 && coverage === 0) return true;
    return false;
  }
  if (state === 0 && coverage === 0 && !highest) return true;
  if (state === 1 && coverage >= 0 && coverage <= 99 && !highest) return true;
  if (state === 2 && coverage === 100 && !highest) return true;
  if (state >= 3 && state <= 5 && coverage >= 1 && coverage <= 100) return true;
  if (state === 6 && coverage >= 0 && coverage <= 100 && !highest) return true;
  return false;
}

function base64ToBytes(b64: string): Uint8Array {
  let bin: string;
  try {
    bin = atob(b64);
  } catch (err) {
    throw new VizWireError(`raster is not valid base64: ${(err as Error).message}`);
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i) & 0xff;
  return out;
}

function bytesToU16LE(bytes: Uint8Array, expected: number): Uint16Array {
  if (bytes.length !== expected * 2) {
    throw new VizWireError(
      `raster holds ${bytes.length} bytes, expected ${expected * 2} for ${expected} u16 words`,
    );
  }
  const out = new Uint16Array(expected);
  for (let i = 0; i < expected; i++) out[i] = bytes[i * 2] | (bytes[i * 2 + 1] << 8);
  return out;
}

/** Decode one chunk's `raster` (base64 -> zstd -> LE u16) into its h·w words. */
export function rasterWords(rasterB64: string, h: number, w: number): Uint16Array {
  if (!Number.isInteger(h) || !Number.isInteger(w) || h < 0 || w < 0) {
    throw new VizWireError(`rasterWords: h and w must be non-negative integers, got ${h}, ${w}`);
  }
  const bytes = base64ToBytes(rasterB64);
  let raw: Uint8Array;
  try {
    raw = decompress(bytes);
  } catch (err) {
    throw new VizWireError(`raster is not a zstd frame: ${(err as Error).message}`);
  }
  return bytesToU16LE(raw, h * w);
}

/** Decode one chunk's `year_raster` (base64 -> zstd -> u8) into its h·w loss-year codes (loss year - 2000, 0 none).
 *  null/absent -> no codes. Decodes like `rasterWords`; a length other than h·w is a VizWireError. */
export function yearCodes(chunk: Pick<VizWireChunk, 'h' | 'w' | 'year_raster'>): Uint8Array | null {
  const b64 = chunk.year_raster;
  if (b64 == null) return null;
  const { h, w } = chunk;
  if (!Number.isInteger(h) || !Number.isInteger(w) || h < 0 || w < 0) {
    throw new VizWireError(`yearCodes: h and w must be non-negative integers, got ${h}, ${w}`);
  }
  let raw: Uint8Array;
  try {
    raw = decompress(base64ToBytes(b64));
  } catch (err) {
    throw new VizWireError(`year_raster is not a zstd frame: ${(err as Error).message}`);
  }
  if (raw.length !== h * w) {
    throw new VizWireError(`year_raster holds ${raw.length} bytes, expected ${h * w} for ${h * w} u8 codes`);
  }
  return raw;
}

/** Decode a base64 -> zstd -> u8 frame of exactly `expected` bytes; any other length is a VizWireError. */
function u8Frame(b64: string, expected: number, name: string): Uint8Array {
  let raw: Uint8Array;
  try {
    raw = decompress(base64ToBytes(b64));
  } catch (err) {
    throw new VizWireError(`${name} is not a zstd frame: ${(err as Error).message}`);
  }
  if (raw.length !== expected) {
    throw new VizWireError(`${name} holds ${raw.length} bytes, expected ${expected}`);
  }
  return raw;
}

/** Decode one chunk's `share_raster` into its h*w share codes. null/absent -> no codes. */
export function shareCodes(chunk: Pick<VizWireChunk, 'h' | 'w' | 'share_raster'>): Uint8Array | null {
  if (chunk.share_raster == null) return null;
  return u8Frame(chunk.share_raster, chunk.h * chunk.w, 'share_raster');
}

/** Decode one chunk's `year_share_raster` into its years and h*w*years share codes. null/absent -> none. */
export function yearShareCodes(
  chunk: Pick<VizWireChunk, 'h' | 'w' | 'share_years' | 'year_share_raster'>,
): { years: number[]; codes: Uint8Array } | null {
  if (chunk.year_share_raster == null || chunk.share_years == null || chunk.share_years.length === 0) return null;
  const years = [...chunk.share_years];
  return { years, codes: u8Frame(chunk.year_share_raster, chunk.h * chunk.w * years.length, 'year_share_raster') };
}

/** Unpack the u16 wire. A word the encoder could not emit for the tier is `known = 0`
 *  and draws GRAY, never NOTHING or NEUTRAL. The TS mirror of `decode_wire`. */
export function decodeWireWords(words: Uint16Array, factor: number): DecodedWords {
  if (!Number.isInteger(factor) || factor < 1) {
    throw new VizWireError(`factor must be an integer >= 1, got ${factor}`);
  }
  const n = words.length;
  const state = new Uint8Array(n);
  const highest = new Uint8Array(n);
  const coverage = new Uint8Array(n);
  const known = new Uint8Array(n);
  const drawn = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const raw = words[i];
    const s = raw & 0x7;
    const hi = (raw & VIZ_HIGHEST_BIT) !== 0;
    const cov = (raw >> 4) & 0x7f;
    const reserved = (raw >> 11) & 0x1f;
    const k = reserved === 0 && emittable(s, hi, cov, factor);
    if (!k) {
      known[i] = 0;
      drawn[i] = Drawn.GRAY;
      continue;
    }
    known[i] = 1;
    state[i] = s;
    highest[i] = hi ? 1 : 0;
    coverage[i] = cov;
    if (s === 0) drawn[i] = Drawn.NOTHING;
    else if (s === 2) drawn[i] = Drawn.NEUTRAL;
    else if (s >= 3 && s <= 5) drawn[i] = Drawn.POSITIVE;
    else drawn[i] = Drawn.GRAY; // states 1 and 6
  }
  return { state, highest, coverage, known, drawn };
}

/** Decode one chunk, refusing a window that leaves its store chunk (R, C). */
export function decodeChunk(chunk: VizWireChunk): DecodedChunk {
  const { factor, R, C, row0, col0, h, w, raster } = chunk;
  if (!Number.isInteger(factor) || factor < 1) {
    throw new VizWireError(`factor must be an integer >= 1, got ${factor}`);
  }
  if (!Number.isInteger(R) || !Number.isInteger(C) || R < 0 || C < 0) {
    throw new VizWireError(`chunk (R, C) must be non-negative integers, got (${R}, ${C})`);
  }
  if (R * VIZGRID_CHUNK > row0 || row0 + h > (R + 1) * VIZGRID_CHUNK) {
    throw new VizWireError(
      `window rows [${row0}, ${row0 + h}) leave chunk R=${R} [${R * VIZGRID_CHUNK}, ${(R + 1) * VIZGRID_CHUNK})`,
    );
  }
  if (C * VIZGRID_CHUNK > col0 || col0 + w > (C + 1) * VIZGRID_CHUNK) {
    throw new VizWireError(
      `window cols [${col0}, ${col0 + w}) leave chunk C=${C} [${C * VIZGRID_CHUNK}, ${(C + 1) * VIZGRID_CHUNK})`,
    );
  }
  const words = rasterWords(raster, h, w);
  const decoded = decodeWireWords(words, factor);
  const out: DecodedChunk = { ...decoded, factor, R, C, row0, col0, h, w };
  const codes = yearCodes(chunk);
  if (codes) out.yearCodes = codes;
  const shares = shareCodes(chunk);
  if (shares) out.shares = shares;
  const byYear = yearShareCodes(chunk);
  if (byYear) {
    out.shareYears = byYear.years;
    out.yearShares = byYear.codes;
  }
  return out;
}

/** The structured per-cell readout the tooltip reads. */
export interface CellReadout {
  layer: GridLayerId;
  /** The cell lies in one of this layer's chunks at all. A layer with no chunk here is
   *  ABSENT (nothing calculated), which is not the same as an unknown word. */
  covered: boolean;
  known: boolean;
  state: number;
  drawn: DrawnValue;
  coveragePct: number | null;
  densityBand: 1 | 2 | 3 | null;
  highestPresent: boolean;
  notCalculated: boolean;
  rechecking: boolean;
  /** The layer's live visibility, carried ON the
   *  readout so `cellReadoutLines` names exactly the layers the composite was taken over.
   *  One source: the tooltip cannot claim a layer the map does not paint (it names each
   *  visible non-absent layer only). */
  visible: boolean;
  /** eftcl only: the cell's loss year - 2000 (0 none), from that chunk's yearCodes; null when the chunk has none or the layer is not eftcl. */
  yearCode: number | null;
  /** Coarse only: the positive share of the cell's calculated pixels (0 < share <= 1); null = not known. */
  share?: number | null;
  /** eftcl coarse only: the share per loss year, years with loss only, ascending; null when the chunk has none. */
  yearShares?: ReadonlyArray<{ year: number; share: number }> | null;
}

function cellShare(ch: DecodedChunk, idx: number): number | null {
  const code = ch.shares ? ch.shares[idx] : 0;
  return code > 0 ? code / VIZ_SHARE_SCALE : null;
}

function cellYearShares(ch: DecodedChunk, idx: number): Array<{ year: number; share: number }> | null {
  if (!ch.yearShares || !ch.shareYears) return null;
  const n = ch.shareYears.length;
  const out: Array<{ year: number; share: number }> = [];
  for (let k = 0; k < n; k++) {
    const code = ch.yearShares[idx * n + k];
    if (code > 0) out.push({ year: ch.shareYears[k], share: code / VIZ_SHARE_SCALE });
  }
  return out;
}

/**
 * The per-cell readout over the given chunks. `composite` is null when the cell lies in
 * no chunk at all (the rim); otherwise it is the composite over the visible layers.
 */
export function cellReadout(
  chunks: Partial<Record<GridLayerId, DecodedChunk[]>>,
  factor: number,
  row: number,
  col: number,
  visible: Partial<Record<GridLayerId, boolean>>,
): { composite: DrawnValue | null; layers: CellReadout[] } {
  const layers: CellReadout[] = [];
  const perVisible: DrawnValue[] = [];
  let covered = false;

  // The layer iteration order is THE single source (`GRID_LAYER_IDS`), never a
  // second hardcoded copy: the tie-break and the top-layer choice read it, and the
  // native texel path (`nativeTexels`) reads the same array, so they cannot disagree.
  for (const id of GRID_LAYER_IDS) {
    const list = chunks[id];
    let found: { chunk: DecodedChunk; idx: number } | null = null;
    if (list) {
      for (const ch of list) {
        if (row >= ch.row0 && row < ch.row0 + ch.h && col >= ch.col0 && col < ch.col0 + ch.w) {
          found = { chunk: ch, idx: (row - ch.row0) * ch.w + (col - ch.col0) };
          break;
        }
      }
    }
    if (found) covered = true;
    const layerCovered = found != null;
    const known = found ? found.chunk.known[found.idx] === 1 : false;
    const state = found ? found.chunk.state[found.idx] : 0;
    const drawn = (found ? found.chunk.drawn[found.idx] : Drawn.NOTHING) as DrawnValue;
    const coverage = found ? found.chunk.coverage[found.idx] : 0;
    const highestPresent = known && found!.chunk.highest[found!.idx] === 1;
    const readout: CellReadout = {
      layer: id,
      covered: layerCovered,
      known,
      state,
      drawn,
      coveragePct: factor === 1 ? null : known ? coverage : null,
      densityBand:
        factor === 1 || !known
          ? null
          : state === 3
            ? 1
            : state === 4
              ? 2
              : state === 5
                ? 3
                : null,
      highestPresent,
      notCalculated: known && state === 1 && coverage === 0,
      rechecking: known && state === 6,
      visible: visible[id] === true,
      yearCode: id === 'eftcl' && found && found.chunk.yearCodes ? found.chunk.yearCodes[found.idx] : null,
      share: found ? cellShare(found.chunk, found.idx) : null,
      yearShares: id === 'eftcl' && found ? cellYearShares(found.chunk, found.idx) : null,
    };
    layers.push(readout);
    if (visible[id]) perVisible.push(drawn);
  }

  return { composite: covered ? compositeDrawn(perVisible) : null, layers };
}

/** The layer's display name — the SAME `vizgrid.layer.*` keys the map key and the labels use. */
function layerName(layer: GridLayerId, t: (key: string, opts?: Record<string, unknown>) => string): string {
  return t(`vizgrid.layer.${layer}`);
}

/** The band word for a coarse density band 1 / 2 / 3 (low / medium / high). */
function bandWord(
  band: 1 | 2 | 3,
  t: (key: string, opts?: Record<string, unknown>) => string,
): string {
  return t(`vizgrid.cell.phrase.band.${band}`);
}

/**
 * ONE layer's phrase. Every branch reads the `CellReadout`, never the raw wire: the
 * readout is the one place a word is unpacked, so the tooltip, the keyboard readout and the
 * paint cannot disagree about what a cell holds.
 */
function layerPhrase(
  layer: CellReadout,
  factor: number,
  t: (key: string, opts?: Record<string, unknown>) => string,
): string {
  if (!layer.known) return t('vizgrid.cell.phrase.notCalculated');
  if (layer.state === 6) return t('vizgrid.cell.phrase.rechecking');
  if (layer.state === 1) {
    // A partial cell with coverage 0 is "< 1 %", but the text for it is "not
    // calculated yet" — a known state 1 with 0 % calculated pixels has nothing to report.
    if (layer.coveragePct == null || layer.coveragePct === 0) {
      return t('vizgrid.cell.phrase.notCalculated');
    }
    return t('vizgrid.cell.phrase.partial', { pct: layer.coveragePct });
  }
  if (layer.state === 2) return t('vizgrid.cell.phrase.neutral');
  // Positive: states 3 / 4 / 5. Native carries no density band; coarse names it.
  const band = layer.densityBand ?? 3;
  if (layer.layer === 'alerts') {
    if (factor === 1) {
      return layer.highestPresent
        ? t('vizgrid.cell.phrase.alertsHighest')
        : t('vizgrid.cell.phrase.alertsHigh');
    }
    return layer.highestPresent
      ? t('vizgrid.cell.phrase.alertsDensityHighest', { band: bandWord(band, t) })
      : t('vizgrid.cell.phrase.alertsDensityHigh', { band: bandWord(band, t) });
  }
  const base = isLossLayer(layer.layer)
    ? t('vizgrid.cell.phrase.loss')
    : t('vizgrid.cell.phrase.present');
  if (factor === 1) return base;
  return t('vizgrid.cell.phrase.density', { base, band: bandWord(band, t) });
}

/** What `cellReadoutLines` needs beyond the readout to state areas. Absent: the band lines give shares only. */
export interface CellReadoutContext {
  /** The ground area of the whole cell, in hectares. */
  cellAreaHa?: number | null;
  /** The BCP 47 language the numbers are written in. */
  locale?: string;
}

/**
 * The ground area of one cell of `factor` x `factor` lattice pixels in lattice row `row` (cell rows count from the
 * north pole), in hectares: the WGS84 length of a degree of latitude and of longitude at the cell's mid-latitude.
 */
export function cellAreaHa(row: number, factor: number, pitchDeg: number): number {
  const side = factor * pitchDeg;
  const phi = ((90 - (row + 0.5) * side) * Math.PI) / 180;
  const mPerDegLat = 111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi) - 0.0023 * Math.cos(6 * phi);
  const mPerDegLon = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi) + 0.118 * Math.cos(5 * phi);
  return (side * mPerDegLat * side * mPerDegLon) / 10000;
}

function areaText(ha: number, locale: string | undefined): string {
  const digits = ha < 10 ? 2 : ha < 100 ? 1 : 0;
  return new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(ha);
}

/**
 * The eftcl layer of ONE summary cell, as one line per five-year palette band with loss (oldest first): the same
 * bands as the rings drawn in the cell (`efBandIndex`). A band's share is the sum of its years' served shares; each
 * is a share of the cell's CALCULATED pixels in 1/255 steps rounded up, and the area is that share of the whole
 * cell, so both are stated as "about".
 */
function efBandLines(
  layer: CellReadout,
  ctx: CellReadoutContext,
  t: (key: string, opts?: Record<string, unknown>) => string,
): string[] {
  if (layer.layer !== 'eftcl' || !layer.yearShares || layer.yearShares.length === 0) return [];
  const bands = new Map<number, number>();
  for (const ys of layer.yearShares) {
    if (!(ys.share > 0)) continue;
    const band = efBandIndex(ys.year);
    bands.set(band, (bands.get(band) ?? 0) + ys.share);
  }
  return [...bands.entries()].sort((a, b) => a[0] - b[0]).map(([band, raw]) => {
    const share = Math.min(1, raw);
    const { from, to } = efBandYears(band);
    const pct = share < 0.01 ? '<1' : String(Math.round(share * 100));
    return ctx.cellAreaHa != null && ctx.cellAreaHa > 0
      ? t('vizgrid.cell.efBandArea', { from, to, pct, ha: areaText(share * ctx.cellAreaHa, ctx.locale) })
      : t('vizgrid.cell.efBandShare', { from, to, pct });
  });
}

/**
 * The tooltip / keyboard-readout lines for ONE cell:
 *
 *   - the cell lies in no chunk at all: "Not mapped: nothing calculated here.";
 *   - every visible layer is neutral: the neutral sentence;
 *   - every visible layer is absent (a known state 0): the same "not mapped" sentence;
 *   - otherwise one "{layer}: {phrase}" per VISIBLE non-absent layer, plus the zoom hint
 *     when any of them is a partial coarse cell; under the EF layer of a summary cell, one line per
 *     five-year band with loss (`efBandLines`).
 *
 * A hidden layer names nothing, exactly as the per-layer labels and the "Data:" line do:
 * a tooltip that described a layer the map does not paint would be a claim
 * about something the reader cannot see.
 */
export function cellReadoutLines(
  r: ReturnType<typeof cellReadout>,
  factor: number,
  t: (key: string, opts?: Record<string, unknown>) => string,
  ctx: CellReadoutContext = {},
): string[] {
  if (r.composite === null) return [t('vizgrid.cell.notMapped')];
  if (r.composite === Drawn.NEUTRAL) return [t('vizgrid.cell.neutral')];
  if (r.composite === Drawn.NOTHING) return [t('vizgrid.cell.notMapped')];

  const lines: string[] = [];
  let partial = false;
  // Lines read top-down like the map key: `r.layers` is in paint order (bottom first).
  for (const layer of [...r.layers].reverse()) {
    if (!layer.visible) continue;
    // ABSENT — the cell lies in none of this layer's chunks, or its word is a KNOWN state 0.
    // An UNKNOWN word inside a chunk is NOT absent: it is a cell the server could not emit,
    // and reads as "not calculated yet".
    if (!layer.covered || (layer.known && layer.state === 0)) continue;
    lines.push(
      t('vizgrid.cell.layer', { layer: layerName(layer.layer, t), phrase: layerPhrase(layer, factor, t) }),
    );
    // A summary cell with EF loss: the loss per five-year band, under its layer line.
    if (factor > 1 && layer.known && layer.state >= 3 && layer.state <= 5) lines.push(...efBandLines(layer, ctx, t));
    if (layer.known && layer.state === 1 && layer.coveragePct != null && layer.coveragePct > 0) {
      partial = true;
    }
  }
  if (partial) lines.push(t('vizgrid.cell.phrase.zoomHint'));
  return lines;
}
