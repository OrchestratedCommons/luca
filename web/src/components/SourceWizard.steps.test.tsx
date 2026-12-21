// SPDX-License-Identifier: Apache-2.0
//
// The dataset-source wizard: paths A, B and C, validation, manifest reads and version choice.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import Settings from './Settings';
import { ApiError } from '../api/client';
import { openWizard } from '../test/settingsSources';
import type { DatasetVersionItem } from '../types/results';
import en from '../locales/en/common.json';
import es from '../locales/es/common.json';
import fr from '../locales/fr/common.json';
import id from '../locales/id/common.json';
import pt from '../locales/pt/common.json';
import {
  t,
  ROOT,
  V1,
  SEEN,
  PIXEL,
  SBTN,
  INTDIST,
  TCLYEAR,
  ALL,
  FAKE_GOOD_ID,
  FAKE_X_ID,
  OK_CRED,
  NO_CRED,
  probe,
  MANIFEST_OK,
  job,
  writes,
  billedCalls,
  quiet,
  step,
  next,
  pick,
} from './SourceWizard.testSupport';

vi.mock('../api/endpoints', () => ({
  getProviderSettings: vi.fn(),
  getSourceSettings: vi.fn(),
  getCredentialSettings: vi.fn(async () => ({ master_key: { origin: 'none', path: null, beside_data: false }, credentials: [] })),
  deleteStoredCredential: vi.fn(),
  putProviderCredential: vi.fn(),
  putSourceSetting: vi.fn(),
  probeSourceSetting: vi.fn(),
  probeProviderCredential: vi.fn(),
  getMemorySettings: vi.fn(async () => undefined),
  putMemorySettings: vi.fn(),
  getFsList: vi.fn(async () => undefined),
  getDownloadPreflight: vi.fn(),
  getSourceSize: vi.fn(async () => undefined),
  startSourceDownload: vi.fn(),
  getSourceDownload: vi.fn(),
  sourceDownloadAction: vi.fn(),
  getSourceUpdates: vi.fn(async () => undefined),
  checkS3Credential: vi.fn(),
  readUpstreamManifest: vi.fn(),
  selectSourceVersion: vi.fn(),
  adoptSourceFolder: vi.fn(),
  getDatasetProfiles: vi.fn(),
  getUpdatePlan: vi.fn(async () => ({ checked_at: null, datasets: [] })),
  postUpdateAll: vi.fn(),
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
  checkS3Credential,
  getDownloadPreflight,
  getSourceDownload,
  getSourceSettings,
  probeSourceSetting,
  putSourceSetting,
  readUpstreamManifest,
  selectSourceVersion,
  startSourceDownload,
} from '../api/endpoints';

describe('the wizard', () => {
  beforeEach(() => { vi.resetAllMocks(); quiet(); });

  it('Change on int_dist asks where Disturbance alerts should come from — 3 options, none preselected, WRI online badged Recommended', async () => {
    render(<Settings />);
    const dialog = await openWizard('int_dist');
    expect(within(dialog).getByTestId('wizard-heading-int_dist').textContent).toBe('Where should Disturbance alerts come from?');
    const radios = within(within(dialog).getByTestId('wizard-choice-int_dist')).getAllByRole('radio') as HTMLInputElement[];
    expect(radios).toHaveLength(3);
    expect(radios.filter((r) => r.checked)).toHaveLength(0);
    expect(within(dialog).getByTestId('wizard-path-a-int_dist-recommended').textContent).toBe(t('settings.wizard.recommended'));
    expect(within(dialog).queryByTestId('wizard-path-b-int_dist-recommended')).toBeNull();
  });

  it('Change on tcl_year badges Download a copy to this computer (nothing preselected)', async () => {
    render(<Settings />);
    const dialog = await openWizard('tcl_year');
    expect((within(dialog).getByTestId('wizard-path-b-tcl_year') as HTMLInputElement).checked).toBe(false);
    expect(within(dialog).getByTestId('wizard-path-b-tcl_year-recommended')).toBeTruthy();
    expect(within(dialog).queryByTestId('wizard-path-a-tcl_year-recommended')).toBeNull();
  });

  it('every helper string is at most 20 words — rendered on every step of every path (en), and in all 5 catalogs', async () => {
    const HELP_KEYS = ['optionAHelp', 'optionBHelp', 'optionCHelp', 'credHelp', 'versionHelp', 'destHelp', 'folderHelp', 'linkYesHelp', 'linkNoHelp', 'linkYesUnavailable', 'credNeedsCheck'];
    const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
    for (const cat of [en, es, fr, id, pt]) {
      for (const k of HELP_KEYS) expect(words((cat.settings.wizard as Record<string, string>)[k]), k).toBeLessThanOrEqual(20);
    }
    quiet(ALL, NO_CRED);
    vi.mocked(getDownloadPreflight).mockResolvedValue({ dir: ROOT, exists: true, is_dir: true, writable: true, free_bytes: 400 * 1024 ** 3 });
    render(<Settings />);
    const seen: string[] = [];
    const collect = (dialog: HTMLElement) => dialog.querySelectorAll('[data-wizard-help="true"]').forEach((el) => seen.push(el.textContent ?? ''));
    // path B on pixel_area walks choose -> version -> cred -> dest
    let dialog = await openWizard('pixel_area');
    collect(dialog);
    pick(dialog, 'pixel_area', 'b');
    await next(dialog, 'pixel_area');
    collect(dialog);
    await next(dialog, 'pixel_area');
    collect(dialog);
    fireEvent.click(within(dialog).getByTestId('wizard-cancel-pixel_area'));
    // path C walks folder -> link
    dialog = await openWizard('pixel_area');
    fireEvent.click(within(dialog).getByTestId('wizard-path-c-pixel_area'));
    await next(dialog, 'pixel_area');
    collect(dialog);
    fireEvent.change(within(dialog).getByTestId('adopt-path-pixel_area-input'), { target: { value: '/mnt/d/x.zarr' } });
    await next(dialog, 'pixel_area');
    collect(dialog);
    expect(seen.length).toBeGreaterThanOrEqual(8);
    for (const s of seen) expect(words(s), s).toBeLessThanOrEqual(20);
  });

  it('with a valid shared credential, path A shows Step 1 of 2 — the credential step is skipped', async () => {
    render(<Settings />);
    const dialog = await openWizard('int_dist');
    pick(dialog, 'int_dist', 'a');
    await waitFor(() => expect(within(dialog).getByTestId('wizard-step-count-int_dist').textContent).toBe(t('settings.wizard.stepOf', { n: 1, total: 2 })));
    expect(checkS3Credential).toHaveBeenCalledWith(); // ONE free STS check, no body
    await next(dialog, 'int_dist');
    expect(step(dialog)).toBe('confirmA');
  });

  it('with no credential path A has 3 steps; Next stays disabled until Check this key passes for the SAME pair; the check carries no $', async () => {
    quiet(ALL, NO_CRED);
    render(<Settings />);
    const dialog = await openWizard('int_dist');
    pick(dialog, 'int_dist', 'a');
    await waitFor(() => expect(within(dialog).getByTestId('wizard-step-count-int_dist').textContent).toBe(t('settings.wizard.stepOf', { n: 1, total: 3 })));
    await next(dialog, 'int_dist');
    expect(step(dialog)).toBe('cred');
    const nextBtn = within(dialog).getByTestId('wizard-next-int_dist') as HTMLButtonElement;
    expect(nextBtn.disabled).toBe(true);
    expect(within(dialog).getByTestId('wizard-reason-int_dist').textContent).toBe(t('settings.wizard.credNeedsCheck'));
    const check = within(dialog).getByTestId('check-credentials-int_dist');
    expect(check.textContent).not.toContain('$');
    // a half pair is refused by name, before any request
    fireEvent.change(within(dialog).getByTestId('source-access-key-int_dist'), { target: { value: FAKE_GOOD_ID } });
    vi.mocked(checkS3Credential).mockClear();
    fireEvent.click(check);
    expect(await within(dialog).findByText(t('settings.credentialPairRequired'))).toBeTruthy();
    expect(checkS3Credential).not.toHaveBeenCalled();
    // a bad pair keeps Next disabled and names the cause
    fireEvent.change(within(dialog).getByTestId('source-secret-int_dist'), { target: { value: 'typed-secret' } });
    vi.mocked(checkS3Credential).mockResolvedValueOnce({ ...NO_CRED, outcome: 'credentials', aws_error_code: 'InvalidClientTokenId', credential_origin: 'form' });
    fireEvent.click(check);
    await waitFor(() => expect(within(dialog).getByTestId('credential-check-int_dist').getAttribute('data-outcome')).toBe('credentials'));
    expect(nextBtn.disabled).toBe(true);
    // a good pair opens Next; editing it again closes it
    vi.mocked(checkS3Credential).mockResolvedValueOnce({ ...OK_CRED, credential_origin: 'form' });
    fireEvent.click(check);
    await waitFor(() => expect(nextBtn.disabled).toBe(false));
    expect(checkS3Credential).toHaveBeenLastCalledWith({ username: FAKE_GOOD_ID, secret: 'typed-secret' });
    expect(within(dialog).getByTestId('credential-check-int_dist').textContent).toContain('4821');
    fireEvent.change(within(dialog).getByTestId('source-secret-int_dist'), { target: { value: 'typed-secret-2' } });
    expect(nextBtn.disabled).toBe(true);
    expect(billedCalls()).toBe(0);
    expect(writes()).toBe(0);
  });

  it('on the path-A confirm a failing store test saves NOTHING and keeps the dialog open with the AWS code visible', async () => {
    const sources = [INTDIST];
    quiet(sources);
    vi.mocked(readUpstreamManifest).mockResolvedValue(MANIFEST_OK);
    vi.mocked(probeSourceSetting).mockResolvedValue(probe({ outcome: 'permission_denied', detail_code: 'AccessDenied', aws_error_code: 'AccessDenied' }));
    render(<Settings />);
    const before = JSON.stringify((await getSourceSettings()).sources.find((s) => s.cfg_key === 'int_dist'));
    const dialog = await openWizard('int_dist');
    pick(dialog, 'int_dist', 'a');
    await next(dialog, 'int_dist');
    const confirm = within(dialog).getByTestId('wizard-confirm-a-int_dist') as HTMLButtonElement;
    expect(confirm.textContent).not.toContain('$'); // the cost sentence sits above the buttons
    expect(confirm.disabled).toBe(true); // the billing tick first
    expect(within(dialog).getByTestId('wizard-reason-int_dist').textContent).toBe(t('settings.wizard.ackMissing'));
    fireEvent.click(within(dialog).getByTestId('wizard-ack-int_dist'));
    fireEvent.click(confirm);
    const err = await within(dialog).findByTestId('wizard-error-int_dist');
    expect(err.getAttribute('role')).toBe('alert');
    expect(err.textContent).toContain('AccessDenied');
    expect(within(dialog).getByTestId('probe-detail-int_dist').textContent).toContain('AccessDenied');
    expect(putSourceSetting).not.toHaveBeenCalled();
    expect(writes()).toBe(0);
    expect(screen.getByTestId('wizard-int_dist')).toBeTruthy();
    expect(JSON.stringify((await getSourceSettings()).sources.find((s) => s.cfg_key === 'int_dist'))).toBe(before);
    // a failed manifest read also saves nothing (and never probes)
    vi.mocked(probeSourceSetting).mockClear();
    vi.mocked(readUpstreamManifest).mockResolvedValue({ ...MANIFEST_OK, ok: false, entries: [], cause: 'network', aws_error_code: null });
    fireEvent.click(confirm);
    await waitFor(() => expect(within(dialog).getByTestId('wizard-error-int_dist').textContent).toContain(t('settings.upstreamCause.network')));
    expect(probeSourceSetting).not.toHaveBeenCalled();
    expect(writes()).toBe(0);
  });

  it('on path-A confirm success (manifest read -> store test -> save, in order) the dialog closes and the card reads WRI online, latest', async () => {
    const store = { ...SBTN, source_kind: 'local' as const };
    vi.mocked(getSourceSettings).mockImplementation(async () => ({ sources: [{ ...store }] }) as any);
    vi.mocked(readUpstreamManifest).mockResolvedValue(MANIFEST_OK);
    vi.mocked(probeSourceSetting).mockResolvedValue(probe({ cfg_key: 'sbtn_area' }));
    const order: string[] = [];
    vi.mocked(readUpstreamManifest).mockImplementation(async () => { order.push('manifest'); return MANIFEST_OK; });
    vi.mocked(probeSourceSetting).mockImplementation(async () => { order.push('probe'); return probe({ cfg_key: 'sbtn_area' }); });
    vi.mocked(putSourceSetting).mockImplementation(async (_k: string, body: any) => {
      order.push('save');
      Object.assign(store, { source_kind: 's3', location: body.location, requester_pays: body.requester_pays, selected_version: null });
      return { source: { ...store } } as any;
    });
    render(<Settings />);
    const dialog = await openWizard('sbtn_area');
    fireEvent.click(within(dialog).getByTestId('wizard-path-a-sbtn_area'));
    await next(dialog, 'sbtn_area');
    fireEvent.click(within(dialog).getByTestId('wizard-ack-sbtn_area'));
    fireEvent.click(within(dialog).getByTestId('wizard-confirm-a-sbtn_area'));
    await waitFor(() => expect(screen.queryByTestId('wizard-sbtn_area')).toBeNull());
    expect(order).toEqual(['manifest', 'probe', 'save']);
    expect(putSourceSetting).toHaveBeenCalledWith('sbtn_area', { source_kind: 's3', location: 's3://gnw-monitoring-data/zarrs/sbtn_area.zarr', requester_pays: true });
    await waitFor(() => expect(screen.getByTestId('source-using-sbtn_area').textContent).toBe(t('settings.card.usingS3')));
    expect(screen.getByTestId('source-using-sbtn_area').textContent).toBe('Using: WRI online — billed per analysis');
    expect(screen.getByTestId('source-using-sbtn_area').textContent).not.toContain('latest');
  });

  it('no retained copy besides the one in use -> no "Which version?" step; one or more -> the step (Latest + each copy), and a downloaded copy reaches a no-$ confirm that issues no bucket request', async () => {
    render(<Settings />);
    // tcl_year knows no retained copy: choose -> destination
    let dialog = await openWizard('tcl_year');
    pick(dialog, 'tcl_year', 'b');
    await next(dialog, 'tcl_year');
    expect(step(dialog)).toBe('dest');
    fireEvent.click(within(dialog).getByTestId('wizard-cancel-tcl_year'));
    // pixel_area retains V1 besides the V2 in use: choose -> version
    dialog = await openWizard('pixel_area');
    pick(dialog, 'pixel_area', 'b');
    await next(dialog, 'pixel_area');
    expect(step(dialog)).toBe('version');
    const group = within(dialog).getByTestId('version-select-pixel_area');
    expect(within(group).getAllByRole('radio')).toHaveLength(2); // Latest + the copy not in use
    expect(within(group).getByText(t('settings.wizard.versionCopy', { date: '2026-03-14' }))).toBeTruthy();
    // older versions seen upstream: listed on demand, not selectable
    fireEvent.click(within(dialog).getByTestId('version-history-pixel_area'));
    expect(within(dialog).getByTestId('version-history-list-pixel_area').textContent).toContain(SEEN.upstream_location!);
    fireEvent.click(within(dialog).getByTestId(`wizard-version-${V1.version_id}`));
    await waitFor(() => expect(within(dialog).getByTestId('wizard-step-count-pixel_area').textContent).toBe(t('settings.wizard.stepOf', { n: 2, total: 3 })));
    await next(dialog, 'pixel_area');
    expect(step(dialog)).toBe('confirmCopy');
    const use = within(dialog).getByTestId('version-use-pixel_area');
    expect(use.textContent).not.toContain('$');
    vi.mocked(selectSourceVersion).mockResolvedValue({ source: { ...PIXEL, location: V1.local_path!, selected_version: V1 } } as any);
    fireEvent.click(use);
    await waitFor(() => expect(selectSourceVersion).toHaveBeenCalledWith('pixel_area', { target: 'version', version_id: V1.version_id }));
    expect(billedCalls()).toBe(0);
    expect(startSourceDownload).not.toHaveBeenCalled();
  });

  it('Cancel / X / Esc at any step of every path writes nothing and leaves the dataset byte-identical', async () => {
    quiet(ALL, NO_CRED);
    vi.mocked(getDownloadPreflight).mockResolvedValue({ dir: ROOT, exists: true, is_dir: true, writable: true, free_bytes: 400 * 1024 ** 3 });
    render(<Settings />);
    const before = JSON.stringify((await getSourceSettings()).sources);
    const closers = ['wizard-cancel', 'wizard-close', 'escape'] as const;
    let n = 0;
    const walk = async (key: string, path: 'a' | 'b' | 'c', depth: number) => {
      const dialog = await openWizard(key);
      fireEvent.click(within(dialog).getByTestId(`wizard-path-${path}-${key}`));
      for (let i = 0; i < depth; i += 1) {
        if (step(dialog) === 'cred') {
          fireEvent.change(within(dialog).getByTestId(`source-access-key-${key}`), { target: { value: FAKE_X_ID } });
          fireEvent.change(within(dialog).getByTestId(`source-secret-${key}`), { target: { value: 'secret-x' } });
          vi.mocked(checkS3Credential).mockResolvedValueOnce({ ...OK_CRED, credential_origin: 'form' });
          fireEvent.click(within(dialog).getByTestId(`check-credentials-${key}`));
        }
        if (step(dialog) === 'dest') fireEvent.change(within(dialog).getByTestId(`download-dest-${key}-input`), { target: { value: ROOT } });
        if (step(dialog) === 'folder') fireEvent.change(within(dialog).getByTestId(`adopt-path-${key}-input`), { target: { value: '/mnt/d/x.zarr' } });
        await next(dialog, key);
      }
      const how = closers[n % closers.length];
      n += 1;
      if (how === 'escape') fireEvent.keyDown(dialog, { key: 'Escape' });
      else fireEvent.click(within(dialog).getByTestId(`${how}-${key}`));
      await waitFor(() => expect(screen.queryByTestId(`wizard-${key}`)).toBeNull());
    };
    for (const depth of [0, 1, 2]) await walk('int_dist', 'a', depth);
    for (const depth of [0, 1, 2, 3]) await walk('tcl_year', 'b', depth);
    for (const depth of [0, 1, 2, 3]) await walk('pixel_area', 'c', depth);
    expect(writes()).toBe(0);
    expect(billedCalls()).toBe(0);
    expect(JSON.stringify((await getSourceSettings()).sources)).toBe(before);
  });

  it('a confirm re-reads the dataset first; when it changed meanwhile nothing is written and the wizard says so', async () => {
    render(<Settings />);
    const dialog = await openWizard('int_dist');
    pick(dialog, 'int_dist', 'a');
    await next(dialog, 'int_dist');
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: ALL.map((s) => (s.cfg_key === 'int_dist' ? { ...s, location: 's3://elsewhere/x.zarr' } : s)) } as any);
    fireEvent.click(within(dialog).getByTestId('wizard-ack-int_dist'));
    fireEvent.click(within(dialog).getByTestId('wizard-confirm-a-int_dist'));
    expect((await within(dialog).findByTestId('wizard-error-int_dist')).textContent).toBe(t('settings.wizard.changedWhileHere'));
    expect(billedCalls()).toBe(0);
    expect(writes()).toBe(0);
  });

  it('path B from a local dataset: manifest read -> store test -> save as S3 -> start the download, in that order ($ once, acknowledged)', async () => {
    const order: string[] = [];
    vi.mocked(readUpstreamManifest).mockImplementation(async () => { order.push('manifest'); return MANIFEST_OK; });
    vi.mocked(probeSourceSetting).mockImplementation(async () => { order.push('probe'); return probe({ cfg_key: 'tcl_year' }); });
    vi.mocked(putSourceSetting).mockImplementation(async () => { order.push('save'); return { source: TCLYEAR } as any; });
    vi.mocked(startSourceDownload).mockImplementation(async () => { order.push('download'); return job({ cfg_key: 'tcl_year', state: 'queued' }); });
    vi.mocked(getDownloadPreflight).mockResolvedValue({ dir: ROOT, exists: true, is_dir: true, writable: true, free_bytes: 400 * 1024 ** 3 });
    render(<Settings />);
    const dialog = await openWizard('tcl_year');
    pick(dialog, 'tcl_year', 'b');
    await next(dialog, 'tcl_year');
    fireEvent.change(within(dialog).getByTestId('download-dest-tcl_year-input'), { target: { value: ROOT } });
    await next(dialog, 'tcl_year');
    expect(step(dialog)).toBe('confirmB');
    expect(within(dialog).getByTestId('wizard-heading-tcl_year').textContent).toBe(t('settings.wizard.confirmBTitleUnknown', { name: t('settings.datasetName.tcl_year') }));
    fireEvent.click(within(dialog).getByTestId('download-ack-tcl_year'));
    fireEvent.click(within(dialog).getByTestId('download-start-tcl_year'));
    await waitFor(() => expect(screen.queryByTestId('wizard-tcl_year')).toBeNull());
    expect(order).toEqual(['manifest', 'probe', 'save', 'download']);
    expect(startSourceDownload).toHaveBeenCalledWith('tcl_year', { destination: ROOT, acknowledge_cost: true });
  });

  it('path C: folder -> is it WRI\'s? -> confirm adopts and selects the folder; only the free local check runs (no bucket request)', async () => {
    const adopted: DatasetVersionItem = { ...V1, version_id: 'ver-adopt-new', origin: 'adopted', state: 'scanning', local_path: '/mnt/d/testdata/pixel.zarr', managed: false, under_root: false };
    vi.mocked(adoptSourceFolder).mockResolvedValue(adopted);
    vi.mocked(selectSourceVersion).mockResolvedValue({ source: PIXEL } as any);
    render(<Settings />);
    const dialog = await openWizard('pixel_area');
    fireEvent.click(within(dialog).getByTestId('wizard-path-c-pixel_area'));
    await next(dialog, 'pixel_area');
    expect(step(dialog)).toBe('folder');
    // The field starts at the folder in use; emptied, Next is disabled with its reason
    expect((within(dialog).getByTestId('adopt-path-pixel_area-input') as HTMLInputElement).value).toBe(PIXEL.location);
    fireEvent.change(within(dialog).getByTestId('adopt-path-pixel_area-input'), { target: { value: '' } });
    expect((within(dialog).getByTestId('wizard-next-pixel_area') as HTMLButtonElement).disabled).toBe(true);
    expect(within(dialog).getByTestId('wizard-reason-pixel_area').textContent).toBe(t('settings.wizard.folderNeeded'));
    fireEvent.change(within(dialog).getByTestId('adopt-path-pixel_area-input'), { target: { value: '/mnt/d/testdata/pixel.zarr' } });
    await waitFor(() => expect(within(dialog).getByTestId('adopt-path-pixel_area-outside-roots').textContent).toBe(t('settings.folderOutsideRoots')));
    await next(dialog, 'pixel_area');
    expect(step(dialog)).toBe('link');
    expect((within(dialog).getByTestId('adopt-link-pixel_area') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(dialog).getByTestId('adopt-nolink-pixel_area'));
    await next(dialog, 'pixel_area');
    expect(step(dialog)).toBe('confirmC');
    fireEvent.click(within(dialog).getByTestId('adopt-confirm-pixel_area'));
    await waitFor(() => expect(selectSourceVersion).toHaveBeenCalledWith('pixel_area', { target: 'version', version_id: 'ver-adopt-new' }));
    expect(adoptSourceFolder).toHaveBeenCalledWith('pixel_area', { path: '/mnt/d/testdata/pixel.zarr', link: false });
    expect(billedCalls()).toBe(0);
  });

  it('path C: a refusal renders the versionRefused sentence and writes nothing further', async () => {
    vi.mocked(adoptSourceFolder).mockRejectedValue(new ApiError(422, 'not_a_zarr_store'));
    render(<Settings />);
    const dialog = await openWizard('pixel_area');
    fireEvent.click(within(dialog).getByTestId('wizard-path-c-pixel_area'));
    await next(dialog, 'pixel_area');
    fireEvent.change(within(dialog).getByTestId('adopt-path-pixel_area-input'), { target: { value: '/scratch/not-a-zarr' } });
    await next(dialog, 'pixel_area');
    await next(dialog, 'pixel_area');
    fireEvent.click(within(dialog).getByTestId('adopt-confirm-pixel_area'));
    expect((await within(dialog).findByTestId('wizard-error-pixel_area')).textContent).toBe(t('settings.versionRefused.not_a_zarr_store'));
    expect(selectSourceVersion).not.toHaveBeenCalled();
  });

  it('with a download running, Change opens read-only and names why', async () => {
    vi.mocked(getSourceDownload).mockImplementation(async (k: string) => (k === 'int_dist' ? job({}) : null));
    render(<Settings />);
    await screen.findByTestId('download-job-int_dist');
    const dialog = await openWizard('int_dist');
    expect(step(dialog)).toBe('read-only');
    expect(within(dialog).getByTestId('wizard-download-running-int_dist').textContent).toBe(t('settings.wizard.downloadRunning'));
    expect(within(dialog).queryByTestId('wizard-next-int_dist')).toBeNull();
  });
});
