// SPDX-License-Identifier: Apache-2.0
//
// The legend snapshot carries the group it was captured for: Post is today's snapshot; EF carries the year bar's
// inputs and the range line, has no Post lines, and (built from the EF registry) no JRC/SBTN row.
import { describe, expect, it } from 'vitest';
import { buildLegendSnapshot, formatEfRange, type MapKeyLiveState } from './pdfLegend';
import { groupRegistry } from './mapGroups';

const stateFor = (group: 'post2020_alerts' | 'ef'): MapKeyLiveState => {
  const layers = groupRegistry(group, 'production');
  return {
    layers,
    visible: Object.fromEntries(layers.map((l) => [l.id, true])),
    opacity: {},
    color: {},
    readSubPixelPresenceDisclosed: () => false,
  };
};
const EF = { years: [2006, 2007, 2008, 2009, 2010], anchor: 'absolute' as const };
const RANGES = { lossYears: [2021, 2022, 2023], alertRange: { start: '2024-02-01', end: '2024-02-29' } };

describe('the legend snapshot carries its group', () => {
  it('absent group is post2020_alerts, with today\'s lines and no ef fields', () => {
    const snap = buildLegendSnapshot(stateFor('post2020_alerts'), RANGES)!;
    expect(snap.group).toBe('post2020_alerts');
    expect(snap.ef).toBeUndefined();
    expect(snap.efRangeLine).toBeNull();
    expect(snap.lossYearsLine).toBe('2021–2023');
    expect(snap.alertRangeLine).toBe('2024-02-01 -> 2024-02-29');
  });

  it('ef: group, year-bar inputs and the ASCII-hyphen range line; the Post lines are null', () => {
    const snap = buildLegendSnapshot(stateFor('ef'), { ...RANGES, group: 'ef', ef: EF })!;
    expect(snap.group).toBe('ef');
    expect(snap.ef).toEqual(EF);
    expect(snap.efRangeLine).toBe('2006-2010');
    expect(snap.lossYearsLine).toBeNull();
    expect(snap.alertRangeLine).toBeNull();
  });

  it('an EF snapshot built from the EF registry has no JRC/SBTN row', () => {
    const snap = buildLegendSnapshot(stateFor('ef'), { group: 'ef', ef: EF })!;
    expect(snap.rows.length).toBeGreaterThan(0);
    expect(snap.rows.map((r) => r.labelKey).join(' ')).not.toMatch(/Jrc|Sbtn/);
  });

  it('formatEfRange: ascii hyphen, single year, none', () => {
    expect(formatEfRange([2025, 2006, 2007])).toBe('2006-2025');
    expect(formatEfRange([2020])).toBe('2020');
    expect(formatEfRange([])).toBeNull();
  });
});
