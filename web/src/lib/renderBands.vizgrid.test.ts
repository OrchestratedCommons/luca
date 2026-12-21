// SPDX-License-Identifier: Apache-2.0
//
// Drawn tier (hold and the 2 CSS px floor) and footprint parity (the lattice mirror and the
// source-value mirrors with positive controls). The footprint oracle is the shared fixture, written
// by `vizgrid.footprint`.

import { readFileSync } from 'node:fs';
import { readPyModule } from '../test/pyModule';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import fixture from '../../../tests/fixtures/vizgrid_wire_v1.json';
import {
  EDGE_TOL_PX,
  FOOTPRINT_SNAP_FACTOR,
  LATTICE_PITCH_DEG,
  footprintB,
  vizgridCellCssPx,
  vizgridFactorForZoom,
} from './renderBands';
import { VIZGRID_CHUNK } from './vizgridWire';

const WEB_ROOT = process.cwd();
const REPO_ROOT = resolve(WEB_ROOT, '..');

function readRepo(rel: string): string {
  return rel.endsWith('.py') ? readPyModule(REPO_ROOT, rel) : readFileSync(resolve(REPO_ROOT, rel), 'utf-8');
}

function pyScalar(src: string, name: string): string {
  const re = new RegExp(`^${name}\\s*(?::\\s*[^=]+)?\\s*=\\s*([^\\s#]+)`, 'm');
  const m = src.match(re);
  if (!m) throw new Error(`PY declaration ${name} not found in source`);
  return m[1];
}

const pyInt = (src: string, name: string): number =>
  Number.parseInt(pyScalar(src, name).replace(/_/g, ''), 10);
const pyFloat = (src: string, name: string): number =>
  Number.parseFloat(pyScalar(src, name).replace(/_/g, ''));

const FACTORS = [1, 8, 16, 64];

describe('tier and draw floor', () => {
  it('tier and draw floor', () => {
    const at = (zoom: number, factors = FACTORS, current: number | null = null) =>
      vizgridFactorForZoom({ zoom, factors, current });

    expect(at(22)).toBe(1);
    expect(at(16)).toBe(1);
    expect(at(15)).toBe(8);
    expect(at(13)).toBe(8);
    expect(at(12)).toBe(16);
    expect(at(11)).toBe(64);
    expect(at(10)).toBe(64);
    expect(at(9)).toBe(64);
    expect(at(8)).toBeNull();
    expect(at(Number.NaN)).toBeNull();
    expect(at(9, [])).toBeNull();

    expect(at(9, [1, 8, 16, 64, 320])).toBe(320);
    expect(at(8, [1, 8, 16, 64, 320])).toBe(320);

    // Hold: the current factor is kept while any zoom in [z-h, z+h] resolves to it.
    expect(at(12.2, FACTORS, 64)).toBe(64);
    expect(at(12.3, FACTORS, 64)).toBe(16);
    expect(at(12.2, FACTORS, null)).toBe(16);

    expect(vizgridCellCssPx(64, 9)).toBeCloseTo(2.33, 2);
    expect(vizgridCellCssPx(1, 16)).toBeCloseTo(4.66, 2);
  });
});

describe('footprint parity', () => {
  it('footprint parity', () => {
    // The pitch is held equal by the fixture, bitwise.
    expect(LATTICE_PITCH_DEG).toBe(fixture.lattice.pitch_deg);

    for (const fp of fixture.footprints) {
      const [minx, miny, maxx, maxy] = fp.bounds;
      const win = footprintB(minx, miny, maxx, maxy);
      expect([win.row0, win.col0, win.row1, win.col1]).toEqual(fp.window);
    }

    // The three source mirrors, each with a one-sided perturbation control.
    const pyTier = readRepo('app/tier_contract.py');
    const pyVizgrid = readRepo('app/core/vizgrid.py');
    const snapPy = pyInt(pyTier, 'FOOTPRINT_SNAP_FACTOR');
    const tolPy = pyFloat(pyTier, 'EDGE_TOL_PX');
    const chunkPy = pyInt(pyVizgrid, 'CHUNK');
    expect(FOOTPRINT_SNAP_FACTOR).toBe(snapPy);
    expect(EDGE_TOL_PX).toBe(tolPy);
    expect(VIZGRID_CHUNK).toBe(chunkPy);
    expect(FOOTPRINT_SNAP_FACTOR + 1).not.toBe(snapPy);
    expect(EDGE_TOL_PX * 10).not.toBe(tolPy);
    expect(VIZGRID_CHUNK + 1).not.toBe(chunkPy);
  });
});
