// SPDX-License-Identifier: Apache-2.0
// The eftcl per-cell loss-year hue override: native and coarse, code 0 paints nothing, other layers byte-identical.
import { describe, expect, it } from 'vitest';
import { coarseCellPaint, nativeTexels } from '../lib/compositeGrid';
import { GRID_LAYER_IDS, LAYER_HUE } from '../lib/layerRegistry';
import { efYearColor } from '../lib/efPalette';
import { VIZ_HIGHEST_BIT, decodeWireWords, type DecodedChunk } from '../lib/vizgridWire';
import { nativeWindowRgba } from './MapLayers.paint';

type Id = (typeof GRID_LAYER_IDS)[number];
// native word: state 5 with the highest bit (the emittable native positive).
const chunk = (codes?: number[]): DecodedChunk => ({
  ...decodeWireWords(new Uint16Array([5 | VIZ_HIGHEST_BIT, 5 | VIZ_HIGHEST_BIT, 5 | VIZ_HIGHEST_BIT]), 1),
  factor: 1, R: 0, C: 0, row0: 0, col0: 0, h: 1, w: 3,
  ...(codes ? { yearCodes: Uint8Array.from(codes) } : {}),
});
const hues = Object.fromEntries(GRID_LAYER_IDS.map((i) => [i, LAYER_HUE[i]])) as Record<Id, string>;
const opacity = Object.fromEntries(GRID_LAYER_IDS.map((i) => [i, 1])) as Record<Id, number>;
const visible = Object.fromEntries(GRID_LAYER_IDS.map((i) => [i, true])) as Record<Id, boolean>;
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const efYear = { anchor: 'absolute' as const };

describe('eftcl year paint', () => {
  it('native: two year codes paint two palette colours; code 0 paints nothing', () => {
    const t = nativeTexels({ eftcl: chunk([6, 25, 0]) }, { h: 1, w: 3 }, { hues, opacity, visible, efYear });
    expect(Array.from(t.slice(0, 3))).toEqual(rgb(efYearColor(2006)));
    expect(Array.from(t.slice(4, 7))).toEqual(rgb(efYearColor(2025)));
    expect(t[3]).toBe(255);
    expect(Array.from(t.slice(8, 12))).toEqual([0, 0, 0, 0]);
  });
  it('native via nativeWindowRgba with an explicit override', () => {
    const t = nativeWindowRgba({ eftcl: [chunk([6, 25, 0])] }, 0, 0, 1, 3, { hues, opacity, visible, efYear });
    expect(Array.from(t.slice(0, 3))).toEqual(rgb(efYearColor(2006)));
  });
  it('coarse: two year codes paint two palette colours; code 0 paints nothing', () => {
    const mk = (yearCode: number) => [{ layer: 'eftcl' as Id, state: 4, drawn: 3 as const, highest: false, yearCode }];
    const style = { hues, opacity, factor: 8, s: 20, showDensity: false, efYear };
    expect(coarseCellPaint(mk(6), style)[0].color).toBe(efYearColor(2006));
    expect(coarseCellPaint(mk(25), style)[0].color).toBe(efYearColor(2025));
    expect(coarseCellPaint(mk(0), style)).toEqual([]);
  });
  it('a non-eftcl layer paints byte-identical with and without the override', () => {
    const a = nativeTexels({ tcl: chunk() }, { h: 1, w: 3 }, { hues, opacity, visible });
    const b = nativeTexels({ tcl: chunk() }, { h: 1, w: 3 }, { hues, opacity, visible, efYear });
    expect(Array.from(b)).toEqual(Array.from(a));
    const cell = [{ layer: 'tcl' as Id, state: 4, drawn: 3 as const, highest: false }];
    const st = { hues, opacity, factor: 8, s: 20, showDensity: true };
    expect(coarseCellPaint(cell, { ...st, efYear })).toEqual(coarseCellPaint(cell, st));
  });
  it('an eftcl chunk with no year codes paints its layer hue (no override data)', () => {
    const t = nativeTexels({ eftcl: chunk() }, { h: 1, w: 3 }, { hues, opacity, visible, efYear });
    expect(Array.from(t.slice(0, 3))).toEqual(rgb(LAYER_HUE.eftcl));
  });
});
