// SPDX-License-Identifier: Apache-2.0
//
// A zoomed-out summary square is sized by the cell's exact share (area = share), and an EF cell
// draws one ring per five-year band with loss: oldest outside, newest at the centre. The earlier
// EF mark was a single square in the colour of the newest loss year only, so a cell of widespread
// old loss with a speck of new loss looked the same as a cell lost entirely last year.

import { describe, expect, it } from 'vitest';
import {
  coarseCellPaint,
  efRingSides,
  glyphSideCssPx,
  shareSideCssPx,
  type CoarseCellInput,
  type CoarseStyle,
  type PaintOp,
} from './compositeGrid';
import { GRID_LAYER_IDS, LAYER_HUE, type GridLayerId } from './layerRegistry';
import { EF_PALETTE, efBandIndex } from './efPalette';
import { VIZGRID_DRAW_FLOOR_CSS_PX } from './renderBands';
import { MAP_GROUP_PROFILES, groupShareSizing } from './mapGroups';

const S = 40;
const hues = { ...LAYER_HUE } as Record<GridLayerId, string>;
const opacity = Object.fromEntries(GRID_LAYER_IDS.map((id) => [id, 1])) as Record<GridLayerId, number>;
const style = (over: Partial<CoarseStyle> = {}): CoarseStyle => ({
  hues, opacity, factor: 8, s: S, showDensity: true, ...over,
});
const efStyle = (over: Partial<CoarseStyle> = {}) => style({ efYear: { anchor: 'absolute' }, ...over });
const glyphs = (ops: PaintOp[]) => ops.filter((o): o is Extract<PaintOp, { kind: 'glyph' }> => o.kind === 'glyph');
const area = (g: { sideCssPx: number; holeCssPx?: number }) => g.sideCssPx ** 2 - (g.holeCssPx ?? 0) ** 2;

const efCell = (share: number | null, yearShares: Array<{ year: number; share: number }> | null, state = 5): CoarseCellInput => ({
  layer: 'eftcl',
  state,
  drawn: 3,
  highest: false,
  yearCode: yearShares && yearShares.length > 0 ? Math.max(...yearShares.map((y) => y.year)) - 2000 : 23,
  share,
  yearShares,
});

describe('efBandIndex: five-year hue bands that end on a year divisible by five', () => {
  it('groups 2001-2005, 2006-2010, ... 2021-2025', () => {
    expect([2001, 2005, 2006, 2010, 2011, 2020, 2021, 2025, 2026].map(efBandIndex)).toEqual([0, 0, 1, 1, 2, 3, 4, 4, 5]);
  });
});

describe('EF summary cell: rings by five-year band, area = share', () => {
  it('widespread old loss with a speck of recent loss: a large old square with a small bright centre', () => {
    const ops = glyphs(coarseCellPaint(
      [efCell(0.76, [{ year: 2008, share: 0.4 }, { year: 2010, share: 0.35 }, { year: 2023, share: 0.01 }])],
      efStyle(),
    ));
    expect(ops).toHaveLength(2);
    const [outer, centre] = ops;
    // Oldest band outside, in the colour of its latest loss year; the newest loss year at the centre.
    expect(outer.color).toBe(EF_PALETTE[2010]);
    expect(centre.color).toBe(EF_PALETTE[2023]);
    // The whole mark's area is the cell's share with loss.
    expect(outer.sideCssPx).toBeCloseTo(S * Math.sqrt(0.76), 6);
    // The outer op is a ring cut at the centre square, so the two never blend.
    expect(outer.holeCssPx).toBe(centre.sideCssPx);
    expect(centre.holeCssPx).toBeUndefined();
    // The centre's area is the recent band's share of the loss (1 / 76 of the mark).
    expect(area(centre)).toBeCloseTo(S * S * 0.01, 4);
    expect(area(outer)).toBeCloseTo(S * S * 0.75, 4);
  });

  it('moderate recent loss only: one orange square with clear cell around it', () => {
    const ops = glyphs(coarseCellPaint([efCell(0.25, [{ year: 2024, share: 0.25 }], 4)], efStyle()));
    expect(ops).toHaveLength(1);
    expect(ops[0].color).toBe(EF_PALETTE[2024]);
    expect(ops[0].sideCssPx).toBeCloseTo(S / 2, 6);
    expect(ops[0].holeCssPx).toBeUndefined();
  });

  it('equal old and recent loss: the old band is a thin border of the SAME area as the centre', () => {
    const [outer, centre] = glyphs(coarseCellPaint(
      [efCell(0.2, [{ year: 2004, share: 0.1 }, { year: 2024, share: 0.1 }])],
      efStyle(),
    ));
    expect(area(outer)).toBeCloseTo(area(centre), 6);
    expect(area(centre)).toBeCloseTo(S * S * 0.1, 6);
    // The border is thin: each side of it is about a fifth of the centre's side.
    expect((outer.sideCssPx - centre.sideCssPx) / 2).toBeCloseTo(centre.sideCssPx * (Math.SQRT2 - 1) / 2, 6);
  });

  it('a ring is never padded: a speck of old loss around recent loss keeps its true area', () => {
    // The earlier rule gave every ring a 1 px minimum width, which drew this 0.4 % band as 24 % of a 9 px cell.
    const s = 9.3;
    const rings = efRingSides(0.09, [{ year: 2013, share: 0.004 }, { year: 2018, share: 0.086 }], s);
    const [outer, centre] = rings;
    expect(centre.year).toBe(2018);
    expect((outer.side ** 2 - centre.side ** 2) / (s * s)).toBeCloseTo(0.004, 6);
    expect(outer.side).toBeCloseTo(s * Math.sqrt(0.09), 6);
  });

  it('the newest loss keeps a visible centre, taken from inside the mark; the mark\'s total area stays true', () => {
    const rings = efRingSides(0.404, [{ year: 2008, share: 0.4 }, { year: 2024, share: 0.004 }], 9.3);
    const [outer, centre] = rings;
    expect(centre.side).toBe(VIZGRID_DRAW_FLOOR_CSS_PX);
    expect(outer.side).toBeCloseTo(9.3 * Math.sqrt(0.404), 6);
  });

  it('a band with no room for its ring is omitted; sides never exceed the cell and never shrink outward', () => {
    const years = [2003, 2008, 2013, 2018, 2023, 2028];
    const rings = efRingSides(0.06, years.map((year) => ({ year, share: 0.01 })), 8);
    // Centre = the draw floor (2 px); bands whose cumulative square is no larger than it draw nothing.
    expect(rings[rings.length - 1]).toEqual({ year: 2028, side: VIZGRID_DRAW_FLOOR_CSS_PX });
    expect(rings.length).toBeLessThan(years.length);
    expect(rings[0].side).toBeLessThanOrEqual(8);
    for (let i = 1; i < rings.length; i++) expect(rings[i].side).toBeLessThan(rings[i - 1].side);
  });

  it('years of one band share a ring, coloured by the band\'s latest loss year', () => {
    const ops = glyphs(coarseCellPaint(
      [efCell(0.5, [{ year: 2021, share: 0.2 }, { year: 2022, share: 0.1 }, { year: 2024, share: 0.2 }])],
      efStyle(),
    ));
    expect(ops).toHaveLength(1);
    expect(ops[0].color).toBe(EF_PALETTE[2024]);
    expect(ops[0].sideCssPx).toBeCloseTo(S * Math.sqrt(0.5), 6);
  });

  it('no share from the server: the earlier single square, sized by the density state', () => {
    const ops = glyphs(coarseCellPaint([efCell(null, null, 3)], efStyle()));
    expect(ops).toEqual([
      { kind: 'glyph', layer: 'eftcl', sideCssPx: glyphSideCssPx(3, S, true), color: EF_PALETTE[2023], alpha: 1 },
    ]);
  });

  it('"Show density" off: one full cell in the newest year\'s colour, as before', () => {
    const ops = coarseCellPaint(
      [efCell(0.76, [{ year: 2010, share: 0.75 }, { year: 2023, share: 0.01 }])],
      efStyle({ showDensity: false }),
    );
    expect(ops).toEqual([{ kind: 'cell', layer: 'eftcl', color: EF_PALETTE[2023], alpha: 1 }]);
  });
});

describe('Post-2020 / Alerts summary cell: flat colours, area = share, behind one switch', () => {
  const cell: CoarseCellInput[] = [
    { layer: 'jrc', state: 5, drawn: 3, highest: false, share: 0.64 },
    { layer: 'sbtn', state: 4, drawn: 3, highest: false, share: 0.16 },
    { layer: 'tcl', state: 3, drawn: 3, highest: false, share: 0.04 },
    { layer: 'alerts', state: 5, drawn: 3, highest: false, share: null },
  ];

  it('share sizing ON: each square\'s area is its layer\'s share; an unknown share keeps the step size', () => {
    const ops = glyphs(coarseCellPaint(cell, style({ shareSizing: true })));
    // Largest underneath, so nothing is hidden; flat layer colours, no rings.
    expect(ops.map((o) => o.layer)).toEqual(['alerts', 'jrc', 'sbtn', 'tcl']);
    expect(ops.every((o) => o.holeCssPx === undefined)).toBe(true);
    const side = Object.fromEntries(ops.map((o) => [o.layer, o.sideCssPx]));
    expect(side.jrc).toBeCloseTo(S * 0.8, 6);
    expect(side.sbtn).toBeCloseTo(S * 0.4, 6);
    expect(side.tcl).toBeCloseTo(S * 0.2, 6);
    expect(side.alerts).toBe(glyphSideCssPx(5, S, true));
    expect(ops.find((o) => o.layer === 'sbtn')!.color).toBe(LAYER_HUE.sbtn);
  });

  it('share sizing OFF: exactly the earlier three steps, whatever shares the server sent', () => {
    const ops = glyphs(coarseCellPaint(cell, style({ shareSizing: false })));
    const side = Object.fromEntries(ops.map((o) => [o.layer, o.sideCssPx]));
    expect(side).toEqual({ jrc: S, alerts: S, sbtn: S * 0.75, tcl: S * 0.5 });
    expect(coarseCellPaint(cell, style())).toEqual(coarseCellPaint(cell, style({ shareSizing: false })));
  });

  it('a present share never draws under the visible minimum', () => {
    expect(shareSideCssPx(1 / 255, 8)).toBe(VIZGRID_DRAW_FLOOR_CSS_PX);
    expect(shareSideCssPx(1, S)).toBe(S);
  });

  it('the switch is one field of the map group profile', () => {
    expect(MAP_GROUP_PROFILES.post2020_alerts.summarySizing).toBe('share');
    expect(groupShareSizing('post2020_alerts')).toBe(true);
  });
});
