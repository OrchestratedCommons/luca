// SPDX-License-Identifier: Apache-2.0
// Client decode parity for the eftcl year_raster. The fixture is written by
// tests/core/test_vizgrid_wire_year_fixture.py from the render.py encoding.
import { describe, expect, it } from 'vitest';
import fixture from '../../../tests/fixtures/vizgrid_wire_year_v1.json';
import { VizWireError, decodeChunk, yearCodes } from './vizgridWire';

const [eftcl, other] = fixture.chunks;

describe('vizgrid year_raster', () => {
  it('decodes equal to the generator codes (two non-zero, one 0)', () => {
    expect(Array.from(yearCodes(eftcl)!)).toEqual(eftcl.codes);
    expect(Array.from(decodeChunk(eftcl).yearCodes!)).toEqual([6, 25, 0, 25]);
  });
  it('null / absent year_raster -> no codes', () => {
    expect(yearCodes(other)).toBeNull();
    expect(decodeChunk(other).yearCodes).toBeUndefined();
    const { year_raster: _drop, ...bare } = other;
    expect(yearCodes(bare as typeof other)).toBeNull();
  });
  it('refuses a length-mismatched raster', () => {
    expect(() => yearCodes({ ...eftcl, h: 3 })).toThrow(VizWireError);
    expect(() => decodeChunk({ ...eftcl, w: 3 })).toThrow(VizWireError);
  });
});
