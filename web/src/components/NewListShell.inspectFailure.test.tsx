// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ApiError } from '../api/client';
import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';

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
import NewListShell from './NewListShell';

const UNITS = { area: ['ha'], radius: ['km'], buffer: ['km'] };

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

const pickGeoJson = () => {
  fireEvent.change(
    screen.getByLabelText(i18n.t('upload.fieldFileAriaLabel', { ns: 'lists' })),
    { target: { files: [new File(['{}'], 'plots.geojson', { type: 'application/geo+json' })] } },
  );
};

const submitButton = () => screen.getByRole('button', {
  name: i18n.t('upload.uploadAndAnalyse', { ns: 'lists' }),
});

describe('NewListShell inspect failures', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();

    vi.mocked(submitUpload).mockResolvedValue({
      job_id: 'job-inspect-fail',
      list_id: 'list-inspect-fail',
      state: 'queued',
    } as never);

    vi.mocked(getUploadJobStatus).mockResolvedValue({
      job_id: 'job-inspect-fail',
      state: 'analysing',
      records_total: 0,
      records_processed: 0,
      locations_ok: null,
      locations_error: null,
      report_ready: false,
      records: null,
      list_id: 'list-inspect-fail',
      run_id: null,
      list_status: null,
      computed: null,
      total: null,
      code: null,
      message: null,
      detail: null,
    } as never);
  });

  it('shows fallback mapping surface + retry UI on bare 503 inspect failure', async () => {
    vi.mocked(inspectUpload).mockRejectedValue({ status: 503, code: 'HTTP_503', message: 'temporary', detail: {} } as never);

    renderShell();
    pickGeoJson();

    const failed = await screen.findByTestId('field-map-inspect-failed');
    expect(failed.textContent).toContain(i18n.t('upload.fieldMap.inspectFailed', { ns: 'lists' }));
    expect(screen.getByTestId('field-map-inspect-retry')).toBeTruthy();
    expect(screen.getByTestId('field-map-step')).toBeTruthy();

    fireEvent.click(submitButton());
    await vi.waitFor(() => expect(vi.mocked(submitUpload)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(submitUpload).mock.calls[0][4]).toBeNull();
  });

  it('keeps only coded FIELD_MAP_UI_DISABLED 503 failures silent', async () => {
    vi.mocked(inspectUpload).mockRejectedValue({
      status: 503,
      code: 'FIELD_MAP_UI_DISABLED',
      message: 'Field-map UI disabled',
      detail: { code: 'FIELD_MAP_UI_DISABLED' },
    } as never);

    renderShell();
    pickGeoJson();

    await Promise.resolve();
    expect(screen.queryByTestId('field-map-step')).toBeNull();
    expect(screen.queryByTestId('field-map-inspect-failed')).toBeNull();

    fireEvent.click(submitButton());
    await vi.waitFor(() => expect(vi.mocked(submitUpload)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(submitUpload).mock.calls[0][4]).toBeNull();
  });

  it('shows retry UI and fallback mapping surface on network inspect failure', async () => {
    vi.mocked(inspectUpload).mockRejectedValue(new Error('network down'));

    renderShell();
    pickGeoJson();

    const failed = await screen.findByTestId('field-map-inspect-failed');
    expect(failed.textContent).toContain(i18n.t('upload.fieldMap.inspectFailed', { ns: 'lists' }));
    expect(screen.getByTestId('field-map-inspect-retry')).toBeTruthy();
    expect(screen.getByTestId('field-map-step')).toBeTruthy();

    fireEvent.click(submitButton());
    await vi.waitFor(() => expect(vi.mocked(submitUpload)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(submitUpload).mock.calls[0][4]).toBeNull();
  });

  it('shows retry UI on 500 inspect failure and retry re-calls inspect', async () => {
    vi.mocked(inspectUpload).mockRejectedValue(new ApiError(500, 'boom'));

    renderShell();
    pickGeoJson();

    await screen.findByTestId('field-map-inspect-failed');
    expect(screen.getByTestId('field-map-step')).toBeTruthy();
    const retry = screen.getByTestId('field-map-inspect-retry');
    fireEvent.click(retry);
    expect(vi.mocked(inspectUpload)).toHaveBeenCalledTimes(2);

    fireEvent.click(submitButton());
    await vi.waitFor(() => expect(vi.mocked(submitUpload)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(submitUpload).mock.calls[0][4]).toBeNull();
  });
});
