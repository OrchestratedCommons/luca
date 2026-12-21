// SPDX-License-Identifier: Apache-2.0

// The EF summary-cell hint: one line per five-year band with loss, under the layer line.

import { describe, it, expect } from 'vitest';
import i18n from './i18n';
import { Drawn, cellAreaHa, cellReadoutLines, type CellReadout } from './vizgridWire';

const t = (key: string, opts?: Record<string, unknown>) => String(i18n.t(key, { ns: 'map', lng: 'en', ...opts }));

function eftcl(over: Partial<CellReadout>): CellReadout {
  return {
    layer: 'eftcl', covered: true, known: true, state: 5, drawn: Drawn.POSITIVE, coveragePct: null, densityBand: 3,
    highestPresent: false, notCalculated: false, rechecking: false, visible: true, yearCode: 19, share: 0.5,
    yearShares: [
      { year: 2007, share: 0.1 }, { year: 2009, share: 0.1 }, // 2006-2010: 0.2
      { year: 2019, share: 0.004 },                            // 2016-2020: under 1 %
      { year: 2021, share: 0.3 },                              // 2021-2025
    ],
    ...over,
  };
}
const readout = (layer: CellReadout) => ({ composite: layer.drawn, layers: [layer] });

describe('EF summary cell: loss by five-year band', () => {
  it('lists each band with loss, oldest first, with its area and share of the cell', () => {
    const lines = cellReadoutLines(readout(eftcl({})), 16, t, { cellAreaHa: 2.5, locale: 'en' });
    expect(lines).toEqual([
      'TCL for emissions: loss, density high',
      '2006–2010: about 0.50 ha (20 % of cell)',
      '2016–2020: about 0.01 ha (<1 % of cell)',
      '2021–2025: about 0.75 ha (30 % of cell)',
    ]);
  });

  it('without a cell area the lines give the share only', () => {
    const lines = cellReadoutLines(readout(eftcl({ yearShares: [{ year: 2012, share: 0.25 }] })), 8, t);
    expect(lines).toEqual(['TCL for emissions: loss, density high', '2011–2015: about 25 % of cell']);
  });

  it('a band whose years add up to more than the cell is stated as the whole cell', () => {
    const lines = cellReadoutLines(
      readout(eftcl({ yearShares: [{ year: 2011, share: 0.6 }, { year: 2012, share: 0.6 }] })), 16, t, { cellAreaHa: 2 },
    );
    expect(lines[1]).toBe('2011–2015: about 2.00 ha (100 % of cell)');
  });

  it('the 10 m view, a cell with no served year shares, and other layers get no band lines', () => {
    expect(cellReadoutLines(readout(eftcl({ densityBand: null })), 1, t, { cellAreaHa: 0.01 }))
      .toEqual(['TCL for emissions: loss']);
    expect(cellReadoutLines(readout(eftcl({ yearShares: null })), 16, t, { cellAreaHa: 2.5 }))
      .toEqual(['TCL for emissions: loss, density high']);
    expect(cellReadoutLines(readout(eftcl({ layer: 'tcl' })), 16, t, { cellAreaHa: 2.5 })).toHaveLength(1);
  });

  it('a hidden EF layer names nothing', () => {
    const hidden = eftcl({ visible: false });
    expect(cellReadoutLines({ composite: Drawn.POSITIVE, layers: [hidden] }, 16, t, { cellAreaHa: 2.5 })).toEqual([]);
  });
});

describe('cellAreaHa', () => {
  it('a one-degree cell at the equator and at 60 degrees (WGS84 degree lengths)', () => {
    // 110574.3 m x 111319.5 m at the equator; at 60 N the degree of longitude is about half.
    expect(cellAreaHa(89.5, 1, 1)).toBeCloseTo((110574.3 * 111319.5) / 10000, -3);
    const ratio = cellAreaHa(29.5, 1, 1) / cellAreaHa(89.5, 1, 1);
    expect(ratio).toBeGreaterThan(0.49);
    expect(ratio).toBeLessThan(0.52);
  });

  it('scales with the square of the factor', () => {
    expect(cellAreaHa(1000, 16, 0.0001) / cellAreaHa(16007.5, 1, 0.0001)).toBeCloseTo(256, 0);
  });
});
