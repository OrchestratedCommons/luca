// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import i18n from '../lib/i18n';
import { getUploadJobStatus, inspectUpload, submitUpload } from '../api/endpoints';
import { clearPendingUploadJobId } from '../lib/uploadSession';
import { csvProposal, uploadCsv, uploadXlsx, C4_UNITS, renderShell } from './NewListShell.testSupport';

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

describe('manual field-map step', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    clearPendingUploadJobId();
  });

  it('default-visible when uncertain; confident path gets summary + change control', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(csvProposal() as never);
    const first = renderShell();
    uploadCsv();

    expect(await screen.findByTestId('field-map-step')).toBeTruthy();
    expect(screen.getByTestId('field-map-table')).toBeTruthy();
    expect(screen.queryByTestId('field-map-summary')).toBeNull();
    expect(screen.getByTestId('field-map-row-location_name')).toBeTruthy();

    const confidentProposal = csvProposal({
      targets: [
        {
          target: 'latitude', column: 'Lat', method: 'exact', sample_values: ['1.0', '2.0'],
          suggested_column: null, required: true, group: 'geometry',
        },
        {
          target: 'longitude', column: 'Long', method: 'exact', sample_values: ['10.0', '20.0'],
          suggested_column: null, required: true, group: 'geometry',
        },
        {
          target: 'geometry', column: null, method: 'none', sample_values: [],
          suggested_column: null, required: false, group: 'geometry',
        },
        {
          target: 'location_name', column: null, method: 'none', sample_values: [],
          suggested_column: 'Plot', required: false, group: null,
        },
      ],
    });

    first.unmount();
    vi.mocked(inspectUpload).mockReset();
    vi.mocked(inspectUpload).mockResolvedValue(confidentProposal as never);
    renderShell();
    uploadCsv();

    expect(await screen.findByTestId('field-map-summary')).toBeTruthy();
    const advanced = screen.getByTestId('field-map-advanced');
    expect(advanced.textContent).toBe(i18n.t('upload.fieldMap.change', { ns: 'lists' }));
    fireEvent.click(advanced);
    expect(screen.getByTestId('field-map-table')).toBeTruthy();
  });

  it('submits the user override, not the confident auto-match', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(csvProposal() as never);
    vi.mocked(submitUpload).mockResolvedValue({ job_id: 'j', list_id: 'l', state: 'queued' } as never);
    vi.mocked(getUploadJobStatus).mockResolvedValue({
      job_id: 'j', state: 'analysing', records_total: 0, records_processed: 0,
      locations_ok: null, locations_error: null, report_ready: false, records: null,
      list_id: 'l', run_id: null, list_status: null, computed: null, total: null,
      code: null, message: null, detail: null,
    } as never);

    renderShell();
    uploadCsv();
    await screen.findByTestId('field-map-table');

    const latSelect = screen.getByLabelText(
      i18n.t('upload.fieldMap.selectAriaLabel', {
        ns: 'lists',
        field: i18n.t('upload.fieldMap.target.latitude', { ns: 'lists' }),
      }),
    );
    fireEvent.change(latSelect, { target: { value: 'survey_y' } });

    const lonSelect = screen.getByLabelText(
      i18n.t('upload.fieldMap.selectAriaLabel', {
        ns: 'lists',
        field: i18n.t('upload.fieldMap.target.longitude', { ns: 'lists' }),
      }),
    );
    fireEvent.change(lonSelect, { target: { value: 'Long' } });

    fireEvent.click(screen.getByRole('button', { name: /upload & analyze/i }));

    await screen.findByText(i18n.t('upload.analysingTitle', { ns: 'lists' }));
    const args = vi.mocked(submitUpload).mock.calls[0];
    // arg 3 is the SizingSpec slot; the field map follows it.
    expect(args[4]).toEqual({ latitude: 'survey_y', longitude: 'Long' });
  });

  it('submits non-geometry columns that the UI displays as chosen', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(csvProposal({
      targets: [
        {
          target: 'latitude', column: 'Lat', method: 'exact', sample_values: ['1.0', '2.0'],
          suggested_column: null, required: true, group: 'geometry',
        },
        {
          target: 'longitude', column: 'Long', method: 'exact', sample_values: ['10.0', '20.0'],
          suggested_column: null, required: true, group: 'geometry',
        },
        {
          target: 'geometry', column: null, method: 'none', sample_values: [],
          suggested_column: null, required: false, group: 'geometry',
        },
        {
          target: 'location_name', column: 'Plot', method: 'exact', sample_values: ['A', 'B'],
          suggested_column: null, required: false, group: null,
        },
      ],
    }) as never);
    vi.mocked(submitUpload).mockResolvedValue({ job_id: 'j-ui', list_id: 'l-ui', state: 'queued' } as never);
    vi.mocked(getUploadJobStatus).mockResolvedValue({
      job_id: 'j-ui', state: 'analysing', records_total: 0, records_processed: 0,
      locations_ok: null, locations_error: null, report_ready: false, records: null,
      list_id: 'l-ui', run_id: null, list_status: null, computed: null, total: null,
      code: null, message: null, detail: null,
    } as never);

    renderShell();
    uploadCsv();
    await screen.findByTestId('field-map-step');
    if (screen.queryByTestId('field-map-summary')) {
      fireEvent.click(screen.getByTestId('field-map-advanced'));
    }
    await screen.findByTestId('field-map-table');

    const locationNameSelect = screen.getByLabelText(
      i18n.t('upload.fieldMap.selectAriaLabel', {
        ns: 'lists',
        field: i18n.t('upload.fieldMap.target.location_name', { ns: 'lists' }),
      }),
    ) as HTMLSelectElement;
    expect(locationNameSelect.value).toBe('Plot');

    fireEvent.click(screen.getByRole('button', { name: /upload & analyze/i }));

    await screen.findByText(i18n.t('upload.analysingTitle', { ns: 'lists' }));
    const args = vi.mocked(submitUpload).mock.calls[0];
    expect(args[4]).toEqual({ location_name: 'Plot' });
  });

  it('passes geometrySource from the NewListShell call site for point/wkt/untouched/wkt-overrides-point', async () => {
    const seamProposal = csvProposal({
      header: ['Plot', 'Lat', 'Long', 'geom_wkt', 'geom_alt', 'survey_y'],
      targets: [
        {
          target: 'latitude', column: 'Lat', method: 'synonym', sample_values: ['1.0', '2.0'],
          suggested_column: null, required: true, group: 'geometry',
        },
        {
          target: 'longitude', column: 'Long', method: 'synonym', sample_values: ['10.0', '20.0'],
          suggested_column: null, required: true, group: 'geometry',
        },
        {
          target: 'geometry', column: 'geom_wkt', method: 'synonym', sample_values: ['POINT (10 1)'],
          suggested_column: null, required: true, group: 'geometry',
        },
        {
          target: 'location_name', column: null, method: 'none', sample_values: [],
          suggested_column: 'Plot', required: false, group: null,
        },
      ],
      sample_rows: [
        ['A', '1.0', '10.0', 'POINT (10 1)', 'POINT (11 2)', '5.5'],
        ['B', '2.0', '20.0', 'POINT (20 2)', 'POINT (21 3)', '6.5'],
      ],
      geometry_source: 'wkt',
    });

    vi.mocked(submitUpload).mockResolvedValue({ job_id: 'j-seam', list_id: 'l-seam', state: 'queued' } as never);
    vi.mocked(getUploadJobStatus).mockResolvedValue({
      job_id: 'j-seam', state: 'analysing', records_total: 0, records_processed: 0,
      locations_ok: null, locations_error: null, report_ready: false, records: null,
      list_id: 'l-seam', run_id: null, list_status: null, computed: null, total: null,
      code: null, message: null, detail: null,
    } as never);

    const cases: Array<{ name: string; mutate: () => void; expected: string | undefined }> = [
      {
        name: 'point',
        mutate: () => {
          const latSelect = screen.getByLabelText(
            i18n.t('upload.fieldMap.selectAriaLabel', {
              ns: 'lists',
              field: i18n.t('upload.fieldMap.target.latitude', { ns: 'lists' }),
            }),
          );
          fireEvent.change(latSelect, { target: { value: 'survey_y' } });
          const lonSelect = screen.getByLabelText(
            i18n.t('upload.fieldMap.selectAriaLabel', {
              ns: 'lists',
              field: i18n.t('upload.fieldMap.target.longitude', { ns: 'lists' }),
            }),
          );
          fireEvent.change(lonSelect, { target: { value: 'Long' } });
        },
        expected: 'point',
      },
      {
        name: 'wkt',
        mutate: () => {
          if (!screen.queryByTestId('field-map-row-geometry')) {
            const optionalToggle = screen.queryByTestId('field-map-optional-toggle');
            if (optionalToggle) fireEvent.click(optionalToggle);
          }
          const geometrySelect = screen.getByTestId('field-map-row-geometry').querySelector('select');
          expect(geometrySelect).toBeTruthy();
          fireEvent.change(geometrySelect as HTMLSelectElement, { target: { value: 'geom_alt' } });
        },
        expected: 'wkt',
      },
      { name: 'untouched', mutate: () => {}, expected: undefined },
      {
        name: 'wkt-overrides-point',
        mutate: () => {
          const latSelect = screen.getByLabelText(
            i18n.t('upload.fieldMap.selectAriaLabel', {
              ns: 'lists',
              field: i18n.t('upload.fieldMap.target.latitude', { ns: 'lists' }),
            }),
          );
          fireEvent.change(latSelect, { target: { value: 'survey_y' } });
          const lonSelect = screen.getByLabelText(
            i18n.t('upload.fieldMap.selectAriaLabel', {
              ns: 'lists',
              field: i18n.t('upload.fieldMap.target.longitude', { ns: 'lists' }),
            }),
          );
          fireEvent.change(lonSelect, { target: { value: 'Long' } });
          const advanced = screen.queryByTestId('field-map-advanced');
          if (advanced) fireEvent.click(advanced);
          if (!screen.queryByTestId('field-map-row-geometry')) {
            const optionalToggle = screen.queryByTestId('field-map-optional-toggle');
            if (optionalToggle) fireEvent.click(optionalToggle);
          }
          const geometrySelect = screen.getByTestId('field-map-row-geometry').querySelector('select');
          expect(geometrySelect).toBeTruthy();
          fireEvent.change(geometrySelect as HTMLSelectElement, { target: { value: 'geom_alt' } });
        },
        expected: 'wkt',
      },
    ];

    for (const c of cases) {
      clearPendingUploadJobId();
      vi.mocked(inspectUpload).mockReset();
      vi.mocked(inspectUpload).mockResolvedValue(seamProposal as never);
      vi.mocked(submitUpload).mockClear();
      vi.mocked(getUploadJobStatus).mockClear();

      const view = renderShell(C4_UNITS, true);
      uploadCsv();
      await vi.waitFor(() => {
        expect(screen.queryByTestId('field-map-advanced') || screen.queryByTestId('field-map-table')).toBeTruthy();
      });
      const advanced = screen.queryByTestId('field-map-advanced');
      if (advanced) fireEvent.click(advanced);
      await screen.findByTestId('field-map-table');

      c.mutate();
      fireEvent.click(screen.getByRole('button', { name: /upload & analyze/i }));
      await screen.findByText(i18n.t('upload.analysingTitle', { ns: 'lists' }));

      const args = vi.mocked(submitUpload).mock.calls[0];
      expect(args[6], c.name).toBe(c.expected);

      view.unmount();
      clearPendingUploadJobId();
    }
  });

  it('blocks submit when required targets are unmapped, and names them inline', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(csvProposal({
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
          target: 'geometry', column: null, method: 'none', sample_values: [],
          suggested_column: null, required: false, group: 'geometry',
        },
        {
          target: 'location_name', column: null, method: 'none', sample_values: [],
          suggested_column: null, required: false, group: null,
        },
      ],
      geometry_source: null,
    }) as never);

    renderShell();
    uploadCsv();

    const required = await screen.findByTestId('field-map-required');
    expect(required.getAttribute('role')).toBe('alert');
    expect(required.textContent).toContain(i18n.t('upload.fieldMap.target.latitude', { ns: 'lists' }));
    expect(required.textContent).toContain(i18n.t('upload.fieldMap.target.longitude', { ns: 'lists' }));
    expect(screen.queryByTestId('field-map-summary')).toBeNull();
    expect(screen.getByRole('button', { name: /upload & analyze/i }).hasAttribute('disabled')).toBe(true);
  });

  it('keeps submit disabled when payload omits required flags and no geometry mapping is present', async () => {
    const noRequiredFlagsTargets = csvProposal().targets.map((row) => {
      const { required, ...rest } = row;
      return {
        ...rest,
        column: null,
        method: 'none',
      };
    });

    vi.mocked(inspectUpload).mockResolvedValue(csvProposal({
      targets: noRequiredFlagsTargets,
      geometry_source: null,
    }) as never);

    renderShell();
    uploadCsv();

    const required = await screen.findByTestId('field-map-required');
    expect(required.textContent).toContain(i18n.t('upload.fieldMap.target.geometry', { ns: 'lists' }));
    expect(screen.getByRole('button', { name: /upload & analyze/i }).hasAttribute('disabled')).toBe(true);
  });

  it('single-column geometry option is hidden yet stays in the proposal; re-enables when shown', async () => {
    const noRequiredFlagsTargets = csvProposal().targets.map((row) => {
      const { required, ...rest } = row;
      return {
        ...rest,
        column: null,
        method: 'none',
      };
    });
    const proposal = csvProposal({
      targets: noRequiredFlagsTargets,
      geometry_source: null,
    });

    vi.mocked(inspectUpload).mockResolvedValue(proposal as never);

    // The location-shape-in-one-column mapping option is not visible, while the other mapping options
    // (latitude/longitude) stay untouched. The geometry target is still present in the proposal behind the
    // scenes.
    const first = renderShell();
    uploadCsv();

    await screen.findByTestId('field-map-step');
    expect(proposal.targets.some((row) => row.target === 'geometry')).toBe(true);
    expect(screen.getByTestId('field-map-row-latitude')).toBeTruthy();
    expect(screen.getByTestId('field-map-row-longitude')).toBeTruthy();
    expect(screen.queryByTestId('field-map-row-geometry')).toBeNull();
    expect(screen.queryByTestId('field-map-optional-toggle')).toBeNull();

    // Negative control: with the hide reverted (singleColumnGeometryVisible), the option renders again.
    first.unmount();
    vi.mocked(inspectUpload).mockReset();
    vi.mocked(inspectUpload).mockResolvedValue(proposal as never);
    renderShell(C4_UNITS, true);
    uploadCsv();

    await screen.findByTestId('field-map-row-geometry');
    expect(screen.getByTestId('field-map-row-geometry')).toBeTruthy();
  });

  it('keeps submit disabled when payload marks nothing required and no geometry mapping is present', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(csvProposal({
      targets: [
        {
          target: 'latitude', column: null, method: 'none', sample_values: [],
          suggested_column: null, required: false, group: 'geometry',
        },
        {
          target: 'longitude', column: null, method: 'none', sample_values: [],
          suggested_column: null, required: false, group: 'geometry',
        },
        {
          target: 'geometry', column: null, method: 'none', sample_values: [],
          suggested_column: null, required: false, group: 'geometry',
        },
        {
          target: 'location_name', column: null, method: 'none', sample_values: [],
          suggested_column: null, required: false, group: null,
        },
      ],
      geometry_source: null,
    }) as never);

    renderShell();
    uploadCsv();

    const required = await screen.findByTestId('field-map-required');
    expect(required.textContent).toContain(i18n.t('upload.fieldMap.target.latitude', { ns: 'lists' }));
    expect(required.textContent).toContain(i18n.t('upload.fieldMap.target.longitude', { ns: 'lists' }));
    expect(required.textContent).toContain(i18n.t('upload.fieldMap.target.geometry', { ns: 'lists' }));
    expect(screen.getByRole('button', { name: /upload & analyze/i }).hasAttribute('disabled')).toBe(true);
  });

  it('retraction protection: location_name unmapped with geometry mapped keeps submit enabled', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(csvProposal({
      header: ['Plot', 'geometry_wkt', 'misc'],
      targets: [
        {
          target: 'latitude', column: null, method: 'none', sample_values: [],
          suggested_column: null, required: false, group: 'geometry',
        },
        {
          target: 'longitude', column: null, method: 'none', sample_values: [],
          suggested_column: null, required: false, group: 'geometry',
        },
        {
          target: 'geometry', column: 'geometry_wkt', method: 'exact', sample_values: ['POINT (1 2)'],
          suggested_column: null, required: false, group: 'geometry',
        },
        {
          target: 'location_name', column: null, method: 'none', sample_values: [],
          suggested_column: 'Plot', required: false, group: null,
        },
      ],
      sample_rows: [
        ['Plot A', 'POINT (1 2)', 'foo'],
        ['Plot B', 'POINT (2 3)', 'bar'],
      ],
      geometry_source: 'wkt',
    }) as never);

    renderShell();
    uploadCsv();

    await screen.findByTestId('field-map-summary');
    fireEvent.click(screen.getByTestId('field-map-advanced'));
    expect(screen.getByTestId('field-map-row-location_name')).toBeTruthy();
    expect(screen.queryByTestId('field-map-required')).toBeNull();
    expect(screen.getByRole('button', { name: /upload & analyze/i }).hasAttribute('disabled')).toBe(false);
  });

  it('issues the inspect call for .xlsx', async () => {
    vi.mocked(inspectUpload).mockResolvedValue(csvProposal({ format: 'xlsx' }) as never);
    renderShell();
    uploadXlsx();

    expect(await screen.findByTestId('field-map-step')).toBeTruthy();
    expect(vi.mocked(inspectUpload)).toHaveBeenCalledTimes(1);
  });

  it('keeps unsupported inspect responses on the direct-upload path', async () => {
    vi.mocked(inspectUpload).mockResolvedValue({ format: 'txt', supported: false } as never);
    renderShell();
    const input = screen.getByLabelText(i18n.t('upload.fieldFileAriaLabel', { ns: 'lists' }));
    fireEvent.change(input, { target: { files: [new File(['x'], 'notes.txt', { type: 'text/plain' })] } });
    await Promise.resolve();
    expect(vi.mocked(inspectUpload)).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('field-map-step')).toBeNull();
  });

  it('shows fallback mapping UI when inspect is unavailable and the failure is not kill-switch-coded', async () => {
    vi.mocked(inspectUpload).mockRejectedValue(new Error('503'));
    renderShell();
    uploadCsv();
    await screen.findByTestId('field-map-inspect-failed');
    expect(screen.getByTestId('field-map-step')).toBeTruthy();
    expect(screen.getByRole('button', { name: /upload & analyze/i }).hasAttribute('disabled')).toBe(false);
  });
});
