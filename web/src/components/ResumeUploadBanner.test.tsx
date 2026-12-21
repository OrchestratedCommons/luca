// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';

vi.mock('../api/endpoints', () => ({
  getUploadJobStatus: vi.fn(),
}));

const navigateMock = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => navigateMock,
}));

import i18n from '../lib/i18n';
import { ApiError } from '../api/client';
import { getUploadJobStatus } from '../api/endpoints';
import { getPendingUploadJobId, setPendingUploadJobId } from '../lib/uploadSession';
import type { UploadJobState, UploadJobStatus } from '../types/results';
import ResumeUploadBanner, { bucketForJobState } from './ResumeUploadBanner';

const makeStatus = (overrides: Partial<UploadJobStatus>): UploadJobStatus => ({
  job_id: 'job-1',
  state: 'analysing',
  records_total: 10,
  records_processed: 4,
  locations_ok: null,
  locations_error: null,
  report_ready: false,
  records: null,
  list_id: 'list-1',
  run_id: null,
  list_status: null,
  computed: null,
  total: null,
  code: null,
  message: null,
  detail: null,
  ...overrides,
});

const COUNT_SENTINEL = 1234;
const COUNT_FORM_BY_LOCALE = {
  en: '1,234',
  es: '1234',
  pt: '1.234',
  fr: '1\u202f234',
  id: '1.234',
} as const;

const renderBanner = (lng: 'en' | 'es' | 'pt' | 'fr' | 'id' = 'en', strict = false) => {
  const localeI18n = i18n.cloneInstance({ lng });
  const ui = (
    <I18nextProvider i18n={localeI18n}>
      <ResumeUploadBanner />
    </I18nextProvider>
  );
  return strict ? render(<React.StrictMode>{ui}</React.StrictMode>) : render(ui);
};

const assertLocaleCountFormatting = async (lng: 'en' | 'es' | 'pt' | 'fr' | 'id') => {
  expect(await screen.findByRole('button', {
    name: i18n.t('resumeBanner.resume', { ns: 'lists', lng }),
  })).toBeTruthy();

  const bucket = document.querySelector('[data-job-bucket="in_progress"]');
  expect(bucket).toBeTruthy();

  const text = bucket?.textContent ?? '';
  const expectedFormatted = COUNT_FORM_BY_LOCALE[lng];

  expect(text).toContain(expectedFormatted);
  if (lng !== 'es') {
    expect(text).not.toContain('1234 / 1234');
  }
};

const assertTerminalSelfClears = async () => {
  await waitFor(() => {
    expect(getPendingUploadJobId()).toBeNull();
  });
  expect(document.querySelector('[data-job-bucket]')).toBeNull();
};

describe('ResumeUploadBanner', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    navigateMock.mockReset();
    localStorage.clear();
    await i18n.changeLanguage('en');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('value-locks resumeBanner English catalog values', () => {
    expect(i18n.t('resumeBanner.inProgress', { ns: 'lists', lng: 'en', done: '4', total: '10' }))
      .toBe('Upload in progress — 4 / 10 plots analyzed.');
    expect(i18n.t('resumeBanner.inProgressNoCounts', { ns: 'lists', lng: 'en' }))
      .toBe('Upload in progress — preparing your list.');
    expect(i18n.t('resumeBanner.needsReview', { ns: 'lists', lng: 'en' }))
      .toBe('An upload is waiting for your review.');
    expect(i18n.t('resumeBanner.resume', { ns: 'lists', lng: 'en' })).toBe('Resume');
    expect(i18n.t('resumeBanner.review', { ns: 'lists', lng: 'en' })).toBe('Review');
  });

  it.each(['es', 'pt', 'fr', 'id'] as const)('resumeBanner keys differ from EN for %s', (lng) => {
    expect(i18n.t('resumeBanner.inProgress', { ns: 'lists', lng, done: '4', total: '10' }))
      .not.toBe(i18n.t('resumeBanner.inProgress', { ns: 'lists', lng: 'en', done: '4', total: '10' }));
    expect(i18n.t('resumeBanner.inProgressNoCounts', { ns: 'lists', lng }))
      .not.toBe(i18n.t('resumeBanner.inProgressNoCounts', { ns: 'lists', lng: 'en' }));
    expect(i18n.t('resumeBanner.needsReview', { ns: 'lists', lng }))
      .not.toBe(i18n.t('resumeBanner.needsReview', { ns: 'lists', lng: 'en' }));
    expect(i18n.t('resumeBanner.resume', { ns: 'lists', lng }))
      .not.toBe(i18n.t('resumeBanner.resume', { ns: 'lists', lng: 'en' }));
    expect(i18n.t('resumeBanner.review', { ns: 'lists', lng }))
      .not.toBe(i18n.t('resumeBanner.review', { ns: 'lists', lng: 'en' }));
  });

  it('buckets all UploadJobState values and unknown defensively', () => {
    const expected: Record<UploadJobState, ReturnType<typeof bucketForJobState>> = {
      queued: 'in_progress',
      parsing: 'in_progress',
      awaiting_window: 'in_progress',
      analysing: 'in_progress',
      registering: 'in_progress',
      awaiting_commit: 'needs_review',
      done: null,
      error: null,
    };

    (Object.keys(expected) as UploadJobState[]).forEach((state) => {
      expect(bucketForJobState(state)).toBe(expected[state]);
    });

    expect(bucketForJobState('nonsense' as unknown as UploadJobState)).toBeNull();
  });

  it('AC-a: renders in-progress banner and Resume with one status call', async () => {
    setPendingUploadJobId('job-live');
    vi.mocked(getUploadJobStatus).mockResolvedValue(makeStatus({ job_id: 'job-live', state: 'analysing', records_processed: 4, records_total: 10 }));

    const { container } = renderBanner('en');

    expect(await screen.findByText('Upload in progress — 4 / 10 plots analyzed.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
    expect(container.querySelector('[data-job-bucket="in_progress"]')).toBeTruthy();
    expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledWith('job-live');
  });

  it('AC-a no polling: still one status call after large fake-time advance', async () => {
    vi.useFakeTimers();
    setPendingUploadJobId('job-live');
    vi.mocked(getUploadJobStatus).mockResolvedValue(makeStatus({ job_id: 'job-live', state: 'analysing' }));

    renderBanner('en');

    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();

    const timersBefore = vi.getTimerCount();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(timersBefore);
  });

  it('negative control: StrictMode still renders banner (guards against mountedRef bug)', async () => {
    setPendingUploadJobId('job-strict');
    vi.mocked(getUploadJobStatus).mockResolvedValue(makeStatus({ job_id: 'job-strict', state: 'analysing' }));

    renderBanner('en', true);

    expect(await screen.findByRole('button', { name: 'Resume' })).toBeTruthy();
    expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(1);
  });

  it('uses inProgressNoCounts copy when records_total is zero', async () => {
    setPendingUploadJobId('job-zero');
    vi.mocked(getUploadJobStatus).mockResolvedValue(makeStatus({
      job_id: 'job-zero',
      state: 'queued',
      records_total: 0,
      records_processed: 0,
    }));

    renderBanner('en');

    expect(await screen.findByText('Upload in progress — preparing your list.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
  });

  it('AC-b: awaiting_commit renders needs-review banner and Review button', async () => {
    setPendingUploadJobId('job-review');
    vi.mocked(getUploadJobStatus).mockResolvedValue(makeStatus({
      job_id: 'job-review',
      state: 'awaiting_commit',
      records_total: 2,
      records_processed: 2,
    }));

    const { container } = renderBanner('en');

    expect(await screen.findByText('An upload is waiting for your review.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Review' })).toBeTruthy();
    expect(container.querySelector('[data-job-bucket="needs_review"]')).toBeTruthy();
  });

  it('AC-c: done clears pending key and renders nothing', async () => {
    setPendingUploadJobId('job-done');
    vi.mocked(getUploadJobStatus).mockResolvedValue(makeStatus({ job_id: 'job-done', state: 'done' }));

    renderBanner('en');

    await assertTerminalSelfClears();
  });

  it('AC-c: error clears pending key and renders nothing', async () => {
    setPendingUploadJobId('job-error');
    vi.mocked(getUploadJobStatus).mockResolvedValue(makeStatus({ job_id: 'job-error', state: 'error' }));

    renderBanner('en');

    await assertTerminalSelfClears();
  });

  it('AC-c: 404 clears pending key and renders nothing', async () => {
    setPendingUploadJobId('job-missing');
    vi.mocked(getUploadJobStatus).mockRejectedValue(new ApiError(404, 'Upload job not found'));

    renderBanner('en');

    await assertTerminalSelfClears();
  });

  it('non-404 error keeps pending key and renders nothing', async () => {
    setPendingUploadJobId('job-500');
    vi.mocked(getUploadJobStatus).mockRejectedValue(new ApiError(500, 'Server error'));

    const { container } = renderBanner('en');

    await waitFor(() => {
      expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(1);
    });
    expect(getPendingUploadJobId()).toBe('job-500');
    expect(container.querySelector('[data-job-bucket]')).toBeNull();
  });

  it('unknown state keeps pending key and renders nothing', async () => {
    setPendingUploadJobId('job-unknown');
    vi.mocked(getUploadJobStatus).mockResolvedValue(makeStatus({
      job_id: 'job-unknown',
      state: 'nonsense' as unknown as UploadJobState,
    }));

    const { container } = renderBanner('en');

    await waitFor(() => {
      expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(1);
    });
    expect(getPendingUploadJobId()).toBe('job-unknown');
    expect(container.querySelector('[data-job-bucket]')).toBeNull();
  });

  it('does nothing when no pending job id exists', async () => {
    const { container } = renderBanner('en');

    await waitFor(() => {
      expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(0);
    });
    expect(container.querySelector('[data-job-bucket]')).toBeNull();
  });

  it('AC-d: clicking Resume navigates to /lists/new', async () => {
    setPendingUploadJobId('job-live');
    vi.mocked(getUploadJobStatus).mockResolvedValue(makeStatus({ job_id: 'job-live', state: 'analysing' }));

    renderBanner('en');

    fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    expect(navigateMock).toHaveBeenCalledWith('/lists/new');
  });

  it('AC-d: clicking Review navigates to /lists/new', async () => {
    setPendingUploadJobId('job-review');
    vi.mocked(getUploadJobStatus).mockResolvedValue(makeStatus({
      job_id: 'job-review',
      state: 'awaiting_commit',
      records_total: 2,
      records_processed: 2,
    }));

    renderBanner('en');

    fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
    expect(navigateMock).toHaveBeenCalledWith('/lists/new');
  });

  it('Intl sentinel proves 1234 has per-locale distinct forms (4 unique across 5 locales)', () => {
    const actual = {
      en: COUNT_SENTINEL.toLocaleString('en'),
      es: COUNT_SENTINEL.toLocaleString('es'),
      pt: COUNT_SENTINEL.toLocaleString('pt'),
      fr: COUNT_SENTINEL.toLocaleString('fr'),
      id: COUNT_SENTINEL.toLocaleString('id'),
    };

    expect(actual).toEqual(COUNT_FORM_BY_LOCALE);
    expect(new Set(Object.values(actual)).size).toBe(4);
  });

  it.each(['en', 'es', 'pt', 'fr', 'id'] as const)(
    'formats counts with active locale in %s (non-vacuous count-formatting check)',
    async (lng) => {
      await i18n.changeLanguage(lng);
      setPendingUploadJobId(`job-${lng}`);

      const done = COUNT_SENTINEL;
      const total = COUNT_SENTINEL;
      vi.mocked(getUploadJobStatus).mockResolvedValue(makeStatus({
        job_id: `job-${lng}`,
        state: 'analysing',
        records_total: total,
        records_processed: done,
      }));

      render(
        <I18nextProvider i18n={i18n}>
          <ResumeUploadBanner />
        </I18nextProvider>,
      );

      await assertLocaleCountFormatting(lng);
    },
  );

  it('negative control: locale formatting oracle fails when count rendering is hardcoded as String(count)', async () => {
    await i18n.changeLanguage('pt');

    const HardcodedCountBanner = () => (
      <div data-job-bucket="in_progress">
        <span>
          {i18n.t('resumeBanner.inProgress', {
            ns: 'lists',
            done: String(COUNT_SENTINEL),
            total: String(COUNT_SENTINEL),
          })}
        </span>
        <button type="button">{i18n.t('resumeBanner.resume', { ns: 'lists' })}</button>
      </div>
    );

    render(
      <I18nextProvider i18n={i18n}>
        <HardcodedCountBanner />
      </I18nextProvider>,
    );

    await expect(assertLocaleCountFormatting('pt')).rejects.toThrow();
  });

  it('AC-c negative-control proof: stale-key oracle fails if key is not cleared', async () => {
    const LeakyBanner = () => null;
    setPendingUploadJobId('job-leak');

    render(<LeakyBanner />);

    await expect(assertTerminalSelfClears()).rejects.toThrow();
  });
});
