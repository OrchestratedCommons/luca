// SPDX-License-Identifier: Apache-2.0
//
// The dataset source card: checks with causes, no carried values, manifest locations, status line.
//   1. Check credentials (STS, free): account last 4 + principal on a good key; the credential cause on a bad one.
//   2. Test connection: each cause renders its OWN message with the URI / region / requester-pays / AWS code; an empty
//      Location names the field (never "The connection test could not be run."); a refusal renders the API's text.
//   3. Switching kind carries nothing; S3 prefill = the dataset's manifest location; switching sends nothing.
//   4. The status line renders exactly one of the six states; CHECK FAILED is never "up to date".

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import Settings from './Settings';
import i18n from '../lib/i18n';
import { ApiError } from '../api/client';
import type { SourceConfigItem, SourceProbeResult } from '../types/results';
import { openAdvanced } from '../test/settingsSources';
import { awsAccessKeyId } from '../test/fakeKeys';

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
  getFsList: vi.fn(),
  getDownloadPreflight: vi.fn(),
  getSourceSize: vi.fn(),
  startSourceDownload: vi.fn(),
  getSourceDownload: vi.fn(),
  sourceDownloadAction: vi.fn(),
  getSourceUpdates: vi.fn(),
  checkS3Credential: vi.fn(async () => undefined),
  readUpstreamManifest: vi.fn(),
  getLocalData: vi.fn(() => Promise.reject(new Error('unmocked getLocalData'))),
  getMapData: vi.fn(() => Promise.reject(new Error('unmocked getMapData'))),
  getMapDataDamaged: vi.fn(() => Promise.reject(new Error('unmocked getMapDataDamaged'))),
  getLists: vi.fn(() => Promise.reject(new Error('unmocked getLists'))),
}));

import {
  checkS3Credential,
  getFsList,
  getMemorySettings,
  getProviderSettings,
  getSourceDownload,
  getSourceSettings,
  getSourceSize,
  getSourceUpdates,
  probeSourceSetting,
  putSourceSetting,
  readUpstreamManifest,
} from '../api/endpoints';

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'common', ...(opts ?? {}) });
const MUTE = 'The connection test could not be run.';
const MANIFEST_PIXEL = 's3://gnw-monitoring-data/zarrs/pixel.area.v1.zarr';

const S3: SourceConfigItem = {
  cfg_key: 'pixel_area',
  source_kind: 's3',
  location: MANIFEST_PIXEL,
  location_origin: 'store',
  credential_origin: 'stored',
  credential_configured: true,
  username_configured: true,
  requester_pays: true,
  region: 'us-east-1',
  manifest_entry_name: 'pixel_area_zarr',
  manifest_location: MANIFEST_PIXEL,
  upstream: { state: 'current', entry_name: 'pixel_area_zarr', entry_location: MANIFEST_PIXEL, recorded_location: MANIFEST_PIXEL, checked_at: '2026-09-24T02:00:00Z' },
};
const LOCAL: SourceConfigItem = {
  cfg_key: 'pixel_area',
  source_kind: 'local',
  location: '/mnt/d/datasets/sourcefiles/v5/area_m_10m_f32.zarr',
  location_origin: 'store',
  credential_origin: 'none',
  credential_configured: false,
  username_configured: false,
  region: 'us-east-1',
  manifest_entry_name: 'pixel_area_zarr',
  manifest_location: MANIFEST_PIXEL,
  upstream: { state: 'unknown_origin', entry_name: 'pixel_area_zarr' },
};
const probe = (over: Partial<SourceProbeResult>): SourceProbeResult => ({
  cfg_key: 'pixel_area', outcome: 'ok', gate: 'none', source_kind: 's3', requester_pays: true, credential_origin: 'form',
  credential_configured: true, detail_code: 'ok', probed_uri: MANIFEST_PIXEL, region: 'us-east-1', request_payer_sent: true,
  aws_error_code: null, bucket_region: 'us-east-1', ...over,
});

const quiet = () => {
  vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
  vi.mocked(getMemorySettings).mockRejectedValue(new Error('no memory in this test'));
  vi.mocked(getSourceSize).mockImplementation(async (cfg_key: string) => ({ cfg_key, method: 'unknown', bytes: null, files: null, billed: false }));
  vi.mocked(getSourceDownload).mockResolvedValue(null);
  vi.mocked(getSourceUpdates).mockResolvedValue({ checked_at: null, checked: true, datasets: [] });
  vi.mocked(getFsList).mockResolvedValue({ roots: ['/srv/state/datasets'], dir: null, parent: null, entries: [] });
};
// The rows these tests drive live in the ONE Advanced drawer (collapsed by default).
const card = async () => {
  await openAdvanced();
  return (await screen.findByRole('heading', { name: 'pixel_area' })).closest('article') as HTMLElement;
};
const kindSelect = (c: HTMLElement) => within(c).getAllByLabelText(t('settings.sourceKind'))[0] as HTMLSelectElement;

describe('dataset source core', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    quiet();
  });

  it('an EMPTY S3 location names the field and offers Use manifest path; no request, never the mute line', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [{ ...S3, location: '' }] } as any);
    render(<Settings />);
    const c = await card();
    fireEvent.change(within(c).getByTestId('source-location-pixel_area'), { target: { value: '' } });
    fireEvent.click(within(c).getByRole('button', { name: t('settings.testConnection') }));
    const err = await within(c).findByTestId('probe-error-pixel_area');
    expect(err.textContent).toBe(t('settings.locationEmptyS3'));
    expect(err.textContent).toContain(t('settings.useManifestPath'));
    expect(probeSourceSetting).not.toHaveBeenCalled();
    expect(c.textContent).not.toContain(MUTE);
  });

  it('a refusal by the API renders the API text BY NAME (the catch-all), never the mute line', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [S3] } as any);
    vi.mocked(probeSourceSetting).mockRejectedValue(new ApiError(422, 'username and secret must be provided together'));
    render(<Settings />);
    const c = await card();
    fireEvent.click(within(c).getByRole('button', { name: t('settings.testConnection') }));
    const err = await within(c).findByTestId('probe-error-pixel_area');
    expect(err.textContent).toBe(t('settings.probeRefused', { detail: 'username and secret must be provided together' }));
    expect(c.textContent).not.toContain(MUTE);
  });

  it('a location of the wrong shape for its kind is refused AT THE FIELD, before any request', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [S3] } as any);
    render(<Settings />);
    const c = await card();
    fireEvent.change(within(c).getByTestId('source-location-pixel_area'), { target: { value: '/mnt/d/datasets/x.zarr' } });
    expect(within(c).getByTestId('source-location-shape-pixel_area').textContent).toBe(t('settings.locationWrongShapeS3'));
    fireEvent.click(within(c).getByRole('button', { name: t('settings.testConnection') }));
    expect(probeSourceSetting).not.toHaveBeenCalled();
  });

  it('each cause renders its OWN message with the URI, the region, the requester-pays header and the AWS code', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [S3] } as any);
    const cases: SourceProbeResult[] = [
      probe({ outcome: 'gate1_invalid_credential', gate: '1', detail_code: 'InvalidAccessKeyId', aws_error_code: 'InvalidAccessKeyId' }),
      probe({ outcome: 'location_not_found', detail_code: 'NoSuchBucket', aws_error_code: 'NoSuchBucket', probed_uri: 's3://no-such/x.zarr' }),
      probe({ outcome: 'location_not_found', detail_code: 'no_objects_at_prefix', aws_error_code: null, probed_uri: 's3://gnw-monitoring-data/zarrs/pixel.area.v9.zarr' }),
      probe({ outcome: 'region_mismatch', detail_code: 'PermanentRedirect', aws_error_code: 'PermanentRedirect', bucket_region: 'eu-west-1' }),
      probe({ outcome: 'permission_denied', detail_code: 'AccessDenied', aws_error_code: 'AccessDenied' }),
      probe({ outcome: 'gate2_requester_pays_disabled', gate: '2', detail_code: 'AccessDenied', aws_error_code: 'AccessDenied', request_payer_sent: false }),
      probe({ outcome: 'unreachable', detail_code: 'network' }),
      probe({ outcome: 'aws_error', detail_code: 'SlowDown', aws_error_code: 'SlowDown' }),
    ];
    render(<Settings />);
    const c = await card();
    const seen = new Set<string>();
    for (const res of cases) {
      vi.mocked(probeSourceSetting).mockResolvedValueOnce(res);
      fireEvent.click(within(c).getByRole('button', { name: t('settings.testConnection') }));
      const panel = await within(c).findByTestId('probe-result-pixel_area');
      await waitFor(() => expect(panel.getAttribute('data-outcome')).toBe(res.outcome));
      const message = panel.querySelector('p')?.textContent || '';
      expect(message.startsWith('Connection failed:')).toBe(true);
      if (res.aws_error_code) expect(panel.textContent).toContain(res.aws_error_code); // verbatim, in the panel (L3)
      seen.add(message);
      const detail = within(c).getByTestId('probe-detail-pixel_area').textContent || '';
      expect(detail).toContain(res.probed_uri as string);
      expect(detail).toContain('us-east-1');
      expect(detail).toContain(res.request_payer_sent ? t('settings.probePayerSent') : t('settings.probePayerNotSent'));
    }
    expect(seen.size).toBe(cases.length); // no two causes share a message
    expect(Array.from(seen).some((m) => m.includes('eu-west-1'))).toBe(true); // O6: the region mismatch names both
  });

  // Check credentials lives with its fields in the wizard's credential step: see SourceWizard.cards.test.tsx.

  it('Local -> S3 -> Local carries NOTHING; the S3 field is prefilled from the manifest location; switching sends nothing', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [LOCAL] } as any);
    render(<Settings />);
    const c = await card();
    vi.mocked(checkS3Credential).mockClear(); // the page's one key check on load is not the switch's
    fireEvent.change(kindSelect(c), { target: { value: 's3' } });
    const s3Field = within(c).getByTestId('source-location-pixel_area') as HTMLInputElement;
    expect(s3Field.value).toBe(MANIFEST_PIXEL);
    expect(s3Field.value).not.toContain('/mnt/d/');
    expect(within(c).getByTestId('source-other-kind-kept-pixel_area').textContent).toContain(LOCAL.location);
    fireEvent.change(s3Field, { target: { value: 's3://gnw-monitoring-data/zarrs/other.zarr' } });
    fireEvent.change(kindSelect(c), { target: { value: 'local' } });
    expect((within(c).getByTestId('source-folder-pixel_area-input') as HTMLInputElement).value).toBe(LOCAL.location);
    fireEvent.change(kindSelect(c), { target: { value: 's3' } });
    expect((within(c).getByTestId('source-location-pixel_area') as HTMLInputElement).value).toBe('s3://gnw-monitoring-data/zarrs/other.zarr');
    expect(probeSourceSetting).not.toHaveBeenCalled();
    expect(putSourceSetting).not.toHaveBeenCalled();
    expect(readUpstreamManifest).not.toHaveBeenCalled();
    expect(checkS3Credential).not.toHaveBeenCalled();
  });

  it('with no manifest read yet, switching to S3 shows an EMPTY field (never the local path)', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [{ ...LOCAL, manifest_location: null }] } as any);
    render(<Settings />);
    const c = await card();
    fireEvent.change(kindSelect(c), { target: { value: 's3' } });
    expect((within(c).getByTestId('source-location-pixel_area') as HTMLInputElement).value).toBe('');
  });

  it('Use manifest path ($) is disabled until Requester pays is ticked, then fills the location from ONE manifest read', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [{ ...S3, location: 's3://gnw-monitoring-data/zarrs/old.zarr', requester_pays: false }] } as any);
    vi.mocked(readUpstreamManifest).mockResolvedValue({
      ok: true, manifest_uri: 's3://gnw-monitoring-data/post2020-manifest.json', read_at: '2026-09-24T02:10:00Z', version: 4,
      entries: [{ cfg_key: 'pixel_area', entry_name: 'pixel_area_zarr', location: MANIFEST_PIXEL, updatetime: '2026-07-08T00:00:00Z' }],
    });
    render(<Settings />);
    const c = await card();
    const btn = within(c).getByTestId('use-manifest-path-pixel_area') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(c.textContent).toContain(t('settings.useManifestPathNeedsRp'));
    fireEvent.click(within(c).getByRole('checkbox', { name: t('settings.requesterPays') }));
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    await waitFor(() => expect((within(c).getByTestId('source-location-pixel_area') as HTMLInputElement).value).toBe(MANIFEST_PIXEL));
    expect(readUpstreamManifest).toHaveBeenCalledTimes(1);
    expect(readUpstreamManifest).toHaveBeenCalledWith({ acknowledge_requester_pays: true });
    expect(within(c).getByTestId('manifest-note-pixel_area').textContent).toContain('pixel_area_zarr');
  });

  it('the full sentence rides the card as hidden text; CHECK FAILED names its cause and is never "up to date"', async () => {
    const states: Array<[SourceConfigItem, string, string, string]> = [
      [S3, 'current', 'CURRENT', 'settings.card.statusUpToDateNoDate'],
      [{ ...S3, upstream: { state: 'moved', entry_name: 'pixel_area_zarr', entry_location: 's3://gnw-monitoring-data/zarrs/pixel.area.v2.zarr', recorded_location: MANIFEST_PIXEL } }, 'moved', 'MOVED', 'settings.card.statusNewer'],
      [{ ...S3, upstream: { state: 'not_checked', entry_name: 'pixel_area_zarr' } }, 'not_checked', 'NOT CHECKED', 'settings.card.statusNotChecked'],
      [{ ...S3, upstream: { state: 'check_failed', entry_name: 'pixel_area_zarr', failure_cause: 'network', checked_at: '2026-09-24T02:00:00Z' } }, 'check_failed', 'CHECK FAILED', 'settings.card.statusNotChecked'],
      [{ ...LOCAL, local_copy: { destination: LOCAL.location ?? null, source_uri: MANIFEST_PIXEL, downloaded_at: '2026-07-05T00:00:00Z', bytes_total: 1, files_total: 1 }, upstream: { state: 'stale', entry_name: 'pixel_area_zarr', entry_updatetime: '2026-09-08T00:00:00Z', entry_location: MANIFEST_PIXEL } }, 'stale', 'STALE', 'settings.card.statusNewer'],
      [LOCAL, 'unknown_origin', 'UNKNOWN ORIGIN', 'settings.card.statusNotChecked'],
    ];
    for (const [source, state, word, statusKey] of states) {
      vi.mocked(getSourceSettings).mockResolvedValue({ sources: [source] } as any);
      const { unmount } = render(<Settings />);
      const line = await screen.findByTestId('source-currency-pixel_area');
      expect(line.getAttribute('data-state')).toBe(state);
      expect(line.textContent).toContain(word);
      expect(line.className).toContain('visually-hidden');
      if (state === 'check_failed') {
        expect(line.textContent).toContain(t('settings.upstreamCause.network'));
        expect(line.textContent).not.toContain('CURRENT');
        expect(line.textContent?.toLowerCase()).not.toContain('up to date as of');
      }
      if (state === 'moved') expect(line.textContent).toContain('pixel.area.v2.zarr');
      const statusWord = screen.getByTestId('source-status-word-pixel_area');
      expect(statusWord.textContent).toBe(t(statusKey));
      expect(statusWord.getAttribute('title')).toBe(line.textContent);
      unmount();
    }
  });

  it('the credential in use is resolved by the server: Test connection in the Advanced row sends no key pair', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [{ ...S3, username: awsAccessKeyId('stored-n2') }] } as any);
    vi.mocked(probeSourceSetting).mockResolvedValue(probe({ outcome: 'ok', credential_origin: 'stored' }));
    render(<Settings />);
    const c = await card();
    expect(within(c).queryByTestId('source-access-key-pixel_area')).toBeNull(); // the key is typed in the wizard / AWS card
    expect(within(c).queryByTestId('source-secret-pixel_area')).toBeNull();
    fireEvent.click(within(c).getByRole('button', { name: t('settings.testConnection') }));
    await waitFor(() => expect(probeSourceSetting).toHaveBeenCalledTimes(1));
    const body = (vi.mocked(probeSourceSetting).mock.calls[0][1] ?? {}) as unknown as Record<string, unknown>;
    expect('username' in body || 'secret' in body).toBe(false); // the server resolves the shared credential
    expect(c.textContent).not.toContain(t('settings.credentialPairRequired'));
    expect((within(c).getByRole('button', { name: t('settings.saveSource') }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('the power-user note fires only OUTSIDE the roots, for POSIX and Windows paths alike', async () => {
    vi.mocked(getFsList).mockResolvedValue({ roots: ['D:\\datasets\\roots', '/srv/state/datasets'], dir: null, parent: null, entries: [] });
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [{ ...LOCAL, location: 'd:/datasets/roots/pixel.zarr' }] } as any);
    render(<Settings />);
    const c = await card();
    const input = within(c).getByTestId('source-folder-pixel_area-input');
    await waitFor(() => expect(getFsList).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(within(c).queryByTestId('source-folder-pixel_area-outside-roots')).toBeNull(); // same folder, other separators/case
    fireEvent.change(input, { target: { value: 'D:\\datasets\\roots\\sub\\pixel.zarr' } });
    expect(within(c).queryByTestId('source-folder-pixel_area-outside-roots')).toBeNull();
    fireEvent.change(input, { target: { value: 'D:\\datasets\\rootsX\\pixel.zarr' } }); // a sibling, NOT under the root
    expect(within(c).getByTestId('source-folder-pixel_area-outside-roots').textContent).toBe(t('settings.folderOutsideRoots'));
    fireEvent.change(input, { target: { value: '/mnt/d/datasets/sourcefiles/v5/area_m_10m_f32.zarr' } });
    expect(within(c).getByTestId('source-folder-pixel_area-outside-roots')).toBeTruthy();
    fireEvent.change(input, { target: { value: '/srv/state/datasets/gnw' } });
    expect(within(c).queryByTestId('source-folder-pixel_area-outside-roots')).toBeNull();
  });

  it('the requester-pays disclosure and the two cost markers appear ONCE per page, not per card', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [S3, { ...S3, cfg_key: 'sbtn_area' }] } as any);
    render(<Settings />);
    await openAdvanced();
    await screen.findAllByRole('heading', { name: /pixel_area|sbtn_area/ });
    expect(screen.getAllByText(t('settings.wizard.costPay'))).toHaveLength(1); // the approved plain copy
    expect(screen.getAllByTestId('cost-legend-dollar')).toHaveLength(1);
    expect(screen.getAllByTestId('cost-legend-per-analysis')).toHaveLength(1);
    // "$ per analysis" rides Save source on an S3 card (no request on press; later reads bill)
    expect(screen.getByTestId('save-source-per-analysis-pixel_area').textContent).toContain('$');
  });
});

describe('a dataset the WRI manifest does not list (Advanced)', () => {
  beforeEach(() => { vi.resetAllMocks(); quiet(); });

  it('Use manifest path is disabled with the not-in-manifest note and a click reads no manifest', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [{ ...S3, manifest_entry_name: null, upstream: { state: 'unknown_origin' } }] } as any);
    render(<Settings />);
    const c = await card();
    const btn = within(c).getByTestId('use-manifest-path-pixel_area') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(c.textContent).toContain(t('settings.wizard.notInManifest'));
    expect(c.textContent).not.toContain(t('settings.useManifestPathNote'));
    fireEvent.click(btn);
    expect(readUpstreamManifest).not.toHaveBeenCalled();
  });
});

describe('a dataset with a published location but no manifest entry (Advanced)', () => {
  beforeEach(() => { vi.resetAllMocks(); quiet(); });
  const PUB = 's3://gnw-monitoring-data/zarrs/emissions.n2o.MgCO2e_ha-1.v1.zarr';

  it('Use manifest path is enabled, bills no "$", shows the published line and fills the location without a read', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [{ ...S3, manifest_entry_name: null, published_location: PUB, upstream: { state: 'unknown_origin' } }] } as any);
    render(<Settings />);
    const c = await card();
    const btn = within(c).getByTestId('use-manifest-path-pixel_area') as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).not.toContain('$');
    expect(c.textContent).toContain(t('settings.wizard.optionAPublished'));
    fireEvent.click(btn);
    expect(readUpstreamManifest).not.toHaveBeenCalled();
    await waitFor(() => expect((within(c).getByTestId('source-location-pixel_area') as HTMLInputElement).value).toBe(PUB));
  });
});
