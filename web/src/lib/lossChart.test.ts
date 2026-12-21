// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';
import {
  assembleLossBars,
  lossBarsMax,
  assembleDriverPie,
  DRIVER_COLORS,
  GNW_DRIVER_GROUPS,
} from './lossChart';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('assembleLossBars', () => {
  it('returns 5 entries in ascending order matching canonical years', () => {
    const sbtn = { 2021: 1.5, 2022: 2.5, 2023: 3.5, 2024: 4.5, 2025: 5.5 };
    const jrc = { 2021: 1, 2022: 2, 2023: 3, 2024: 4, 2025: 5 };
    const bars = assembleLossBars(sbtn, jrc);

    expect(bars).toHaveLength(5);
    expect(bars[0]).toEqual({ year: 2021, sbtn: 1.5, jrc: 1 });
    expect(bars[4]).toEqual({ year: 2025, sbtn: 5.5, jrc: 5 });
  });

  it('defaults a missing year key in one series to 0', () => {
    const sbtn = { 2021: 1.5, 2023: 3.5 };
    const jrc = { 2022: 2, 2023: 3 };
    const bars = assembleLossBars(sbtn, jrc);

    expect(bars).toHaveLength(5);
    expect(bars[0]).toEqual({ year: 2021, sbtn: 1.5, jrc: 0 });
    expect(bars[1]).toEqual({ year: 2022, sbtn: 0, jrc: 2 });
    expect(bars[2]).toEqual({ year: 2023, sbtn: 3.5, jrc: 3 });
    expect(bars[3]).toEqual({ year: 2024, sbtn: 0, jrc: 0 });
    expect(bars[4]).toEqual({ year: 2025, sbtn: 0, jrc: 0 });
  });

  it('handles empty/null series gracefully', () => {
    const bars = assembleLossBars(null, undefined);
    expect(bars).toHaveLength(5);
    expect(bars.every(b => b.sbtn === 0 && b.jrc === 0)).toBe(true);
  });
});

describe('lossBarsMax', () => {
  it('returns the max across both series', () => {
    const bars = [
      { year: 2021, sbtn: 1.5, jrc: 10 },
      { year: 2022, sbtn: 12.5, jrc: 2 },
    ];
    expect(lossBarsMax(bars)).toBe(12.5);
  });

  it('returns 1 when all values are 0 to avoid divide-by-zero', () => {
    const bars = [
      { year: 2021, sbtn: 0, jrc: 0 },
      { year: 2022, sbtn: 0, jrc: 0 },
    ];
    expect(lossBarsMax(bars)).toBe(1);
  });
});

describe('GNW_DRIVER_GROUPS', () => {
  it('exposes stable groupKey discriminators for i18n wiring', () => {
    expect(GNW_DRIVER_GROUPS.map((group) => group.groupKey)).toEqual(['temporary', 'deforestation']);
  });
});

describe('assembleDriverPie', () => {
  it('driver colors mirror tokens.css --luc-driver-* values exactly (anti-drift golden)', () => {
    const css = readFileSync(resolve(__dirname, '../styles/tokens.css'), 'utf-8');
    const tokenFor = (name: string) => {
      const m = css.match(new RegExp(`--${name}\\s*:\\s*(#[0-9a-fA-F]{6})`));
      expect(m).toBeTruthy();
      return m![1].toLowerCase();
    };

    expect(DRIVER_COLORS.perm_agric.toLowerCase()).toBe(tokenFor('luc-driver-perm-agric'));
    expect(DRIVER_COLORS.hard_commod.toLowerCase()).toBe(tokenFor('luc-driver-hard-commod'));
    expect(DRIVER_COLORS.shift_cult.toLowerCase()).toBe(tokenFor('luc-driver-shift-cult'));
    expect(DRIVER_COLORS.logging.toLowerCase()).toBe(tokenFor('luc-driver-logging'));
    expect(DRIVER_COLORS.wildfire.toLowerCase()).toBe(tokenFor('luc-driver-wildfire'));
    expect(DRIVER_COLORS.settle_infra.toLowerCase()).toBe(tokenFor('luc-driver-settle-infra'));
    expect(DRIVER_COLORS.other_nat.toLowerCase()).toBe(tokenFor('luc-driver-other-nat'));
  });

  it('returns [] for empty / all-zero drivers', () => {
    const drivers = {
      perm_agric: 0,
      hard_commod: 0,
      shift_cult: 0,
    };
    expect(assembleDriverPie(drivers)).toEqual([]);
    expect(assembleDriverPie(null)).toEqual([]);
  });

  it('skips zero-value drivers', () => {
    const drivers = {
      perm_agric: 10,
      hard_commod: 0,
      shift_cult: 5,
    };
    const slices = assembleDriverPie(drivers);
    expect(slices).toHaveLength(2);
    expect(slices.map(s => s.key)).toEqual(['perm_agric', 'shift_cult']);
  });

  it('asserts that slice pct sums to 100 within tiny epsilon', () => {
    const drivers = {
      perm_agric: 12.3,
      hard_commod: 4.56,
      shift_cult: 7.89,
      logging: 1.12,
    };
    const slices = assembleDriverPie(drivers);
    const sumPct = slices.reduce((sum, s) => sum + s.pct, 0);
    expect(Math.abs(sumPct - 100)).toBeLessThan(1e-6);
  });

  it('preserves slice order matching DRIVER_KEYS', () => {
    const drivers = {
      logging: 5,
      perm_agric: 10,
      shift_cult: 5,
    };
    // Expected key order in DRIVER_KEYS: perm_agric, shift_cult, logging
    const slices = assembleDriverPie(drivers);
    expect(slices.map(s => s.key)).toEqual(['perm_agric', 'shift_cult', 'logging']);
  });

  it('handles single 100% driver with exactly 1 slice and path starting with M50,0', () => {
    const drivers = {
      perm_agric: 10,
      hard_commod: 0,
    };
    const slices = assembleDriverPie(drivers);
    expect(slices).toHaveLength(1);
    expect(slices[0].pct).toBe(100);
    expect(slices[0].path).toBe('M50,0 A50,50 0 1 1 49.99,0 Z');
  });

  it('generates non-empty string paths starting with M', () => {
    const drivers = {
      perm_agric: 10,
      shift_cult: 10,
    };
    const slices = assembleDriverPie(drivers);
    expect(slices).toHaveLength(2);
    expect(slices[0].path.startsWith('M')).toBe(true);
    expect(slices[1].path.startsWith('M')).toBe(true);
  });

  it('matches appropriate DRIVER_COLORS and DRIVER_LABELS', () => {
    const drivers = {
      perm_agric: 10,
    };
    const slices = assembleDriverPie(drivers, { perm_agric: "Permanent agriculture" });
    expect(slices[0].color).toBe(DRIVER_COLORS.perm_agric);
    expect(slices[0].label).toBe("Permanent agriculture");

    const slicesFallback = assembleDriverPie(drivers);
    expect(slicesFallback[0].color).toBe(DRIVER_COLORS.perm_agric);
    expect(slicesFallback[0].label).toBe("perm_agric");
  });
});
