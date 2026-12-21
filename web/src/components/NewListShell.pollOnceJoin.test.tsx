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
  discardUpload,
  getLists,
  getUploadJobStatus,
  haltUpload,
  inspectUpload,
  submitUpload,
} from '../api/endpoints';
import { setPendingUploadJobId } from '../lib/uploadSession';
import NewListShell from './NewListShell';

const UNITS = { area: ['ha'], radius: ['km'], buffer: ['km'] };

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

const deferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const statusPayload = (overrides: Partial<UploadJobStatus>): UploadJobStatus => ({
  job_id: 'job-poll-join',
  state: 'analysing',
  records_total: 0,
  records_processed: 0,
  locations_ok: null,
  locations_error: null,
  report_ready: false,
  records: null,
  list_id: 'list-poll-join',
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

describe('NewListShell pollOnce job-id join', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    vi.mocked(inspectUpload).mockResolvedValue(unsupportedProposal as never);
    vi.mocked(submitUpload).mockResolvedValue({
      job_id: 'job-poll-join',
      list_id: 'list-poll-join',
      state: 'queued',
    } as never);
  });

  it('ignores superseded in-flight poll completion after resetFieldMap and keeps create view', async () => {
    const poll2 = deferred<UploadJobStatus>();
    const poll3 = deferred<UploadJobStatus>();
    const pollSequence: Array<UploadJobStatus | Promise<UploadJobStatus>> = [
      statusPayload({ state: 'analysing' }),
      poll2.promise,
      poll3.promise,
    ];

    vi.mocked(getUploadJobStatus).mockImplementation(() => {
      const next = pollSequence.shift();
      if (!next) throw new Error('unexpected getUploadJobStatus call');
      return next as never;
    });
    vi.mocked(getLists).mockResolvedValue([
      {
        list_id: 'list-poll-join',
        name: 'Late Poll List',
        location_count: 1,
        commodity: 'Coffee',
        analyses: [],
        last_run: null,
        created_at: null,
        status: 'COMPLETE',
        computed: null,
        total: null,
      },
    ] as never);

    renderShell();
    pickFile(new File(['a'], 'first.zip', { type: 'application/zip' }));
    submit();

    await screen.findByText(i18n.t('upload.analysingTitle', { ns: 'lists' }));
    await waitFor(() => {
      expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(1);
    });

    await sleep(1100);
    await sleep(1100);
    expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(3);

    poll2.resolve(statusPayload({
      state: 'error',
      code: 'FILE_TOO_LARGE',
      message: 'FILE_TOO_LARGE',
      detail: {},
    }));
    await screen.findByTestId('upload-error-user-facing');

    pickFile(new File(['b'], 'second.zip', { type: 'application/zip' }));
    expect(screen.getByTestId('selected-file-name').textContent).toContain('second.zip');

    poll3.resolve(statusPayload({
      state: 'done',
      records_total: 1,
      records_processed: 1,
      locations_ok: 1,
      locations_error: 0,
      report_ready: true,
      run_id: 'run-late',
    }));

    await sleep(50);

    await waitFor(() => {
      expect(screen.getByText(i18n.t('upload.createTitle', { ns: 'lists' }))).toBeTruthy();
      expect(screen.queryByText(i18n.t('upload.successTitle', { ns: 'lists' }))).toBeNull();
    });
    expect(vi.mocked(getLists)).toHaveBeenCalledTimes(0);
  }, 20000);

  it('Wa: mutation attempt during analysing is refused and does not perturb the in-flight job', async () => {
    setPendingUploadJobId('job-poll-join');
    vi.mocked(getUploadJobStatus).mockRejectedValue(new Error('transient poll failure') as never);

    renderShell();

    await waitFor(() => {
      expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByText(i18n.t('upload.createTitle', { ns: 'lists' }))).toBeTruthy();
    expect(screen.queryByText(i18n.t('upload.analysingTitle', { ns: 'lists' }))).toBeNull();

    pickFile(new File(['b'], 'mutation-attempt.zip', { type: 'application/zip' }));
    await sleep(50);

    expect(screen.queryByTestId('selected-file-name')).toBeNull();
    expect(vi.mocked(inspectUpload)).toHaveBeenCalledTimes(0);

    await sleep(1100);
    expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(2);
  }, 15000);

  it('Wb: stale done completion from a cancelled run cannot complete a restarted run with the same job id', async () => {
    const stalePoll = deferred<UploadJobStatus>();
    const pollSequence: Array<UploadJobStatus | Promise<UploadJobStatus>> = [
      statusPayload({ state: 'analysing' }),
      stalePoll.promise,
      statusPayload({ state: 'analysing' }),
    ];

    vi.mocked(getUploadJobStatus).mockImplementation(() => {
      const next = pollSequence.shift();
      if (!next) throw new Error('unexpected getUploadJobStatus call');
      return next as never;
    });
    vi.mocked(discardUpload).mockResolvedValue({ state: 'discarded' } as never);
    vi.mocked(getLists).mockResolvedValue([
      {
        list_id: 'list-poll-join',
        name: 'Should Stay Analysing',
        location_count: 1,
        commodity: 'Coffee',
        analyses: [],
        last_run: null,
        created_at: null,
        status: 'COMPLETE',
        computed: null,
        total: null,
      },
    ] as never);

    renderShell();
    pickFile(new File(['geo'], 'cancel-first.zip', { type: 'application/zip' }));
    submit();

    await screen.findByText(i18n.t('upload.analysingTitle', { ns: 'lists' }));
    await waitFor(() => {
      expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(1);
    });

    await sleep(1100);
    expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.cancel', { ns: 'lists' }) }));
    await screen.findByText(i18n.t('upload.createTitle', { ns: 'lists' }));

    pickFile(new File(['geo'], 'cancel-second.zip', { type: 'application/zip' }));
    submit();

    await screen.findByText(i18n.t('upload.analysingTitle', { ns: 'lists' }));
    expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(3);

    stalePoll.resolve(statusPayload({
      state: 'done',
      records_total: 1,
      records_processed: 1,
      locations_ok: 1,
      locations_error: 0,
      report_ready: true,
      run_id: 'run-stale-done',
    }));
    await sleep(50);

    expect(screen.getByText(i18n.t('upload.analysingTitle', { ns: 'lists' }))).toBeTruthy();
    expect(screen.queryByText(i18n.t('upload.successTitle', { ns: 'lists' }))).toBeNull();
    expect(vi.mocked(getLists)).toHaveBeenCalledTimes(0);
  }, 20000);

  it('Wc: stale error completion from a cancelled run keeps the restarted run dischargeable', async () => {
    const stalePoll = deferred<UploadJobStatus>();
    const pollSequence: Array<UploadJobStatus | Promise<UploadJobStatus>> = [
      statusPayload({ state: 'analysing' }),
      stalePoll.promise,
      statusPayload({ state: 'analysing' }),
    ];

    vi.mocked(getUploadJobStatus).mockImplementation(() => {
      const next = pollSequence.shift();
      if (!next) throw new Error('unexpected getUploadJobStatus call');
      return next as never;
    });
    vi.mocked(discardUpload).mockResolvedValue({ state: 'discarded' } as never);

    renderShell();
    pickFile(new File(['geo'], 'error-first.zip', { type: 'application/zip' }));
    submit();

    await screen.findByText(i18n.t('upload.analysingTitle', { ns: 'lists' }));
    await waitFor(() => {
      expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(1);
    });

    await sleep(1100);
    expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.cancel', { ns: 'lists' }) }));
    await screen.findByText(i18n.t('upload.createTitle', { ns: 'lists' }));

    pickFile(new File(['geo'], 'error-second.zip', { type: 'application/zip' }));
    submit();
    await screen.findByText(i18n.t('upload.analysingTitle', { ns: 'lists' }));

    stalePoll.resolve(statusPayload({
      state: 'error',
      code: 'INTERNAL',
      message: 'INTERNAL',
      detail: {},
    }));
    await sleep(50);

    expect(screen.getByText(i18n.t('upload.analysingTitle', { ns: 'lists' }))).toBeTruthy();
    expect(screen.queryByTestId('upload-error-user-facing')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.cancel', { ns: 'lists' }) }));
    await screen.findByText(i18n.t('upload.createTitle', { ns: 'lists' }));
    expect(vi.mocked(discardUpload)).toHaveBeenCalledTimes(2);
  }, 20000);

  it('halt-and-commit keeps polling and applies finished result', async () => {
    const pollSequence: UploadJobStatus[] = [
      statusPayload({ state: 'analysing' }),
      statusPayload({ state: 'analysing' }),
      statusPayload({
        state: 'done',
        records_total: 2,
        records_processed: 2,
        locations_ok: 2,
        locations_error: 0,
        report_ready: true,
        run_id: 'run-halt',
      }),
    ];

    vi.mocked(getUploadJobStatus).mockImplementation(async () => {
      const next = pollSequence.shift();
      if (!next) throw new Error('unexpected getUploadJobStatus call');
      return next as never;
    });
    vi.mocked(haltUpload).mockResolvedValue({ state: 'halted' } as never);
    vi.mocked(getLists).mockResolvedValue([
      {
        list_id: 'list-poll-join',
        name: 'Halt & Commit List',
        location_count: 2,
        commodity: 'Cocoa',
        analyses: [],
        last_run: null,
        created_at: null,
        status: 'COMPLETE',
        computed: null,
        total: null,
      },
    ] as never);

    renderShell();
    pickFile(new File(['geo'], 'halt.zip', { type: 'application/zip' }));
    submit();

    await screen.findByText(i18n.t('upload.analysingTitle', { ns: 'lists' }));

    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.haltAndCommit', { ns: 'lists' }) }));
    fireEvent.click(screen.getByTestId('halt-confirm-confirm'));   // halting now asks first
    await waitFor(() => {
      expect(vi.mocked(haltUpload)).toHaveBeenCalledWith('job-poll-join');
    });

    await sleep(1100);

    expect(await screen.findByText(i18n.t('upload.successTitle', { ns: 'lists' }))).toBeTruthy();
    expect(vi.mocked(getLists)).toHaveBeenCalledTimes(1);
  }, 15000);

  it('discard-at-review prevents late poll completion from resurrecting discarded result', async () => {
    const poll2 = deferred<UploadJobStatus>();
    const poll3 = deferred<UploadJobStatus>();
    const pollSequence: Array<UploadJobStatus | Promise<UploadJobStatus>> = [
      statusPayload({ state: 'analysing' }),
      poll2.promise,
      poll3.promise,
    ];

    vi.mocked(getUploadJobStatus).mockImplementation(() => {
      const next = pollSequence.shift();
      if (!next) throw new Error('unexpected getUploadJobStatus call');
      return next as never;
    });
    vi.mocked(discardUpload).mockResolvedValue({ state: 'discarded' } as never);
    vi.mocked(getLists).mockResolvedValue([
      {
        list_id: 'list-poll-join',
        name: 'Should Not Resurrect',
        location_count: 3,
        commodity: 'Coffee',
        analyses: [],
        last_run: null,
        created_at: null,
        status: 'COMPLETE',
        computed: null,
        total: null,
      },
    ] as never);

    renderShell();
    pickFile(new File(['geo'], 'review.zip', { type: 'application/zip' }));
    submit();

    await screen.findByText(i18n.t('upload.analysingTitle', { ns: 'lists' }));
    await waitFor(() => {
      expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(1);
    });

    await sleep(1100);
    await sleep(1100);
    expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(3);

    poll2.resolve(statusPayload({
      state: 'awaiting_commit',
      records_total: 3,
      records_processed: 3,
      locations_ok: 3,
      locations_error: 0,
      report_ready: true,
      records: [],
    }));

    await screen.findByText(i18n.t('upload.reviewTitle', { ns: 'lists' }));

    // D4: Discard now asks for confirmation; accept it (the behaviour under test is the poll join).
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.discard', { ns: 'lists' }) }));
    confirm.mockRestore();
    await screen.findByText(i18n.t('upload.createTitle', { ns: 'lists' }));

    poll3.resolve(statusPayload({
      state: 'done',
      records_total: 3,
      records_processed: 3,
      locations_ok: 3,
      locations_error: 0,
      report_ready: true,
      run_id: 'run-late-review',
    }));

    await sleep(50);

    await waitFor(() => {
      expect(screen.getByText(i18n.t('upload.createTitle', { ns: 'lists' }))).toBeTruthy();
      expect(screen.queryByText(i18n.t('upload.reviewTitle', { ns: 'lists' }))).toBeNull();
      expect(screen.queryByText(i18n.t('upload.successTitle', { ns: 'lists' }))).toBeNull();
    });
    expect(vi.mocked(getLists)).toHaveBeenCalledTimes(0);
  }, 20000);

  it('hydrate throw after done lands terminal error and does not keep spinner alive', async () => {
    vi.mocked(getUploadJobStatus).mockResolvedValueOnce(statusPayload({
      state: 'done',
      records_total: 1,
      records_processed: 1,
      locations_ok: 1,
      locations_error: 0,
      report_ready: true,
      run_id: 'run-done-hydrate-throws',
    }) as never);
    vi.mocked(getLists).mockRejectedValueOnce(new Error('hydrate failed') as never);

    renderShell();
    pickFile(new File(['geo'], 'done.zip', { type: 'application/zip' }));
    submit();

    await screen.findByTestId('upload-error-user-facing');
    expect(screen.queryByText(i18n.t('upload.analysingTitle', { ns: 'lists' }))).toBeNull();
    expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(1);
  });
});
