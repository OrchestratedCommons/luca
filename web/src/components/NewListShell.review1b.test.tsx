// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MetaValueProvider } from '../lib/meta';
import i18n from '../lib/i18n';
import type { FieldMapProposal, UploadJobStatus } from '../types/results';

vi.mock('../api/endpoints', () => ({
  getDatasetProfiles: vi.fn(() => Promise.resolve(null)),
  getUploadReadiness: vi.fn(() => Promise.resolve({ ready: true, code: null, dataset: null })),
  commitUpload: vi.fn(),
  discardUpload: vi.fn(),
  getLists: vi.fn(),
  getSizeReadback: vi.fn(),
  getUploadJobStatus: vi.fn(),
  haltUpload: vi.fn(),
  inspectUpload: vi.fn(),
  isUploadError: (value: unknown) => (
    typeof value === 'object' && value !== null && 'status' in value && 'code' in value && 'message' in value
  ),
  submitUpload: vi.fn(),
}));

import {
  getUploadJobStatus,
  inspectUpload,
  submitUpload,
} from '../api/endpoints';
import NewListShell from './NewListShell';

const UNITS = { area: ['ha'], radius: ['km'], buffer: ['km'] };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const statusPayload = (overrides: Partial<UploadJobStatus>): UploadJobStatus => ({
  job_id: 'job-r1b',
  state: 'analysing',
  records_total: 0,
  records_processed: 0,
  locations_ok: null,
  locations_error: null,
  report_ready: false,
  records: null,
  list_id: 'list-r1b',
  run_id: null,
  list_status: null,
  computed: null,
  total: null,
  code: null,
  message: null,
  detail: null,
  ...overrides,
});

const unsupportedProposal: FieldMapProposal = {
  format: 'txt',
  supported: false,
  header: [],
  targets: [],
  geometry_source: null,
  notes: [],
  sample_rows: [],
  size_suggestion: null,
  size_entry_enabled: false,
};

const renderShell = () => render(
  <MetaValueProvider value={{
    loss_years: [2024, 2025],
    driver_keys: [],
    driver_labels: {},
    none_floor_ha: 0.01,
    mixed_threshold: 0.5,
    show_eudr_badge: false,
    units: UNITS,
  }}>
    <MemoryRouter>
      <NewListShell />
    </MemoryRouter>
  </MetaValueProvider>,
);

const pickFile = (file: File) => {
  fireEvent.change(
    screen.getByLabelText(i18n.t('upload.fieldFileAriaLabel', { ns: 'lists' })),
    { target: { files: [file] } },
  );
};

const submit = () => {
  fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.uploadAndAnalyse', { ns: 'lists' }) }));
};

describe('one screen until the review is complete', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    vi.mocked(inspectUpload).mockResolvedValue(unsupportedProposal as never);
    vi.mocked(submitUpload).mockResolvedValue({ job_id: 'job-r1b', list_id: 'list-r1b', state: 'queued' } as never);
  });

  it('keeps polling through an awaiting_commit payload whose counts do not sum, then shows the review', async () => {
    const rec = { location_id: 'L1', name: 'p1', status: 'ok' };
    const seq = [
      statusPayload({ state: 'analysing', records_total: 1, records_processed: 1 }),
      statusPayload({ state: 'awaiting_commit', records: [rec] as never, records_total: 1, locations_ok: 0, locations_error: 0 }),
      statusPayload({ state: 'awaiting_commit', records: [rec] as never, records_total: 1, records_processed: 1, locations_ok: 1, locations_error: 0 }),
    ];
    vi.mocked(getUploadJobStatus).mockImplementation(() => {
      const next = seq.length > 1 ? seq.shift() : seq[0];
      return Promise.resolve(next) as never;
    });

    renderShell();
    pickFile(new File(['a'], 'first.zip', { type: 'application/zip' }));
    submit();

    await screen.findByText(i18n.t('upload.analysingTitle', { ns: 'lists' }));
    await waitFor(() => expect(vi.mocked(getUploadJobStatus).mock.calls.length).toBeGreaterThanOrEqual(2), { timeout: 3000 });
    // the incomplete awaiting_commit payload: still the analysing screen, step list says preparing the review
    expect(screen.getByText(i18n.t('upload.analysingTitle', { ns: 'lists' }))).toBeTruthy();
    expect(screen.getByTestId('upload-step-saving').getAttribute('data-step-state')).toBe('done');
    expect(screen.getByTestId('upload-step-review').getAttribute('data-step-state')).toBe('running');
    expect(screen.queryByTestId('run-status-pending')).toBeNull();
    await sleep(1100);
    await waitFor(() => expect(screen.queryByText(i18n.t('upload.analysingTitle', { ns: 'lists' }))).toBeNull());
    expect(screen.queryByTestId('run-status-pending')).toBeNull();
    expect(vi.mocked(getUploadJobStatus).mock.calls.length).toBeGreaterThanOrEqual(3);
  }, 20000);

  it('step states follow progress_step: analysing -> both pending, saving -> saving running', async () => {
    const seq = [
      statusPayload({ state: 'analysing', progress_step: 'analysing' } as never),
      statusPayload({ state: 'analysing', progress_step: 'saving' } as never),
    ];
    vi.mocked(getUploadJobStatus).mockImplementation(() => Promise.resolve(seq.length > 1 ? seq.shift() : seq[0]) as never);
    renderShell();
    pickFile(new File(['a'], 'first.zip', { type: 'application/zip' }));
    submit();
    await screen.findByText(i18n.t('upload.analysingTitle', { ns: 'lists' }));
    await waitFor(() => expect(screen.getByTestId('upload-step-saving').getAttribute('data-step-state')).toBe('pending'));
    expect(screen.getByTestId('upload-step-review').getAttribute('data-step-state')).toBe('pending');
    await sleep(1100);
    await waitFor(() => expect(screen.getByTestId('upload-step-saving').getAttribute('data-step-state')).toBe('running'));
    expect(screen.getByTestId('upload-step-review').getAttribute('data-step-state')).toBe('pending');
  }, 20000);
});
