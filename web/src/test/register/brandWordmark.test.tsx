// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nextProvider } from 'react-i18next';

vi.mock('../../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/endpoints')>()),
  getMeta: vi.fn(),
  getHealth: vi.fn(),
  getLists: vi.fn(),
  getProviderSettings: vi.fn(),
  getUploadJobStatus: vi.fn(),
}));

vi.mock('../../components/ResultsShell', () => ({
  default: () => <h1>Focus List</h1>,
}));

vi.mock('../../components/Settings', () => ({
  default: () => <h1>Settings</h1>,
}));

import i18n from '../../lib/i18n';
import { getMapLayer, setMapLayer } from '../../lib/prefs';
import { setPendingUploadJobId } from '../../lib/uploadSession';
import AppShell from '../../components/AppShell';
import App from '../../App';
import * as endpoints from '../../api/endpoints';

const LOCALES = ['en', 'es', 'pt', 'fr', 'id'] as const;

const baseMeta = {
  loss_years: [2021, 2022, 2023, 2024, 2025],
  driver_keys: ['perm_agric', 'hard_commod', 'shift_cult', 'logging', 'wildfire', 'settle_infra', 'other_nat'],
  driver_labels: {
    perm_agric: 'Permanent agriculture',
    hard_commod: 'Hard commodities',
    shift_cult: 'Shifting cultivation',
    logging: 'Logging',
    wildfire: 'Wildfire',
    settle_infra: 'Settlements and infrastructure',
    other_nat: 'Other natural disturbances',
  },
  none_floor_ha: 0.01,
  mixed_threshold: 0.5,
  show_eudr_badge: false,
  units: { area: ['ha'], radius: ['km'], buffer: ['km'] },
};

const baseHealth = {
  status: 'ok',
  duckdb_present: true,
  list_count: 0,
  message: 'Demo banner text from an older server',
  parity_state: 'post2020_w2_validated',
};

describe('brand-pin: fixed English wordmark + home reset', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    await i18n.changeLanguage('en');
    vi.mocked(endpoints.getMeta).mockResolvedValue(baseMeta);
    vi.mocked(endpoints.getHealth).mockResolvedValue(baseHealth);
    vi.mocked(endpoints.getLists).mockResolvedValue([]);
    vi.mocked(endpoints.getProviderSettings).mockResolvedValue({ providers: [] });
    vi.mocked(endpoints.getUploadJobStatus).mockResolvedValue({
      job_id: 'job-default',
      state: 'analysing',
      records_total: 0,
      records_processed: 0,
      locations_ok: null,
      locations_error: null,
      report_ready: false,
      records: null,
      list_id: 'list-default',
      run_id: null,
      list_status: null,
      computed: null,
      total: null,
      code: null,
      message: null,
      detail: null,
    });
  });

  it.each(LOCALES)('renders English brand text in %s', (lng) => {
    const inst = i18n.cloneInstance({ lng, initImmediate: false });
    render(
      <I18nextProvider i18n={inst}>
        <MemoryRouter>
          <AppShell>
            <div />
          </AppShell>
        </MemoryRouter>
      </I18nextProvider>,
    );

    expect(screen.getByText('LUC')).toBeTruthy();
    expect(screen.getByText('Analytics')).toBeTruthy();
    expect(screen.getByLabelText('LUC Analytics')).toBeTruthy();
  });

  it.each(['es', 'pt', 'fr', 'id'] as const)('catalog brand keys pinned to EN for %s', (lng) => {
    expect(i18n.t('nav.brandLine1', { ns: 'common', lng })).toBe('LUC');
    expect(i18n.t('nav.brandLine2', { ns: 'common', lng })).toBe('Analytics');
    expect(i18n.t('nav.brand', { ns: 'common', lng })).toBe('LUC Analytics');
  });

  it('brand wordmark is a link to "/" (Home = Lists)', () => {
    render(
      <MemoryRouter>
        <AppShell>
          <div />
        </AppShell>
      </MemoryRouter>,
    );

    const brand = screen.getByLabelText('LUC Analytics');
    expect(brand.tagName).toBe('A');
    expect(brand.getAttribute('href')).toBe('/');
  });

  it('brand wordmark no longer exposes role=img (it is a link)', () => {
    render(
      <MemoryRouter>
        <AppShell>
          <div />
        </AppShell>
      </MemoryRouter>,
    );

    expect(screen.queryByRole('img', { name: 'LUC Analytics' })).toBeNull();
    expect(screen.getByRole('link', { name: 'LUC Analytics' })).toBeTruthy();
  });

  // Operator ruling 2026-11-19 ("fix the saved links"): a saved link opens its own page on first load; only
  // the New list page, whose upload state does not survive a reload, still resets to Lists.
  it.each([
    ['/settings', 'Settings'],
    ['/lists/list-1', 'Focus List'],
  ])('a saved link to %s opens its page on mount, not Lists', async (path, heading) => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeTruthy();
    expect(screen.getByText('Lists').closest('a')?.className).not.toContain('active');
  });

  it.each(['/lists/new'])('redirects %s to Lists on mount', async (path) => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Lists').closest('a')?.className).toContain('active');
    });

    expect(screen.queryByRole('heading', { level: 1, name: 'Focus List' })).toBeNull();
    expect(screen.queryByRole('heading', { level: 1, name: 'Settings' })).toBeNull();
    expect(screen.queryByRole('heading', { level: 1, name: 'Create a new list' })).toBeNull();
    expect(vi.mocked(endpoints.getLists)).toHaveBeenCalled();
  });

  it('SAFETY AC: in-progress upload survives hard refresh reset and can resume monitoring', async () => {
    setPendingUploadJobId('job-109');
    vi.mocked(endpoints.getUploadJobStatus).mockResolvedValue({
      job_id: 'job-109',
      state: 'analysing',
      records_total: 10,
      records_processed: 3,
      locations_ok: null,
      locations_error: null,
      report_ready: false,
      records: null,
      list_id: 'list-109',
      run_id: null,
      list_status: null,
      computed: null,
      total: null,
      code: null,
      message: null,
      detail: null,
    });

    render(
      <MemoryRouter initialEntries={['/lists/new']}>
        <App />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Lists').closest('a')?.className).toContain('active');
    });

    fireEvent.click(screen.getByRole('button', { name: '+ New list' }));

    expect(await screen.findByText('Analyzing upload…')).toBeTruthy();
    expect(vi.mocked(endpoints.getUploadJobStatus)).toHaveBeenCalledWith('job-109');
  });

  it('INTERPLAY: reset-to-Lists does not disturb persisted map prefs', async () => {
    setMapLayer('google');

    render(
      <MemoryRouter initialEntries={['/lists/new']}>
        <App />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Lists').closest('a')?.className).toContain('active');
    });

    expect(getMapLayer()).toBe('google');
  });
});
