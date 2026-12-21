// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import type { FieldMapProposal, UploadJobStatus } from '../types/results';

const crsEventLog: string[] = [];

vi.mock('../lib/crsDeclaration', async () => {
  const actual = await vi.importActual<typeof import('../lib/crsDeclaration')>('../lib/crsDeclaration');
  return {
    ...actual,
    crsDeclarationReducer: (
      state: import('../lib/crsDeclaration').SelectionCrsDeclaration,
      event: import('../lib/crsDeclaration').CrsEvent,
    ) => {
      crsEventLog.push(event.type);
      return actual.crsDeclarationReducer(state, event);
    },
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

import { getUploadJobStatus, inspectUpload, submitUpload } from '../api/endpoints';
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

const proposal = (): FieldMapProposal => ({
  format: 'csv',
  supported: true,
  header: ['Lat', 'Lon', 'Name'],
  targets: [
    {
      target: 'latitude',
      column: 'Lat',
      method: 'exact',
      sample_values: ['1'],
      suggested_column: null,
      required: true,
      group: 'geometry',
    },
    {
      target: 'longitude',
      column: 'Lon',
      method: 'exact',
      sample_values: ['2'],
      suggested_column: null,
      required: true,
      group: 'geometry',
    },
    {
      target: 'geometry',
      column: null,
      method: 'none',
      sample_values: [],
      suggested_column: null,
      required: false,
      group: 'geometry',
    },
    {
      target: 'location_name',
      column: 'Name',
      method: 'exact',
      sample_values: ['A'],
      suggested_column: null,
      required: false,
      group: null,
    },
  ],
  geometry_source: 'point',
  notes: [],
  sample_rows: [['1', '2', 'A']],
  size_suggestion: null,
  size_entry_enabled: false,
});

const baseStatus = (overrides: Partial<UploadJobStatus>): UploadJobStatus => ({
  job_id: 'job-crs-effects',
  state: 'analysing',
  records_total: 0,
  records_processed: 0,
  locations_ok: null,
  locations_error: null,
  report_ready: false,
  records: null,
  list_id: 'list-crs-effects',
  run_id: null,
  list_status: null,
  computed: null,
  total: null,
  code: null,
  message: null,
  detail: null,
  ...overrides,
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

describe('NewListShell CRS effect guards and supersession handling', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    crsEventLog.length = 0;
    localStorage.clear();
  });

  it('dispatches GEOMETRY_SUBJECT_CHANGED exactly twice across inspect transition despite extra renders', async () => {
    const inspectDeferred = deferred<FieldMapProposal>();
    vi.mocked(inspectUpload).mockReturnValue(inspectDeferred.promise as never);

    renderShell();
    pickFile(new File(['lat,lon'], 'plots.csv', { type: 'text/csv' }));

    await waitFor(() => {
      expect(crsEventLog.filter((type) => type === 'GEOMETRY_SUBJECT_CHANGED').length).toBeGreaterThan(0);
    });
    const baseline = crsEventLog.filter((type) => type === 'GEOMETRY_SUBJECT_CHANGED').length;

    const textboxes = screen.getAllByRole('textbox') as HTMLInputElement[];
    fireEvent.change(textboxes[0], { target: { value: 'One' } });
    fireEvent.change(textboxes[0], { target: { value: 'Two' } });
    fireEvent.change(textboxes[1], { target: { value: 'Coffee' } });

    await waitFor(() => {
      expect(crsEventLog.filter((type) => type === 'GEOMETRY_SUBJECT_CHANGED').length).toBe(baseline);
    });

    inspectDeferred.resolve(proposal());
    await screen.findByTestId('field-map-step');

    fireEvent.change((screen.getAllByRole('textbox') as HTMLInputElement[])[1], { target: { value: 'Cocoa' } });

    await waitFor(() => {
      expect(crsEventLog.filter((type) => type === 'GEOMETRY_SUBJECT_CHANGED').length).toBe(baseline + 1);
    });
  });

  it('ignores superseded poll CRS errors after reset when issuedFor is missing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    try {
      const poll2 = deferred<UploadJobStatus>();
      const poll3 = deferred<UploadJobStatus>();
      const pollSequence: Array<UploadJobStatus | Promise<UploadJobStatus>> = [
        baseStatus({ state: 'analysing' }),
        poll2.promise,
        poll3.promise,
      ];

      vi.mocked(inspectUpload).mockResolvedValue({ format: 'txt', supported: false } as never);
      vi.mocked(submitUpload).mockResolvedValue({
        job_id: 'job-crs-effects',
        list_id: 'list-crs-effects',
        state: 'queued',
      } as never);
      vi.mocked(getUploadJobStatus).mockImplementation(() => pollSequence.shift() as never);

      renderShell();
      pickFile(new File(['geo'], 'first.zip', { type: 'application/zip' }));
      fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.uploadAndAnalyse', { ns: 'lists' }) }));

      await waitFor(() => {
        expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(1);
      });

      await sleep(1100);
      await sleep(1100);
      expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledTimes(3);

      poll2.resolve(baseStatus({
        state: 'error',
        code: 'SOURCE_CRS_REQUIRED',
        message: 'SOURCE_CRS_REQUIRED',
        detail: {
          choices: ['EPSG:4326', 'EPSG:3857'],
          hint: 'EPSG:3857',
          max_abs_coordinate: 20037508,
          locations: 2,
        },
      }));

      await screen.findByTestId('source-crs-field');
      pickFile(new File(['geo'], 'second.zip', { type: 'application/zip' }));
      await waitFor(() => {
        expect(screen.queryByTestId('source-crs-field')).toBeNull();
      });

      const failedOtherBefore = crsEventLog.filter((type) => type === 'FAILED_OTHER').length;
      const hadErrorBannerBefore = Boolean(screen.queryByTestId('upload-error-user-facing'));

      poll3.resolve(baseStatus({
        state: 'error',
        code: 'SOURCE_CRS_REQUIRED',
        message: 'SOURCE_CRS_REQUIRED',
        detail: {
          choices: ['EPSG:4326', 'EPSG:3857'],
          hint: 'EPSG:3857',
          max_abs_coordinate: 20037508,
          locations: 2,
        },
      }));

      await sleep(50);

      expect(crsEventLog.filter((type) => type === 'FAILED_OTHER').length).toBe(failedOtherBefore);
      expect(warn).not.toHaveBeenCalledWith(
        '[NewListShell] Discarded superseded CRS poll response',
        expect.anything(),
      );
      expect(screen.queryByTestId('source-crs-field')).toBeNull();
      expect(Boolean(screen.queryByTestId('upload-error-user-facing'))).toBe(hadErrorBannerBefore);
    } finally {
      warn.mockRestore();
    }
  }, 15000);
});
