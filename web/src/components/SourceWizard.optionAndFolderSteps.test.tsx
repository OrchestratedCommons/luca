// SPDX-License-Identifier: Apache-2.0
//
// Dataset-source wizard behaviours:
//   1. Step 1 opens with NO option selected (Recommended badge kept) and only Cancel; Next appears once an option is
//      picked. The AWS key check runs ONCE per page load (shared with the Settings page), never again on a wizard open;
//      path C never waits; A/B picked while the check runs shows a disabled "Checking your AWS key…" Next.
//   2. Path C's folder field starts at the dataset's current folder and Browse opens at its parent (read scope).
//   3. The approved plain cost copy (no "computation", no contradictory "$" legend inside the wizard).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import Settings from './Settings';
import i18n from '../lib/i18n';
import { openAdvanced, openWizard } from '../test/settingsSources';
import type { S3CredentialCheckResult, SourceConfigItem } from '../types/results';
import { AWS_KEY_ID_PREFIX, awsAccessKeyId } from '../test/fakeKeys';

vi.mock('../api/endpoints', () => ({
  getProviderSettings: vi.fn(),
  getSourceSettings: vi.fn(),
  getCredentialSettings: vi.fn(),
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
  putS3Credential: vi.fn(),
  readUpstreamManifest: vi.fn(),
  selectSourceVersion: vi.fn(),
  adoptSourceFolder: vi.fn(),
  getDatasetProfiles: vi.fn(),
  getUpdatePlan: vi.fn(),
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
  checkS3Credential,
  getCredentialSettings,
  getDatasetProfiles,
  getDownloadPreflight,
  getFsList,
  getMemorySettings,
  getProviderSettings,
  getSourceDownload,
  getSourceSettings,
  getSourceSize,
  getSourceUpdates,
  getUpdatePlan,
  probeSourceSetting,
  putS3Credential,
  putSourceSetting,
  readUpstreamManifest,
} from '../api/endpoints';

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'common', ...(opts ?? {}) });
const ROOT = '/srv/state/datasets/gnw';
const CURRENT = '/mnt/d/datasets/gnw/pixel.area.v1.zarr';

const base = (key: string, over: Partial<SourceConfigItem>): SourceConfigItem => ({
  cfg_key: key, source_kind: 'local', location: `${ROOT}/${key}.zarr`, location_origin: 'store', credential_origin: 'none',
  credential_configured: false, username_configured: false, region: 'us-east-1', manifest_entry_name: `${key}_zarr`,
  upstream: { state: 'unknown_origin', entry_name: `${key}_zarr` }, versions: [], cadence: 'static', recommended_sourcing: 'download_local', ...over,
});
const PIXEL = base('pixel_area', {
  location: CURRENT,
  selected_version: { version_id: 'ver-pixel-adopted', cfg_key: 'pixel_area', origin: 'adopted', state: 'ready', local_path: CURRENT, managed: false, under_root: false },
});
const INTDIST = base('int_dist', {
  source_kind: 's3', location: 's3://gnw-monitoring-data/zarrs/intdist.zarr', requester_pays: true, cadence: 'monthly', recommended_sourcing: 'read_s3',
  upstream: { state: 'current', entry_name: 'int_dist_zarr' },
});
// an EF-like dataset: the WRI manifest lists no entry for it
const TCLYEAR = base('tcl_year', { cadence: 'annual', location: '', upstream: null, selected_version: null, manifest_entry_name: null });
const ALL = [PIXEL, INTDIST, TCLYEAR];

const NEW_ID = awsAccessKeyId('new');
const OK_CRED: S3CredentialCheckResult = { valid: true, outcome: 'ok', principal: 'user/luc-reader', account_last4: '4821', access_key_hint: AWS_KEY_ID_PREFIX + '…J7QF', credential_origin: 'store', aws_error_code: null };
// The full per-credential payload the API sends (the credential source design): the wizard reads `origin` and the AWS
// card reads `stored_identifier`; the source rows are here because the Credentials table renders them.
const S3_STATUS = {
  credential: 'dataset_source_s3', category: 'dataset_source', origin: 'store', store_present: true,
  store_shadowed: false, stored_identifier: awsAccessKeyId('stored'),
  mode: 'auto', pinned_source: null, locked_source: null, effective_source: 'store', resolution: 'ok',
  resolution_token: null, skipped: [],
  sources: [
    { id: 'env', label_key: 'settings.source.env', writable: false, applies: true, state: 'not_set', detail: null,
      names: ['AWS_ACCESS_KEY_ID'], name_slots: [], in_use: false, can_use: false, can_delete: false },
    { id: 'store', label_key: 'settings.source.store', writable: true, applies: true, state: 'set', detail: null,
      names: [], name_slots: [], in_use: true, can_use: false, can_delete: false },
  ],
};

/** a controllable pending check: resolve() settles every check issued so far */
const deferredChecks = () => {
  const waiting: Array<(r: S3CredentialCheckResult) => void> = [];
  vi.mocked(checkS3Credential).mockImplementation(() => new Promise((res) => { waiting.push(res); }));
  return { resolve: async (r: S3CredentialCheckResult = OK_CRED) => { await act(async () => { waiting.splice(0).forEach((f) => f(r)); }); } };
};

const quiet = () => {
  vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
  vi.mocked(getMemorySettings).mockRejectedValue(new Error('no memory in this test'));
  vi.mocked(getSourceSettings).mockResolvedValue({ sources: ALL } as any);
  vi.mocked(getCredentialSettings).mockResolvedValue({ master_key: { origin: 'none', path: null, beside_data: false }, credentials: [S3_STATUS] } as any);
  vi.mocked(getSourceSize).mockImplementation(async (cfg_key: string) => ({ cfg_key, method: 'unknown', bytes: null, files: null, billed: false }));
  vi.mocked(getSourceDownload).mockResolvedValue(null);
  vi.mocked(getSourceUpdates).mockResolvedValue({ checked_at: null, checked: true, datasets: [] });
  vi.mocked(getUpdatePlan).mockResolvedValue({ checked_at: null, datasets: [] } as any);
  vi.mocked(getFsList).mockResolvedValue({ roots: ['/srv/state/datasets'], dir: null, parent: null, entries: [] });
  vi.mocked(checkS3Credential).mockResolvedValue(OK_CRED);
  vi.mocked(getDatasetProfiles).mockResolvedValue({ builtin: { name: '__latest__', payload: { kind: 'p', version: 1, as_of: null, datasets: {} } }, profiles: [], active: null, state: 'none' } as any);
};

const step = (dialog: HTMLElement) => dialog.getAttribute('data-step');
const next = async (dialog: HTMLElement, key: string) => {
  const btn = (await within(dialog).findByTestId(`wizard-next-${key}`)) as HTMLButtonElement;
  await waitFor(() => expect(btn.disabled).toBe(false));
  fireEvent.click(btn);
};
/** the check the page runs itself: no body (typed-pair checks carry one) */
const sharedChecks = () => vi.mocked(checkS3Credential).mock.calls.filter((c) => c.length === 0 || c[0] === undefined).length;

describe('Step 1: no preselection, only Cancel until an option is picked', () => {
  beforeEach(() => { vi.resetAllMocks(); quiet(); });

  it('opens with no option selected (Recommended badge kept) and only Cancel visible; Next appears after a pick', async () => {
    render(<Settings />);
    const dialog = await openWizard('int_dist');
    const radios = within(within(dialog).getByTestId('wizard-choice-int_dist')).getAllByRole('radio') as HTMLInputElement[];
    expect(radios).toHaveLength(3);
    expect(radios.filter((r) => r.checked)).toHaveLength(0);
    expect(within(dialog).getByTestId('wizard-path-a-int_dist-recommended').textContent).toBe(t('settings.wizard.recommended'));
    expect(within(dialog).queryByTestId('wizard-next-int_dist')).toBeNull();
    expect(within(dialog).queryByTestId('wizard-back-int_dist')).toBeNull();
    expect(within(dialog).getByTestId('wizard-cancel-int_dist')).toBeTruthy();
    expect(within(dialog).getAllByRole('button').filter((b) => b.getAttribute('data-testid') !== 'wizard-close-int_dist').map((b) => b.getAttribute('data-testid')))
      .toEqual(['wizard-cancel-int_dist']);
    fireEvent.click(within(dialog).getByTestId('wizard-path-a-int_dist'));
    const nextBtn = (await within(dialog).findByTestId('wizard-next-int_dist')) as HTMLButtonElement;
    await waitFor(() => expect(nextBtn.disabled).toBe(false));
    expect(nextBtn.textContent).toBe(t('settings.wizard.next'));
  });

  it('path C never waits for the AWS key check; A picked while it runs shows a disabled "Checking your AWS key…" Next', async () => {
    const checks = deferredChecks();
    render(<Settings />);
    const dialog = await openWizard('pixel_area');
    fireEvent.click(within(dialog).getByTestId('wizard-path-c-pixel_area'));
    const nextBtn = (await within(dialog).findByTestId('wizard-next-pixel_area')) as HTMLButtonElement;
    expect(nextBtn.disabled).toBe(false); // the check is still pending
    expect(within(dialog).getByTestId('wizard-step-count-pixel_area').textContent).toBe(t('settings.wizard.stepOf', { n: 1, total: 4 }));
    fireEvent.click(within(dialog).getByTestId('wizard-path-a-pixel_area'));
    const waiting = within(dialog).getByTestId('wizard-next-pixel_area') as HTMLButtonElement;
    expect(waiting.disabled).toBe(true);
    expect(waiting.textContent).toBe(t('settings.wizard.checkingKey'));
    expect(t('settings.wizard.checkingKey')).toBe('Checking your AWS key…');
    await checks.resolve(OK_CRED);
    await waitFor(() => expect((within(dialog).getByTestId('wizard-next-pixel_area') as HTMLButtonElement).disabled).toBe(false));
    expect(within(dialog).getByTestId('wizard-next-pixel_area').textContent).toBe(t('settings.wizard.next'));
    expect(within(dialog).getByTestId('wizard-step-count-pixel_area').textContent).toBe(t('settings.wizard.stepOf', { n: 1, total: 2 }));
  });
});

describe('one AWS key check per page load', () => {
  beforeEach(() => { vi.resetAllMocks(); quiet(); });

  it('opening, cancelling and re-opening wizards never re-runs the check; the result is reused', async () => {
    render(<Settings />);
    await screen.findByTestId('source-card-int_dist');
    await waitFor(() => expect(sharedChecks()).toBe(1));
    for (const key of ['int_dist', 'pixel_area', 'int_dist', 'pixel_area']) {
      const dialog = await openWizard(key);
      fireEvent.click(within(dialog).getByTestId(`wizard-path-a-${key}`));
      await next(dialog, key);
      expect(step(dialog)).toBe('confirmA'); // a working key: the credential step is skipped at once
      fireEvent.click(within(dialog).getByTestId(`wizard-cancel-${key}`));
      await waitFor(() => expect(screen.queryByTestId(`wizard-${key}`)).toBeNull());
    }
    expect(sharedChecks()).toBe(1);
  });

  it('the check re-runs only when the credential changes (a save on the AWS card)', async () => {
    vi.mocked(putS3Credential).mockResolvedValue(S3_STATUS as any);
    render(<Settings />);
    const card = await screen.findByTestId('credential-card-aws');
    await waitFor(() => expect(sharedChecks()).toBe(1));
    const dialog = await openWizard('int_dist');
    fireEvent.click(within(dialog).getByTestId('wizard-cancel-int_dist'));
    expect(sharedChecks()).toBe(1);
    // a new pair on the AWS card: checked (typed, with a body), saved -> the shared check runs again, once
    fireEvent.change(within(card).getByLabelText(t('settings.accessKeyId')), { target: { value: NEW_ID } });
    fireEvent.change(within(card).getByLabelText(t('settings.secretAccessKey')), { target: { value: 'new-secret' } });
    fireEvent.click(within(card).getByRole('button', { name: t('settings.checkCredentials') }));
    await waitFor(() => expect(checkS3Credential).toHaveBeenCalledWith({ username: NEW_ID, secret: 'new-secret' }));
    const save = within(card).getByRole('button', { name: t('settings.save') }) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(putS3Credential).toHaveBeenCalled());
    await waitFor(() => expect(sharedChecks()).toBe(2));
    const again = await openWizard('int_dist');
    fireEvent.click(within(again).getByTestId('wizard-path-a-int_dist'));
    await next(again, 'int_dist');
    expect(sharedChecks()).toBe(2);
  });

  it('when no result exists yet (the page check failed), the wizard runs ONE check in the background, not blocking path C', async () => {
    vi.mocked(checkS3Credential).mockRejectedValueOnce(new Error('network'));
    render(<Settings />);
    await screen.findByTestId('source-card-int_dist');
    await waitFor(() => expect(sharedChecks()).toBe(1));
    const checks = deferredChecks();
    const dialog = await openWizard('int_dist');
    await waitFor(() => expect(sharedChecks()).toBe(2));
    fireEvent.click(within(dialog).getByTestId('wizard-path-c-int_dist'));
    await next(dialog, 'int_dist');
    expect(step(dialog)).toBe('folder');
    await checks.resolve(OK_CRED);
    expect(sharedChecks()).toBe(2);
  });
});

describe('the folder step starts at the current folder', () => {
  beforeEach(() => { vi.resetAllMocks(); quiet(); });

  it('the field holds the folder in use and Browse opens at its parent (read-only roots included)', async () => {
    render(<Settings />);
    const dialog = await openWizard('pixel_area');
    fireEvent.click(within(dialog).getByTestId('wizard-path-c-pixel_area'));
    await next(dialog, 'pixel_area');
    expect(step(dialog)).toBe('folder');
    expect((within(dialog).getByTestId('adopt-path-pixel_area-input') as HTMLInputElement).value).toBe(CURRENT);
    expect((within(dialog).getByTestId('wizard-next-pixel_area') as HTMLButtonElement).disabled).toBe(false);
    vi.mocked(getFsList).mockClear();
    vi.mocked(getFsList).mockResolvedValue({ roots: ['/mnt/d/datasets'], read_only_roots: ['/mnt/d/datasets'], dir: '/mnt/d/datasets/gnw', parent: '/mnt/d/datasets', entries: [{ name: 'pixel.area.v1.zarr', path: CURRENT }] } as any);
    fireEvent.click(within(dialog).getByTestId('adopt-path-pixel_area-browse'));
    await waitFor(() => expect(getFsList).toHaveBeenCalledWith('/mnt/d/datasets/gnw', 'read'));
    expect(within(dialog).getByTestId('adopt-path-pixel_area-current').textContent).toBe('/mnt/d/datasets/gnw');
    // from there the user navigates elsewhere (Up) and picks another folder
    fireEvent.click(within(dialog).getByTestId('adopt-path-pixel_area-up'));
    await waitFor(() => expect(getFsList).toHaveBeenLastCalledWith('/mnt/d/datasets', 'read'));
  });

  it('a parent the browser may not list falls back to the roots; a dataset read online starts with an empty field', async () => {
    render(<Settings />);
    let dialog = await openWizard('pixel_area');
    fireEvent.click(within(dialog).getByTestId('wizard-path-c-pixel_area'));
    await next(dialog, 'pixel_area');
    vi.mocked(getFsList).mockClear();
    vi.mocked(getFsList).mockImplementation(async (dir?: string) => {
      if (dir) throw new Error('not_under_browse_root');
      return { roots: ['/srv/state/datasets'], read_only_roots: [], dir: null, parent: null, entries: [{ name: 'datasets', path: '/srv/state/datasets' }] } as any;
    });
    fireEvent.click(within(dialog).getByTestId('adopt-path-pixel_area-browse'));
    await waitFor(() => expect(getFsList).toHaveBeenLastCalledWith(undefined, 'read'));
    expect(within(dialog).getByTestId('adopt-path-pixel_area-current').textContent).toBe(t('settings.browseRoots'));
    expect(within(dialog).queryByRole('alert')).toBeNull();
    fireEvent.click(within(dialog).getByTestId('wizard-cancel-pixel_area'));
    dialog = await openWizard('int_dist');
    fireEvent.click(within(dialog).getByTestId('wizard-path-c-int_dist'));
    await next(dialog, 'int_dist');
    expect((within(dialog).getByTestId('adopt-path-int_dist-input') as HTMLInputElement).value).toBe('');
  });

  it('a pasted Windows drive path counts as under a root it names, through the mount root the server reports (the outside-roots note stays off)', async () => {
    vi.mocked(getFsList).mockResolvedValue({ roots: ['/wsl/d/datasets'], read_only_roots: [], drive_mount_root: '/wsl', dir: null, parent: null, entries: [] } as any);
    render(<Settings />);
    const dialog = await openWizard('tcl_year');
    fireEvent.click(within(dialog).getByTestId('wizard-path-c-tcl_year'));
    await next(dialog, 'tcl_year');
    fireEvent.change(within(dialog).getByTestId('adopt-path-tcl_year-input'), { target: { value: 'D:\\datasets\\gnw\\tcl.zarr' } });
    await act(async () => { await Promise.resolve(); });
    expect(within(dialog).queryByTestId('adopt-path-tcl_year-outside-roots')).toBeNull();
    fireEvent.change(within(dialog).getByTestId('adopt-path-tcl_year-input'), { target: { value: 'F:\\elsewhere\\tcl.zarr' } });
    await waitFor(() => expect(within(dialog).getByTestId('adopt-path-tcl_year-outside-roots')).toBeTruthy());
  });
});

// ── the approved cost copy (en exact) ─────────────────────────────────────────────────────────────────────
const PAY = 'You pay AWS a small fee per read plus data transfer: about $0.09 per GB to a computer outside AWS, less inside AWS. These are AWS list prices and can change. Nothing is computed on AWS.';
const PRIVACY = 'WRI can see which parts of the dataset are read, which hints at where your locations are. Your location shapes are never sent.';
const OLD_SENTENCES = [
  'Using your own AWS account means your account is billed for the data transferred out of these buckets.',
  'Your account is also billed for the server-side request and computation charges these buckets incur.',
  'Datasets you keep as local copies are not affected.',
  "$ — pressing this control reads WRI's requester-pays bucket now: your AWS account is billed, and the bucket owner can see the access.",
  '$ per analysis — pressing it makes no request now; every later analysis reads the bucket and is billed.',
];
const guard = () => {
  const text = document.body.textContent ?? '';
  expect(text).not.toMatch(/computation/i);
  for (const s of OLD_SENTENCES) expect(text).not.toContain(s);
};

describe('plain cost copy', () => {
  beforeEach(() => { vi.resetAllMocks(); quiet(); });

  it('confirm A reads exactly the approved copy; Costs and privacy is collapsed with two bullets; the button has no $', async () => {
    render(<Settings />);
    const dialog = await openWizard('int_dist');
    fireEvent.click(within(dialog).getByTestId('wizard-path-a-int_dist'));
    await next(dialog, 'int_dist');
    expect(step(dialog)).toBe('confirmA');
    expect(within(dialog).getByTestId('wizard-heading-int_dist').textContent).toBe('Read Disturbance alerts from WRI online?');
    const text = dialog.textContent ?? '';
    expect(text).toContain('Each analysis downloads only the parts of this dataset that cover your locations. Your AWS account pays for those downloads, and larger areas cost more.');
    expect(text).toContain('Nothing is downloaded now. Your other datasets stay as they are.');
    expect(within(dialog).getByText('I understand each analysis is billed to my AWS account.')).toBeTruthy();
    const costs = within(dialog).getByTestId('wizard-costs-int_dist') as HTMLDetailsElement;
    expect(costs.open).toBe(false);
    expect(costs.querySelector('summary')?.textContent).toBe('Costs and privacy');
    expect(Array.from(costs.querySelectorAll('li')).map((li) => li.textContent)).toEqual([PAY, PRIVACY]);
    expect(within(dialog).getByTestId('wizard-billed-now-int_dist').textContent).toBe('Pressing Use WRI online first tests the connection with one small read, costing less than 1¢.');
    const confirm = within(dialog).getByTestId('wizard-confirm-a-int_dist');
    expect(confirm.textContent).toBe('Use WRI online');
    expect(confirm.textContent).not.toContain('$');
    guard();
  });

  it('confirm B: no $ legend or $ on the button, the two bullets, one sentence on what the press bills now', async () => {
    vi.mocked(getDownloadPreflight).mockResolvedValue({ dir: ROOT, exists: true, is_dir: true, writable: true, free_bytes: 400 * 1024 ** 3 });
    render(<Settings />);
    const dialog = await openWizard('tcl_year');
    fireEvent.click(within(dialog).getByTestId('wizard-path-b-tcl_year'));
    await next(dialog, 'tcl_year');
    fireEvent.change(within(dialog).getByTestId('download-dest-tcl_year-input'), { target: { value: ROOT } });
    await next(dialog, 'tcl_year');
    expect(step(dialog)).toBe('confirmB');
    const costs = within(dialog).getByTestId('wizard-costs-tcl_year') as HTMLDetailsElement;
    expect(costs.open).toBe(false);
    expect(Array.from(costs.querySelectorAll('li')).map((li) => li.textContent)).toEqual([PAY, PRIVACY]);
    expect(within(dialog).getByTestId('wizard-billed-now-tcl_year').textContent).toBe("Pressing Start download bills your AWS account for the download's data transfer: about $0.09 per GB to a computer outside AWS.");
    const start = within(dialog).getByTestId('download-start-tcl_year');
    expect(start.textContent).toBe(t('settings.wizard.confirmBButton'));
    expect(start.textContent).not.toContain('$');
    guard();
  });

  it('the Settings Advanced block keeps Costs and privacy with the two bullets and the new $ legend', async () => {
    render(<Settings />);
    await openAdvanced();
    const block = await screen.findByTestId('source-cost-disclosure');
    expect(block.textContent).toContain(PAY);
    expect(block.textContent).toContain(PRIVACY);
    expect(within(block).getByTestId('cost-legend-dollar').textContent).toBe("$ on a button: pressing it reads WRI's bucket now and bills your AWS account (usually under 1¢).");
    expect(within(block).getByTestId('cost-legend-per-analysis').textContent).toBe('$ per analysis: nothing is billed now; each later analysis is.');
    guard();
  });

  it('guard: no catalog carries "computation" or an old legend sentence, and the removed wizard keys are gone in every locale', async () => {
    const catalogs = await Promise.all(['en', 'es', 'fr', 'id', 'pt'].map((l) => import(`../locales/${l}/common.json`)));
    for (const cat of catalogs) {
      const s = (cat.default ?? cat).settings as Record<string, unknown>;
      for (const gone of ['costLegendDollar', 'costLegendPerAnalysis', 'costServerSide', 'privacyLocalCopies', 'costDataTransfer', 'privacyAccessPattern']) {
        expect(s[gone], gone).toBeUndefined();
      }
      const w = s.wizard as Record<string, string>;
      for (const k of ['costPay', 'costPrivacy', 'confirmABilledNow', 'confirmBBilledNow', 'checkingKey']) expect(typeof w[k], k).toBe('string');
      expect(w.costPay).toMatch(/0[.,]09/);
      expect(w.confirmABilledNow).toContain('{{button}}');
    }
    const en = JSON.stringify((catalogs[0].default ?? catalogs[0]));
    expect(en).not.toMatch(/computation/i);
    for (const s of OLD_SENTENCES) expect(en).not.toContain(JSON.stringify(s).slice(1, -1));
  });
});

describe('a dataset the WRI manifest does not list', () => {
  beforeEach(() => { vi.resetAllMocks(); quiet(); });

  it('path A is disabled with the not-in-manifest help, never picked, and no manifest read happens; B and C stay open', async () => {
    render(<Settings />);
    const dialog = await openWizard('tcl_year');
    const a = within(dialog).getByTestId('wizard-path-a-tcl_year') as HTMLInputElement;
    expect(a.disabled).toBe(true);
    expect(dialog.textContent).toContain(t('settings.wizard.notInManifest'));
    expect(dialog.textContent).not.toContain(t('settings.wizard.optionAHelp'));
    expect((within(dialog).getByTestId('wizard-path-b-tcl_year') as HTMLInputElement).disabled).toBe(false);
    expect((within(dialog).getByTestId('wizard-path-c-tcl_year') as HTMLInputElement).disabled).toBe(false);
    fireEvent.click(a);
    expect(within(dialog).queryByTestId('wizard-next-tcl_year')).toBeNull();
    expect(readUpstreamManifest).not.toHaveBeenCalled();
  });
});

describe('a dataset WRI publishes but its manifest does not list (published_location)', () => {
  const PUB = 's3://gnw-monitoring-data/zarrs/emissions.n2o.MgCO2e_ha-1.v1.zarr';
  beforeEach(() => {
    vi.resetAllMocks(); quiet();
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [PIXEL, INTDIST, { ...TCLYEAR, published_location: PUB }] } as any);
  });

  it('path A is offered with the published help; confirming probes and saves the published location with NO manifest read', async () => {
    vi.mocked(probeSourceSetting).mockResolvedValue({ outcome: 'ok', cfg_key: 'tcl_year' } as any);
    vi.mocked(putSourceSetting).mockResolvedValue({ source: TCLYEAR } as any);
    render(<Settings />);
    const dialog = await openWizard('tcl_year');
    const a = within(dialog).getByTestId('wizard-path-a-tcl_year') as HTMLInputElement;
    expect(a.disabled).toBe(false);
    expect(dialog.textContent).toContain(t('settings.wizard.optionAPublished'));
    fireEvent.click(a);
    for (let i = 0; i < 4 && step(dialog) !== 'confirmA'; i += 1) await next(dialog, 'tcl_year');
    expect(step(dialog)).toBe('confirmA');
    fireEvent.click(within(dialog).getByTestId('wizard-ack-tcl_year'));
    fireEvent.click(within(dialog).getByTestId('wizard-confirm-a-tcl_year'));
    await waitFor(() => expect(putSourceSetting).toHaveBeenCalled());
    expect(readUpstreamManifest).not.toHaveBeenCalled();
    expect(probeSourceSetting).toHaveBeenCalledWith('tcl_year', expect.objectContaining({ source_kind: 's3', location: PUB, requester_pays: true }));
    expect(putSourceSetting).toHaveBeenCalledWith('tcl_year', expect.objectContaining({ source_kind: 's3', location: PUB, requester_pays: true }));
  });
});
