// SPDX-License-Identifier: Apache-2.0
//
// Client decode parity and the state-2 naming rule. The fixture is written by
// tests/core/test_vizgrid_wire_fixture.py; these tests prove the TS decoder equals it word for word and
// decodes the transport. State 2 is never named with a polarity word.

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import fixture from '../../../tests/fixtures/vizgrid_wire_v1.json';
import {
  Drawn,
  VizCellState,
  VizWireError,
  cellReadout,
  decodeChunk,
  decodeWireWords,
  rasterWords,
  VIZGRID_CHUNK,
  type CellReadout,
} from './vizgridWire';

const WEB_ROOT = process.cwd();
const REPO_ROOT = resolve(WEB_ROOT, '..');

type FixtureChunk = (typeof fixture.chunks)[number];

function allWords(factor: number) {
  const words = new Uint16Array(65536);
  for (let i = 0; i < 65536; i++) words[i] = i;
  return decodeWireWords(words, factor);
}

function knownList(factor: number): number[][] {
  return fixture.known_words[String(factor) as '1' | '8'];
}

describe('client decode parity', () => {
  it('word parity', () => {
    for (const factor of [1, 8]) {
      const dec = allWords(factor);
      const expected = new Map<number, number[]>();
      for (const row of knownList(factor)) expected.set(row[0], row);
      const bad: string[] = [];
      for (let w = 0; w < 65536 && bad.length <= 5; w++) {
        const e = expected.get(w);
        if (e) {
          if (
            dec.known[w] !== 1 ||
            dec.state[w] !== e[1] ||
            dec.highest[w] !== e[2] ||
            dec.coverage[w] !== e[3] ||
            dec.drawn[w] !== e[4]
          ) {
            bad.push(`f${factor} word ${w}: got ${dec.state[w]}/${dec.highest[w]}/${dec.coverage[w]}/${dec.drawn[w]}`);
          }
        } else if (
          dec.known[w] !== 0 ||
          dec.drawn[w] !== Drawn.GRAY ||
          dec.state[w] !== 0 ||
          dec.highest[w] !== 0 ||
          dec.coverage[w] !== 0
        ) {
          bad.push(`f${factor} word ${w}: unknown word not GRAY/zeroed`);
        }
      }
      expect(bad).toEqual([]);
      expect(expected.size).toBe(factor === 1 ? 5 : 803);
    }
  });

  it('transport and window', () => {
    for (const ch of fixture.chunks as FixtureChunk[]) {
      const words = rasterWords(ch.raster, ch.h, ch.w);
      expect(Array.from(words)).toEqual(ch.words);
      const dec = decodeChunk(ch);
      const expected = decodeWireWords(Uint16Array.from(ch.words), ch.factor);
      expect(Array.from(dec.state)).toEqual(Array.from(expected.state));
      expect(Array.from(dec.highest)).toEqual(Array.from(expected.highest));
      expect(Array.from(dec.coverage)).toEqual(Array.from(expected.coverage));
      expect(Array.from(dec.known)).toEqual(Array.from(expected.known));
      expect(Array.from(dec.drawn)).toEqual(Array.from(expected.drawn));
      expect(dec.factor).toBe(ch.factor);
      expect(dec.R).toBe(ch.R);
      expect(dec.C).toBe(ch.C);
      expect(dec.row0).toBe(ch.row0);
      expect(dec.col0).toBe(ch.col0);
    }

    const base = fixture.chunks[0] as FixtureChunk;
    const badWindow = { ...base, row0: (base.R + 1) * VIZGRID_CHUNK - base.h + 1 };
    expect(() => decodeChunk(badWindow)).toThrow(VizWireError);
    expect(() => rasterWords(base.raster, base.h + 1, base.w)).toThrow(VizWireError);
    expect(() => decodeWireWords(new Uint16Array([0]), 0)).toThrow(VizWireError);
  });

  it('readout', () => {
    const coarse = decodeChunk(fixture.chunks[1] as FixtureChunk);
    const native = decodeChunk(fixture.chunks[0] as FixtureChunk);
    // Look the readout up by layer id, never by a positional index into a
    // hardcoded order: the iteration order is `GRID_LAYER_IDS` alone.
    const byId = (r: { layers: CellReadout[] }, id: string): CellReadout => {
      const found = r.layers.find((l) => l.layer === id);
      expect(found, `readout for ${id}`).toBeDefined();
      return found as CellReadout;
    };

    const cov37 = cellReadout({ tcl: [coarse] }, 8, 512, 512, { tcl: true });
    expect(byId(cov37, 'tcl').coveragePct).toBe(37);
    expect(byId(cov37, 'tcl').notCalculated).toBe(false);

    const cov0 = cellReadout({ tcl: [coarse] }, 8, 512, 513, { tcl: true });
    expect(byId(cov0, 'tcl').notCalculated).toBe(true);

    const recheck = cellReadout({ tcl: [coarse] }, 8, 512, 514, { tcl: true });
    expect(byId(recheck, 'tcl').rechecking).toBe(true);

    const band2 = cellReadout({ tcl: [coarse] }, 8, 513, 512, { tcl: true });
    expect(byId(band2, 'tcl').densityBand).toBe(2);

    const highest = cellReadout({ alerts: [native] }, 1, 512, 512, { alerts: true });
    expect(byId(highest, 'alerts').densityBand).toBeNull();
    expect(byId(highest, 'alerts').coveragePct).toBeNull();
    expect(byId(highest, 'alerts').highestPresent).toBe(true);

    const none = cellReadout({ tcl: [coarse] }, 8, 9999, 9999, { tcl: true });
    expect(none.composite).toBeNull();
  });

  it('state 2 is NEUTRAL', () => {
    expect(VizCellState.NEUTRAL).toBe(2);
    // Scoped sweep: no name for state 2 anywhere the state-2 decision is
    // made or painted (the decoder, the paint rules and the component) and in the
    // vizgrid test files. "negative control" test titles are allowed; anything
    // else that pairs a polarity word with state 2 is not.
    //
    // The sweep reads the working-tree files directly (never `git ls-files` /
    // `git grep`), so its result is a property of the code and not of the git index:
    // an uncommitted or newly added file is still swept.
    const files = [
      'web/src/lib/vizgridWire.ts',
      'web/src/lib/compositeGrid.ts',
      'web/src/components/MapLayers.tsx',
      'web/src/lib/vizgridWire.test.ts',
      'web/src/lib/renderBands.vizgrid.test.ts',
      'web/src/lib/compositeGrid.vizgrid.test.ts',
      'web/src/lib/palette.vizgrid.test.ts',
      'web/src/components/MapLayers.vizgrid.test.tsx',
      'web/src/lib/vizgrid.browser.test.tsx',
    ];
    const hits: string[] = [];
    for (const f of files) {
      const abs = resolve(REPO_ROOT, f);
      expect(existsSync(abs), `swept file exists: ${f}`).toBe(true);
      readFileSync(abs, 'utf-8')
        .split('\n')
        .forEach((line, i) => {
          if (/negative/i.test(line)) hits.push(`${f}:${i + 1}:${line}`);
        });
    }
    for (const line of hits) {
      if (line.toLowerCase().includes('negative control')) continue;
      // A generic word ("non-negative integers") is not a polarity name; a line that
      // pairs such a word with the neutral state is.
      const namesState2 = /state\s*2|NEUTRAL|cell state/i.test(line);
      expect(namesState2, `a polarity word may not name state 2: ${line}`).toBe(false);
    }
  });
});
