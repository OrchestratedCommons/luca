// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import type { FieldMapProposal } from '../types/results';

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

import { inspectUpload } from '../api/endpoints';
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

const proposal = (nameColumn: string): FieldMapProposal => ({
  format: 'geojson',
  supported: true,
  header: [nameColumn],
  targets: [
    {
      target: 'location_name',
      column: nameColumn,
      method: 'exact',
      sample_values: ['A'],
      suggested_column: null,
      required: false,
      group: null,
    },
  ],
  geometry_source: 'file',
  notes: [],
  sample_rows: [['A']],
  size_suggestion: null,
  size_entry_enabled: false,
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

const pickFile = (file: File) => {
  fireEvent.change(
    screen.getByLabelText(i18n.t('upload.fieldFileAriaLabel', { ns: 'lists' })),
    { target: { files: [file] } },
  );
};

describe('NewListShell selection state model', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
  });

  it('ignores out-of-order stale inspect responses (last chosen wins)', async () => {
    const a = deferred<FieldMapProposal>();
    const b = deferred<FieldMapProposal>();

    vi.mocked(inspectUpload).mockImplementation((file: File) => {
      if (file.name === 'a.geojson') return a.promise as never;
      if (file.name === 'b.geojson') return b.promise as never;
      return Promise.resolve({ format: 'txt', supported: false } as never);
    });

    renderShell();

    pickFile(new File(['{}'], 'a.geojson', { type: 'application/geo+json' }));
    pickFile(new File(['{}'], 'b.geojson', { type: 'application/geo+json' }));

    b.resolve(proposal('BName'));
    await screen.findByTestId('field-map-step');

    a.resolve(proposal('AName'));
    await waitFor(() => {
      const select = screen.getByLabelText(
        i18n.t('upload.fieldMap.selectAriaLabel', {
          ns: 'lists',
          field: i18n.t('upload.fieldMap.target.location_name', { ns: 'lists' }),
        }),
      ) as HTMLSelectElement;
      expect(select.value).toBe('BName');
    });
  });

  it('ignores superseded inspect failures and keeps the latest proposal', async () => {
    const a = deferred<FieldMapProposal>();
    const b = deferred<FieldMapProposal>();

    vi.mocked(inspectUpload).mockImplementation((file: File) => {
      if (file.name === 'a.geojson') return a.promise as never;
      if (file.name === 'b.geojson') return b.promise as never;
      return Promise.resolve({ format: 'txt', supported: false } as never);
    });

    renderShell();

    pickFile(new File(['{}'], 'a.geojson', { type: 'application/geo+json' }));
    pickFile(new File(['{}'], 'b.geojson', { type: 'application/geo+json' }));

    b.resolve(proposal('BName'));
    await screen.findByTestId('field-map-step');

    a.reject(new Error('stale failure'));
    await waitFor(() => {
      expect(screen.queryByTestId('field-map-inspect-failed')).toBeNull();
      const select = screen.getByLabelText(
        i18n.t('upload.fieldMap.selectAriaLabel', {
          ns: 'lists',
          field: i18n.t('upload.fieldMap.target.location_name', { ns: 'lists' }),
        }),
      ) as HTMLSelectElement;
      expect(select.value).toBe('BName');
    });
  });
});
