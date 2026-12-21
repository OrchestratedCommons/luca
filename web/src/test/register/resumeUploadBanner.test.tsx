// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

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

import App from '../../App';
import i18n from '../../lib/i18n';
import { ApiError } from '../../api/client';
import { setPendingUploadJobId } from '../../lib/uploadSession';
import * as endpoints from '../../api/endpoints';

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

describe('resume banner on Lists', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    localStorage.clear();
    await i18n.changeLanguage('en');

    vi.mocked(endpoints.getMeta).mockResolvedValue(baseMeta);
    vi.mocked(endpoints.getHealth).mockResolvedValue(baseHealth);
    vi.mocked(endpoints.getProviderSettings).mockResolvedValue({ providers: [] });
    vi.mocked(endpoints.getLists).mockResolvedValue([]);
  });

  it('hard-refresh redirect to Lists shows Resume banner and reattaches in NewListShell', async () => {
    setPendingUploadJobId('job-live');
    vi.mocked(endpoints.getUploadJobStatus)
      .mockResolvedValueOnce({
        job_id: 'job-live',
        state: 'analysing',
        records_total: 10,
        records_processed: 3,
        locations_ok: null,
        locations_error: null,
        report_ready: false,
        records: null,
        list_id: 'list-live',
        run_id: null,
        list_status: null,
        computed: null,
        total: null,
        code: null,
        message: null,
        detail: null,
      })
      .mockResolvedValueOnce({
        job_id: 'job-live',
        state: 'awaiting_commit',
        records_total: 2,
        records_processed: 2,
        locations_ok: 1,
        locations_error: 1,
        report_ready: true,
        records: [
          {
            load_order: 1,
            name: 'Plot A',
            phase: 'analysis',
            status: 'ok',
            error_code: null,
            explanation: null,
          },
        ],
        list_id: 'list-live',
        run_id: 'run-live',
        list_status: 'COMPLETE',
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

    expect(await screen.findByText('Upload in progress — 3 / 10 plots analyzed.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));

    expect(await screen.findByText(i18n.t('upload.reviewTitle', { ns: 'lists' }))).toBeTruthy();
    expect(screen.getByTestId('upload-report-table')).toBeTruthy();
    expect(screen.getByText('Plot A')).toBeTruthy();
    expect(vi.mocked(endpoints.getUploadJobStatus)).toHaveBeenNthCalledWith(1, 'job-live');
    expect(vi.mocked(endpoints.getUploadJobStatus)).toHaveBeenNthCalledWith(2, 'job-live');
  });

  it('awaiting_commit on Lists shows Review CTA and lands in review state', async () => {
    setPendingUploadJobId('job-review');
    vi.mocked(endpoints.getUploadJobStatus)
      .mockResolvedValueOnce({
        job_id: 'job-review',
        state: 'awaiting_commit',
        records_total: 2,
        records_processed: 2,
        locations_ok: 1,
        locations_error: 1,
        report_ready: true,
        records: [
          {
            load_order: 1,
            name: 'Plot A',
            phase: 'analysis',
            status: 'ok',
            error_code: null,
            explanation: null,
          },
        ],
        list_id: 'list-review',
        run_id: 'run-review',
        list_status: 'COMPLETE',
        computed: null,
        total: null,
        code: null,
        message: null,
        detail: null,
      })
      .mockResolvedValueOnce({
        job_id: 'job-review',
        state: 'awaiting_commit',
        records_total: 2,
        records_processed: 2,
        locations_ok: 1,
        locations_error: 1,
        report_ready: true,
        records: [
          {
            load_order: 1,
            name: 'Plot A',
            phase: 'analysis',
            status: 'ok',
            error_code: null,
            explanation: null,
          },
        ],
        list_id: 'list-review',
        run_id: 'run-review',
        list_status: 'COMPLETE',
        computed: null,
        total: null,
        code: null,
        message: null,
        detail: null,
      });

    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );

    expect(await screen.findByText('An upload is waiting for your review.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Review' }));

    expect(await screen.findByText(i18n.t('upload.reviewTitle', { ns: 'lists' }))).toBeTruthy();
    expect(screen.getByTestId('locations-ok').textContent).toBe('1');
    expect(screen.getByTestId('locations-error').textContent).toBe('1');
  });

  it('loading->loaded flip does not remount banner or trigger extra status call', async () => {
    setPendingUploadJobId('job-flip');

    let resolveLists: ((value: any) => void) | null = null;
    vi.mocked(endpoints.getLists).mockReturnValue(
      new Promise((resolve) => {
        resolveLists = resolve;
      }) as any,
    );

    vi.mocked(endpoints.getUploadJobStatus).mockResolvedValue({
      job_id: 'job-flip',
      state: 'analysing',
      records_total: 10,
      records_processed: 4,
      locations_ok: null,
      locations_error: null,
      report_ready: false,
      records: null,
      list_id: 'list-flip',
      run_id: null,
      list_status: null,
      computed: null,
      total: null,
      code: null,
      message: null,
      detail: null,
    });

    const { container } = render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Upload in progress — 4 / 10 plots analyzed.')).toBeTruthy();
    expect(container.querySelector('[data-job-bucket="in_progress"]')).toBeTruthy();
    expect(vi.mocked(endpoints.getUploadJobStatus)).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveLists?.([]);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText(i18n.t('table.title', { ns: 'lists' }))).toBeTruthy();
    });
    expect(container.querySelector('[data-job-bucket="in_progress"]')).toBeTruthy();
    expect(vi.mocked(endpoints.getUploadJobStatus)).toHaveBeenCalledTimes(1);
  });

  it('terminal done on hard refresh clears key and leaves no banner', async () => {
    setPendingUploadJobId('job-done');
    vi.mocked(endpoints.getUploadJobStatus).mockResolvedValue({
      job_id: 'job-done',
      state: 'done',
      records_total: 10,
      records_processed: 10,
      locations_ok: 10,
      locations_error: 0,
      report_ready: true,
      records: null,
      list_id: 'list-done',
      run_id: null,
      list_status: null,
      computed: null,
      total: null,
      code: null,
      message: null,
      detail: null,
    });

    const { container } = render(
      <MemoryRouter initialEntries={['/lists/new']}>
        <App />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(i18n.t('table.title', { ns: 'lists' }))).toBeTruthy();
    });

    expect(localStorage.getItem('lucanalytics.pendingUploadJobId')).toBeNull();
    expect(container.querySelector('[data-job-bucket]')).toBeNull();
  });

  it('transient 500 keeps pending key and leaves no banner', async () => {
    setPendingUploadJobId('job-500');
    vi.mocked(endpoints.getUploadJobStatus).mockRejectedValue(new ApiError(500, 'boom'));

    const { container } = render(
      <MemoryRouter initialEntries={['/lists/new']}>
        <App />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(i18n.t('table.title', { ns: 'lists' }))).toBeTruthy();
    });

    expect(localStorage.getItem('lucanalytics.pendingUploadJobId')).toBe('job-500');
    expect(container.querySelector('[data-job-bucket]')).toBeNull();
  });
});
