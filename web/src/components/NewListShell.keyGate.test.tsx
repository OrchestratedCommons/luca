// SPDX-License-Identifier: Apache-2.0

// The add-location key gate: when readiness says the WRI online datasets have no AWS key, the page
// shows the named copy with a Settings link before either creation block, and neither can submit.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../lib/i18n';
import { getUploadErrorCopy } from '../lib/uploadErrors';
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

import { getSizeReadback, getUploadReadiness, submitUpload } from '../api/endpoints';
import NewListShell from './NewListShell';
import { MetaValueProvider } from '../lib/meta';
import type { AppMeta } from '../types/results';

const UNITS = { area: ['ha'], radius: ['km'], buffer: ['m'] };

const meta: AppMeta = {
  loss_years: [2024, 2025],
  driver_keys: [],
  driver_labels: {},
  none_floor_ha: 0.01,
  mixed_threshold: 0.5,
  show_eudr_badge: false,
  units: UNITS,
};

const shellTree = () => (
  <MetaValueProvider value={meta}>
    <MemoryRouter>
      <NewListShell />
    </MemoryRouter>
  </MetaValueProvider>
);

const readiness = {
  ready: false,
  code: 'DATASETS_KEY_MISSING',
  dataset: 'pixel_area',
};

describe('the add-location key gate', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSizeReadback).mockResolvedValue({
      radius_m: 111.7, area_ha: 3.92, ring_inner_m: null, ring_outer_m: null, ring_area_ha: null,
    });
    vi.mocked(getUploadReadiness).mockResolvedValue(readiness);
  });

  it('blocks submit without key, showing the named copy and a Settings link', async () => {
    render(shellTree());

    const gate = await screen.findByTestId('upload-key-gate');
    const copy = getUploadErrorCopy('DATASETS_KEY_MISSING');
    expect(gate.textContent).toContain(copy.title);
    expect(gate.textContent).toContain(copy.body);

    const labelKeys = [
      'nav.settings',
      'settings.credentialsTitle',
      'settings.awsCardTitle',
      'settings.checkCredentials',
      'settings.save',
    ];
    for (const key of labelKeys) {
      expect(copy.action).toContain(i18n.t(key));
    }
    for (const lng of ['en', 'es', 'fr', 'id', 'pt']) {
      const action = i18n.t('errors.DATASETS_KEY_MISSING.action', { ns: 'upload', lng });
      for (const key of labelKeys) {
        expect(action).toContain(i18n.t(key, { lng }));
      }
    }

    const link = screen.getByRole('link', { name: copy.action });
    expect(link.getAttribute('href')).toBe('/settings');

    const uploadSubmit = screen.getByRole('button', {
      name: i18n.t('upload.uploadAndAnalyse', { ns: 'lists' }),
    });
    expect(uploadSubmit.hasAttribute('disabled')).toBe(true);
    fireEvent.click(uploadSubmit);

    fireEvent.click(screen.getByTestId('add-mode-manual'));
    const manualSubmit = screen.getByRole('button', {
      name: i18n.t('upload.manual.submit', { ns: 'lists' }),
    });
    expect(manualSubmit.hasAttribute('disabled')).toBe(true);
    fireEvent.click(manualSubmit);

    await vi.waitFor(() => expect(getUploadReadiness).toHaveBeenCalledTimes(1));
    expect(vi.mocked(submitUpload)).not.toHaveBeenCalled();
  });

  it('leaves the gate open when the readiness read fails', async () => {
    vi.mocked(getUploadReadiness).mockRejectedValue(new ApiError(503, 'readiness unavailable'));

    render(shellTree());

    await vi.waitFor(() => expect(getUploadReadiness).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('upload-key-gate')).toBeNull();
  });
});
