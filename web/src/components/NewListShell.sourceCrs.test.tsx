// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import generatedRefusals from '../test/fixtures/sourceCrsRequired.generated.json';
import { MetaValueProvider } from '../lib/meta';
import i18n from '../lib/i18n';
import { ApiError } from '../api/client';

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

import { getUploadJobStatus, inspectUpload, submitUpload } from '../api/endpoints';
import { setPendingUploadJobId } from '../lib/uploadSession';
import NewListShell from './NewListShell';

const UNITS = { area: ['ha'], radius: ['km'], buffer: ['km'] };
const REQUIRED_DETAIL = generatedRefusals.a2_csv_3857_xy_area_operator as Record<string, unknown>;

const asUploadError = (code: string, detail: Record<string, unknown>) => ({
  status: 422,
  code,
  message: code,
  detail,
});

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

const uploadInput = () => screen.getByLabelText(i18n.t('upload.fieldFileAriaLabel', { ns: 'lists' }));
const submitButton = () => screen.getByRole('button', { name: i18n.t('upload.uploadAndAnalyse', { ns: 'lists' }) });

const pickFile = (file: File) => {
  fireEvent.change(uploadInput(), { target: { files: [file] } });
};

const selectedValues = (select: HTMLSelectElement): string[] =>
  Array.from(select.options).filter((option) => option.selected).map((option) => option.value);

describe('NewListShell source CRS recovery loop', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
  });

  it('renders a no-default selector from SOURCE_CRS_REQUIRED and keeps submit blocked', async () => {
    vi.mocked(submitUpload).mockRejectedValueOnce(asUploadError('SOURCE_CRS_REQUIRED', REQUIRED_DETAIL));

    renderShell();
    pickFile(new File(['geo'], 'plots.zip', { type: 'application/zip' }));
    fireEvent.click(submitButton());

    const select = await screen.findByTestId('source-crs-select') as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(selectedValues(select)).toEqual(['']);
    expect(screen.getByTestId('source-crs-blocked')).toBeTruthy();
    expect((submitButton() as HTMLButtonElement).disabled).toBe(true);

    const values = Array.from(select.options).map((option) => option.value);
    expect(values).toEqual(['', ...(REQUIRED_DETAIL.choices as string[])]);

    const hinted = Array.from(select.options).find((option) => option.value === REQUIRED_DETAIL.hint);
    expect(hinted?.textContent).toContain(i18n.t('upload.sourceCrs.hintSuffix', { ns: 'lists' }));
    expect(hinted?.selected).toBe(false);
  });

  it('does not render the CRS control when required detail carries no choices', async () => {
    vi.mocked(submitUpload).mockRejectedValueOnce(asUploadError('SOURCE_CRS_REQUIRED', { hint: 'EPSG:3857' }));

    renderShell();
    pickFile(new File(['geo'], 'plots.zip', { type: 'application/zip' }));
    fireEvent.click(submitButton());

    await screen.findByTestId('upload-error-user-facing');
    expect(screen.queryByTestId('source-crs-field')).toBeNull();
  });

  it('allows pick + one-step resubmit with the same file object and source_crs', async () => {
    const file = new File(['geo'], 'plots.zip', { type: 'application/zip' });
    vi.mocked(submitUpload).mockRejectedValue(asUploadError('SOURCE_CRS_REQUIRED', REQUIRED_DETAIL));

    renderShell();
    pickFile(file);
    fireEvent.click(submitButton());

    const select = await screen.findByTestId('source-crs-select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'EPSG:3857' } });
    expect((submitButton() as HTMLButtonElement).disabled).toBe(false);

    vi.mocked(submitUpload).mockRejectedValueOnce(asUploadError('FILE_TOO_LARGE', {}));
    fireEvent.click(submitButton());

    const lastCall = vi.mocked(submitUpload).mock.calls.at(-1);
    expect(lastCall?.[0]).toBe(file);
    expect(lastCall?.[5]).toBe('EPSG:3857');

    const afterFailure = await screen.findByTestId('source-crs-select') as HTMLSelectElement;
    expect(afterFailure.value).toBe('EPSG:3857');
    expect(screen.queryByTestId('source-crs-rejected')).toBeNull();
  });

  it('resets declaration on file change and submits next file undeclared', async () => {
    const fileA = new File(['a'], 'a.zip', { type: 'application/zip' });
    const fileB = new File(['b'], 'b.zip', { type: 'application/zip' });

    vi.mocked(submitUpload)
      .mockRejectedValueOnce(asUploadError('SOURCE_CRS_REQUIRED', REQUIRED_DETAIL))
      .mockRejectedValueOnce(asUploadError('FILE_TOO_LARGE', {}));

    renderShell();
    pickFile(fileA);
    fireEvent.click(submitButton());

    const select = await screen.findByTestId('source-crs-select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'EPSG:3857' } });

    pickFile(fileB);
    expect(screen.queryByTestId('source-crs-field')).toBeNull();

    fireEvent.click(submitButton());

    expect(vi.mocked(submitUpload).mock.calls).toHaveLength(2);
    expect(vi.mocked(submitUpload).mock.calls[1][0]).toBe(fileB);
    expect(vi.mocked(submitUpload).mock.calls[1][5]).toBeUndefined();
  });

  it('handles SOURCE_CRS_INVALID as rejection and requires a new pick', async () => {
    vi.mocked(submitUpload).mockRejectedValue(asUploadError('SOURCE_CRS_REQUIRED', REQUIRED_DETAIL));

    renderShell();
    pickFile(new File(['geo'], 'plots.zip', { type: 'application/zip' }));

    fireEvent.click(submitButton());
    const first = await screen.findByTestId('source-crs-select') as HTMLSelectElement;
    fireEvent.change(first, { target: { value: 'EPSG:3857' } });

    vi.mocked(submitUpload).mockRejectedValueOnce(asUploadError('SOURCE_CRS_INVALID', {
      source_crs: 'EPSG:32618',
      choices: ['EPSG:4326', 'EPSG:3857'],
    }));
    vi.mocked(submitUpload).mockRejectedValueOnce(asUploadError('FILE_TOO_LARGE', {}));
    fireEvent.click(submitButton());

    const rejected = await screen.findByTestId('source-crs-select') as HTMLSelectElement;
    expect(rejected.value).toBe('');
    expect(selectedValues(rejected)).toEqual(['']);
    expect(screen.getByTestId('source-crs-rejected').textContent).toContain('EPSG:32618');
    expect(screen.getByTestId('upload-error-title').textContent).toBe('Projection not recognized');
    expect((submitButton() as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(rejected, { target: { value: 'EPSG:4326' } });
    expect((submitButton() as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(submitButton());
    const lastCall = vi.mocked(submitUpload).mock.calls.at(-1);
    expect(lastCall?.[5]).toBe('EPSG:4326');
  });

  it('falls back to picked on malformed SOURCE_CRS_INVALID detail', async () => {
    vi.mocked(submitUpload).mockRejectedValue(asUploadError('SOURCE_CRS_REQUIRED', REQUIRED_DETAIL));

    renderShell();
    pickFile(new File(['geo'], 'plots.zip', { type: 'application/zip' }));

    fireEvent.click(submitButton());
    const select = await screen.findByTestId('source-crs-select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'EPSG:3857' } });

    vi.mocked(submitUpload).mockRejectedValueOnce(asUploadError('SOURCE_CRS_INVALID', { source_crs: 'EPSG:32618' }));
    fireEvent.click(submitButton());

    const retained = await screen.findByTestId('source-crs-select') as HTMLSelectElement;
    expect(retained.value).toBe('EPSG:3857');
    expect(screen.queryByTestId('source-crs-rejected')).toBeNull();
  });

  it('renders selector when SOURCE_CRS_REQUIRED arrives on the poll status error path', async () => {
    vi.mocked(submitUpload).mockResolvedValueOnce({
      job_id: 'job-async-refusal',
      list_id: 'list-async-refusal',
      state: 'queued',
    });
    vi.mocked(getUploadJobStatus).mockResolvedValueOnce({
      job_id: 'job-async-refusal',
      state: 'error',
      records_total: 0,
      records_processed: 0,
      locations_ok: null,
      locations_error: null,
      report_ready: false,
      records: null,
      list_id: 'list-async-refusal',
      run_id: null,
      list_status: null,
      computed: null,
      total: null,
      code: 'SOURCE_CRS_REQUIRED',
      message: 'SOURCE_CRS_REQUIRED',
      detail: REQUIRED_DETAIL,
    } as never);

    renderShell();
    pickFile(new File(['geo'], 'plots.zip', { type: 'application/zip' }));
    fireEvent.click(submitButton());

    const select = await screen.findByTestId('source-crs-select') as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(selectedValues(select)).toEqual(['']);
    expect(screen.getByTestId('source-crs-field')).toBeTruthy();
    expect(screen.getByTestId('source-crs-blocked')).toBeTruthy();
    expect(Array.from(select.options).map((option) => option.value))
      .toEqual(['', ...(REQUIRED_DETAIL.choices as string[])]);
  });

  it('renders selector when polling retries exhaust with SOURCE_CRS_REQUIRED', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(submitUpload).mockResolvedValueOnce({
        job_id: 'job-async-retry-exhausted',
        list_id: 'list-async-retry-exhausted',
        state: 'queued',
      });
      vi.mocked(getUploadJobStatus).mockRejectedValue(asUploadError('SOURCE_CRS_REQUIRED', REQUIRED_DETAIL) as never);

      renderShell();
      pickFile(new File(['geo'], 'plots.zip', { type: 'application/zip' }));
      fireEvent.click(submitButton());

      for (let i = 0; i < 4; i += 1) {
        await vi.advanceTimersByTimeAsync(1000);
      }

      const select = screen.getByTestId('source-crs-select') as HTMLSelectElement;
      expect(select.value).toBe('');
      expect(screen.getByTestId('source-crs-blocked')).toBeTruthy();
      expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it('pick + resubmit from poll-path refusal sends source_crs with same file object', async () => {
    const file = new File(['geo'], 'plots.zip', { type: 'application/zip' });
    vi.mocked(submitUpload)
      .mockResolvedValueOnce({
        job_id: 'job-async-resubmit',
        list_id: 'list-async-resubmit',
        state: 'queued',
      });
    vi.mocked(getUploadJobStatus).mockResolvedValueOnce({
      job_id: 'job-async-resubmit',
      state: 'error',
      records_total: 0,
      records_processed: 0,
      locations_ok: null,
      locations_error: null,
      report_ready: false,
      records: null,
      list_id: 'list-async-resubmit',
      run_id: null,
      list_status: null,
      computed: null,
      total: null,
      code: 'SOURCE_CRS_REQUIRED',
      message: 'SOURCE_CRS_REQUIRED',
      detail: REQUIRED_DETAIL,
    } as never);

    renderShell();
    pickFile(file);
    fireEvent.click(submitButton());

    const select = await screen.findByTestId('source-crs-select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'EPSG:3857' } });
    expect((submitButton() as HTMLButtonElement).disabled).toBe(false);

    vi.mocked(submitUpload).mockRejectedValueOnce(asUploadError('FILE_TOO_LARGE', {}));
    fireEvent.click(submitButton());

    const lastCall = vi.mocked(submitUpload).mock.calls.at(-1);
    expect(lastCall?.[0]).toBe(file);
    expect(lastCall?.[5]).toBe('EPSG:3857');

    const retained = await screen.findByTestId('source-crs-select') as HTMLSelectElement;
    expect(retained.value).toBe('EPSG:3857');
  });

  it('uses FAILED_OTHER path for non-UploadError throw and keeps pick', async () => {
    vi.mocked(submitUpload).mockRejectedValue(asUploadError('SOURCE_CRS_REQUIRED', REQUIRED_DETAIL));

    renderShell();
    pickFile(new File(['geo'], 'plots.zip', { type: 'application/zip' }));

    fireEvent.click(submitButton());
    const select = await screen.findByTestId('source-crs-select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'EPSG:3857' } });

    vi.mocked(submitUpload).mockRejectedValueOnce(new ApiError(500, 'boom'));
    fireEvent.click(submitButton());

    const retained = await screen.findByTestId('source-crs-select') as HTMLSelectElement;
    expect(retained.value).toBe('EPSG:3857');
    expect(screen.queryByTestId('source-crs-rejected')).toBeNull();
  });

  it('allows immediate resubmit after a refused submit without waiting a timer tick', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(submitUpload)
        .mockRejectedValueOnce(asUploadError('SOURCE_CRS_REQUIRED', REQUIRED_DETAIL))
        .mockRejectedValueOnce(asUploadError('FILE_TOO_LARGE', {}));

      renderShell();
      pickFile(new File(['geo'], 'plots.zip', { type: 'application/zip' }));
      fireEvent.click(submitButton());

      await Promise.resolve();
      await Promise.resolve();

      const select = screen.getByTestId('source-crs-select') as HTMLSelectElement;
      fireEvent.change(select, { target: { value: 'EPSG:3857' } });

      fireEvent.click(submitButton());
      expect(vi.mocked(submitUpload)).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens the picker for a geojson file refusal and sends the picked source_crs', async () => {
    const file = new File(['{}'], 'plots.geojson', { type: 'application/geo+json' });
    vi.mocked(inspectUpload).mockResolvedValueOnce({
      format: 'geojson',
      supported: true,
      header: ['Location_Name'],
      targets: [
        {
          target: 'location_name', column: 'Location_Name', method: 'exact', sample_values: ['A'],
          suggested_column: null, required: false, group: null,
        },
      ],
      geometry_source: 'file',
      notes: [],
      sample_rows: [['A']],
      size_suggestion: null,
      size_entry_enabled: false,
    } as never);
    vi.mocked(submitUpload)
      .mockRejectedValueOnce(asUploadError('SOURCE_CRS_REQUIRED', REQUIRED_DETAIL))
      .mockRejectedValueOnce(asUploadError('FILE_TOO_LARGE', {}));

    renderShell();
    pickFile(file);
    await screen.findByTestId('field-map-step');
    fireEvent.click(submitButton());

    const select = await screen.findByTestId('source-crs-select') as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.value))
      .toEqual(['', ...(REQUIRED_DETAIL.choices as string[])]);

    fireEvent.change(select, { target: { value: 'EPSG:3857' } });
    fireEvent.click(submitButton());

    const lastCall = vi.mocked(submitUpload).mock.calls.at(-1);
    expect(lastCall?.[0]).toBe(file);
    expect(lastCall?.[5]).toBe('EPSG:3857');
  });

  it('opens the picker for a csv with a mapped wkt column refusal and sends the picked source_crs', async () => {
    const file = new File(['Plot,geom_wkt\nA,POINT (10 1)\n'], 'plots.csv', { type: 'text/csv' });
    vi.mocked(inspectUpload).mockResolvedValueOnce({
      format: 'csv',
      supported: true,
      header: ['Plot', 'geom_wkt'],
      targets: [
        {
          target: 'latitude', column: null, method: 'none', sample_values: [],
          suggested_column: null, required: true, group: 'geometry',
        },
        {
          target: 'longitude', column: null, method: 'none', sample_values: [],
          suggested_column: null, required: true, group: 'geometry',
        },
        {
          target: 'geometry', column: 'geom_wkt', method: 'exact', sample_values: ['POINT (10 1)'],
          suggested_column: null, required: true, group: 'geometry',
        },
        {
          target: 'location_name', column: 'Plot', method: 'exact', sample_values: ['A'],
          suggested_column: null, required: false, group: null,
        },
      ],
      geometry_source: 'wkt',
      notes: [],
      sample_rows: [['A', 'POINT (10 1)']],
      size_suggestion: null,
      size_entry_enabled: false,
    } as never);
    vi.mocked(submitUpload)
      .mockRejectedValueOnce(asUploadError('SOURCE_CRS_REQUIRED', REQUIRED_DETAIL))
      .mockRejectedValueOnce(asUploadError('FILE_TOO_LARGE', {}));

    renderShell();
    pickFile(file);
    await screen.findByTestId('field-map-step');
    fireEvent.click(submitButton());

    const select = await screen.findByTestId('source-crs-select') as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.value))
      .toEqual(['', ...(REQUIRED_DETAIL.choices as string[])]);

    fireEvent.change(select, { target: { value: 'EPSG:3857' } });
    fireEvent.click(submitButton());

    const lastCall = vi.mocked(submitUpload).mock.calls.at(-1);
    expect(lastCall?.[0]).toBe(file);
    expect(lastCall?.[5]).toBe('EPSG:3857');
  });

  it('resume path keeps SOURCE_CRS_REQUIRED visible when no local request subject record exists', async () => {
    setPendingUploadJobId('job-resume-crs');
    vi.mocked(getUploadJobStatus).mockResolvedValueOnce({
      job_id: 'job-resume-crs',
      state: 'error',
      records_total: 0,
      records_processed: 0,
      locations_ok: null,
      locations_error: null,
      report_ready: false,
      records: null,
      list_id: 'list-resume-crs',
      run_id: null,
      list_status: null,
      computed: null,
      total: null,
      code: 'SOURCE_CRS_REQUIRED',
      message: 'SOURCE_CRS_REQUIRED',
      detail: REQUIRED_DETAIL,
    } as never);

    renderShell();

    await waitFor(() => {
      expect(screen.queryByTestId('upload-error-user-facing')).toBeTruthy();
    }, { timeout: 1500 });

    expect(screen.queryByTestId('source-crs-field')).toBeNull();
    expect(screen.queryByTestId('source-crs-select')).toBeNull();
  });
});
