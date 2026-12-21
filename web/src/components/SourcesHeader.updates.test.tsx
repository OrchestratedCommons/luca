// SPDX-License-Identifier: Apache-2.0
//
// The Dataset sources header and the card's download line:
//   - Check for updates $ is one billed manifest read that refreshes every card; a failure names its cause
//   - the page-open update check still runs once
//   - Update all to latest is disabled with a stated reason when nothing is stale/moved; enabled, its one confirm
//     names every dataset that changes (and every one skipped) before anything runs
//   - local copies only; a copy whose production date / hash is already on disk is skipped and says so — never a
//     duplicate download; only the confirmed downloads start
//   - while a download runs the card shows Pause / Resume / Stop; Stop asks first and warns the partial copy is
//     discarded and the next download starts over

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useRef, useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import Settings from './Settings';
import SourcesHeader from './SourcesHeader';
import i18n from '../lib/i18n';
import { ageOf } from '../lib/dataUsed';
import type { SourceConfigItem, SourceDownloadJob, SourceUpdatePlan, SourceUpdatePlanItem } from '../types/results';

vi.mock('../api/endpoints', () => ({
  getProviderSettings: vi.fn(),
  getSourceSettings: vi.fn(),
  getCredentialSettings: vi.fn(async () => ({ master_key: { origin: 'none', path: null, beside_data: false }, credentials: [] })),
  deleteStoredCredential: vi.fn(),
  putProviderCredential: vi.fn(),
  putSourceSetting: vi.fn(),
  probeSourceSetting: vi.fn(),
  probeProviderCredential: vi.fn(),
  getMemorySettings: vi.fn(),
  putMemorySettings: vi.fn(),
  getFsList: vi.fn(async () => undefined),
  getDownloadPreflight: vi.fn(),
  getSourceSize: vi.fn(async () => undefined),
  startSourceDownload: vi.fn(),
  getSourceDownload: vi.fn(),
  sourceDownloadAction: vi.fn(),
  getSourceUpdates: vi.fn(),
  getUpdatePlan: vi.fn(),
  postUpdateAll: vi.fn(),
  checkS3Credential: vi.fn(),
  readUpstreamManifest: vi.fn(),
  selectSourceVersion: vi.fn(),
  adoptSourceFolder: vi.fn(),
  getDatasetProfiles: vi.fn(),
  resolveDatasetProfile: vi.fn(),
  applyDatasetProfile: vi.fn(),
  saveDatasetProfile: vi.fn(),
  renameDatasetProfile: vi.fn(),
  deleteDatasetProfile: vi.fn(),
  getLocalData: vi.fn(() => Promise.reject(new Error('unmocked getLocalData'))),
  getMapData: vi.fn(() => Promise.reject(new Error('unmocked getMapData'))),
  getMapDataDamaged: vi.fn(() => Promise.reject(new Error('unmocked getMapDataDamaged'))),
  getLists: vi.fn(() => Promise.reject(new Error('unmocked getLists'))),
}));

import {
  adoptSourceFolder,
  applyDatasetProfile,
  checkS3Credential,
  deleteDatasetProfile,
  getDatasetProfiles,
  getMemorySettings,
  getProviderSettings,
  getSourceDownload,
  getSourceSettings,
  getSourceUpdates,
  getUpdatePlan,
  postUpdateAll,
  putSourceSetting,
  readUpstreamManifest,
  renameDatasetProfile,
  saveDatasetProfile,
  selectSourceVersion,
  sourceDownloadAction,
  startSourceDownload,
} from '../api/endpoints';

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'common', ...(opts ?? {}) });
const ROOT = '/srv/state/datasets/gnw';
const src = (key: string, over: Partial<SourceConfigItem> = {}): SourceConfigItem => ({
  cfg_key: key, source_kind: 'local', location: `${ROOT}/${key}.zarr`, location_origin: 'store', credential_origin: 'none',
  credential_configured: false, username_configured: false, manifest_entry_name: `${key}_zarr`,
  upstream: { state: 'current', entry_name: `${key}_zarr` }, versions: [], cadence: 'static', recommended_sourcing: 'download_local', ...over,
});
const item = (key: string, over: Partial<SourceUpdatePlanItem> = {}): SourceUpdatePlanItem => ({
  cfg_key: key, state: 'stale', action: 'download', reason: null, destination: ROOT, version_id: `ver-${key}`, updatetime: '2026-07-08T00:00:00Z',
  copied_at: '2026-07-10T00:00:00Z', bytes: 4 * 1024 ** 3, entry_location: `s3://gnw/${key}.v2.zarr`, entry_updatetime: '2026-09-08T00:00:00Z',
  duplicate_version_id: null, ...over,
});
const job = (over: Partial<SourceDownloadJob>): SourceDownloadJob => ({
  job_id: 'dl-1', cfg_key: 'int_dist', source_uri: 's3://gnw/i.zarr', destination: ROOT, state: 'running', bytes_total: 8 * 1024 ** 3,
  bytes_done: 2 * 1024 ** 3, files_total: 10, files_done: 2, error_code: null, created_at: null, updated_at: null, completed_at: null,
  acknowledged_cost: true, ...over,
});
const PLAN_NONE: SourceUpdatePlan = { checked_at: '2026-09-24T02:00:00Z', datasets: [item('pixel_area', { state: 'current', action: 'skip', reason: 'up_to_date' })] };
const PLAN_MIXED: SourceUpdatePlan = {
  checked_at: '2026-09-24T02:00:00Z',
  datasets: [
    item('tcl_year'),
    item('tcl_drivers', { state: 'moved', action: 'skip', reason: 'same_version_on_disk', duplicate_version_id: 'ver-drv-2' }),
    item('pixel_area', { state: 'current', action: 'skip', reason: 'up_to_date' }),
  ],
};

const quiet = (sources: SourceConfigItem[], plan: SourceUpdatePlan) => {
  vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
  vi.mocked(getMemorySettings).mockRejectedValue(new Error('no memory in this test'));
  vi.mocked(getSourceSettings).mockResolvedValue({ sources } as any);
  vi.mocked(getSourceDownload).mockResolvedValue(null);
  vi.mocked(getSourceUpdates).mockResolvedValue({ checked_at: null, checked: true, datasets: [] });
  vi.mocked(getUpdatePlan).mockResolvedValue(plan);
  vi.mocked(checkS3Credential).mockResolvedValue({ valid: true, outcome: 'ok', credential_origin: 'store' } as any);
  vi.mocked(getDatasetProfiles).mockResolvedValue({ builtin: { name: '__latest__', payload: { kind: 'p', version: 1, as_of: null, datasets: {} } }, profiles: [], active: null, state: 'none' } as any);
};
const SOURCES = [src('pixel_area'), src('tcl_year', { upstream: { state: 'stale', entry_name: 'tcl_year_zarr' } }), src('tcl_drivers', { upstream: { state: 'moved', entry_name: 'tcl_drivers_zarr' } })];

describe('header: Check for updates $', () => {
  beforeEach(() => { vi.resetAllMocks(); quiet(SOURCES, PLAN_MIXED); });

  it('ONE billed WRI-list read, then every card is re-read; the note counts the newer versions and names the read date; the button carries $ + its hidden expansion', async () => {
    vi.mocked(getSourceUpdates).mockImplementation(async (_check, s3) => (s3
      ? { checked_at: '2026-09-24T03:00:00Z', checked: true, datasets: [], list_ok: true, list_read_at: '2026-09-24T03:00:00Z', list_failure_cause: null }
      : { checked_at: null, checked: true, datasets: [] }));
    render(<Settings />);
    const btn = await screen.findByTestId('check-updates');
    expect(btn.textContent).toContain('$');
    expect(btn.querySelector('.visually-hidden')?.textContent).toContain(t('settings.wizard.billedHidden'));
    const reads0 = vi.mocked(getSourceSettings).mock.calls.length;
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByTestId('check-updates-note').textContent).toBe(t('settings.header.checked', { count: 2, date: '2026-09-24' })));
    expect(getSourceUpdates).toHaveBeenCalledWith(true, true, true);
    expect(readUpstreamManifest).not.toHaveBeenCalled();
    expect(vi.mocked(getSourceSettings).mock.calls.length).toBeGreaterThan(reads0);
    expect(startSourceDownload).not.toHaveBeenCalled();
    expect(postUpdateAll).not.toHaveBeenCalled();
  });

  it('an S3 dataset with a newer edition says whether it moves on the next run or stays on the chosen edition', async () => {
    vi.mocked(getSourceUpdates).mockImplementation(async (_check, s3) => (s3
      ? {
        checked_at: '2026-09-24T03:00:00Z', checked: true, list_ok: true, list_read_at: '2026-09-24T03:00:00Z', list_failure_cause: null,
        datasets: [
          { cfg_key: 'int_dist', local_downloaded_at: null, local_bytes: 0, source_uri: 's3://gnw/i.zarr', state: 'moved', changed: true, error_code: null, source_kind: 's3', moves_on_next_run: true },
          { cfg_key: 'sbtn_area', local_downloaded_at: null, local_bytes: 0, source_uri: 's3://gnw/s.zarr', state: 'stale', changed: true, error_code: null, source_kind: 's3', moves_on_next_run: false },
        ],
      }
      : { checked_at: null, checked: true, datasets: [] }));
    render(<Settings />);
    fireEvent.click(await screen.findByTestId('check-updates'));
    const note = await screen.findByTestId('check-updates-note');
    expect(note.textContent).toContain(t('settings.header.checked', { count: 2, date: '2026-09-24' }));
    expect(note.textContent).toContain(t('settings.header.s3MovesOn', { name: t('settings.datasetName.int_dist') }));
    expect(note.textContent).toContain(t('settings.header.s3Stays', { name: t('settings.datasetName.sbtn_area') }));
    expect(t('settings.header.s3MovesOn', { name: 'X' })).toContain('Change');
    expect(note.textContent).not.toContain('moves to WRI');
  });

  it('a check that could not look names its cause (never "up to date")', async () => {
    quiet([src('pixel_area')], PLAN_NONE);
    vi.mocked(getSourceUpdates).mockImplementation(async (_check, s3) => (s3
      ? { checked_at: '2026-09-24T03:00:00Z', checked: true, datasets: [], list_ok: false, list_read_at: '2026-09-20T03:00:00Z', list_failure_cause: 'network' }
      : { checked_at: null, checked: true, datasets: [] }));
    render(<Settings />);
    fireEvent.click(await screen.findByTestId('check-updates'));
    const note = await screen.findByTestId('check-updates-note');
    expect(note.getAttribute('role')).toBe('alert');
    expect(note.textContent).toContain(t('settings.upstreamCause.network'));
    expect(note.textContent).not.toContain(t('settings.header.updateAllNone', { date: '2026-09-24', age: ageOf(t, '2026-09-24').text }));
    // N3: with no saved list read time on the cards, the reason says what was compared and reports no date
    const reason = screen.getByTestId('update-all-reason');
    expect(reason.textContent).toBe(t('settings.header.updateAllNoneNoDate'));
    expect(reason.textContent).not.toContain(t('settings.header.updateAllNone', { date: '2026-09-24', age: ageOf(t, '2026-09-24').text }));
  });

  it('A1 a successful check updates the header date and "up to date" from the refreshed cards', async () => {
    quiet([src('pixel_area')], PLAN_NONE);
    vi.mocked(getSourceUpdates).mockImplementation(async (_check, s3) => (s3
      ? { checked_at: '2026-09-24T03:00:00Z', checked: true, datasets: [], list_ok: true, list_read_at: '2026-09-24T03:00:00Z', list_failure_cause: null }
      : { checked_at: null, checked: true, datasets: [] }));
    const Harness = () => {
      const [sources, setSources] = useState([src('pixel_area')]);
      const refreshed = useRef(false);
      const onSourcesChanged = async () => {
        if (refreshed.current) return;
        refreshed.current = true;
        setSources([src('pixel_area', { manifest_read_at: '2026-09-24T03:00:00Z' })]);
      };
      return <SourcesHeader sources={sources} onSourcesChanged={onSourcesChanged} />;
    };
    render(<Harness />);
    expect(screen.getByTestId('list-read').textContent).toBe(t('settings.header.listNeverRead'));
    fireEvent.click(await screen.findByTestId('check-updates'));
    await waitFor(() => expect(screen.getByTestId('list-read').textContent)
      .toBe(t('settings.header.listReadOn', { date: '2026-09-24', age: ageOf(t, '2026-09-24').text })));
    await waitFor(() => expect(screen.getByTestId('update-all-reason').textContent)
      .toBe(t('settings.header.updateAllNone', { date: '2026-09-24', age: ageOf(t, '2026-09-24').text })));
  });

  it('N2 a later source refresh shows the saved card state instead of leaving a stale claim', async () => {
    quiet([src('pixel_area', { manifest_read_at: '2026-09-24T03:00:00Z' })], PLAN_NONE);
    const onSourcesChanged = vi.fn();
    const { rerender } = render(<SourcesHeader sources={[src('pixel_area', { manifest_read_at: '2026-09-24T03:00:00Z' })]} onSourcesChanged={onSourcesChanged} />);
    await waitFor(() => expect(screen.getByTestId('update-all-reason').textContent)
      .toBe(t('settings.header.updateAllNone', { date: '2026-09-24', age: ageOf(t, '2026-09-24').text })));
    rerender(<SourcesHeader
      sources={[src('pixel_area', { manifest_read_at: '2026-09-24T03:00:00Z', upstream: { state: 'stale', entry_name: 'pixel_area_zarr' } })]}
      onSourcesChanged={onSourcesChanged}
    />);
    await waitFor(() => expect(screen.getByTestId('update-all-reason').textContent)
      .not.toBe(t('settings.header.updateAllNone', { date: '2026-09-24', age: ageOf(t, '2026-09-24').text })));
    expect(screen.getByTestId('update-all-reason').textContent).toBe(t('settings.header.updateAllOnlyCopies'));
  });

  it('the page-open update check runs once', async () => {
    render(<Settings />);
    await screen.findByTestId('update-all');
    await waitFor(() => expect(getSourceUpdates).toHaveBeenCalledWith(true));
    expect(getSourceUpdates).toHaveBeenCalledTimes(1);
  });
  it('T1 the header and two cards show the same saved list date on first render; with none the never-read text shows and no empty date renders', async () => {
    const dated = [
      src('pixel_area', { manifest_read_at: '2026-12-03T08:00:00Z' }),
      src('sbtn_area', { manifest_read_at: '2026-12-03T08:00:00Z' }),
    ];
    quiet(dated, PLAN_NONE);
    const first = render(<Settings />);
    await waitFor(() => expect(screen.getByTestId('list-read').textContent).toBe(t('settings.header.listReadOn', { date: '2026-12-03', age: ageOf(t, '2026-12-03').text })));
    for (const key of ['pixel_area', 'sbtn_area']) {
      expect(screen.getByTestId(`source-status-word-${key}`).textContent).toBe(t('settings.card.statusUpToDate', { date: '2026-12-03', age: ageOf(t, '2026-12-03').text }));
    }
    expect(getSourceUpdates).not.toHaveBeenCalledWith(true, true, true);
    first.unmount();

    quiet([src('pixel_area'), src('sbtn_area')], PLAN_NONE);
    render(<Settings />);
    await waitFor(() => expect(screen.getByTestId('list-read').textContent).toBe(t('settings.header.listNeverRead')));
    expect(screen.getByTestId('list-read').textContent).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    for (const key of ['pixel_area', 'sbtn_area']) {
      const word = screen.getByTestId(`source-status-word-${key}`);
      expect(word.textContent).toBe(t('settings.card.statusUpToDateNoDate'));
      expect(word.textContent).not.toContain('{{date}}');
    }
  });

  it('T1 a saved list date with one card not checked asks for Check for updates instead of claiming every dataset matches', async () => {
    const unchecked = [
      src('pixel_area', { manifest_read_at: '2026-09-24T03:00:00Z', upstream: { state: 'check_failed', entry_name: 'pixel_area_zarr' } }),
      src('sbtn_area', { manifest_read_at: '2026-09-24T03:00:00Z' }),
    ];
    quiet(unchecked, PLAN_NONE);
    render(<SourcesHeader sources={unchecked} onSourcesChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('update-all-reason').textContent).toBe(t('settings.profiles.scopeCompare')));
    expect(screen.getByTestId('update-all-reason').textContent).not.toBe(t('settings.header.updateAllNone', { date: '2026-09-24', age: ageOf(t, '2026-09-24').text }));
  });

  it('T1 a saved list date with a literal not_checked card asks for Check for updates instead of claiming every dataset matches', async () => {
    const unchecked = [
      src('pixel_area', { manifest_read_at: '2026-09-24T03:00:00Z', upstream: { state: 'not_checked', entry_name: 'pixel_area_zarr' } }),
      src('sbtn_area', { manifest_read_at: '2026-09-24T03:00:00Z' }),
    ];
    quiet(unchecked, PLAN_NONE);
    render(<SourcesHeader sources={unchecked} onSourcesChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('update-all-reason').textContent).toBe(t('settings.profiles.scopeCompare')));
    expect(screen.getByTestId('update-all-reason').textContent).not.toBe(t('settings.header.updateAllNone', { date: '2026-09-24', age: ageOf(t, '2026-09-24').text }));
  });

  it('T10 differing manifest_read_at shows listReadMixed, keeps each card date and uses the no-date Update all wording; equal dates agree; an empty card is ignored', async () => {
    const mixed = [
      src('pixel_area', { manifest_read_at: '2026-12-03T08:00:00Z' }),
      src('sbtn_area', { manifest_read_at: '2026-12-04T08:00:00Z' }),
    ];
    quiet(mixed, PLAN_NONE);
    const view = render(<Settings />);
    await waitFor(() => expect(screen.getByTestId('list-read').textContent).toBe(t('settings.header.listReadMixed')));
    expect(screen.getByTestId('list-read').textContent).not.toBe(t('settings.header.listNeverRead'));
    expect(screen.getByTestId('list-read').textContent).not.toContain('2026-12-03');
    expect(screen.getByTestId('list-read').textContent).not.toContain('2026-12-04');
    await waitFor(() => expect(screen.getByTestId('source-status-word-pixel_area').textContent)
      .toBe(t('settings.card.statusUpToDate', { date: '2026-12-03', age: ageOf(t, '2026-12-03').text })));
    expect(screen.getByTestId('source-status-word-sbtn_area').textContent)
      .toBe(t('settings.card.statusUpToDate', { date: '2026-12-04', age: ageOf(t, '2026-12-04').text }));
    await waitFor(() => expect(screen.getByTestId('update-all-reason').textContent).toBe(t('settings.header.updateAllNoneNoDate')));
    view.unmount();

    const equal = [
      src('pixel_area', { manifest_read_at: '2026-12-03T08:00:00Z' }),
      src('sbtn_area', { manifest_read_at: '2026-12-03T08:00:00Z' }),
    ];
    quiet(equal, PLAN_NONE);
    const second = render(<Settings />);
    await waitFor(() => expect(screen.getByTestId('list-read').textContent).toBe(t('settings.header.listReadOn', { date: '2026-12-03', age: ageOf(t, '2026-12-03').text })));
    await waitFor(() => expect(screen.getByTestId('update-all-reason').textContent).toBe(t('settings.header.updateAllNone', { date: '2026-12-03', age: ageOf(t, '2026-12-03').text })));
    second.unmount();

    const partial = [
      src('pixel_area', { manifest_read_at: '2026-12-03T08:00:00Z' }),
      src('sbtn_area'),
    ];
    quiet(partial, PLAN_NONE);
    render(<Settings />);
    await waitFor(() => expect(screen.getByTestId('list-read').textContent).toBe(t('settings.header.listReadOn', { date: '2026-12-03', age: ageOf(t, '2026-12-03').text })));
    await waitFor(() => expect(screen.getByTestId('source-status-word-sbtn_area').textContent)
      .toBe(t('settings.card.statusUpToDate', { date: '2026-12-03', age: ageOf(t, '2026-12-03').text })));
  });

  it('T2 Update all state comes from the saved list and a later visit with no check shows the same header', async () => {
    const dated = [src('pixel_area', { manifest_read_at: '2026-12-03T08:00:00Z' })];
    quiet(dated, PLAN_NONE);
    const first = render(<Settings />);
    await waitFor(() => expect(screen.getByTestId('update-all-reason').textContent).toBe(t('settings.header.updateAllNone', { date: '2026-12-03', age: ageOf(t, '2026-12-03').text })));
    expect((screen.getByTestId('update-all') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('list-read').textContent).toBe(t('settings.header.listReadOn', { date: '2026-12-03', age: ageOf(t, '2026-12-03').text }));
    expect(getSourceUpdates).not.toHaveBeenCalledWith(true, true, true);
    first.unmount();

    render(<Settings />);
    await waitFor(() => expect(screen.getByTestId('list-read').textContent).toBe(t('settings.header.listReadOn', { date: '2026-12-03', age: ageOf(t, '2026-12-03').text })));
    expect(screen.getByTestId('update-all-reason').textContent).toBe(t('settings.header.updateAllNone', { date: '2026-12-03', age: ageOf(t, '2026-12-03').text }));
    expect(getSourceUpdates).not.toHaveBeenCalledWith(true, true, true);
  });

  it('T9 looking and Check for updates call no source write, profile apply/save or update-all endpoint', async () => {
    quiet(SOURCES, PLAN_MIXED);
    vi.mocked(getSourceUpdates).mockImplementation(async (_check, s3) => (s3
      ? { checked_at: '2026-09-24T03:00:00Z', checked: true, datasets: [], list_ok: true, list_read_at: '2026-09-24T03:00:00Z', list_failure_cause: null }
      : { checked_at: null, checked: true, datasets: [] }));
    render(<Settings />);
    await screen.findByTestId('update-all');
    fireEvent.click(await screen.findByTestId('check-updates'));
    await waitFor(() => expect(getSourceUpdates).toHaveBeenCalledWith(true, true, true));
    await waitFor(() => expect(screen.getByTestId('check-updates-note')).toBeTruthy());
    for (const fn of [
      putSourceSetting, selectSourceVersion, adoptSourceFolder, startSourceDownload, sourceDownloadAction,
      postUpdateAll, applyDatasetProfile, saveDatasetProfile, renameDatasetProfile, deleteDatasetProfile,
    ]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });
});

describe('Update all to latest', () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it('disabled with a stated reason when nothing is stale/moved', async () => {
    quiet([src('pixel_area')], PLAN_NONE);
    render(<Settings />);
    const btn = await screen.findByTestId('update-all') as HTMLButtonElement;
    await waitFor(() => expect(getUpdatePlan).toHaveBeenCalled());
    expect(btn.disabled).toBe(true);
    expect(screen.getByTestId('update-all-reason').textContent).toBe(t('settings.header.updateAllNoneNoDate'));
    expect(btn.getAttribute('aria-describedby')).toBe('update-all-reason');
  });

  it('says up to date with the saved list read date from the cards, without needing a fresh check', async () => {
    quiet([src('pixel_area', { manifest_read_at: '2026-09-24T03:00:00Z' })], PLAN_NONE);
    render(<Settings />);
    await waitFor(() => expect(screen.getByTestId('update-all-reason').textContent)
      .toBe(t('settings.header.updateAllNone', { date: '2026-09-24', age: ageOf(t, '2026-09-24').text })));
    expect(getSourceUpdates).not.toHaveBeenCalledWith(true, true, true);
  });

  it('a plan that could not be read says so (never "up to date", never "only local copies")', async () => {
    quiet([src('tcl_year', { upstream: { state: 'stale', entry_name: 'tcl_year_zarr' } })], PLAN_NONE);
    vi.mocked(getUpdatePlan).mockRejectedValue(new Error('boom'));
    render(<Settings />);
    await waitFor(() => expect(screen.getByTestId('update-all-reason').textContent).toBe(t('settings.header.planFailed')));
    expect((screen.getByTestId('update-all') as HTMLButtonElement).disabled).toBe(true);
    // a check whose plan re-read fails names that too, instead of counting zero newer versions
    vi.mocked(getSourceUpdates).mockImplementation(async (_check, s3) => (s3
      ? { checked_at: '2026-09-24T03:00:00Z', checked: true, datasets: [], list_ok: true, list_read_at: '2026-09-24T03:00:00Z', list_failure_cause: null }
      : { checked_at: null, checked: true, datasets: [] }));
    fireEvent.click(screen.getByTestId('check-updates'));
    await waitFor(() => expect(screen.getByTestId('check-updates-note').textContent).toBe(t('settings.header.planFailed')));
    expect(screen.getByTestId('check-updates-note').getAttribute('role')).toBe('alert');
  });

  it('local copies only: an S3 card with a newer entry does not enable it, and the reason says so', async () => {
    quiet([src('int_dist', { source_kind: 's3', location: 's3://gnw/i.zarr', upstream: { state: 'moved', entry_name: 'int_dist_zarr' } })], { checked_at: null, datasets: [] });
    render(<Settings />);
    await waitFor(() => expect(screen.getByTestId('update-all-reason').textContent).toBe(t('settings.header.updateAllOnlyCopies')));
    expect((screen.getByTestId('update-all') as HTMLButtonElement).disabled).toBe(true);
  });

  it('the ONE confirm names each dataset that changes and each one skipped BEFORE anything runs; only the confirmed downloads start', async () => {
    quiet(SOURCES, PLAN_MIXED);
    vi.mocked(postUpdateAll).mockResolvedValue({ plan: PLAN_MIXED, started: [job({ cfg_key: 'tcl_year', state: 'queued' })], refused: {} });
    render(<Settings />);
    const btn = await screen.findByTestId('update-all') as HTMLButtonElement;
    await waitFor(() => expect(btn.disabled).toBe(false));
    fireEvent.click(btn);
    const dialog = await screen.findByTestId('update-all-dialog');
    expect(dialog.getAttribute('role')).toBe('dialog');
    const items = within(dialog).getAllByRole('listitem').map((li) => li.getAttribute('data-testid'));
    expect(items).toEqual(['update-all-item-tcl_year', 'update-all-item-tcl_drivers']); // the current one is not listed
    expect(within(dialog).getByTestId('update-all-item-tcl_year').textContent).toBe(t('settings.header.updateDownload', { name: t('settings.datasetName.tcl_year'), gb: '4' }));
    expect(within(dialog).getByTestId('update-all-item-tcl_drivers').textContent).toBe(t('settings.header.updateSkipSame', { name: t('settings.datasetName.tcl_drivers') }));
    expect(postUpdateAll).not.toHaveBeenCalled();
    const confirm = within(dialog).getByTestId('update-all-confirm') as HTMLButtonElement;
    expect(confirm.textContent).toContain('$');
    expect(confirm.disabled).toBe(true); // the cost acknowledgement first
    fireEvent.click(within(dialog).getByTestId('update-all-ack'));
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(postUpdateAll).toHaveBeenCalledWith(['tcl_year'])); // never the duplicate
    await waitFor(() => expect(screen.queryByTestId('update-all-dialog')).toBeNull());
    expect(screen.getByTestId('update-all-result').textContent).toContain(t('settings.header.updateStarted', { count: 1 }));
    expect(startSourceDownload).not.toHaveBeenCalled(); // the server queues them (one oracle for plan + action)
  });

  it('when every newer version is already on this computer the confirm says so and downloads nothing', async () => {
    const plan: SourceUpdatePlan = { checked_at: null, datasets: [item('tcl_drivers', { state: 'moved', action: 'skip', reason: 'same_version_on_disk' })] };
    quiet(SOURCES, plan);
    render(<Settings />);
    const btn = await screen.findByTestId('update-all') as HTMLButtonElement;
    await waitFor(() => expect(btn.disabled).toBe(false));
    fireEvent.click(btn);
    const dialog = await screen.findByTestId('update-all-dialog');
    expect(within(dialog).getByTestId('update-all-nothing').textContent).toBe(t('settings.header.updateNothing'));
    expect(within(dialog).queryByTestId('update-all-ack')).toBeNull();
    expect((within(dialog).getByTestId('update-all-confirm') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('update-all-dialog')).toBeNull());
    expect(postUpdateAll).not.toHaveBeenCalled();
  });

  it('a dataset the server did not start is named with its reason', async () => {
    quiet(SOURCES, PLAN_MIXED);
    vi.mocked(postUpdateAll).mockResolvedValue({ plan: PLAN_MIXED, started: [], refused: { tcl_year: 'download_active' } });
    render(<Settings />);
    const btn = await screen.findByTestId('update-all') as HTMLButtonElement;
    await waitFor(() => expect(btn.disabled).toBe(false));
    fireEvent.click(btn);
    fireEvent.click(await screen.findByTestId('update-all-ack'));
    fireEvent.click(screen.getByTestId('update-all-confirm'));
    const result = await screen.findByTestId('update-all-result');
    expect(result.textContent).toContain(t('settings.header.updateRefused', { name: t('settings.datasetName.tcl_year'), reason: t('settings.header.reason.download_active') }));
  });
});

describe('the card download line: Pause / Resume / Stop', () => {
  beforeEach(() => { vi.resetAllMocks(); });
  const S3 = src('int_dist', { source_kind: 's3', location: 's3://gnw/i.zarr', cadence: 'monthly', recommended_sourcing: 'read_s3' });

  it('a running download shows Pause and Stop (no Resume); a paused one shows Resume and Stop', async () => {
    quiet([S3], { checked_at: null, datasets: [] });
    vi.mocked(getSourceDownload).mockResolvedValue(job({ state: 'running' }));
    vi.mocked(sourceDownloadAction).mockResolvedValue(job({ state: 'paused' }));
    render(<Settings />);
    await screen.findByTestId('download-job-int_dist');
    expect(screen.getByTestId('download-pause-int_dist')).toBeTruthy();
    expect(screen.getByTestId('download-stop-int_dist')).toBeTruthy();
    expect(screen.queryByTestId('download-resume-int_dist')).toBeNull();
    fireEvent.click(screen.getByTestId('download-pause-int_dist'));
    await waitFor(() => expect(sourceDownloadAction).toHaveBeenCalledWith('int_dist', 'dl-1', 'pause'));
    await screen.findByTestId('download-resume-int_dist');
    expect(screen.getByTestId('download-stop-int_dist')).toBeTruthy();
    expect(screen.queryByTestId('download-pause-int_dist')).toBeNull();
  });

  it('Stop asks first with the start-over warning; "Keep downloading" does nothing; "Stop and discard" stops', async () => {
    quiet([S3], { checked_at: null, datasets: [] });
    vi.mocked(getSourceDownload).mockResolvedValue(job({ state: 'paused' }));
    vi.mocked(sourceDownloadAction).mockResolvedValue(job({ state: 'cancelled' }));
    render(<Settings />);
    fireEvent.click(await screen.findByTestId('download-stop-int_dist'));
    const ask = await screen.findByTestId('download-stop-dialog-int_dist');
    expect(ask.getAttribute('role')).toBe('alertdialog');
    expect(within(ask).getByTestId('download-stop-warning-int_dist').textContent).toBe(t('settings.card.stopWarning'));
    fireEvent.click(within(ask).getByTestId('download-stop-keep-int_dist'));
    await waitFor(() => expect(screen.queryByTestId('download-stop-dialog-int_dist')).toBeNull());
    expect(sourceDownloadAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('download-stop-int_dist'));
    fireEvent.click(await screen.findByTestId('download-stop-confirm-int_dist'));
    await waitFor(() => expect(sourceDownloadAction).toHaveBeenCalledWith('int_dist', 'dl-1', 'cancel'));
    await waitFor(() => expect(screen.queryByTestId('download-job-int_dist')).toBeNull()); // a stopped job leaves no strip
  });
});
