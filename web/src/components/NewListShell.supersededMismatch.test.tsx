// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MetaValueProvider } from '../lib/meta';
import i18n from '../lib/i18n';
import type { FieldMapProposal } from '../types/results';

vi.mock('../lib/requestSubject', async () => {
  const actual = await vi.importActual<typeof import('../lib/requestSubject')>('../lib/requestSubject');
  return {
    ...actual,
    issueSubject: (subject: import('../lib/geomSelection').GeometrySubject) => (
      actual.issueSubject({ ...subject, epoch: subject.epoch + 1 })
    ),
  };
});

vi.mock('../api/endpoints', () => ({
  getDatasetProfiles: vi.fn(() => Promise.resolve(null)),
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

describe('NewListShell superseded CRS mismatch handling', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    vi.mocked(inspectUpload).mockResolvedValue(unsupportedProposal as never);
    vi.mocked(submitUpload).mockResolvedValue({
      job_id: 'job-mismatch',
      list_id: 'list-mismatch',
      state: 'queued',
    } as never);
  });

  it('retry-exhausted superseded CRS response surfaces an error (no empty create fallback)', async () => {
    vi.useFakeTimers();

    try {
      vi.mocked(getUploadJobStatus).mockRejectedValue({
        status: 422,
        code: 'SOURCE_CRS_REQUIRED',
        message: 'SOURCE_CRS_REQUIRED',
        detail: {
          choices: ['EPSG:4326', 'EPSG:3857'],
          hint: 'EPSG:3857',
          max_abs_coordinate: 20037508,
          locations: 2,
        },
      } as never);

      renderShell();
      pickFile(new File(['geo'], 'mismatch.zip', { type: 'application/zip' }));
      fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.uploadAndAnalyse', { ns: 'lists' }) }));

      await vi.advanceTimersByTimeAsync(0);
      expect(screen.getByText(i18n.t('upload.analysingTitle', { ns: 'lists' }))).toBeTruthy();

      for (let i = 0; i < 4; i += 1) {
        await vi.advanceTimersByTimeAsync(1000);
      }
      await vi.advanceTimersByTimeAsync(0);

      expect(screen.getByTestId('upload-error-user-facing')).toBeTruthy();
      expect(screen.getByText(i18n.t('upload.createTitle', { ns: 'lists' }))).toBeTruthy();
      expect(screen.queryByText(i18n.t('upload.analysingTitle', { ns: 'lists' }))).toBeNull();
      expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  }, 15000);
});
