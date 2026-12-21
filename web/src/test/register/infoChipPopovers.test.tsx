// SPDX-License-Identifier: Apache-2.0

/**
 * Info registry wiring must cover every chip
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../../api/endpoints', () => ({
  getPost2020: vi.fn(),
  getLocationDetail: vi.fn(),
  updateLocation: vi.fn(),
  getExportUrl: vi.fn(() => ''),
  getLocationExportUrl: vi.fn(() => ''),
  getCaptureReadinessConfig: vi.fn(() => Promise.reject(new Error('unmocked getCaptureReadinessConfig'))),
}));
vi.mock('../../components/MapView', () => ({ default: () => null }));

import { getPost2020, getLocationDetail } from '../../api/endpoints';
import PostTab from '../../components/PostTab';
import LocationDetailDrawer from '../../components/LocationDetailDrawer';
import FormatToggle from '../../components/FormatToggle';
import AlertsWindowChip from '../../components/AlertsWindowChip';
import { INFO_REGISTRY } from '../../lib/infoRegistry';
import i18n from '../../lib/i18n';
import type { Post2020Response, Post2020Row, LocationDetail } from '../../types/results';

const mkPostRow = (overrides: Partial<Post2020Row> = {}): Post2020Row => ({
  location_id: 1,
  name: 'Alpha',
  load_order: 1,
  status: 'ok',
  error: null,
  wire_state: 'Complete',
  centroid_lat: 0,
  centroid_lon: 0,
  total_area_ha: 100,
  sbtn_area_ha: 50,
  jrc_area_ha: 50,
  sbtn_loss_ha: 1,
  jrc_loss_ha: 2,
  sbtn_loss_by_year: { 2021: 1, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  jrc_loss_by_year: { 2021: 2, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  driver_perm_agric_ha: 1,
  driver_hard_commod_ha: 0,
  driver_shift_cult_ha: 0,
  driver_logging_ha: 0,
  driver_wildfire_ha: 0,
  driver_settle_infra_ha: 0,
  driver_other_nat_ha: 0,
  dominant_driver: 'Permanent agriculture · 100%',
  dominant_share: 1,
  is_mixed: false,
  is_none: false,
  sbtn_flag: true,
  jrc_flag: true,
  ...overrides,
});

const mkPostResp = (): Post2020Response => ({
  list_id: 'test-list',
  rows: [mkPostRow({ location_id: 1, name: 'Alpha' }), mkPostRow({ location_id: 2, name: 'Beta' })],
  aggregate: mkPostRow({ location_id: -1, name: 'All locations' }),
});

const mkDetail = (): LocationDetail => ({
  location_id: 1,
  name: 'Alpha',
  annotation: null,
  total_area_ha: 100,
  centroid_lat: 0,
  centroid_lon: 0,
  post2020_wire_state: 'Complete',
  alerts_wire_state: 'Complete',
  loss_by_year_sbtn: { 2021: 3, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  loss_by_year_jrc: { 2021: 1, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  drivers: {
    perm_agric: 6,
    hard_commod: 0,
    shift_cult: 0,
    logging: 4,
    wildfire: 0,
    settle_infra: 0,
    other_nat: 0,
  },
  dominant_driver: 'Permanent agriculture · 60%',
  alert_area_ha: 0,
  sbtn_alert_area_ha: 0,
  jrc_alert_area_ha: 0,
  window_start: '2026-01-01',
  window_end: '2026-06-30',
});

describe('info chips are wired to real popovers', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.setItem('lucanalytics.driversExpanded', 'true');
  });

  afterEach(() => {
    localStorage.removeItem('lucanalytics.driversExpanded');
  });

  it('every registry key has non-empty body copy', () => {
    const entries = Object.entries(INFO_REGISTRY);
    expect(entries.length).toBeGreaterThan(0);

    for (const [key, entry] of entries) {
      if (key.startsWith('driver_')) {
        // Driver copy lives only in the locale catalog, never inline here.
        // The equivalent guard is that the catalog resolves a non-empty description.
        const description = i18n.t(`drivers.${key.slice('driver_'.length)}.description`, {
          ns: 'common',
          lng: 'en',
          defaultValue: '',
        });
        expect(String(description).trim().length).toBeGreaterThan(0);
        continue;
      }
      expect(entry.bodyKeys.length).toBeGreaterThan(0);
      for (const paragraph of entry.bodyKeys.map((k) => String(i18n.t(k, { ns: "common", lng: "en" })))) {
        expect(paragraph.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('PostTab header chips open popovers', async () => {
    vi.mocked(getPost2020).mockResolvedValue(mkPostResp());

    render(<PostTab
        listId="test-list"
        analyses={['alerts']}
        lossYears={[2021, 2022, 2023, 2024, 2025]}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />);
    await screen.findByText('Alpha');

    const badges = document.querySelectorAll('.info-chip-badge');
    expect(badges.length).toBeGreaterThanOrEqual(3);

    fireEvent.click(badges[0]);
    const popover = document.querySelector('.info-chip-popover');
    expect(popover).toBeTruthy();
    expect((popover?.textContent ?? '').trim().length).toBeGreaterThan(0);
  });

  it('clicking a header info badge does not set sort state', async () => {
    vi.mocked(getPost2020).mockResolvedValue(mkPostResp());

    render(<PostTab
        listId="test-list"
        analyses={['alerts']}
        lossYears={[2021, 2022, 2023, 2024, 2025]}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />);
    await screen.findByText('Alpha');

    const sbtnHeader = screen.getByRole('columnheader', { name: /SBTN/i });
    const badge = sbtnHeader.querySelector('.info-chip-badge');
    expect(badge).toBeTruthy();

    const sortedHeaderIndicators = () =>
      Array.from(screen.getAllByRole('columnheader'))
        .map((el, index) => {
          const text = (el.textContent ?? '').trim();
          const m = text.match(/(🔼|🔽)/);
          if (!m) return null;
          const direction = m[1];
          const label = text.replace(/[🔼🔽]/g, '').trim();
          return `${index}:${label}:${direction}`;
        })
        .filter((v): v is string => v != null);

    const beforeSortHeaders = sortedHeaderIndicators();

    fireEvent.click(badge as Element);

    const afterSortHeaders = sortedHeaderIndicators();
    expect(afterSortHeaders).toEqual(beforeSortHeaders);
  });

  it('drawer chips open popovers', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue(mkDetail());

    render(
      <LocationDetailDrawer
        listId="test"
        locationId={1}
        isOpen
        analyses={['alerts']}
        onClose={() => {}}
      />,
    );

    await screen.findByText('Drivers of Tree Cover Loss 2001–2025');

    const badges = document.querySelectorAll('.info-chip-badge');
    expect(badges.length).toBeGreaterThanOrEqual(5);

    fireEvent.click(badges[0]);
    expect(document.querySelector('.info-chip-popover')).toBeTruthy();
  });

  it('% OF LOCATION has an info popover', () => {
    render(<FormatToggle value="pct" onChange={() => {}} />);

    const badge = document.querySelector('.info-chip-badge');
    expect(badge).toBeTruthy();

    fireEvent.click(badge as Element);
    expect(document.querySelector('.info-chip-popover')).toBeTruthy();
  });

  it('null-window Alerts chip still opens a popover', () => {
    render(<AlertsWindowChip window={null} />);

    const badge = document.querySelector('.info-chip-badge');
    expect(badge).toBeTruthy();

    fireEvent.click(badge as Element);
    expect(document.querySelector('.info-chip-popover')).toBeTruthy();
  });

  it('non-null Alerts window chip keeps existing info-bubble popover', () => {
    render(
      <AlertsWindowChip
        window={{
          start_date: '2026-01-01',
          start_mode: 'auto',
          end_date: '2026-06-30',
          end_mode: 'auto',
          floor: '2026-01-01',
          stamp: '2026-06-30',
          stamp_source: 'declared',
        }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /alerts/i }));
    expect(document.querySelector('.info-bubble')).toBeTruthy();
    expect(screen.getByText(/latest date in the alerts data/i)).toBeTruthy();
  });
});

export {};
