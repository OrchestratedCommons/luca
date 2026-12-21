// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('react-router-dom', () => ({
  Link: ({ children, to }: any) => <a href={to}>{children}</a>,
}));

vi.mock('../../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/endpoints')>()),
  submitUpload: vi.fn(),
  getUploadJobStatus: vi.fn(),
  getLists: vi.fn(),
  commitUpload: vi.fn(),
  discardUpload: vi.fn(),
  haltUpload: vi.fn(),
}));

import NewListShell from '../../components/NewListShell';
import * as endpoints from '../../api/endpoints';
import { getUploadErrorMessage, UPLOAD_ERROR_FALLBACK } from '../../lib/uploadErrors';
import type { UploadError } from '../../types/results';

const okMeta = {
  list_id: 'new-123',
  name: 'sites',
  location_count: 5,
  commodity: null,
  analyses: ['post2020', 'alerts'],
  last_run: '2026-07-07T00:00:00',
  created_at: '2026-07-07T00:00:00',
  status: 'COMPLETE' as const,
  computed: 5,
  total: 5,
};

const pickFile = (name = 'sites.geojson') => {
  const input = screen.getByLabelText('Upload file') as HTMLInputElement;
  const f = new File(['{}'], name, { type: 'application/geo+json' });
  fireEvent.change(input, { target: { files: [f] } });
  return f;
};

beforeEach(() => {
  vi.mocked(endpoints.submitUpload).mockReset();
  vi.mocked(endpoints.getUploadJobStatus).mockReset();
  vi.mocked(endpoints.getLists).mockReset();
  vi.mocked(endpoints.commitUpload).mockReset();
  vi.mocked(endpoints.discardUpload).mockReset();
  vi.mocked(endpoints.haltUpload).mockReset();
});

describe('Upload/list-create UI', () => {
  it('successful async upload surfaces run status and links to the new list', async () => {
    vi.mocked(endpoints.submitUpload).mockResolvedValue({ job_id: 'job-1', list_id: 'new-123', state: 'queued' });
    vi.mocked(endpoints.getUploadJobStatus).mockResolvedValue({
      job_id: 'job-1',
      state: 'done',
      records_total: 5,
      records_processed: 5,
      locations_ok: 5,
      locations_error: 0,
      report_ready: false,
      records: null,
      list_id: 'new-123',
      run_id: 'run-abc',
      list_status: 'COMPLETE',
      computed: 5,
      total: 5,
      code: null,
      message: null,
      detail: null,
    });
    vi.mocked(endpoints.getLists).mockResolvedValue([okMeta]);

    render(<NewListShell />);
    pickFile('sites.geojson');
    fireEvent.click(screen.getByRole('button', { name: /upload/i }));

    await waitFor(() => expect(endpoints.submitUpload).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId('run-status')).toBeTruthy();
    expect(screen.getByTestId('locations-ok').textContent).toBe('5');
    expect(screen.getByTestId('locations-error').textContent).toBe('0');
    expect((screen.getByRole('link', { name: /view list/i }) as HTMLAnchorElement).getAttribute('href')).toBe('/lists/new-123');
  });

  it('halts can surface incomplete warning copy on success', async () => {
    vi.mocked(endpoints.submitUpload).mockResolvedValue({ job_id: 'job-2', list_id: 'new-9', state: 'queued' });
    vi.mocked(endpoints.getUploadJobStatus).mockResolvedValue({
      job_id: 'job-2',
      state: 'done',
      records_total: 4,
      records_processed: 2,
      locations_ok: 2,
      locations_error: 0,
      report_ready: false,
      records: null,
      list_id: 'new-9',
      run_id: 'run-partial',
      list_status: 'INCOMPLETE',
      computed: 2,
      total: 4,
      code: null,
      message: null,
      detail: null,
    });
    vi.mocked(endpoints.getLists).mockResolvedValue([
      { ...okMeta, list_id: 'new-9', status: 'INCOMPLETE', computed: 2, total: 4, location_count: 2 },
    ]);

    render(<NewListShell />);
    pickFile();
    fireEvent.click(screen.getByRole('button', { name: /upload/i }));

    expect(await screen.findByTestId('upload-incomplete-warning')).toBeTruthy();
    expect(screen.getByTestId('upload-incomplete-warning').textContent)
      .toContain('list load was incomplete at 2 out of 4 locations');
  });

  it('uses countless incomplete warning when counts are unavailable', async () => {
    vi.mocked(endpoints.submitUpload).mockResolvedValue({ job_id: 'job-3', list_id: 'new-10', state: 'queued' });
    vi.mocked(endpoints.getUploadJobStatus).mockResolvedValue({
      job_id: 'job-3',
      state: 'done',
      records_total: 4,
      records_processed: 4,
      locations_ok: 4,
      locations_error: 0,
      report_ready: false,
      records: null,
      list_id: 'new-10',
      run_id: 'run-partial',
      list_status: 'INCOMPLETE',
      computed: null,
      total: null,
      code: null,
      message: null,
      detail: null,
    });
    vi.mocked(endpoints.getLists).mockResolvedValue([
      { ...okMeta, list_id: 'new-10', status: 'INCOMPLETE', computed: null, total: null, location_count: 4 },
    ]);

    render(<NewListShell />);
    pickFile();
    fireEvent.click(screen.getByRole('button', { name: /upload/i }));

    const note = await screen.findByTestId('upload-incomplete-warning');
    expect(note.textContent).toMatch(/could not confirm/i);
    expect(note.textContent).not.toMatch(/\d/);
  });

  it('shows Cancel/Halt controls while awaiting_window', async () => {
    vi.mocked(endpoints.submitUpload).mockResolvedValue({ job_id: 'job-aw', list_id: 'new-aw', state: 'queued' });
    vi.mocked(endpoints.getUploadJobStatus).mockResolvedValue({
      job_id: 'job-aw',
      state: 'awaiting_window',
      records_total: 0,
      records_processed: 0,
      locations_ok: null,
      locations_error: null,
      report_ready: false,
      records: null,
      list_id: 'new-aw',
      run_id: null,
      list_status: null,
      computed: null,
      total: null,
      code: null,
      message: null,
      detail: null,
    });

    render(<NewListShell />);
    pickFile();
    fireEvent.click(screen.getByRole('button', { name: /upload/i }));

    expect(await screen.findByRole('button', { name: /cancel/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /halt & commit/i })).toBeTruthy();
  });

  it('taxonomy error renders friendly + technical details', async () => {
    const taxErr: UploadError = {
      status: 415,
      code: 'UNSUPPORTED_FORMAT',
      message: 'Unsupported file type: .txt',
      detail: { suffix: '.txt' },
    };
    vi.mocked(endpoints.submitUpload).mockRejectedValue(taxErr);

    render(<NewListShell />);
    pickFile('notes.txt');
    fireEvent.click(screen.getByRole('button', { name: /upload/i }));

    expect(await screen.findByText('UNSUPPORTED_FORMAT')).toBeTruthy();
    expect(screen.getByText('Unsupported file type: .txt')).toBeTruthy();
    expect(screen.getByTestId('upload-error-friendly').textContent)
      .toBe(getUploadErrorMessage('UNSUPPORTED_FORMAT'));
    expect(screen.getByTestId('upload-error-user-facing').textContent)
      .not.toContain('UNSUPPORTED_FORMAT');
  });

  it('submit is disabled with no file selected', () => {
    render(<NewListShell />);
    expect((screen.getByRole('button', { name: /upload/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('non-taxonomy error renders generic friendly fallback', async () => {
    vi.mocked(endpoints.submitUpload).mockRejectedValue(
      { status: 503, code: 'HTTP_503', message: 'Analysis datasets unavailable', detail: {} },
    );
    render(<NewListShell />);
    pickFile();
    fireEvent.click(screen.getByRole('button', { name: /upload/i }));

    expect(await screen.findByText('HTTP_503')).toBeTruthy();
    expect(screen.getByTestId('upload-error-friendly').textContent).toBe(UPLOAD_ERROR_FALLBACK);
    expect(screen.getByTestId('upload-error-user-facing').textContent).not.toContain('HTTP_503');
  });

  it('uploadList raw endpoint handles null/non-object responses safely', async () => {
    const { uploadList } = await vi.importActual<typeof import('../../api/endpoints')>('../../api/endpoints');
    const mockFile = new File(['{}'], 'test.json', { type: 'application/json' });

    const originalFetch = global.fetch;
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 502,
      statusText: 'Bad Gateway',
      json: () => Promise.resolve(null),
    });

    try {
      await expect(uploadList(mockFile)).rejects.toEqual({
        status: 502,
        code: 'HTTP_502',
        message: 'Bad Gateway',
        detail: {},
      });
    } finally {
      global.fetch = originalFetch;
    }
  });
});
