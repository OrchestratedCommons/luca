// SPDX-License-Identifier: Apache-2.0

// The manual block's job-failure surface: an accepted job that later fails must be shown on
// the manual form, using the shared upload-error copy, and must keep submit locked until the
// user changes the input.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../lib/i18n';
import { getUploadErrorCopy } from '../lib/uploadErrors';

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

import { getSizeReadback, getUploadJobStatus, submitUpload } from '../api/endpoints';
import NewListShell from './NewListShell';
import { MetaValueProvider } from '../lib/meta';
import type { AppMeta } from '../types/results';

const UNITS = { area: ['ha'], radius: ['km'], buffer: ['m'] };

const metaWith = (units: Record<string, string[]>): AppMeta => ({
  loss_years: [2024, 2025],
  driver_keys: [],
  driver_labels: {},
  none_floor_ha: 0.01,
  mixed_threshold: 0.5,
  show_eudr_badge: false,
  units,
});

const shellTree = () => (
  <MetaValueProvider value={metaWith(UNITS)}>
    <MemoryRouter>
      <NewListShell />
    </MemoryRouter>
  </MetaValueProvider>
);

const renderShell = () => render(shellTree());

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };

const deferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
};

const failedJob = (id: string) => ({
  job_id: id,
  state: 'error' as const,
  records_total: 0,
  records_processed: 0,
  locations_ok: null,
  locations_error: null,
  report_ready: false,
  records: null,
  list_id: `list-${id}`,
  run_id: null,
  list_status: null,
  computed: null,
  total: null,
  code: 'DATASETS_MISSING',
  message: 'datasets missing',
  detail: {},
});

const openManualBlock = () => {
  fireEvent.click(screen.getByTestId('add-mode-manual'));
};

const fillValidPoint = () => {
  fireEvent.change(screen.getByTestId('manual-name'), { target: { value: 'Plot' } });
  fireEvent.click(screen.getByTestId('manual-geometry-point'));
  fireEvent.change(screen.getByTestId('manual-lat'), { target: { value: '1' } });
  fireEvent.change(screen.getByTestId('manual-lon'), { target: { value: '2' } });
  fireEvent.click(screen.getByTestId('manual-size-kind-area'));
  fireEvent.change(screen.getByTestId('manual-size-value'), { target: { value: '5' } });
};

const submitButton = () => screen.getByRole('button', {
  name: i18n.t('upload.manual.submit', { ns: 'lists' }),
});

describe('manual mode job failure', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSizeReadback).mockResolvedValue({
      radius_m: 111.7, area_ha: 3.92, ring_inner_m: null, ring_outer_m: null, ring_area_ha: null,
    });
    vi.mocked(getUploadJobStatus).mockResolvedValue(failedJob('failed') as never);
    vi.mocked(submitUpload).mockResolvedValue({
      job_id: 'failed', list_id: 'list-failed', state: 'queued',
    } as never);
  });

  it('shows the job failure copy, including the code, on the manual error line', async () => {
    renderShell();
    openManualBlock();
    fillValidPoint();

    fireEvent.click(submitButton());

    const error = await screen.findByTestId('manual-error');
    const copy = getUploadErrorCopy('DATASETS_MISSING');
    expect(error.textContent).toContain(copy.title);
    expect(error.textContent).toContain(copy.action);
    expect(error.textContent).toContain('DATASETS_MISSING');
  });

  it('blocks a repeat submit until a coordinate changes, then allows one', async () => {
    renderShell();
    openManualBlock();
    fillValidPoint();

    fireEvent.click(submitButton());
    await screen.findByTestId('manual-error');

    const locked = submitButton();
    expect(locked.hasAttribute('disabled')).toBe(true);
    fireEvent.click(locked);
    expect(vi.mocked(submitUpload)).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByTestId('manual-lat'), { target: { value: '3' } });
    await vi.waitFor(() => expect(screen.queryByTestId('manual-error')).toBeNull());

    const unlocked = submitButton();
    expect(unlocked.hasAttribute('disabled')).toBe(false);
    fireEvent.click(unlocked);
    await vi.waitFor(() => expect(vi.mocked(submitUpload)).toHaveBeenCalledTimes(2));
  });

  it('still reports the failure when the input changes while the job runs', async () => {
    const status = deferred<unknown>();
    vi.mocked(getUploadJobStatus).mockReturnValue(status.promise as never);

    const view = renderShell();
    openManualBlock();
    fillValidPoint();

    fireEvent.click(submitButton());
    await vi.waitFor(() => expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalled());

    // Meta arriving late reconciles the determined unit, which is an input edit while the
    // accepted job is still running. The edit must release the lock but not silence the
    // failure that follows.
    view.rerender(
      <MetaValueProvider value={metaWith({ area: [], radius: ['km'], buffer: ['m'] })}>
        <MemoryRouter>
          <NewListShell />
        </MemoryRouter>
      </MetaValueProvider>,
    );

    status.resolve(failedJob('late') as never);

    const error = await screen.findByTestId('manual-error');
    expect(error.textContent).toContain('DATASETS_MISSING');
  });

  it('offers no manual submit while the accepted job is still running', async () => {
    const status = deferred<unknown>();
    vi.mocked(getUploadJobStatus).mockReturnValue(status.promise as never);

    renderShell();
    openManualBlock();
    fillValidPoint();

    fireEvent.click(submitButton());
    await vi.waitFor(() => expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalled());

    // A running job replaces the form, so no second submit can start another upload.
    expect(vi.mocked(submitUpload)).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', {
      name: i18n.t('upload.manual.submit', { ns: 'lists' }),
    })).toBeNull();

    status.resolve(failedJob('pending') as never);

    const locked = await screen.findByRole('button', {
      name: i18n.t('upload.manual.submit', { ns: 'lists' }),
    });
    expect(locked.hasAttribute('disabled')).toBe(true);
  });
});
