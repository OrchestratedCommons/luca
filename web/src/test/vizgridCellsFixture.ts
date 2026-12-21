// SPDX-License-Identifier: Apache-2.0
//
// The synthetic cells-response builder the viz-grid tests share.
//
// The wire is base64 -> zstd -> little-endian u16, and the browser has a DECODER only
// (the `fzstd` dependency, `vizgridWire.ts`). So the tests need the OTHER direction, and
// they need exactly one of it: `encodeRaster` writes an RFC 8878 frame of RAW blocks
// (Block_Type 0), and every raster it produces is round-tripped through the client's OWN
// `rasterWords` before it is returned — a helper that emitted bytes no client decodes would
// let a test pass against a wire that does not exist.
//
// This file is test-only (`web/src/test/`), which is why the source-scan test excludes
// it: nothing here is shipped.

import { rasterWords, type VizCellsLayer, type VizCellsResponse, type VizWireChunk } from '../lib/vizgridWire';
import type { GridLayerId } from '../lib/layerRegistry';

/** The most raw bytes one RFC 8878 raw block may carry (128 KB, and never more than the
 *  frame's window, which a single-segment frame sets to its content size). */
const RAW_BLOCK_MAX = 131072;

/** Wrap `bytes` in a zstd frame whose every block is RAW (Block_Type 0). No dictionary, no
 *  checksum, single segment: the simplest frame the client decoder accepts. */
export function zstdRawFrame(bytes: Uint8Array): Uint8Array {
  const out: number[] = [];
  // Magic_Number 0xFD2FB528, little-endian.
  out.push(0x28, 0xb5, 0x2f, 0xfd);
  // Frame_Header_Descriptor: Frame_Content_Size_flag = 2 (4-byte size), Single_Segment_flag = 1
  // (no Window_Descriptor; the window IS the content size).
  out.push(0xa0);
  const size = bytes.length;
  out.push(size & 0xff, (size >>> 8) & 0xff, (size >>> 16) & 0xff, (size >>> 24) & 0xff);
  let offset = 0;
  do {
    const n = Math.min(RAW_BLOCK_MAX, size - offset);
    const last = offset + n >= size;
    // Block_Header (3 bytes LE): Last_Block, Block_Type = 0, Block_Size.
    const header = (last ? 1 : 0) | (n << 3);
    out.push(header & 0xff, (header >>> 8) & 0xff, (header >>> 16) & 0xff);
    for (let i = 0; i < n; i++) out.push(bytes[offset + i]);
    offset += n;
  } while (offset < size);
  return new Uint8Array(out);
}

/** Little-endian bytes of the u16 words, exactly the layout the wire's raster holds. */
export function wordsToBytesLE(words: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(words.length * 2);
  for (let i = 0; i < words.length; i++) {
    out[i * 2] = words[i] & 0xff;
    out[i * 2 + 1] = (words[i] >>> 8) & 0xff;
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

/** One wire word: state (bits 0-2), coverage (bits 4-10), highest confidence (bit 3). */
export function wireWord(state: number, coverage = 0, highest = false): number {
  return (state & 0x7) | ((coverage & 0x7f) << 4) | (highest ? 0x8 : 0);
}

/**
 * Encode a window's u16 words as the wire's base64-zstd raster, CHECKED against the one
 * client decoder before it is handed back.
 */
export function encodeRaster(words: ArrayLike<number>): string {
  const raster = bytesToBase64(zstdRawFrame(wordsToBytesLE(words)));
  const back = rasterWords(raster, 1, words.length);
  for (let i = 0; i < words.length; i++) {
    if (back[i] !== words[i]) {
      throw new Error(`vizgrid test fixture: raster round-trip lost word ${i} (${words[i]} -> ${back[i]})`);
    }
  }
  return raster;
}

/** The ids this helper builds are named `synthetic-<what>-fixture`. */
export function syntheticJobId(what: string): string {
  return `synthetic-${what}-fixture`;
}

export interface SyntheticChunkSpec {
  factor: number;
  R: number;
  C: number;
  row0: number;
  col0: number;
  h: number;
  w: number;
  words: ArrayLike<number>;
}

export function syntheticChunk(spec: SyntheticChunkSpec): VizWireChunk {
  return { ...spec, raster: encodeRaster(spec.words) };
}

/** A chunk whose window starts at the top-left corner of store chunk (R, C). */
export function syntheticChunkAt(
  factor: number,
  R: number,
  C: number,
  h: number,
  w: number,
  words: ArrayLike<number>,
): VizWireChunk {
  return syntheticChunk({
    factor,
    R,
    C,
    row0: R * 512,
    col0: C * 512,
    h,
    w,
    words,
  });
}

export interface SyntheticLayerSpec {
  id: GridLayerId;
  chunks?: VizWireChunk[];
  density_exact?: boolean;
  edition?: string | null;
  version_date?: string | null;
  date_source?: string | null;
  disclosure?: VizCellsLayer['disclosure'];
  last_data_included?: string | null;
  non_absent_cells?: number;
}

export function syntheticLayer(spec: SyntheticLayerSpec): VizCellsLayer {
  return {
    id: spec.id,
    edition: spec.edition ?? null,
    version_date: spec.version_date ?? null,
    date_source: spec.date_source ?? null,
    disclosure: spec.disclosure ?? 'pinned',
    density_exact: spec.density_exact ?? true,
    last_data_included: spec.last_data_included ?? null,
    non_absent_cells: spec.non_absent_cells ?? 0,
    chunks: spec.chunks ?? [],
  };
}

export interface SyntheticResponseSpec extends Partial<Omit<VizCellsResponse, 'layers' | 'selection'>> {
  layers?: VizCellsLayer[];
  selection?: Partial<VizCellsResponse['selection']>;
}

export function syntheticResponse(spec: SyntheticResponseSpec = {}): VizCellsResponse {
  return {
    state: spec.state ?? 'served',
    requested_factor: spec.requested_factor ?? 1,
    served_factor: spec.served_factor === undefined ? 1 : spec.served_factor,
    max_cells: spec.max_cells ?? 1_000_000,
    selection: {
      tcl_years: spec.selection?.tcl_years ?? [2021, 2022, 2023, 2024, 2025],
      alert_start: spec.selection?.alert_start ?? '2026-01-01',
      alert_end: spec.selection?.alert_end ?? '2026-06-30',
      conf: spec.selection?.conf ?? ['high', 'highest'],
    },
    job_state: spec.job_state === undefined ? null : spec.job_state,
    persist: spec.persist === undefined ? null : spec.persist,
    layers: spec.layers ?? [],
  };
}
