// SPDX-License-Identifier: Apache-2.0

/**
 * Controlled vocabulary, rendered-output assertions.
 *
 * - driver categories render in the active language on every surface that shows them
 * - the dominant-driver line (all four composed forms) + the 7 per-driver info-chips
 * - no behaviour change across languages (enum-key sequence, ordering, numeric shares)
 * - analysis-tag badges render localized
 * - the provisional / Research-validation-pending marker renders in non-EN, not in EN
 *
 * Every assertion below reads the rendered DOM. None of them reads the catalog to decide
 * what "correct" is: the expected strings are resolved from i18n independently and then
 * looked for in the document (see driverVocabulary.negativeControls.test.tsx for the proof
 * that removing a catalog key makes these fail).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../api/endpoints', () => ({
  getPost2020: vi.fn(),
  getLocationDetail: vi.fn(),
  updateLocation: vi.fn(),
  getExportUrl: vi.fn(() => ''),
  getLocationExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  getLists: vi.fn(),
  renameList: vi.fn(),
  deleteList: vi.fn(),
  getListVizStatus: vi.fn(() => Promise.resolve({ list_id: 'test-list', rows: [] })),
  postVizTag: vi.fn(),
  postVizCancel: vi.fn(),
  postVizRetry: vi.fn(),
  getCaptureReadinessConfig: vi.fn(() => Promise.reject(new Error('unmocked getCaptureReadinessConfig'))),
}));
vi.mock('../../components/MapView', () => ({ default: () => null }));
vi.mock('../../components/ResumeUploadBanner', () => ({ default: () => null }));
vi.mock('../../lib/prefs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/prefs')>()),
  getDriversExpanded: vi.fn(() => true),
}));

import { getPost2020, getLocationDetail, getLists } from '../../api/endpoints';
import PostTab from '../../components/PostTab';
import LocationDetailDrawer from '../../components/LocationDetailDrawer';
import ListsTable from '../../components/ListsTable';
import i18n from '../../lib/i18n';
import { DRIVER_KEYS } from '../../lib/drivers';
import type { Post2020Response } from '../../types/results';

const TARGET_LANGS = ['es', 'pt', 'fr', 'id'] as const;

const tr = (key: string, lng: string, opts: Record<string, unknown> = {}) =>
  String(i18n.t(key, { ns: 'common', lng, ...opts }));

const DRIVER_AREAS = {
  driver_perm_agric_ha: 60,
  driver_hard_commod_ha: 20,
  driver_shift_cult_ha: 8,
  driver_logging_ha: 5,
  driver_wildfire_ha: 4,
  driver_settle_infra_ha: 2,
  driver_other_nat_ha: 1,
};

const mkRow = (overrides: Record<string, any> = {}) => ({
  location_id: 1,
  name: 'Alpha',
  load_order: 1,
  wire_state: 'Complete',
  status: 'ok',
  error: null,
  centroid_lat: 0,
  centroid_lon: 0,
  total_area_ha: 100,
  sbtn_area_ha: 50,
  jrc_area_ha: 50,
  sbtn_loss_ha: 1,
  jrc_loss_ha: 1,
  sbtn_loss_by_year: { 2021: 1, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  jrc_loss_by_year: { 2021: 1, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  ...DRIVER_AREAS,
  dominant_driver: 'Permanent agriculture · 60%',
  dominant_driver_key: 'perm_agric',
  dominant_share: 0.6,
  is_mixed: false,
  is_none: false,
  is_tie: false,
  sbtn_flag: true,
  jrc_flag: true,
  ...overrides,
});

const mkPostResp = (overrides: Record<string, any> = {}): Post2020Response =>
  ({ list_id: 'test-list', aggregate: null, rows: [mkRow(overrides)] }) as any;

const mkDetail = (overrides: Record<string, any> = {}) => ({
  location_id: 1,
  name: 'Alpha',
  total_area_ha: 100,
  centroid_lat: null,
  centroid_lon: null,
  loss_by_year_sbtn: { 2021: 1 },
  post2020_wire_state: 'Complete',
  loss_by_year_jrc: { 2021: 1 },
  drivers: Object.fromEntries(
    DRIVER_KEYS.map((k) => [k, (DRIVER_AREAS as any)[`driver_${k}_ha`]]),
  ),
  dominant_driver: 'Permanent agriculture · 60%',
  dominant_driver_key: 'perm_agric',
  dominant_share: 0.6,
  is_mixed: false,
  is_none: false,
  is_tie: false,
  alert_area_ha: 0,
  sbtn_alert_area_ha: 0,
  jrc_alert_area_ha: 0,
  window_start: null,
  window_end: null,
  ...overrides,
});

const renderIn = (lng: string, ui: React.ReactElement) =>
  render(<I18nextProvider i18n={i18n.cloneInstance({ lng })}>{ui}</I18nextProvider>);

const postTab = (
  <PostTab
    listId="test-list"
    analyses={['post2020']}
    lossYears={[2021, 2022, 2023, 2024, 2025]}
    onLossYearsChange={() => {}}
    alertRange={null}
    onAlertRangeChange={() => {}}
  />
);

const drawer = (
  <LocationDetailDrawer listId="l1" locationId={1} isOpen onClose={() => {}} analyses={['post2020']} />
);

beforeEach(() => {
  vi.mocked(getPost2020).mockResolvedValue(mkPostResp());
  vi.mocked(getLocationDetail).mockResolvedValue(mkDetail() as any);
  vi.mocked(getLists).mockResolvedValue([
    {
      list_id: 'l1',
      name: 'Alpha list',
      location_count: 3,
      commodity: 'Palm oil',
      analyses: ['post2020', 'alerts'],
      last_run: null,
      created_at: null,
    },
  ] as any);
});

describe('Results-Post per-driver table headers render in the active language', () => {
  it.each(TARGET_LANGS)('%s: all 7 driver headers are the catalog labels', async (lng) => {
    renderIn(lng, postTab);
    await screen.findByText('Alpha');

    const missing: string[] = [];
    for (const key of DRIVER_KEYS) {
      const expected = tr(`drivers.${key}.label`, lng);
      if (screen.queryAllByText(expected, { exact: false }).length === 0) {
        missing.push(`${key} -> "${expected}"`);
      }
    }
    expect(missing, `driver headers not rendered in ${lng}`).toEqual([]);
  });

  it('en headers are the canonical EN labels, not the /api/meta DRIVER_LABELS values', async () => {
    renderIn('en', postTab);
    await screen.findByText('Alpha');
    // Canonical EN label; app/results/drivers.py still says "Settlements & infrastructure".
    expect(screen.queryAllByText('Settlements and infrastructure', { exact: false }).length)
      .toBeGreaterThan(0);
  });
});

describe('the driver breakdown / pie legend renders in the active language', () => {
  it.each(TARGET_LANGS)('%s: all 7 legend labels are the catalog labels', async (lng) => {
    renderIn(lng, drawer);
    await screen.findByText(tr('info.driversGroup.title', lng), { exact: false });

    const legend = document.querySelector('.drivers-pie-legend-groups');
    expect(legend, 'pie legend not reachable').toBeTruthy();
    const rendered = legend!.textContent ?? '';

    const missing = DRIVER_KEYS
      .map((key) => tr(`drivers.${key}.label`, lng))
      .filter((label) => !rendered.includes(label));
    expect(missing, `legend labels not rendered in ${lng}`).toEqual([]);
  });
});

describe('the dominant-driver line is translated, all four composed forms', () => {
  const FORMS = [
    {
      name: 'single',
      row: {},
      expect: (lng: string) =>
        tr('drivers.dominant.single', lng, { label: tr('drivers.perm_agric.label', lng), pct: 60 }),
    },
    {
      name: 'mixedTop',
      row: { dominant_share: 0.4, is_mixed: true },
      expect: (lng: string) =>
        tr('drivers.dominant.mixedTop', lng, { label: tr('drivers.perm_agric.label', lng), pct: 40 }),
    },
    {
      name: 'mixedTie',
      row: { dominant_driver_key: null, dominant_share: 0.5, is_mixed: true, is_tie: true },
      expect: (lng: string) => tr('drivers.dominant.mixedTie', lng),
    },
    {
      name: 'noneDetected',
      row: { dominant_driver_key: null, dominant_share: null, is_mixed: false, is_none: true },
      expect: (lng: string) => tr('drivers.dominant.noneDetected', lng),
    },
  ];

  for (const form of FORMS) {
    it.each(TARGET_LANGS)(`%s: PostTab renders the ${form.name} form localized`, async (lng) => {
      vi.mocked(getPost2020).mockResolvedValue(mkPostResp(form.row));
      renderIn(lng, postTab);
      await screen.findByText('Alpha');
      expect(screen.queryAllByText(form.expect(lng), { exact: false }).length).toBeGreaterThan(0);
    });

    it.each(TARGET_LANGS)(`%s: the detail drawer renders the ${form.name} form localized`, async (lng) => {
      vi.mocked(getLocationDetail).mockResolvedValue(mkDetail(form.row) as any);
      renderIn(lng, drawer);
      await screen.findByText(tr('info.driversGroup.title', lng), { exact: false });
      const line = document.querySelector('.dominant-driver');
      expect(line, 'dominant-driver line not reachable').toBeTruthy();
      expect(line!.textContent).toContain(form.expect(lng));
    });
  }

  it('the raw English backend string never reaches the DOM in a non-EN locale', async () => {
    renderIn('es', postTab);
    await screen.findByText('Alpha');
    expect(document.body.textContent).not.toContain('Permanent agriculture · 60%');
  });
});

describe('the 7 per-driver info-chips carry the localized description', () => {
  it.each(TARGET_LANGS)('%s: opening each driver chip shows the catalog description', async (lng) => {
    renderIn(lng, postTab);
    await screen.findByText('Alpha');

    const missing: string[] = [];
    for (const key of DRIVER_KEYS) {
      const header = screen.queryAllByText(tr(`drivers.${key}.label`, lng), { exact: false })[0];
      const badge = header?.closest('span')?.querySelector('.info-chip-badge')
        ?? header?.parentElement?.querySelector('.info-chip-badge');
      if (!badge) { missing.push(`${key}: no chip`); continue; }
      fireEvent.click(badge);
      const popover = document.querySelector('.info-chip-popover');
      const text = popover?.textContent ?? '';
      if (!text.includes(tr(`drivers.${key}.description`, lng))) {
        missing.push(`${key}: description not rendered`);
      }
      fireEvent.click(badge);
    }
    expect(missing).toEqual([]);
  });
});

describe('no behaviour change across languages', () => {
  async function driverColumnKeySequence(lng: string): Promise<string[]> {
    const { container, unmount } = renderIn(lng, postTab) as any;
    await screen.findAllByText('Alpha');
    const labels = DRIVER_KEYS.map((k) => tr(`drivers.${k}.label`, lng));
    const headerText = Array.from(container.querySelectorAll('th')).map(
      (th: any) => (th.textContent ?? '').trim(),
    );
    // Map each rendered header back to its enum key, then read off the order.
    const sequence: string[] = [];
    for (const text of headerText) {
      const idx = labels.findIndex((label) => label && text.includes(label));
      if (idx >= 0) sequence.push(DRIVER_KEYS[idx]);
    }
    unmount();
    return sequence;
  }

  it('the driver column ENUM-KEY sequence is identical in en and id (most distant pair)', async () => {
    const en = await driverColumnKeySequence('en');
    const id = await driverColumnKeySequence('id');
    expect(en).toEqual([...DRIVER_KEYS]);
    expect(id).toEqual(en);
  });

  it('the dominant driver and its numeric share are identical in all 5 languages', async () => {
    const seen = new Set<string>();
    for (const lng of ['en', ...TARGET_LANGS]) {
      const { unmount } = renderIn(lng, drawer) as any;
      await screen.findByText(tr('info.driversGroup.title', lng), { exact: false });
      const line = document.querySelector('.dominant-driver')?.textContent ?? '';
      // the numeric part must not move; only the words around it may
      expect(line).toContain('60');
      // the winning class is perm_agric in every language
      expect(line).toContain(tr('drivers.perm_agric.label', lng));
      seen.add(lng);
      unmount();
    }
    expect(seen.size).toBe(5);
  });
});

describe('analysis-tag badges render localized', () => {
  it.each(TARGET_LANGS)('%s: post2020 + alerts badges are the catalog strings', async (lng) => {
    renderIn(lng, <MemoryRouter><ListsTable /></MemoryRouter>);
    await waitFor(() => expect(document.querySelectorAll('.analysis-badge').length).toBe(2));

    const badges = Array.from(document.querySelectorAll('.analysis-badge')).map(
      (n) => (n.textContent ?? '').trim(),
    );
    const missing = ['post2020', 'alerts']
      .map((tag) => tr(`analysisTags.${tag}`, lng))
      .filter((label) => !badges.includes(label));
    expect(missing, `analysis badges not localized in ${lng}: ${badges.join('|')}`).toEqual([]);
  });
});

describe('the provisional / Research-validation-pending marker', () => {
  it.each(TARGET_LANGS)('%s: the drivers-group chip appends the localized notice', async (lng) => {
    renderIn(lng, drawer);
    const heading = await screen.findByText(tr('info.driversGroup.title', lng), { exact: false });
    const badge = (heading.closest('h3') as HTMLElement).querySelector('.info-chip-badge');
    expect(badge, 'drivers-group info chip not reachable').toBeTruthy();
    fireEvent.click(badge!);

    const popover = document.querySelector('.info-chip-popover');
    expect(popover?.textContent ?? '').toContain(tr('drivers.provisionalNotice', lng));
  });

  it('en: the notice is ABSENT (nothing is pending in the source language)', async () => {
    renderIn('en', drawer);
    const heading = await screen.findByText(tr('info.driversGroup.title', 'en'), { exact: false });
    const badge = (heading.closest('h3') as HTMLElement).querySelector('.info-chip-badge');
    expect(badge, 'drivers-group info chip not reachable').toBeTruthy();
    fireEvent.click(badge!);

    const popover = document.querySelector('.info-chip-popover');
    expect(popover?.textContent ?? '').not.toContain(tr('drivers.provisionalNotice', 'en'));
  });
});
