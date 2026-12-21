// SPDX-License-Identifier: Apache-2.0
// The upload screen's per-analysis completion rows, the labelled saving step, and the resume banner variants.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../api/endpoints', () => ({ getUploadJobStatus: vi.fn() }));

import i18n from '../lib/i18n';
import { getUploadJobStatus } from '../api/endpoints';
import { setPendingUploadJobId } from '../lib/uploadSession';
import type { AnalysisProgressItem, UploadJobStatus } from '../types/results';
import { AnalysingView } from './NewListShell.views';
import ResumeUploadBanner from './ResumeUploadBanner';

const P1: AnalysisProgressItem = {
  ids: ['post2020', 'alerts'],
  label_keys: ['results.postTab', 'tab.recentDisturbanceAlerts'],
  done: 10,
  total: 10,
  state: 'done',
};
const EF = (over: Partial<AnalysisProgressItem> = {}): AnalysisProgressItem => ({
  ids: ['ef'],
  label_keys: ['tab.emissionsFactor'],
  done: 0,
  total: 10,
  state: 'pending',
  ...over,
});

const status = (over: Partial<UploadJobStatus>): UploadJobStatus => ({
  job_id: 'j',
  state: 'analysing',
  records_total: 10,
  records_processed: 4,
  locations_ok: null,
  locations_error: null,
  report_ready: false,
  records: null,
  list_id: 'l',
  run_id: null,
  list_status: null,
  computed: null,
  total: null,
  code: null,
  message: null,
  detail: null,
  ...over,
});

const view = (s: UploadJobStatus) =>
  render(
    <I18nextProvider i18n={i18n}>
      <AnalysingView jobStatus={s} softNote={null} onCancel={() => {}} onHalt={() => {}} />
    </I18nextProvider>,
  );

describe('AnalysingView per-analysis rows', () => {
  beforeEach(async () => {
    localStorage.clear();
    await i18n.changeLanguage('en');
  });

  it('shows one labelled block per analysis with counts, a done tick and a muted pending row', () => {
    view(status({ analysis_progress: [P1, EF()], progress_step: 'analysing' }));
    const post = screen.getByTestId('upload-progress-post2020+alerts');
    expect(post.textContent).toContain('POST-2020 RISK ASSESSMENT + RECENT DISTURBANCE ALERTS');
    expect(post.textContent).toContain('✓');
    const ef = screen.getByTestId('upload-progress-ef');
    expect(ef.textContent).toContain('EMISSIONS FACTOR');
    expect(ef.textContent).toContain('0 / 10 plots analyzed');
    expect(ef.getAttribute('data-row-state')).toBe('pending');
    expect(ef.className).toContain('is-pending');
    expect(ef.querySelector('progress')?.getAttribute('aria-label')).toBe('EMISSIONS FACTOR');
    expect(screen.queryByText(/Halt & Commit keeps/)).toBeNull(); // no row running yet
  });

  it('shows the halt hint while an EF row runs', () => {
    view(status({ analysis_progress: [P1, EF({ done: 3, state: 'running' })], progress_step: 'analysing' }));
    expect(screen.getByTestId('upload-progress-ef').textContent).toContain('3 / 10 plots analyzed');
    expect(screen.getByText(/Halt & Commit keeps/)).toBeTruthy();
  });

  it.each([
    ['EF list', [P1, EF({ done: 10, state: 'done' })]],
    ['no-EF list', [P1]],
  ])('shows the labelled saving step for an %s once every row is done', (_n, rows) => {
    view(status({ records_processed: 10, analysis_progress: rows, progress_step: 'saving' }));
    // The rows stay (done) and the step list shows saving running, review pending.
    expect(screen.getByTestId('upload-step-saving').textContent).toContain('Saving results…');
    expect(screen.getByTestId('upload-step-saving').getAttribute('data-step-state')).toBe('running');
    expect(screen.getByTestId('upload-step-review').getAttribute('data-step-state')).toBe('pending');
    expect(screen.getByText(/Results are being written/)).toBeTruthy();
  });

  it('a no-EF job (one row) or an old server keeps the single bar and count line while counting', () => {
    const a = view(status({ analysis_progress: [{ ...P1, done: 4, state: 'running' }], progress_step: 'analysing' }));
    const one = a.container.innerHTML;
    a.unmount();
    const b = view(status({}));
    expect(b.container.innerHTML).toBe(one);
    expect(screen.getByText('4 / 10 plots analyzed')).toBeTruthy();
    expect(screen.getAllByTestId('upload-progress')).toHaveLength(1);
  });
});

describe('ResumeUploadBanner analysis rows', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    localStorage.clear();
    await i18n.changeLanguage('en');
    setPendingUploadJobId('j');
  });

  const banner = async (s: UploadJobStatus) => {
    vi.mocked(getUploadJobStatus).mockResolvedValue(s);
    render(
      <MemoryRouter>
        <I18nextProvider i18n={i18n}>
          <ResumeUploadBanner />
        </I18nextProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(document.querySelector('[data-job-bucket]')).toBeTruthy());
    return document.querySelector('[data-job-bucket]')!.textContent ?? '';
  };

  it('names the running row', async () => {
    const text = await banner(
      status({ analysis_progress: [P1, EF({ done: 3, state: 'running' })], progress_step: 'analysing' }),
    );
    expect(text).toContain('EMISSIONS FACTOR: 3 / 10 plots analyzed');
  });

  it('says saving during the saving step', async () => {
    const text = await banner(
      status({ analysis_progress: [P1, EF({ done: 10, state: 'done' })], progress_step: 'saving' }),
    );
    expect(text).toContain('saving results');
  });

  it('single-row keeps the plain count message', async () => {
    const text = await banner(status({ analysis_progress: [P1], progress_step: 'analysing' }));
    expect(text).toContain('Upload in progress — 4 / 10 plots analyzed.');
  });
});
