// SPDX-License-Identifier: Apache-2.0

import { getLossYears } from './lossConfig';
import { DRIVER_KEYS } from './drivers';

export interface LossYearBar {
  year: number;
  sbtn: number;
  jrc: number;
}

/** Assemble per-year SBTN/JRC pairs across the canonical year pool.
 *  Missing years default to 0. Years are always the full canonical pool, sorted asc,
 *  so the chart and grid share stable columns even if the API omits a zero year. */
export function assembleLossBars(
  sbtnByYear: Record<number, number> | undefined | null,
  jrcByYear: Record<number, number> | undefined | null,
): LossYearBar[] {
  return getLossYears().map(year => ({
    year,
    sbtn: sbtnByYear?.[year] ?? 0,
    jrc: jrcByYear?.[year] ?? 0,
  }));
}

/** Max value across both series (>= 1 to avoid divide-by-zero when all loss is 0). */
export function lossBarsMax(bars: LossYearBar[]): number {
  return Math.max(1, ...bars.flatMap(b => [b.sbtn, b.jrc]));
}

export interface PieSlice {
  key: string;
  label: string;
  value: number;      // hectares
  pct: number;        // 0..100
  color: string;
  path: string;       // SVG path 'd' for viewBox 0 0 100 100, r=50 centered (50,50)
}

/**
 * Canonical app-wide driver-class render map.
 * Mirrors web/src/styles/tokens.css --luc-driver-* values exactly (anti-drift locked in tests).
 * Exact hex values are approximations pending final design values.
 */
export const DRIVER_COLORS: Record<string, string> = {
  perm_agric: '#e8710a',
  hard_commod: '#d93025',
  shift_cult: '#f9ab00',
  logging: '#1a73e8',
  wildfire: '#c5221f',
  settle_infra: '#5f6368',
  other_nat: '#188038',
};

export interface DriverGroup {
  groupKey: 'temporary' | 'deforestation';
  /**
   * Key in the `lists` namespace — the ns is fixed by LocationDetailDrawer's
   * useTranslation('lists'). The group heading lives once, in the catalog.
   */
  titleKey: 'drawer.driverGroup.temporary' | 'drawer.driverGroup.deforestation';
  keys: string[];
}

/** Legend grouping (display-only); canonical DRIVER_KEYS order remains unchanged. */
export const GNW_DRIVER_GROUPS: readonly DriverGroup[] = [
  {
    groupKey: 'temporary',
    titleKey: 'drawer.driverGroup.temporary',
    keys: ['logging', 'shift_cult', 'wildfire', 'other_nat'],
  },
  {
    groupKey: 'deforestation',
    titleKey: 'drawer.driverGroup.deforestation',
    keys: ['settle_infra', 'hard_commod', 'perm_agric'],
  },
];

/** Polar point on the r=50 circle centered at (50,50); angle 0 = top, clockwise. */
function polar(angleDeg: number): [number, number] {
  const a = (angleDeg - 90) * Math.PI / 180;
  return [50 + 50 * Math.cos(a), 50 + 50 * Math.sin(a)];
}

/** Build pie slices for drivers. Only non-zero drivers get slices. pct is share of total.
 *  Returns [] when total is 0 (caller renders an empty-state note). */
export function assembleDriverPie(
  drivers: Record<string, number> | undefined | null,
  labels: Record<string, string> = {},
): PieSlice[] {
  if (!drivers) return [];
  const total = DRIVER_KEYS.reduce((s, k) => s + (drivers?.[k] ?? 0), 0);
  if (total <= 0) return [];
  let acc = 0;
  const slices: PieSlice[] = [];
  for (const key of DRIVER_KEYS) {
    const value = drivers?.[key] ?? 0;
    if (value <= 0) continue;
    const frac = value / total;
    const start = acc * 360;
    const end = (acc + frac) * 360;
    acc += frac;
    const [x1, y1] = polar(start);
    const [x2, y2] = polar(end);
    const largeArc = frac > 0.5 ? 1 : 0;
    // so draw a near-full sweep. Uniform render loop; no <circle> branch.
    const path = frac >= 0.999999
      ? 'M50,0 A50,50 0 1 1 49.99,0 Z'
      : `M50,50 L${x1.toFixed(3)},${y1.toFixed(3)} A50,50 0 ${largeArc} 1 ${x2.toFixed(3)},${y2.toFixed(3)} Z`;
    slices.push({ key, label: labels[key] ?? key, value, pct: frac * 100, color: DRIVER_COLORS[key], path });
  }
  return slices;
}
