// SPDX-License-Identifier: Apache-2.0
//
// The pure paint decisions: per-cell composite, glyph sides and draw order, the native
// Alerts pair and coarse Alerts density colour, and mapped-edge runs.

import { describe, expect, it } from 'vitest';
import fixture from '../../../tests/fixtures/vizgrid_wire_v1.json';
import {
  ALERTS_HIGH_TINT_K,
  alertsHighTint,
  coarseCellPaint,
  compositeDrawn,
  confidenceSwatchColor,
  glyphSideCssPx,
  mappedEdgeRuns,
  nativeTexels,
  type CoarseCellInput,
} from './compositeGrid';
import { GRID_LAYER_IDS, LAYER_HUE, type GridLayerId } from './layerRegistry';
import { vizgridCellCssPx } from './renderBands';
import { decodeChunk, decodeWireWords, type DecodedChunk, type DrawnValue } from './vizgridWire';

const HUES = Object.fromEntries(GRID_LAYER_IDS.map((id) => [id, LAYER_HUE[id]])) as Record<
  GridLayerId,
  string
>;
const OPACITY = Object.fromEntries(GRID_LAYER_IDS.map((id) => [id, 1])) as Record<GridLayerId, number>;
const VISIBLE = Object.fromEntries(GRID_LAYER_IDS.map((id) => [id, true])) as Record<
  GridLayerId,
  boolean
>;

function mkChunk(factor: number, words: number[], h: number, w: number): DecodedChunk {
  const dec = decodeWireWords(Uint16Array.from(words), factor);
  return { ...dec, factor, R: 1, C: 1, row0: 512, col0: 512, h, w };
}

describe('layer composite', () => {
  it('layer composite', () => {
    expect(compositeDrawn([3])).toBe(3);
    expect(compositeDrawn([3, 1])).toBe(3); // positive + gray
    expect(compositeDrawn([1, 2])).toBe(1); // gray + neutral
    expect(compositeDrawn([2, 2])).toBe(2); // all neutral
    expect(compositeDrawn([2, 0])).toBe(0); // TCL neutral + Alerts absent
    expect(compositeDrawn([0, 0])).toBe(0); // all absent
    expect(compositeDrawn([])).toBe(0); // no visible layer

    // a decoded unknown word composes as GRAY
    const unknown = decodeChunk(fixture.chunks[2] as Parameters<typeof decodeChunk>[0]);
    expect(compositeDrawn([unknown.drawn[0] as DrawnValue])).toBe(1);
  });
});

describe('glyph sides and order', () => {
  it('glyph sides and order', () => {
    const s9 = vizgridCellCssPx(64, 9);
    const s11 = vizgridCellCssPx(64, 11);
    expect(s11).toBeCloseTo(9.32, 2);

    expect(glyphSideCssPx(3, s9, true)).toBe(2); // the floor
    expect(glyphSideCssPx(3, s11, true)).toBeCloseTo(4.66, 2);
    expect(glyphSideCssPx(4, s11, true)).toBeCloseTo(6.99, 2);
    expect(glyphSideCssPx(5, s11, true)).toBeCloseTo(9.32, 2);
    expect(glyphSideCssPx(3, s11, false)).toBeCloseTo(s11, 6);
    expect(glyphSideCssPx(4, s11, false)).toBeCloseTo(s11, 6);
    expect(glyphSideCssPx(5, s11, false)).toBeCloseTo(s11, 6);

    const style = { hues: HUES, opacity: OPACITY, factor: 64, s: s11, showDensity: true };
    const descending = coarseCellPaint(
      [
        { layer: 'tcl', state: 3, drawn: 3, highest: false },
        { layer: 'jrc', state: 5, drawn: 3, highest: false },
      ] as CoarseCellInput[],
      style,
    );
    expect(descending.map((o) => (o.kind === 'glyph' ? o.layer : o.kind))).toEqual(['jrc', 'tcl']);

    const tie = coarseCellPaint(
      [
        { layer: 'tcl', state: 5, drawn: 3, highest: false },
        { layer: 'alerts', state: 5, drawn: 3, highest: false },
      ] as CoarseCellInput[],
      style,
    );
    expect(tie.map((o) => (o.kind === 'glyph' ? o.layer : o.kind))).toEqual(['alerts', 'tcl']);
  });
});

describe('native alerts pair', () => {
  it('native alerts pair', () => {
    // state 5 with bit 3 = 5 | 8 = 13; state 5 without = 5
    const alerts = mkChunk(1, [13, 5], 1, 2);

    // The default Alerts colour: highest #c92a6d and the
    // explicit high constant #dc6699 (not the 0.5 white mix, which would be #e495b6).
    const defaultHues = { ...HUES, alerts: '#c92a6d' };
    const t1 = nativeTexels({ alerts }, { h: 1, w: 2 }, {
      hues: defaultHues,
      opacity: OPACITY,
      visible: VISIBLE,
    });
    const hex = (i: number) =>
      `#${[t1[i * 4], t1[i * 4 + 1], t1[i * 4 + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    expect(hex(0)).toBe('#c92a6d');
    expect(hex(1)).toBe('#dc6699');

    // A CUSTOM Alerts colour keeps the derived 0.5 white mix for High.
    const blueHues = { ...HUES, alerts: '#0000ff' };
    const t2 = nativeTexels({ alerts }, { h: 1, w: 2 }, {
      hues: blueHues,
      opacity: OPACITY,
      visible: VISIBLE,
    });
    const hex2 = (i: number) =>
      `#${[t2[i * 4], t2[i * 4 + 1], t2[i * 4 + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    expect(hex2(0)).toBe('#0000ff');
    expect(hex2(1)).toBe('#8080ff');

    // The key swatch equals the texel, for both colours.
    expect(confidenceSwatchColor('#0000ff', ALERTS_HIGH_TINT_K, 1, '#ffffff', true)).toBe(
      alertsHighTint('#0000ff'),
    );
    expect(alertsHighTint('#0000ff')).toBe('#8080ff');
  });
});

describe('coarse alerts density colour', () => {
  it('coarse alerts density colour', () => {
    // A coarse Alerts cell paints #cf2f74 in both density states: a full true-area
    // cell with density off and a square glyph with density on.
    const style = { hues: HUES, opacity: OPACITY, factor: 8, s: vizgridCellCssPx(8, 13) };
    const cell = [{ layer: 'alerts', state: 5, drawn: 3, highest: false }] as CoarseCellInput[];
    const off = coarseCellPaint(cell, { ...style, showDensity: false });
    const on = coarseCellPaint(cell, { ...style, showDensity: true });
    expect(off[0].kind === 'cell' && off[0].color).toBe('#cf2f74');
    expect(on[0].kind === 'glyph' && on[0].color).toBe('#cf2f74');

    // A CUSTOM Alerts colour paints itself at coarse, in both density states.
    const customStyle = { ...style, hues: { ...HUES, alerts: '#0000ff' } };
    const customOff = coarseCellPaint(cell, { ...customStyle, showDensity: false });
    const customOn = coarseCellPaint(cell, { ...customStyle, showDensity: true });
    expect(customOff[0].kind === 'cell' && customOff[0].color).toBe('#0000ff');
    expect(customOn[0].kind === 'glyph' && customOn[0].color).toBe('#0000ff');
  });
});

describe('coarse alerts one colour', () => {
  it('coarse alerts one colour', () => {
    const style = { hues: HUES, opacity: OPACITY, factor: 8, s: vizgridCellCssPx(8, 13), showDensity: true };
    const hi = coarseCellPaint([{ layer: 'alerts', state: 5, drawn: 3, highest: true }], style);
    const lo = coarseCellPaint([{ layer: 'alerts', state: 5, drawn: 3, highest: false }], style);
    expect(hi[0].kind === 'glyph' && hi[0].color).toBe('#cf2f74');
    expect(lo[0].kind === 'glyph' && lo[0].color).toBe('#cf2f74');
  });
});

const NC = 255;
const POS = 3;
const NEU = 2;
const GRAY = 1;
const NOTHING = 0;

const det = (v: number): boolean => v === POS || v === NEU;

/** The brute-force UNIT edges (axis:line:offset), then merged into runs. */
function bruteForce(win: { h: number; w: number }, comp: Uint8Array): Set<string> {
  const edges = new Set<string>();
  const at = (r: number, c: number) => comp[r * win.w + c];
  const stroked = (a: number, b: number) => a !== NC && b !== NC && det(a) !== det(b);
  for (let line = 1; line < win.h; line++) {
    for (let c = 0; c < win.w; c++) {
      if (stroked(at(line - 1, c), at(line, c))) edges.add(`h:${line}:${c}`);
    }
  }
  for (let line = 1; line < win.w; line++) {
    for (let r = 0; r < win.h; r++) {
      if (stroked(at(r, line - 1), at(r, line))) edges.add(`v:${line}:${r}`);
    }
  }
  return edges;
}

describe('edge runs', () => {
  it('edge runs', () => {
    const win = { row0: 100, col0: 200, h: 6, w: 6 };
    const comp = new Uint8Array([
      NC, NC, NC, NC, NC, NC,
      NC, POS, POS, POS, NC, NC,
      NC, POS, GRAY, POS, NC, NC,
      NC, POS, POS, POS, NC, NC,
      NC, NEU, NOTHING, NEU, NC, NC,
      NC, NC, NC, NC, NC, NC,
    ]);
    const runs = mappedEdgeRuns(win, comp);

    // exactly the brute-force unit-edge set
    const fromRuns = new Set<string>();
    for (const run of runs) {
      for (let u = run.from; u < run.to; u++) fromRuns.add(`${run.axis}:${run.line}:${u}`);
    }
    expect(fromRuns).toEqual(bruteForce(win, comp));

    // maximality: the unit edge before `from` and at `to` are NOT stroked
    for (const run of runs) {
      expect(fromRuns.has(`${run.axis}:${run.line}:${run.from - 1}`)).toBe(false);
      expect(fromRuns.has(`${run.axis}:${run.line}:${run.to}`)).toBe(false);
    }

    // the full ring around the state-6 cell at (2, 2) is stroked
    expect(fromRuns.has('h:2:2')).toBe(true);
    expect(fromRuns.has('h:3:2')).toBe(true);
    expect(fromRuns.has('v:2:2')).toBe(true);
    expect(fromRuns.has('v:3:2')).toBe(true);

    // the TCL-only neutral/absent area: determined/undetermined edges are stroked,
    // determined/determined edges are not
    expect(fromRuns.has('v:2:4')).toBe(true); // (4,1)=NEU vs (4,2)=NOTHING
    expect(fromRuns.has('v:3:4')).toBe(true); // (4,2)=NOTHING vs (4,3)=NEU
    expect(fromRuns.has('h:4:2')).toBe(true); // (3,2)=POS vs (4,2)=NOTHING
    expect(fromRuns.has('h:4:1')).toBe(false); // (3,1)=POS vs (4,1)=NEU
    expect(fromRuns.has('h:4:3')).toBe(false); // (3,3)=POS vs (4,3)=NEU

    // no rim edge is stroked: no stroked unit edge touches a not-covered (255) cell
    const at = (r: number, c: number) => comp[r * win.w + c];
    for (const key of fromRuns) {
      const [axis, lineS, offS] = key.split(':');
      const line = Number(lineS);
      const off = Number(offS);
      if (axis === 'h') {
        expect(at(line - 1, off)).not.toBe(NC);
        expect(at(line, off)).not.toBe(NC);
      } else {
        expect(at(off, line - 1)).not.toBe(NC);
        expect(at(off, line)).not.toBe(NC);
      }
    }

    // RIM edges are never stroked: an edge with a not-covered (255) neighbour is
    // excluded even when the other cell is determined. (The TCL-only neutral/absent
    // determined-vs-undetermined edges are asserted above: v:2:4, v:3:4, h:4:2 are
    // stroked, while the determined/determined h:4:1 and h:4:3 are not.)
    expect(fromRuns.has('v:1:1')).toBe(false); // (1,0)=NC vs (1,1)=POS -> rim
    expect(fromRuns.has('h:5:1')).toBe(false); // (4,1)=NEU vs (5,1)=NC -> rim

    // the same determined area at f1 (128 cells) and at f64 (2 cells) is the same world
    // rectangle: the border's world extent is 128 native px either way.
    const f1win = { row0: 0, col0: 0, h: 130, w: 130 };
    const f1comp = new Uint8Array(130 * 130).fill(NOTHING);
    for (let r = 1; r <= 128; r++) for (let c = 1; c <= 128; c++) f1comp[r * 130 + c] = POS;
    const f1runs = mappedEdgeRuns(f1win, f1comp);
    const f64win = { row0: 0, col0: 0, h: 4, w: 4 };
    const f64comp = new Uint8Array(16).fill(NOTHING);
    for (let r = 1; r <= 2; r++) for (let c = 1; c <= 2; c++) f64comp[r * 4 + c] = POS;
    const f64runs = mappedEdgeRuns(f64win, f64comp);

    const extent = (factor: number, rs: typeof f1runs) => {
      let min = Infinity;
      let max = -Infinity;
      for (const run of rs) {
        min = Math.min(min, run.from * factor);
        max = Math.max(max, run.to * factor);
      }
      return { min, max, span: max - min };
    };
    const e1 = extent(1, f1runs);
    const e64 = extent(64, f64runs);
    // f1 block spans local 1..129 -> 128 cells; f64 block spans local 1..3 -> 2 cells * 64
    expect(e1.span).toBe(128);
    expect(e64.span).toBe(128);
  });
});
