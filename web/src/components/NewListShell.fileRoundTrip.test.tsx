// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import generatedRefusals from '../test/fixtures/sourceCrsRequired.generated.json';
import { MetaValueProvider } from '../lib/meta';
import i18n from '../lib/i18n';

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

import { submitUpload } from '../api/endpoints';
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

describe('NewListShell file input + source CRS round-trip', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
  });

  it('keeps picked CRS when the same file is re-chosen after SOURCE_CRS_REQUIRED', async () => {
    const file = new File(['geo'], 'plots.zip', { type: 'application/zip' });
    vi.mocked(submitUpload)
      .mockRejectedValueOnce(asUploadError('SOURCE_CRS_REQUIRED', REQUIRED_DETAIL))
      .mockRejectedValueOnce(asUploadError('FILE_TOO_LARGE', {}));

    renderShell();
    pickFile(file);
    fireEvent.click(submitButton());

    const select = await screen.findByTestId('source-crs-select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'EPSG:3857' } });

    pickFile(file);

    const retained = screen.queryByTestId('source-crs-select') as HTMLSelectElement | null;
    expect(retained).not.toBeNull();
    expect(retained?.value).toBe('EPSG:3857');

    fireEvent.click(submitButton());

    expect(vi.mocked(submitUpload).mock.calls).toHaveLength(2);
    expect(vi.mocked(submitUpload).mock.calls[1][0]).toBe(file);
    expect(vi.mocked(submitUpload).mock.calls[1][5]).toBe('EPSG:3857');
  });

  it('does not clear selected file or CRS when file picker is cancelled', async () => {
    const file = new File(['geo'], 'plots.zip', { type: 'application/zip' });
    vi.mocked(submitUpload)
      .mockRejectedValueOnce(asUploadError('SOURCE_CRS_REQUIRED', REQUIRED_DETAIL))
      .mockRejectedValueOnce(asUploadError('FILE_TOO_LARGE', {}));

    renderShell();
    pickFile(file);
    fireEvent.click(submitButton());

    const select = await screen.findByTestId('source-crs-select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'EPSG:3857' } });

    fireEvent.change(uploadInput(), { target: { files: [] } });

    const retained = screen.queryByTestId('source-crs-select') as HTMLSelectElement | null;
    expect(retained).not.toBeNull();
    expect(retained?.value).toBe('EPSG:3857');
    expect((submitButton() as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(submitButton());

    expect(vi.mocked(submitUpload).mock.calls).toHaveLength(2);
    expect(vi.mocked(submitUpload).mock.calls[1][0]).toBe(file);
    expect(vi.mocked(submitUpload).mock.calls[1][5]).toBe('EPSG:3857');
  });

  it('still resets declaration when a different file is chosen', async () => {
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

  it('shows selected filename after SOURCE_CRS_REQUIRED round-trip', async () => {
    const file = new File(['geo'], 'plots.zip', { type: 'application/zip' });
    vi.mocked(submitUpload).mockRejectedValueOnce(asUploadError('SOURCE_CRS_REQUIRED', REQUIRED_DETAIL));

    renderShell();
    pickFile(file);
    fireEvent.click(submitButton());

    await screen.findByTestId('source-crs-select');

    const selected = screen.getByTestId('selected-file-name');
    expect(selected.textContent).toContain(i18n.t('upload.selectedFileLabel', { ns: 'lists' }));
    expect(selected.textContent).toContain('plots.zip');
  });
});
