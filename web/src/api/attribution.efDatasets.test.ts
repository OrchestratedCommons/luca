// SPDX-License-Identifier: Apache-2.0
//
// The offline 'ef' attribution fallback cites the tree cover loss dataset (and never JRC/SBTN); other analyses keep
// the shared datasets line.
import { describe, expect, it } from 'vitest';
import { fallbackAttributionEntries, type AttributionAnalysis } from './attribution';

const day = new Date('2026-11-12T00:00:00Z');
const text = (a: Parameters<typeof fallbackAttributionEntries>[1]) => fallbackAttributionEntries(day, a).map((e) => e.text).join('\n');

describe('offline EF attribution fallback datasets line', () => {
  it('cites tree cover loss with the full-citations tail, and no JRC/SBTN', () => {
    const t = text('ef');
    expect(t).toMatch(/Tree cover loss \(Hansen/);
    expect(t).toContain('Full citations: DATA-ATTRIBUTION.md');
    expect(t).not.toMatch(/JRC|SBTN/);
    expect(t).toContain('Emissions data');
  });
  it('other analyses keep the shared datasets line', () => {
    expect(text('detail')).toMatch(/JRC/);
    expect(text('detail_ef')).toMatch(/JRC/);
  });
});

// Same datasets everywhere. This line is a copy of the server's ANALYSIS_DATASETS (app/results/attribution.py);
// tests/results/test_attribution.py reads it and fails when the two differ. The offline fallback names datasets in
// prose, so each key is found by a word of its name.
const analysisDatasets: Record<string, string[]> = {"post2020": ["tcl", "sbtn", "jrc", "drivers"], "alerts": ["alerts", "sbtn", "jrc"], "detail": ["tcl", "sbtn", "jrc", "drivers", "alerts"], "ef": ["tcl", "emissions"], "detail_ef": ["tcl", "sbtn", "jrc", "drivers", "alerts", "emissions"]};
const MARKERS: Record<string, RegExp> = {
  tcl: /Tree cover loss/,
  sbtn: /SBTN/,
  jrc: /JRC/,
  drivers: /Drivers of Forest Loss/,
  alerts: /Integrated Disturbance Alerts/,
  emissions: /Emissions data/,
};
// KNOWN DIVERGENCE, recorded for the pre-public ticket: post2020 and alerts fall back to the shared datasets line, so
// offline they name more datasets than they read (never fewer). A change in either direction fails this test.
const KNOWN_EXTRA: Record<string, string[]> = { post2020: ['alerts'], alerts: ['tcl', 'drivers'] };

describe('offline PDF fallback credits the datasets of the server list', () => {
  it('has a marker for every dataset the server lists', () => {
    expect(Object.keys(MARKERS).sort()).toEqual([...new Set(Object.values(analysisDatasets).flat())].sort());
  });
  for (const [analysis, keys] of Object.entries(analysisDatasets)) {
    it(`${analysis}: the fallback names the server's datasets`, () => {
      const t = text(analysis as AttributionAnalysis);
      const named = Object.keys(MARKERS).filter((k) => MARKERS[k].test(t));
      expect(named.sort()).toEqual([...keys, ...(KNOWN_EXTRA[analysis] ?? [])].sort());
    });
  }
});
