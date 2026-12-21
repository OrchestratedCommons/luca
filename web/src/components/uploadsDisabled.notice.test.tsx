// SPDX-License-Identifier: Apache-2.0

// When the server config disables uploads, every list-creating route answers 503 with the code
// UPLOADS_DISABLED. The new-list page (from the first header inspection on) and the run-again dialog show a
// translated notice that says so and how to enable uploads, never the generic server-error copy.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ApiError } from '../api/client';
import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import { getUploadErrorCopy, isUploadsDisabledError } from '../lib/uploadErrors';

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
  getRerunPreview: vi.fn(),
  startRerun: vi.fn(),
}));

import { getRerunPreview, inspectUpload, startRerun, submitUpload } from '../api/endpoints';
import NewListShell from './NewListShell';
import RerunDialog from './RerunDialog';

const LOCALES = ['en', 'es', 'fr', 'id', 'pt'] as const;
const DISABLED = { status: 503, code: 'UPLOADS_DISABLED', message: 'Uploads are disabled in the server config', detail: {} };
const copyIn = (lng: string, field: 'title' | 'body' | 'action', code = 'UPLOADS_DISABLED') =>
  i18n.t(`errors.${code}.${field}`, { ns: 'upload', lng });

beforeEach(() => {
  vi.resetAllMocks();
  void i18n.changeLanguage('en');
});

describe('the uploads-disabled copy', () => {
  it.each(LOCALES)('is its own translated copy in %s, naming the config switch', (lng) => {
    for (const field of ['title', 'body', 'action'] as const) {
      expect(copyIn(lng, field)).not.toBe(copyIn(lng, field, '_fallback5xx'));
      expect(copyIn(lng, field)).not.toBe(`errors.UPLOADS_DISABLED.${field}`);
    }
    expect(copyIn(lng, 'action')).toContain('ingest.upload_enabled: true');
    if (lng !== 'en') expect(copyIn(lng, 'body')).not.toBe(copyIn('en', 'body'));
  });

  it('getUploadErrorCopy maps the code to that copy', () => {
    expect(getUploadErrorCopy('UPLOADS_DISABLED').title).toBe(copyIn('en', 'title'));
  });

  it('recognises the code top-level, in detail.code and on an ApiError, and only on a 503', () => {
    expect(isUploadsDisabledError(DISABLED)).toBe(true);
    expect(isUploadsDisabledError({ status: 503, code: 'HTTP_503', message: '', detail: { code: 'UPLOADS_DISABLED' } })).toBe(true);
    expect(isUploadsDisabledError(new ApiError(503, 'x', 'UPLOADS_DISABLED'))).toBe(true);
    expect(isUploadsDisabledError({ ...DISABLED, status: 500 })).toBe(false);
    expect(isUploadsDisabledError({ status: 503, code: 'HTTP_503', message: '', detail: {} })).toBe(false);
    expect(isUploadsDisabledError(null)).toBe(false);
  });
});

describe('the new-list page', () => {
  it('shows the notice as soon as the header inspection is refused, not the inspect-retry hint', async () => {
    vi.mocked(inspectUpload).mockRejectedValue(DISABLED as never);
    render(
      <MetaValueProvider value={{
        loss_years: [2024, 2025], driver_keys: [], driver_labels: {}, none_floor_ha: 0.01,
        mixed_threshold: 0.5, show_eudr_badge: false, units: { area: ['ha'], radius: ['km'], buffer: ['km'] },
      }}>
        <MemoryRouter><NewListShell /></MemoryRouter>
      </MetaValueProvider>,
    );
    fireEvent.change(
      screen.getByLabelText(i18n.t('upload.fieldFileAriaLabel', { ns: 'lists' })),
      { target: { files: [new File(['{}'], 'plots.geojson', { type: 'application/geo+json' })] } },
    );
    expect((await screen.findByTestId('upload-error-title')).textContent).toBe(copyIn('en', 'title'));
    expect(screen.getByTestId('upload-error-action').textContent).toBe(copyIn('en', 'action'));
    expect(screen.queryByTestId('field-map-inspect-failed')).toBeNull();
    expect(submitUpload).not.toHaveBeenCalled();
  });
});

describe('the run-again dialog', () => {
  it('shows the translated notice instead of the raw refusal', async () => {
    vi.mocked(getRerunPreview).mockResolvedValue({
      list_id: 'L1', name: 'L', new_name: 'L (2)', location_count: 2,
      datasets: [], billed: [], estimate: null, price_label: '',
    } as never);
    vi.mocked(startRerun).mockRejectedValue(new ApiError(503, 'Uploads are disabled in the server config', 'UPLOADS_DISABLED'));
    render(<MemoryRouter><RerunDialog listId="L1" listName="L" onClose={() => {}} /></MemoryRouter>);
    await screen.findByTestId('rerun-confirm');
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    fireEvent.click(screen.getByTestId('rerun-confirm'));
    const notice = await screen.findByTestId('rerun-uploads-disabled');
    expect(notice.textContent).toContain(copyIn('en', 'body'));
    expect(notice.textContent).toContain(copyIn('en', 'action'));
    expect(screen.queryByText(/Uploads are disabled in the server config/)).toBeNull();
  });
});
