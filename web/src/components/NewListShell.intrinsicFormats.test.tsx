// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import intrinsicGolden from '../test/fixtures/inspectIntrinsic.generated.json';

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

const pickFile = (file: File) => {
  fireEvent.change(
    screen.getByLabelText(i18n.t('upload.fieldFileAriaLabel', { ns: 'lists' })),
    { target: { files: [file] } },
  );
};

const submitButton = () => screen.getByRole('button', {
  name: i18n.t('upload.uploadAndAnalyse', { ns: 'lists' }),
}) as HTMLButtonElement;

describe('NewListShell intrinsic formats', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();

    vi.mocked(inspectUpload).mockImplementation(async (file: File) => {
      if (file.name.endsWith('.geojson')) return intrinsicGolden.geojson as never;
      if (file.name.endsWith('.kml')) return intrinsicGolden.kml as never;
      return { format: 'txt', supported: false } as never;
    });

    vi.mocked(submitUpload).mockResolvedValue({
      job_id: 'job-intrinsic',
      list_id: 'list-intrinsic',
      state: 'queued',
    } as never);

    vi.mocked(getUploadJobStatus).mockResolvedValue({
      job_id: 'job-intrinsic',
      state: 'analysing',
      records_total: 0,
      records_processed: 0,
      locations_ok: null,
      locations_error: null,
      report_ready: false,
      records: null,
      list_id: 'list-intrinsic',
      run_id: null,
      list_status: null,
      computed: null,
      total: null,
      code: null,
      message: null,
      detail: null,
    } as never);
  });

  it('file picker accepts every backend-registered extension, including .kml', () => {
    renderShell();
    const input = screen.getByLabelText(i18n.t('upload.fieldFileAriaLabel', { ns: 'lists' }));
    expect(input.getAttribute('accept')).toContain('.kml');
  });

  it('renders the editable table for .geojson and submits the displayed location mapping', async () => {
    const file = new File(['{}'], 'plots.geojson', { type: 'application/geo+json' });
    renderShell();
    pickFile(file);

    expect(await screen.findByTestId('field-map-step')).toBeTruthy();
    expect(screen.getByTestId('field-map-table')).toBeTruthy();
    expect(screen.getByTestId('field-map-geometry-from-file')).toBeTruthy();
    expect(screen.queryByTestId('field-map-summary')).toBeNull();
    expect(screen.getByTestId('field-map-row-location_name')).toBeTruthy();
    expect(screen.queryByTestId('field-map-row-latitude')).toBeNull();
    expect(screen.queryByTestId('field-map-row-longitude')).toBeNull();
    expect(screen.queryByTestId('field-map-row-geometry')).toBeNull();
    expect(submitButton().disabled).toBe(false);

    const locationSelect = screen.getByLabelText(
      i18n.t('upload.fieldMap.selectAriaLabel', {
        ns: 'lists',
        field: i18n.t('upload.fieldMap.target.location_name', { ns: 'lists' }),
      }),
    ) as HTMLSelectElement;
    expect(locationSelect.value).toBe('Plot');

    expect(vi.mocked(inspectUpload)).toHaveBeenCalledWith(file);

    fireEvent.click(submitButton());
    await vi.waitFor(() => expect(vi.mocked(submitUpload)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(submitUpload).mock.calls[0][4]).toEqual({ location_name: 'Plot' });
  });

  it('renders the editable table for .kml and submits with no field map when unmapped', async () => {
    const file = new File(['<kml></kml>'], 'plots.kml', { type: 'application/vnd.google-earth.kml+xml' });
    renderShell();
    pickFile(file);

    expect(await screen.findByTestId('field-map-step')).toBeTruthy();
    expect(screen.getByTestId('field-map-table')).toBeTruthy();
    expect(screen.getByTestId('field-map-geometry-from-file')).toBeTruthy();
    expect(screen.queryByTestId('field-map-summary')).toBeNull();
    expect(screen.getByTestId('field-map-row-location_name')).toBeTruthy();
    expect(screen.queryByTestId('field-map-row-latitude')).toBeNull();
    expect(screen.queryByTestId('field-map-row-longitude')).toBeNull();
    expect(screen.queryByTestId('field-map-row-geometry')).toBeNull();
    expect(submitButton().disabled).toBe(false);

    const locationSelect = screen.getByLabelText(
      i18n.t('upload.fieldMap.selectAriaLabel', {
        ns: 'lists',
        field: i18n.t('upload.fieldMap.target.location_name', { ns: 'lists' }),
      }),
    ) as HTMLSelectElement;
    expect(locationSelect.value).toBe('');

    expect(vi.mocked(inspectUpload)).toHaveBeenCalledWith(file);

    fireEvent.click(submitButton());
    await vi.waitFor(() => expect(vi.mocked(submitUpload)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(submitUpload).mock.calls[0][4]).toBeNull();
  });

  it('keeps unsupported formats on the direct-upload path', async () => {
    renderShell();
    pickFile(new File(['x'], 'notes.txt', { type: 'text/plain' }));

    await Promise.resolve();
    expect(vi.mocked(inspectUpload)).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('field-map-step')).toBeNull();
  });
});
