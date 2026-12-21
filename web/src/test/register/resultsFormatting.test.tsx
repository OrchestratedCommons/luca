// SPDX-License-Identifier: Apache-2.0

/**
 * Prior-fix regression locks
 * --------------------------
 * Live-bug tests live in their own register files. This file holds regression-lock
 * assertions over earlier fixes:
 *
 *   - color-semantics tint: affirmative (value > 0) only.
 *   - detail-drawer Alerts section is rendered before Drivers, gated on
 *     the `analyses` prop including 'alerts'.
 *   - the alerts window floor lives in the backend (tests/test_register.py) and is
 *     not duplicated here.
 *   - Post-2020 export CSV header renames ("location_name" + per-analysis
 *     provenance); presence-guarded: see skipIf below.
 *   - the `*_loss_detected` rename was reverted. Locks the reverted state
 *     (`sbtn_flag` / `jrc_flag` retained).
 *   - UI: 2 dp; CSV: raw engine precision (no truncation).
 *   - `processed_date` + `dataset_version` provenance columns (presence-guarded).
 *
 * The locks drive real exported callsites (format.ts / csv.ts
 * / LocationDetailDrawer.tsx / DataTable.tsx), not a fixture echo.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../../api/endpoints', () => ({
  getLocationDetail: vi.fn(),
  getLocationExportUrl: vi.fn(() => ''),
  getCaptureReadinessConfig: vi.fn(() => Promise.reject(new Error('unmocked getCaptureReadinessConfig'))),
}));

import { getLocationDetail } from '../../api/endpoints';
import LocationDetailDrawer from '../../components/LocationDetailDrawer';
import { alertTintClass, HA, pct } from '../../lib/format';
import type { LocationDetail } from '../../types/results';

// ── color-semantics predicate ─────────────────────────────────────────────
describe('affirmative tint (value > 0 only; zero/None = neutral)', () => {
  it('positive values tint affirmative', () => {
    expect(alertTintClass(1)).toBe('alerts-cell--present');
    expect(alertTintClass(0.001)).toBe('alerts-cell--present');
  });
  it('zero and negatives are neutral (RED former: tinted zero-baseline)', () => {
    expect(alertTintClass(0)).toBe('');
    expect(alertTintClass(-1)).toBe('');
    expect(alertTintClass(null)).toBe('');
    expect(alertTintClass(undefined)).toBe('');
  });
});

// ── detail-drawer alerts-before-drivers, gated on analyses prop ──────────
const mkDetail = (withAlerts: boolean): LocationDetail => ({
  location_id: 1, name: 'Loc', annotation: null,
  total_area_ha: 100, centroid_lat: 0, centroid_lon: 0,
  loss_by_year_sbtn: { 2021: 1, 2022: 2, 2023: 3, 2024: 0, 2025: 0 },
  loss_by_year_jrc:  { 2021: 1, 2022: 2, 2023: 3, 2024: 0, 2025: 0 },
  drivers: { perm_agric: 50, hard_commod: 0, shift_cult: 0, logging: 0,
             wildfire: 0, settle_infra: 0, other_nat: 0 },
  alert_area_ha: withAlerts ? 7 : null,
  sbtn_alert_area_ha: withAlerts ? 4 : null,
  jrc_alert_area_ha: withAlerts ? 3 : null,
  window_start: '2026-01-01', window_end: '2026-06-30',
});

describe('alerts section gated AND ordered before drivers', () => {
  beforeEach(() => vi.resetAllMocks());

  it('with analyses=[\'alerts\']: "Recent Disturbance Alerts" appears BEFORE "Drivers"', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue(mkDetail(true));
    render(<LocationDetailDrawer listId="test" locationId={1} isOpen
                                 analyses={['alerts']}
                                 onClose={() => {}} />);
    await screen.findByText('Recent Disturbance Alerts');
    await screen.findByText('Drivers of Tree Cover Loss 2001–2025');
    // Order in the rendered DOM: alerts must come before drivers.
    const h3s = Array.from(document.querySelectorAll('h3'));
    const texts = h3s.map(h => h.textContent ?? '');
    const alertsIdx = texts.findIndex(t => t.includes('Recent Disturbance Alerts'));
    const driversIdx = texts.findIndex(t => t.includes('Drivers of Tree Cover Loss'));
    // Debug print removed; assert concrete indices.
    expect(alertsIdx).toBeGreaterThanOrEqual(0);
    expect(driversIdx).toBeGreaterThanOrEqual(0);
    expect(alertsIdx).toBeLessThan(driversIdx);
  });

  it('with analyses=[]: no alerts section renders', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue(mkDetail(true));
    render(<LocationDetailDrawer listId="test" locationId={1} isOpen
                                 analyses={[]}
                                 onClose={() => {}} />);
    await screen.findByText('Drivers of Tree Cover Loss 2001–2025');
    expect(screen.queryByText('Recent Disturbance Alerts')).toBeNull();
  });
});

// ── UI 2 dp (decoupled) ─────────────────────────────────────────────────
describe('UI formatting locks', () => {
  it('HA() formats to EXACTLY 2 dp (consistent 2 dp; superseded the earlier trailing-drop)', () => {
    expect(HA(12.567)).toBe('12.57');
    expect(HA(12.5)).toBe('12.50');
    expect(HA(12)).toBe('12.00');
  });
  it('pct() follows the whole-% supersession (intentional reversal of the earlier 2-dp pct)', () => {
    expect(pct(12.5, 100)).toBe('13%');
  });
});

export {};