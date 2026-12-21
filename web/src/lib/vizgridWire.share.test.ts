// SPDX-License-Identifier: Apache-2.0
// Client decode parity for the coarse share rasters. The fixture's third chunk is written by
// tests/core/test_vizgrid_wire_year_fixture.py from the render.py encoding.
import { describe, expect, it } from 'vitest';
import fixture from '../../../tests/fixtures/vizgrid_wire_year_v1.json';
import {
  VIZ_SHARE_SCALE,
  VizWireError,
  cellReadout,
  decodeChunk,
  shareCodes,
  yearShareCodes,
  type VizWireChunk,
} from './vizgridWire';

const [native, , coarse] = fixture.chunks as unknown as VizWireChunk[];
const expected = fixture.chunks[2];

describe('vizgrid share rasters', () => {
  it('decode equal to the generator codes', () => {
    expect(Array.from(shareCodes(coarse)!)).toEqual(expected.shares);
    const byYear = yearShareCodes(coarse)!;
    expect(byYear.years).toEqual([2010, 2023, 2024]);
    expect(Array.from(byYear.codes)).toEqual(expected.year_shares);
    const decoded = decodeChunk(coarse);
    expect(Array.from(decoded.shares!)).toEqual([196, 64, 0, 4]);
    expect(decoded.shareYears).toEqual([2010, 2023, 2024]);
  });

  it('a chunk without them decodes exactly as before', () => {
    expect(shareCodes(native)).toBeNull();
    expect(yearShareCodes(native)).toBeNull();
    const decoded = decodeChunk(native);
    expect(decoded.shares).toBeUndefined();
    expect(decoded.yearShares).toBeUndefined();
    expect(decoded.shareYears).toBeUndefined();
  });

  it('refuses a length-mismatched raster', () => {
    expect(() => shareCodes({ ...coarse, h: 3 })).toThrow(VizWireError);
    expect(() => yearShareCodes({ ...coarse, share_years: [2010, 2023] })).toThrow(VizWireError);
  });

  it('the readout carries the cell share and its per-year shares; code 0 is "not known", never a zero share', () => {
    const chunks = { eftcl: [decodeChunk(coarse)] };
    const at = (row: number, col: number) =>
      cellReadout(chunks, 8, 512 + row, 512 + col, { eftcl: true }).layers.find((l) => l.layer === 'eftcl')!;

    const widespread = at(0, 0);
    expect(widespread.share).toBeCloseTo(196 / VIZ_SHARE_SCALE, 10);
    expect(widespread.yearShares).toEqual([
      { year: 2010, share: 192 / VIZ_SHARE_SCALE },
      { year: 2023, share: 4 / VIZ_SHARE_SCALE },
    ]);

    expect(at(0, 1).yearShares).toEqual([{ year: 2024, share: 64 / VIZ_SHARE_SCALE }]);

    const noLoss = at(1, 0);
    expect(noLoss.share).toBeNull();
    expect(noLoss.yearShares).toEqual([]);

    // Another layer never carries per-year shares.
    const tcl = cellReadout(chunks, 8, 512, 512, { eftcl: true }).layers.find((l) => l.layer === 'tcl')!;
    expect(tcl.share).toBeNull();
    expect(tcl.yearShares).toBeNull();
  });
});
