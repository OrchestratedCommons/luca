// SPDX-License-Identifier: Apache-2.0

// A new list uses the Global Settings exactly: the page states their name, load date and a link to Settings, with
// no run-only switch, candidate lines or list-check cost line. A refused upload keeps its named refusal and the
// single earlier-list retry.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import generatedRefusals from '../test/fixtures/sourceCrsRequired.generated.json';
import i18n from '../lib/i18n';
import { formatCostUsdBound } from '../lib/s3Reads';

vi.mock('../api/endpoints', () => ({
  commitUpload: vi.fn(),
  discardUpload: vi.fn(),
  getDatasetProfiles: vi.fn(),
  getUploadReadiness: vi.fn(),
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
  getDatasetProfiles,
  getSizeReadback,
  getUploadJobStatus,
  getUploadReadiness,
  submitUpload,
} from '../api/endpoints';
import NewListShell from './NewListShell';
import { MetaValueProvider } from '../lib/meta';
import type { AppMeta, DatasetProfileList, UploadJobStatus } from '../types/results';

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

const READINESS = {
  ready: true,
  code: null,
  dataset: null,
  list_checked_at: '2026-11-01T08:30:00Z',
  setup: { kind: 'latest', name: '__latest__' },
  list_check_cost: { requests: 1, max_bytes: 4097, max_cost_usd: 0.00041, price_label: 'AWS list prices' },
  follow_candidates: [{ dataset: 'int_dist', location: 's3://gnw/intdist.zarr', reason: 'profile', ef_only: false }],
} as const;

const profileList = (name: string, appliedAt: string | null, asOf: string | null = null): DatasetProfileList => ({
  builtin: { name: '__latest__', payload: { kind: 'p', version: 1, as_of: null, datasets: {} } },
  profiles: [],
  active: { name, applied_at: appliedAt, as_of: asOf, resolved: {} },
  state: 'applied',
});

const uploadFile = () => {
  fireEvent.change(screen.getByLabelText(i18n.t('upload.fieldFileAriaLabel', { ns: 'lists' })), {
    target: { files: [new File(['geo'], 'my-plots.zip', { type: 'application/zip' })] },
  });
};

const queuedStatus: UploadJobStatus = {
  job_id: 'job-1',
  state: 'queued',
  records_total: 0,
  records_processed: 0,
  locations_ok: null,
  locations_error: null,
  report_ready: false,
  records: null,
  list_id: 'list-1',
  run_id: null,
  list_status: null,
  computed: null,
  total: null,
  code: null,
  message: null,
  detail: null,
};

const CRS_REQUIRED = generatedRefusals.a2_csv_3857_xy_area_operator as Record<string, unknown>;
const asRefusal = (code: string, detail: Record<string, unknown>) => ({
  status: 422,
  code,
  message: code,
  detail,
});

describe('NewListShell WRI list check', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
    vi.mocked(getSizeReadback).mockResolvedValue({
      radius_m: 111.7, area_ha: 3.92, ring_inner_m: null, ring_outer_m: null, ring_area_ha: null,
    });
    vi.mocked(getUploadJobStatus).mockResolvedValue(queuedStatus);
    vi.mocked(getDatasetProfiles).mockResolvedValue(profileList('__latest__', '2026-12-03T08:00:00Z'));
    vi.mocked(getUploadReadiness).mockResolvedValue(READINESS);
  });

  it('T9 shows the Global Settings statement with name and load date and the settings link; no switch, candidate or list-cost line', async () => {
    render(shellTree());
    const statement = await screen.findByTestId('run-setup-statement');
    expect(statement.textContent).toBe(
      i18n.t('runSetup.latest', {
        ns: 'lists',
        name: i18n.t('dataUsed.latestProfile', { ns: 'common' }),
        date: '2026-12-03',
      }),
    );
    const hint = screen.getByTestId('run-setup-change-hint');
    const link = hint.querySelector('a');
    expect(link).toBeTruthy();
    expect(link!.getAttribute('href')).toBe('/settings');
    expect(link!.textContent).toBe(
      `${i18n.t('nav.settings', { ns: 'common' })} > ${i18n.t('settings.sourcesTitle', { ns: 'common' })}`,
    );
    expect(screen.getByTestId('upload-list-check-read').textContent)
      .toBe(i18n.t('upload.listCheckedAt', { ns: 'lists', date: '2026-11-01' }));
    expect(screen.queryByTestId('run-setup-switch')).toBeNull();
    expect(screen.queryByTestId('run-setup-candidates')).toBeNull();
    expect(screen.queryByTestId('run-setup-candidate-int_dist')).toBeNull();
    expect(screen.queryByTestId('upload-list-check-cost')).toBeNull();
  });

  it('T9 names a dated saved setup and says not recorded when the active entry does not match', async () => {
    vi.mocked(getUploadReadiness).mockResolvedValue({
      ...READINESS,
      setup: { kind: 'saved', name: 'Mid-2024 baseline' },
    });
    vi.mocked(getDatasetProfiles).mockResolvedValue(profileList('Mid-2024 baseline', '2026-12-18T08:00:00Z', '2024-06-30'));
    const first = render(shellTree());
    expect((await screen.findByTestId('run-setup-statement')).textContent).toBe(
      i18n.t('runSetup.dated', { ns: 'lists', name: 'Mid-2024 baseline', asOf: '2024-06-30', date: '2026-12-18' }),
    );
    first.unmount();

    vi.mocked(getDatasetProfiles).mockResolvedValue(profileList('Other', '2026-12-18T08:00:00Z'));
    vi.mocked(getUploadReadiness).mockResolvedValue({
      ...READINESS,
      setup: { kind: 'saved', name: 'Mid-2024 baseline' },
    });
    render(shellTree());
    expect((await screen.findByTestId('run-setup-statement')).textContent).toBe(
      i18n.t('runSetup.saved', { ns: 'lists', name: 'Mid-2024 baseline', date: i18n.t('rerun.notRecorded', { ns: 'lists' }) }),
    );
  });

  it('says the list has not been read when readiness has no read time', async () => {
    vi.mocked(getUploadReadiness).mockResolvedValue({ ...READINESS, list_checked_at: null });
    render(shellTree());
    expect((await screen.findByTestId('upload-list-check-read')).textContent)
      .toBe(i18n.t('upload.listNotRead', { ns: 'lists' }));
    expect(screen.queryByTestId('upload-list-check-cost')).toBeNull();
  });

  it('a refused check names its cause and the earlier-list button re-submits once with use_list_from', async () => {
    vi.mocked(submitUpload)
      .mockRejectedValueOnce({
        status: 409,
        code: 'RERUN_LIST_CHECK_FAILED',
        message: 'Could not read WRI’s list of current data (the manifest timed out)',
        detail: { cause: 'the manifest timed out', used_list_from: '2026-10-15T00:00:00Z' },
      })
      .mockResolvedValueOnce({ job_id: 'job-2', list_id: 'list-2', state: 'queued' });
    render(shellTree());
    uploadFile();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.uploadAndAnalyse', { ns: 'lists' }) }));

    const refused = await screen.findByTestId('upload-list-check-refused');
    expect(refused.textContent).toContain(i18n.t('upload.listCheckFailed', { ns: 'lists', cause: 'the manifest timed out' }));
    const button = screen.getByTestId('upload-use-earlier-list');
    expect(button.textContent).toBe(i18n.t('upload.useEarlierList', { ns: 'lists', date: '2026-10-15' }));
    fireEvent.click(button);

    await waitFor(() => expect(submitUpload).toHaveBeenCalledTimes(2));
    const first = vi.mocked(submitUpload).mock.calls[0];
    const second = vi.mocked(submitUpload).mock.calls[1];
    expect(second.slice(0, 8)).toEqual(first.slice(0, 8));
    expect(second[8]).toBe('2026-10-15T00:00:00Z');
    expect(second[9]).toBe(first[9]);
  });

  it('L7 readiness will_read_list shows the cost line and gates both submits until acknowledged, sends acknowledge_cost, and names an unknown cost; readiness without will_read_list shows neither', async () => {
    vi.mocked(getUploadReadiness).mockResolvedValue({
      ...READINESS,
      will_read_list: true,
      list_check_cost: { requests: 1, max_bytes: 4097, max_cost_usd: 0.00041, price_label: 'AWS list prices' },
    });
    vi.mocked(submitUpload).mockRejectedValue(asRefusal('UPLOAD_FAILED', {}));
    const view = render(shellTree());
    const costLine = await screen.findByTestId('upload-list-check-cost');
    expect(costLine.textContent).toBe(i18n.t('rerun.costListCheck', {
      ns: 'lists',
      cost: formatCostUsdBound(0.00041, 'en'),
    }));
    expect(screen.getByTestId('upload-list-check-caption').textContent)
      .toBe(i18n.t('rerun.latest.captionLocalCheck', { ns: 'lists' }));
    uploadFile();
    const submit = screen.getByRole('button', { name: i18n.t('upload.uploadAndAnalyse', { ns: 'lists' }) }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('upload-list-check-ack'));
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(submitUpload).toHaveBeenCalledTimes(1));
    expect(vi.mocked(submitUpload).mock.calls[0][9]).toBe(true);
    view.unmount();

    vi.mocked(submitUpload).mockClear();
    vi.mocked(getUploadReadiness).mockResolvedValue({
      ...READINESS,
      will_read_list: true,
      list_check_cost: null,
    });
    vi.mocked(submitUpload).mockRejectedValue(asRefusal('UPLOAD_FAILED', {}));
    const nullView = render(shellTree());
    expect((await screen.findByTestId('upload-list-check-cost')).textContent)
      .toBe(i18n.t('rerun.costListCheckUnknown', { ns: 'lists' }));
    expect(screen.getByTestId('upload-list-check-cost').textContent).not.toContain('$');
    nullView.unmount();

    vi.mocked(submitUpload).mockClear();
    vi.mocked(getUploadReadiness).mockResolvedValue({
      ...READINESS,
      setup: { kind: 'latest', name: '__latest__' },
    });
    vi.mocked(submitUpload).mockRejectedValue(asRefusal('UPLOAD_FAILED', {}));
    render(shellTree());
    await screen.findByTestId('run-setup-statement');
    expect(screen.queryByTestId('upload-list-check-cost')).toBeNull();
    expect(screen.queryByTestId('upload-list-check-ack')).toBeNull();
    uploadFile();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.uploadAndAnalyse', { ns: 'lists' }) }));
    await waitFor(() => expect(submitUpload).toHaveBeenCalledTimes(1));
    expect(vi.mocked(submitUpload).mock.calls[0][9]).toBeFalsy();
  });

  it('a refused check with no earlier list offers no button and sends nothing again', async () => {
    vi.mocked(submitUpload).mockRejectedValue({
      status: 409,
      code: 'RERUN_LIST_CHECK_FAILED',
      message: 'Could not read WRI’s list of current data.',
      detail: { cause: 'the manifest timed out', used_list_from: null },
    });
    render(shellTree());
    uploadFile();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.uploadAndAnalyse', { ns: 'lists' }) }));

    expect((await screen.findByTestId('upload-list-check-refused')).textContent)
      .toContain(i18n.t('upload.listCheckFailed', { ns: 'lists', cause: 'the manifest timed out' }));
    expect(screen.queryByTestId('upload-use-earlier-list')).toBeNull();
    expect(submitUpload).toHaveBeenCalledTimes(1);
  });

  it('A3 changing the declared CRS after a refused check withdraws the earlier-list button', async () => {
    vi.mocked(submitUpload)
      .mockRejectedValueOnce(asRefusal('SOURCE_CRS_REQUIRED', CRS_REQUIRED))
      .mockRejectedValueOnce({
        status: 409,
        code: 'RERUN_LIST_CHECK_FAILED',
        message: 'Could not read WRI’s list of current data.',
        detail: { cause: 'the manifest timed out', used_list_from: '2026-10-15T00:00:00Z' },
      });
    render(shellTree());
    uploadFile();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.uploadAndAnalyse', { ns: 'lists' }) }));

    const select = await screen.findByTestId('source-crs-select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'EPSG:3857' } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.uploadAndAnalyse', { ns: 'lists' }) }));

    await screen.findByTestId('upload-list-check-refused');
    expect(screen.getByTestId('upload-use-earlier-list')).toBeTruthy();
    const afterRefusal = screen.getByTestId('source-crs-select') as HTMLSelectElement;
    fireEvent.change(afterRefusal, { target: { value: 'EPSG:4326' } });
    await waitFor(() => expect(screen.queryByTestId('upload-use-earlier-list')).toBeNull());
    expect(submitUpload).toHaveBeenCalledTimes(2);
  });

  it('N1 a refused check shows exactly one alert, and editing the form withdraws the earlier-list button', async () => {
    vi.mocked(submitUpload).mockRejectedValue({
      status: 409,
      code: 'RERUN_LIST_CHECK_FAILED',
      message: 'Could not read WRI’s list of current data.',
      detail: { cause: 'the manifest timed out', used_list_from: '2026-10-15T00:00:00Z' },
    });
    render(shellTree());
    uploadFile();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.uploadAndAnalyse', { ns: 'lists' }) }));
    await screen.findByTestId('upload-list-check-refused');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByTestId('upload-use-earlier-list')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(i18n.t('upload.fieldFileAriaLabel', { ns: 'lists' })), {
      target: { files: [new File(['other'], 'other-plots.zip', { type: 'application/zip' })] },
    });
    expect(screen.queryByTestId('upload-use-earlier-list')).toBeNull();
    expect(submitUpload).toHaveBeenCalledTimes(1);
  });
});
