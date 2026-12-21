// SPDX-License-Identifier: Apache-2.0
//
// Dataset sources: kind-specific Location (rooted folder picker for Local, bucket + prefix for
// S3), no https option, dataset size (unknown until the explicit billed Check size), the download gated on a
// destination under an approved root AND the cost acknowledgement, the job states (progress; "Download incomplete" +
// ELECTIVE Resume; done -> the card shows the local copy), and the update awareness block naming the changed datasets.
// The Location rows live in the Advanced drawer, the download in the wizard, the job on the card.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import Settings from './Settings';
import i18n from '../lib/i18n';
import { day } from '../lib/dataUsed';
import { openAdvanced, openWizard } from '../test/settingsSources';
import type { SourceConfigItem, SourceDownloadJob } from '../types/results';
import { AWS_KEY_ID_PREFIX } from '../test/fakeKeys';

vi.mock('../api/endpoints', () => ({
  getProviderSettings: vi.fn(),
  getSourceSettings: vi.fn(),
  // The Credentials panel; a quiet default (no credentials listed)
  getCredentialSettings: vi.fn(async () => ({ master_key: { origin: 'none', path: null, beside_data: false }, credentials: [] })),
  deleteStoredCredential: vi.fn(),
  putProviderCredential: vi.fn(),
  putSourceSetting: vi.fn(),
  probeSourceSetting: vi.fn(),
  probeProviderCredential: vi.fn(),
  getMemorySettings: vi.fn(),
  putMemorySettings: vi.fn(),
  getFsList: vi.fn(),
  getDownloadPreflight: vi.fn(),
  getSourceSize: vi.fn(),
  startSourceDownload: vi.fn(),
  getSourceDownload: vi.fn(),
  sourceDownloadAction: vi.fn(),
  getSourceUpdates: vi.fn(),
  checkS3Credential: vi.fn(),
  readUpstreamManifest: vi.fn(),
  selectSourceVersion: vi.fn(),
  adoptSourceFolder: vi.fn(),
  getLocalData: vi.fn(() => Promise.reject(new Error('unmocked getLocalData'))),
  getMapData: vi.fn(() => Promise.reject(new Error('unmocked getMapData'))),
  getMapDataDamaged: vi.fn(() => Promise.reject(new Error('unmocked getMapDataDamaged'))),
  getLists: vi.fn(() => Promise.reject(new Error('unmocked getLists'))),
}));

import {
  checkS3Credential,
  getDownloadPreflight,
  getFsList,
  getProviderSettings,
  getSourceDownload,
  getSourceSettings,
  getSourceSize,
  getSourceUpdates,
  putSourceSetting,
  readUpstreamManifest,
  sourceDownloadAction,
  startSourceDownload,
} from '../api/endpoints';

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'common', ...(opts ?? {}) });

const S3_SOURCE: SourceConfigItem = {
  cfg_key: 'pixel_area',
  source_kind: 's3',
  location: 's3://gnw-monitoring-data/pixel.zarr',
  location_origin: 'store',
  credential_origin: 'stored',
  credential_configured: true,
  username_configured: true,
  requester_pays: true,
  local_copy: null,
};
const LOCAL_SOURCE: SourceConfigItem = {
  cfg_key: 'sbtn_area',
  source_kind: 'local',
  location: '/srv/state/datasets/gnw/sbtn.zarr',
  location_origin: 'store',
  credential_origin: 'none',
  credential_configured: false,
  username_configured: false,
  local_copy: { destination: '/srv/state/datasets/gnw/sbtn.zarr', source_uri: 's3://gnw-monitoring-data/sbtn.zarr', downloaded_at: '2026-09-23T10:00:00Z', bytes_total: 3 * 1024 ** 3, files_total: 17 },
};
const job = (over: Partial<SourceDownloadJob>): SourceDownloadJob => ({
  job_id: 'dl-1', cfg_key: 'pixel_area', source_uri: S3_SOURCE.location ?? "", destination: '/srv/state/datasets/gnw', state: 'running',
  bytes_total: 4 * 1024 ** 3, bytes_done: 1024 ** 3, files_total: 20, files_done: 5, error_code: null,
  created_at: '2026-09-23T10:00:00Z', updated_at: '2026-09-23T10:01:00Z', completed_at: null, acknowledged_cost: true, ...over,
});

const quiet = () => {
  vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
  vi.mocked(getMemorySettings).mockRejectedValue(new Error('no memory in this test'));
  vi.mocked(getSourceSize).mockImplementation(async (cfg_key: string) => ({ cfg_key, method: 'unknown', bytes: null, files: null, billed: false }));
  vi.mocked(getSourceDownload).mockResolvedValue(null);
  vi.mocked(getSourceUpdates).mockResolvedValue({ checked_at: '2026-09-23T12:00:00Z', checked: true, datasets: [] });
  vi.mocked(getFsList).mockResolvedValue({ roots: ['/srv/state/datasets'], dir: null, parent: null, entries: [{ name: 'datasets', path: '/srv/state/datasets' }] });
  // The wizard's free STS check on open: a working shared credential (the credential step is skipped)
  vi.mocked(checkS3Credential).mockResolvedValue({ valid: true, outcome: 'ok', principal: 'user/x', account_last4: '0001', access_key_hint: AWS_KEY_ID_PREFIX + '…0001', credential_origin: 'store', aws_error_code: null });
};
import { getMemorySettings } from '../api/endpoints';

describe('Settings sources', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    quiet();
  });

  it('Location meaning: no https option; Local shows the folder picker with Browse, S3 shows bucket + prefix with its helper', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [S3_SOURCE, LOCAL_SOURCE] } as any);
    render(<Settings />);
    // The local copy in use rides the collapsed card's Using line (the copy's month)
    expect((await screen.findByTestId('source-using-sbtn_area')).textContent).toBe(t('settings.card.usingCopy', { date: day(LOCAL_SOURCE.local_copy!.downloaded_at) }));
    await openAdvanced();
    const selects = (await screen.findAllByLabelText(t('settings.sourceKind'))) as HTMLSelectElement[];
    expect(Array.from(selects[0].options).map((o) => o.value)).toEqual(['local', 's3']);
    expect(screen.getByTestId('source-location-pixel_area')).toBeTruthy();
    expect(screen.getByTestId('source-bucket-helper-pixel_area').textContent).toContain(t('settings.sourceBucketLabel'));
    expect(screen.getByTestId('source-bucket-helper-pixel_area').textContent).toContain(t('settings.sourceBucketHelper'));
    // the local row: the folder field + Browse
    expect((screen.getByTestId('source-folder-sbtn_area-input') as HTMLInputElement).value).toBe(LOCAL_SOURCE.location);
    expect(screen.getByTestId('source-folder-sbtn_area-browse')).toBeTruthy();
  });

  it('Browse lists the approved roots, descends into directories only, and "Use this folder" fills the field', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [LOCAL_SOURCE] } as any);
    vi.mocked(getFsList).mockImplementation(async (dir?: string) => {
      if (!dir) return { roots: ['/srv/state/datasets'], dir: null, parent: null, entries: [{ name: 'datasets', path: '/srv/state/datasets' }] };
      if (dir === '/srv/state/datasets') return { roots: ['/srv/state/datasets'], dir, parent: null, entries: [{ name: 'gnw', path: '/srv/state/datasets/gnw' }] };
      return { roots: ['/srv/state/datasets'], dir, parent: '/srv/state/datasets', entries: [] };
    });
    render(<Settings />);
    await openAdvanced();
    fireEvent.click(await screen.findByTestId('source-folder-sbtn_area-browse'));
    await screen.findByTestId('source-folder-sbtn_area-panel');
    expect((await screen.findByTestId('source-folder-sbtn_area-current')).textContent).toBe(t('settings.browseRoots'));
    fireEvent.click(screen.getByTestId('source-folder-sbtn_area-entry'));
    await waitFor(() => expect(screen.getByTestId('source-folder-sbtn_area-current').textContent).toBe('/srv/state/datasets'));
    fireEvent.click(screen.getByTestId('source-folder-sbtn_area-entry'));
    await waitFor(() => expect(screen.getByTestId('source-folder-sbtn_area-current').textContent).toBe('/srv/state/datasets/gnw'));
    fireEvent.click(screen.getByTestId('source-folder-sbtn_area-use'));
    expect((screen.getByTestId('source-folder-sbtn_area-input') as HTMLInputElement).value).toBe('/srv/state/datasets/gnw');
    // three Browse listings + ONE roots read on mount (the outside-the-roots power-user note)
    expect(getFsList).toHaveBeenCalledTimes(4);
    expect(screen.queryByTestId('source-folder-sbtn_area-outside-roots')).toBeNull(); // the chosen folder is under a root
  });

  it('with no roots configured Browse says so and offers nothing', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [LOCAL_SOURCE] } as any);
    vi.mocked(getFsList).mockResolvedValue({ roots: [], dir: null, parent: null, entries: [] });
    render(<Settings />);
    await openAdvanced();
    fireEvent.click(await screen.findByTestId('source-folder-sbtn_area-browse'));
    expect((await screen.findByTestId('source-folder-sbtn_area-noroots')).textContent).toBe(t('settings.browseNoRoots'));
    expect(screen.queryByTestId('source-folder-sbtn_area-entry')).toBeNull();
  });

  it('the size is "not known" and makes NO billed call on render; Check size $ is the explicit press', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [S3_SOURCE] } as any);
    vi.mocked(getSourceSize).mockImplementation(async (cfg_key: string, listing: boolean) =>
      listing
        ? { cfg_key, method: 'listing', bytes: 98.4 * 1024 ** 3, files: 1200, billed: true }
        : { cfg_key, method: 'unknown', bytes: null, files: null, billed: false });
    render(<Settings />);
    const dialog = await openWizard('pixel_area');
    fireEvent.click(within(dialog).getByTestId('wizard-path-b-pixel_area'));
    fireEvent.click(await within(dialog).findByTestId('wizard-next-pixel_area'));
    await waitFor(() => expect(dialog.getAttribute('data-step')).toBe('dest'));
    const pre = within(dialog).getByTestId('download-preflight-pixel_area');
    expect(pre.textContent).toContain(t('settings.downloadNeedsUnknown'));
    expect(within(dialog).getByText(t('settings.sizeBilledNote'))).toBeTruthy();
    expect(getSourceSize).toHaveBeenCalledWith('pixel_area', false);
    expect(getSourceSize).not.toHaveBeenCalledWith('pixel_area', true);
    const check = within(dialog).getByTestId('size-check-pixel_area');
    expect(check.textContent).toContain('$');
    fireEvent.click(check);
    await waitFor(() => expect(within(dialog).getByTestId('download-preflight-pixel_area').textContent).toContain('98.4'));
    expect(getSourceSize).toHaveBeenCalledWith('pixel_area', true);
  });

  it('the download needs a destination under a root (preflight) AND the cost acknowledgement; the refusal names the rule', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [S3_SOURCE] } as any);
    vi.mocked(getSourceSize).mockImplementation(async (cfg_key: string) => ({ cfg_key, method: 'listing', bytes: 2 * 1024 ** 3, files: 20, billed: true }));
    vi.mocked(getDownloadPreflight).mockImplementation(async (_k: string, dir: string) => {
      if (dir.startsWith('/srv/state/datasets')) return { dir, exists: true, is_dir: true, writable: true, free_bytes: 400 * 1024 ** 3 };
      throw new Error('not_under_download_root');
    });
    vi.mocked(startSourceDownload).mockResolvedValue(job({ state: 'queued', bytes_done: 0, files_done: 0 }));
    render(<Settings />);
    const dialog = await openWizard('pixel_area');
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    fireEvent.click(within(dialog).getByTestId('wizard-path-b-pixel_area'));
    fireEvent.click(await within(dialog).findByTestId('wizard-next-pixel_area'));
    await waitFor(() => expect(dialog.getAttribute('data-step')).toBe('dest'));
    const next = within(dialog).getByTestId('wizard-next-pixel_area') as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    // a destination outside every root: refused by name, Next stays disabled with the reason in text
    fireEvent.change(within(dialog).getByTestId('download-dest-pixel_area-input'), { target: { value: '/etc' } });
    await waitFor(() => expect(within(dialog).getByTestId('wizard-reason-pixel_area').textContent).toBe(t('settings.downloadRefused.not_under_download_root')));
    expect(next.disabled).toBe(true);
    // a destination under a root with room: preflight shows needs/free and Next enables
    fireEvent.change(within(dialog).getByTestId('download-dest-pixel_area-input'), { target: { value: '/srv/state/datasets/gnw' } });
    await waitFor(() => expect(within(dialog).getByTestId('download-preflight-pixel_area').textContent).toContain('400'));
    expect(within(dialog).getByTestId('download-preflight-pixel_area').textContent).toContain('2');
    await waitFor(() => expect(next.disabled).toBe(false));
    fireEvent.click(next);
    await waitFor(() => expect(dialog.getAttribute('data-step')).toBe('confirmB'));
    expect(within(dialog).getByTestId('wizard-costs-pixel_area').textContent).toContain(t('settings.wizard.costPay'));
    const start = within(dialog).getByTestId('download-start-pixel_area') as HTMLButtonElement;
    expect(start.textContent).not.toContain('$'); // what the press bills is the sentence above the buttons
    expect(within(dialog).getByTestId('wizard-billed-now-pixel_area').textContent).toContain('0.09');
    expect(start.disabled).toBe(true); // the cost acknowledgement first
    fireEvent.click(within(dialog).getByTestId('download-ack-pixel_area'));
    expect(start.disabled).toBe(false);
    vi.mocked(getSourceDownload).mockResolvedValue(job({ state: 'queued', bytes_done: 0, files_done: 0 }));
    fireEvent.click(start);
    await waitFor(() => expect(startSourceDownload).toHaveBeenCalledWith('pixel_area', { destination: '/srv/state/datasets/gnw', acknowledge_cost: true }));
    // an S3 source with the credential in use downloads straight away: no manifest read, no probe, no save
    expect(readUpstreamManifest).not.toHaveBeenCalled();
    expect(putSourceSetting).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId('wizard-pixel_area')).toBeNull());
  });

  it('a running job shows progress with Pause/Cancel; Change opens read-only while it runs', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [S3_SOURCE] } as any);
    vi.mocked(getSourceDownload).mockResolvedValue(job({ state: 'running' }));
    vi.mocked(sourceDownloadAction).mockResolvedValue(job({ state: 'pausing' }));
    render(<Settings />);
    const row = await screen.findByTestId('download-job-pixel_area');
    expect(row.getAttribute('data-state')).toBe('running');
    expect(screen.getByTestId('source-status-word-pixel_area').textContent).toBe(t('settings.card.statusDownloading'));
    expect(screen.getByTestId('source-using-pixel_area').textContent).toBe(t('settings.card.usingDownloading', { done: '1', total: '4' }));
    const bar = screen.getByTestId('download-progress-pixel_area') as HTMLProgressElement;
    expect(bar.value).toBe(1024 ** 3);
    expect(bar.getAttribute('aria-valuetext')).toContain('GB');
    const dialog = await openWizard('pixel_area');
    expect(dialog.getAttribute('data-step')).toBe('read-only');
    expect(within(dialog).getByTestId('wizard-download-running-pixel_area').textContent).toBe(t('settings.wizard.downloadRunning'));
    fireEvent.click(within(dialog).getByTestId('wizard-cancel-pixel_area'));
    fireEvent.click(screen.getByTestId('download-pause-pixel_area'));
    await waitFor(() => expect(screen.getByTestId('download-job-pixel_area').getAttribute('data-state')).toBe('pausing'));
    expect(sourceDownloadAction).toHaveBeenCalledWith('pixel_area', 'dl-1', 'pause');
  });

  it('an interrupted job says "Download incomplete", names the reason, keeps the S3 source, and Resume is ELECTIVE', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [S3_SOURCE] } as any);
    vi.mocked(getSourceDownload).mockResolvedValue(job({ state: 'interrupted', error_code: 'process_restarted', bytes_done: 2 * 1024 ** 3, files_done: 10 }));
    vi.mocked(sourceDownloadAction).mockResolvedValue(job({ state: 'queued', bytes_done: 2 * 1024 ** 3, files_done: 10 }));
    render(<Settings />);
    const note = await screen.findByTestId('download-incomplete-pixel_area');
    expect(note.textContent).toContain(t('settings.downloadIncompleteReason.interrupted'));
    expect(note.textContent).toContain('10');
    expect(note.getAttribute('role')).toBe('status');
    // the card still reads WRI online (nothing switched) and says the copy is unfinished; never "Up to date"
    expect(screen.getByTestId('source-using-pixel_area').textContent).toBe(t('settings.card.usingUnfinished', { done: '2', total: '4' }));
    expect(screen.getByTestId('source-status-word-pixel_area').textContent).toBe(t('settings.card.statusNotChecked'));
    expect(sourceDownloadAction).not.toHaveBeenCalled(); // NO auto-resume
    fireEvent.click(screen.getByTestId('download-resume-pixel_area'));
    await waitFor(() => expect(sourceDownloadAction).toHaveBeenCalledWith('pixel_area', 'dl-1', 'resume'));
    await waitFor(() => expect(screen.getByTestId('download-job-pixel_area').getAttribute('data-state')).toBe('queued'));
  });

  it('a completed job refreshes the sources and the card shows the local copy in use', async () => {
    const switched: SourceConfigItem = { ...S3_SOURCE, source_kind: 'local', location: '/srv/state/datasets/gnw/pixel.zarr', local_copy: { destination: '/srv/state/datasets/gnw/pixel.zarr', source_uri: S3_SOURCE.location ?? null, downloaded_at: '2026-09-23T11:00:00Z', bytes_total: 4 * 1024 ** 3, files_total: 20 } };
    vi.mocked(getSourceSettings).mockResolvedValueOnce({ sources: [S3_SOURCE] } as any).mockResolvedValue({ sources: [switched] } as any);
    vi.mocked(getSourceDownload).mockResolvedValue(job({ state: 'done', bytes_done: 4 * 1024 ** 3, files_done: 20, completed_at: '2026-09-23T11:00:00Z' }));
    render(<Settings />);
    await waitFor(() => expect(getSourceSettings).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('source-using-pixel_area').textContent).toBe(t('settings.card.usingCopy', { date: day('2026-09-23T11:00:00Z') })));
    expect(screen.queryByTestId('download-job-pixel_area')).toBeNull();
  });
  it('updates are checked on page open and on Check for updates $; each card names its state; nothing auto-downloads', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [{ ...LOCAL_SOURCE, upstream: { state: 'stale', entry_name: 'sbtn_area_zarr' } }] } as any);
    vi.mocked(getSourceUpdates).mockImplementation(async (_check, s3) => (s3
      ? {
        checked_at: '2026-09-23T12:05:00Z', checked: true, list_ok: true, list_read_at: '2026-09-23T12:05:00Z', list_failure_cause: null,
        datasets: [
          { cfg_key: 'sbtn_area', local_downloaded_at: '2026-09-01T00:00:00Z', local_bytes: 3 * 1024 ** 3, source_uri: 's3://gnw-monitoring-data/sbtn.zarr', state: 'stale', changed: true, entry_location: 's3://gnw-monitoring-data/sbtn.zarr', entry_updatetime: '2026-09-20T00:00:00Z', failure_cause: null, error_code: null },
        ],
      }
      : {
        checked_at: '2026-09-23T12:00:00Z', checked: true,
        datasets: [
          { cfg_key: 'sbtn_area', local_downloaded_at: '2026-09-01T00:00:00Z', local_bytes: 3 * 1024 ** 3, source_uri: 's3://gnw-monitoring-data/sbtn.zarr', state: 'stale', changed: true, entry_location: 's3://gnw-monitoring-data/sbtn.zarr', entry_updatetime: '2026-09-20T00:00:00Z', failure_cause: null, error_code: null },
        ],
      }));
    render(<Settings />);
    await waitFor(() => expect(getSourceUpdates).toHaveBeenCalledWith(true)); // the page-open check
    expect((await screen.findByTestId('source-status-word-sbtn_area')).textContent).toBe(t('settings.card.statusNewer'));
    expect(startSourceDownload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('check-updates'));
    await waitFor(() => expect(getSourceUpdates).toHaveBeenCalledWith(true, true, true));
    expect(readUpstreamManifest).not.toHaveBeenCalled();
    expect(startSourceDownload).not.toHaveBeenCalled();
  });
});
