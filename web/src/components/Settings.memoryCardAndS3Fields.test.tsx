// SPDX-License-Identifier: Apache-2.0
//
// The memory card layout and the S3 credential fields.
//   Memory card: each editable field is label line -> [info chip][parenthetical, smaller] -> value entry, the chip to
//       the LEFT of the parenthetical; there is no "Host memory limit unknown." line; the recommended minimum is
//       read-only text from config placed BEFORE the allocation field; app_min_gb never rides the PUT; the allocation
//       warning still compares.
//   Credentials: the Access key ID is a plain-text input showing the stored ID (after save and on reload); the Secret
//       is always a password input, never rendered back, cleared after a save; the line below says only saved / not
//       saved.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import Settings from './Settings';
import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import type { AppMeta, MemorySettingsResponse, SourceConfigItem } from '../types/results';
import { AWS_KEY_ID_PREFIX, awsAccessKeyId } from '../test/fakeKeys';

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
  getFsList: vi.fn(async () => ({ roots: [], dir: null, parent: null, entries: [] })),
  getDownloadPreflight: vi.fn(),
  getSourceSize: vi.fn(async (cfg_key: string) => ({ cfg_key, method: 'unknown', bytes: null, files: null, billed: false })),
  startSourceDownload: vi.fn(),
  getSourceDownload: vi.fn(async () => null),
  sourceDownloadAction: vi.fn(),
  getSourceUpdates: vi.fn(async () => ({ checked_at: null, checked: true, datasets: [] })),
  checkS3Credential: vi.fn(async () => undefined),
  readUpstreamManifest: vi.fn(),
  getLocalData: vi.fn(() => Promise.reject(new Error('unmocked getLocalData'))),
  getMapData: vi.fn(() => Promise.reject(new Error('unmocked getMapData'))),
  getMapDataDamaged: vi.fn(() => Promise.reject(new Error('unmocked getMapDataDamaged'))),
  getLists: vi.fn(() => Promise.reject(new Error('unmocked getLists'))),
}));

import {
  checkS3Credential,
  getMemorySettings,
  getProviderSettings,
  getSourceSettings,
  probeSourceSetting,
  putMemorySettings,
  putSourceSetting,
  readUpstreamManifest,
} from '../api/endpoints';
import { openWizard } from '../test/settingsSources';

const META: AppMeta = { loss_years: [], driver_keys: [], driver_labels: {}, none_floor_ha: 0, mixed_threshold: 0, show_eudr_badge: false, units: {} };

const DETECTED: MemorySettingsResponse = {
  memory_budget_gb: 1.5, effective_source: 'runtime_overlay',
  host_limit: { state: 'detected', value_gb: 16, probe: 'cgroup_v2', source_path: '/sys/fs/cgroup/memory.max' },
  cap_vs_host: 'within_limit', shares: { analysis_working_set: 0.75, native_render: 0.25, reserve: 0 }, shares_editable: false,
  analysis_budget_bytes: 1207959552, render_budget_bytes: 402653184, affordable: 50331648, render_bound: 2073394, memory_headroom: 2073394,
  max_cells_native: 200000, max_cells_native_min: 40000, effective_ceiling: 200000, max_cells_native_clamped: false, ceiling_term: 'max_cells',
  host_ceiling_gb: 16, host_ceiling_source: 'detected', host_limit_override_gb: null,
  os_reserve_gb: 3, os_reserve_source: 'default', os_reserve_default_gb: 3,
  app_min_gb: 2, app_min_source: 'default', app_min_provisional: true,
  allocation_max_gb: 13, allocation_below_min: true, allocation_exceeds_max: false,
};
const UNKNOWN_HOST: MemorySettingsResponse = {
  ...DETECTED, host_limit: { state: 'cannot_determine', value_gb: null, probe: null, source_path: null }, cap_vs_host: 'unknown',
  host_ceiling_gb: null, host_ceiling_source: 'unknown', allocation_max_gb: null,
};
const S3_WITH_KEY: SourceConfigItem = {
  cfg_key: 'pixel_area', source_kind: 's3', location: 's3://gnw-monitoring-data/zarrs/pixel.area.v1.zarr', location_origin: 'store',
  credential_origin: 'stored', credential_configured: true, username_configured: true, manifest_entry_name: 'pixel_area_zarr', username: awsAccessKeyId('stored'), requester_pays: true, local_copy: null,
};

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'common', ...(opts ?? {}) });
const byId = (id: string) => screen.getByTestId(id);

const renderWith = (memory: MemorySettingsResponse, sources: SourceConfigItem[] = []) => {
  vi.mocked(getMemorySettings).mockResolvedValue(memory as any);
  vi.mocked(getSourceSettings).mockResolvedValue({ sources } as any);
  vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
  return render(
    <MetaValueProvider value={{ ...META, memory }}>
      <Settings />
    </MetaValueProvider>,
  );
};
/** DOM order: a precedes b. */
const precedes = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('memory card layout', () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it('OS reserve: label, then [chip][parenthetical default rule], then the input — chip LEFT of the parenthetical, both BEFORE the entry', async () => {
    renderWith(DETECTED);
    const field = await screen.findByTestId('memory-field-os-reserve');
    const label = within(field).getByText(t('settings.memoryOsReserveLabel'));
    const note = within(field).getByTestId('memory-os-reserve-note');
    const chip = within(note).getByTestId('memory-chip-reserve');
    const paren = note.querySelector('small.settings-memory-parenthetical') as HTMLElement;
    const input = within(field).getByTestId('memory-os-reserve');
    expect(paren.textContent).toBe(`(${t('settings.memoryOsReserveDefault', { value: '3' })})`);
    expect(precedes(label, chip) && precedes(chip, paren) && precedes(paren, input)).toBe(true);
    expect(paren.tagName).toBe('SMALL'); // smaller text
    // the label still labels the input (accessible name unchanged)
    expect((screen.getByLabelText(t('settings.memoryOsReserveLabel')) as HTMLInputElement).getAttribute('data-testid')).toBe('memory-os-reserve');
    // nothing about the default rule renders below the input any more
    expect(within(field).getAllByText(/Default: the larger/).length).toBe(1);
  });

  it('Allocation: label, then [chip][parenthetical allowed-up-to], then the input; the "Host memory limit" line is GONE', async () => {
    renderWith(DETECTED);
    const field = await screen.findByTestId('memory-field-allocation');
    const label = within(field).getByText(t('settings.memoryParentLabel'));
    const chip = within(field).getByTestId('memory-chip-allocation');
    const paren = within(field).getByTestId('memory-allocation-allowed');
    const input = within(field).getByTestId('memory-allocation');
    expect(paren.textContent).toBe(`(${t('settings.memoryAllocationAllowed', { max: '13', ceiling: '16', reserve: '3' })})`);
    expect(precedes(label, chip) && precedes(chip, paren) && precedes(paren, input)).toBe(true);
    expect(screen.queryByText(/Host memory limit unknown/)).toBeNull();
    expect(screen.queryByText(/Within the host memory limit/)).toBeNull();
    expect(screen.queryByText(/Exceeds the host memory limit/)).toBeNull();
  });

  it('with an unknown host limit the removed line stays removed and the parenthetical names the unknown bound', async () => {
    renderWith(UNKNOWN_HOST);
    await screen.findByTestId('memory-field-allocation');
    expect(screen.queryByText(/Host memory limit unknown/)).toBeNull();
    expect(byId('memory-allocation-allowed').textContent).toBe(`(${t('settings.memoryAllocationUnknownCeiling')})`);
  });

  it('the recommended minimum is read-only text BEFORE the allocation field, never an input, and Apply never sends app_min_gb', async () => {
    vi.mocked(putMemorySettings).mockResolvedValue(DETECTED as any);
    renderWith(DETECTED);
    const ro = await screen.findByTestId('memory-app-min-readonly');
    const reserveField = byId('memory-field-os-reserve');
    const allocationField = byId('memory-field-allocation');
    expect(precedes(reserveField, ro) && precedes(ro, allocationField)).toBe(true);
    expect(ro.querySelector('input')).toBeNull();
    expect(screen.queryByTestId('memory-app-min')).toBeNull();
    expect(byId('memory-app-min-value').textContent).toBe(t('settings.memoryAppMinReadOnly', { value: '2' }));
    // chip to the LEFT of the text
    expect(precedes(within(ro).getByTestId('memory-chip-appmin'), byId('memory-app-min-value'))).toBe(true);
    fireEvent.click(byId('memory-apply'));
    const body = vi.mocked(putMemorySettings).mock.calls[0][0] as Record<string, unknown>;
    expect('app_min_gb' in body).toBe(false);
    // the below-minimum warning still compares against it (1.5 < 2)
    expect(byId('memory-warning').textContent).toContain('2');
  });

  it('table: the four headings are INSIDE the table and the numeric columns align header and cells on the same edge', async () => {
    renderWith(DETECTED);
    const table = await screen.findByTestId('memory-shares-table');
    const ths = Array.from(table.querySelectorAll('thead th'));
    expect(ths.map((h) => h.textContent)).toEqual(expect.arrayContaining([expect.stringContaining(t('settings.memoryColShare')), expect.stringContaining(t('settings.memoryColBudget')), expect.stringContaining(t('settings.memoryColCells'))]));
    for (const th of ths.slice(1)) expect(th.classList.contains('is-numeric')).toBe(true);
    const rows = Array.from(table.querySelectorAll('tbody tr'));
    for (const tr of rows) for (const td of Array.from(tr.querySelectorAll('td'))) expect(td.classList.contains('is-numeric')).toBe(true);
    expect(table.closest('.settings-memory-table-wrap')).not.toBeNull();
  });

  it('copy fix: "set by the native render share …" carries ONE article', async () => {
    renderWith({ ...DETECTED, affordable: 3000000, render_bound: 2073394 });
    const headroom = await screen.findByTestId('memory-headroom');
    expect(headroom.textContent).toContain('set by the native render share of memory allocated to the application');
    expect(headroom.textContent).not.toMatch(/\bthe the\b/);
  });
});

// The credential fields live in the wizard's credential step (shown only when no working credential exists): the
// Access key ID is plain text pre-filled with the stored ID; the Secret is a password
// input that starts empty, is sent once on the confirm press, and is never rendered back.
describe('S3 credential fields (the wizard credential step)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(checkS3Credential).mockResolvedValue({ valid: false, outcome: 'credentials', aws_error_code: 'InvalidClientTokenId', principal: null, account_last4: null, credential_origin: 'store' });
  });

  const toCredStep = async () => {
    const dialog = await openWizard('pixel_area');
    fireEvent.click(within(dialog).getByTestId('wizard-path-a-pixel_area'));
    await waitFor(() => expect((within(dialog).getByTestId('wizard-next-pixel_area') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(dialog).getByTestId('wizard-next-pixel_area'));
    await waitFor(() => expect(dialog.getAttribute('data-step')).toBe('cred'));
    return dialog;
  };

  it('the Access key ID is a plain-text input showing the stored ID; the Secret is a password input, empty', async () => {
    renderWith(DETECTED, [S3_WITH_KEY]);
    const dialog = await toCredStep();
    const key = within(dialog).getByTestId('source-access-key-pixel_area') as HTMLInputElement;
    expect(key.type).toBe('text');
    expect(key.value).toBe(S3_WITH_KEY.username);
    const secret = within(dialog).getByTestId('source-secret-pixel_area') as HTMLInputElement;
    expect(secret.type).toBe('password');
    expect(secret.value).toBe('');
    expect(secret.getAttribute('autocomplete')).toBe('new-password');
    // no "Access key ID saved" line, not while the ID shows and not when the field is cleared
    expect(screen.queryByText(/Access key ID saved/i)).toBeNull();
    fireEvent.change(key, { target: { value: '' } });
    expect(screen.queryByText(/access key.*saved/i)).toBeNull();
  });

  it('the typed pair rides the confirm press once (manifest read, store test, save) and is never rendered back', async () => {
    const newId = awsAccessKeyId('new');
    const typedSecret = 'never-' + 'rendered-' + 'back';
    const { container } = renderWith(DETECTED, [S3_WITH_KEY]);
    const dialog = await toCredStep();
    fireEvent.change(within(dialog).getByTestId('source-access-key-pixel_area'), { target: { value: newId } });
    fireEvent.change(within(dialog).getByTestId('source-secret-pixel_area'), { target: { value: typedSecret } });
    vi.mocked(checkS3Credential).mockResolvedValue({ valid: true, outcome: 'ok', principal: 'user/x', account_last4: '0001', access_key_hint: AWS_KEY_ID_PREFIX + '…0001', credential_origin: 'form', aws_error_code: null });
    fireEvent.click(within(dialog).getByTestId('check-credentials-pixel_area'));
    await waitFor(() => expect((within(dialog).getByTestId('wizard-next-pixel_area') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(dialog).getByTestId('wizard-next-pixel_area'));
    vi.mocked(readUpstreamManifest).mockResolvedValue({ ok: true, manifest_uri: 's3://m', read_at: '2026-09-24T02:00:00Z', version: 4, entries: [{ cfg_key: 'pixel_area', entry_name: 'pixel_area_zarr', location: S3_WITH_KEY.location }] });
    vi.mocked(probeSourceSetting).mockResolvedValue({ cfg_key: 'pixel_area', outcome: 'ok', gate: 'none', source_kind: 's3', requester_pays: true, credential_origin: 'form', credential_configured: true, detail_code: 'ok' } as any);
    vi.mocked(putSourceSetting).mockResolvedValue({ source: { ...S3_WITH_KEY, username: newId } } as any);
    fireEvent.click(within(dialog).getByTestId('wizard-ack-pixel_area'));
    fireEvent.click(within(dialog).getByTestId('wizard-confirm-a-pixel_area'));
    await waitFor(() => expect(putSourceSetting).toHaveBeenCalledWith('pixel_area', expect.objectContaining({ username: newId, secret: typedSecret, source_kind: 's3', requester_pays: true })));
    expect(readUpstreamManifest).toHaveBeenCalledWith({ acknowledge_requester_pays: true, username: newId, secret: typedSecret });
    await waitFor(() => expect(screen.queryByTestId('wizard-pixel_area')).toBeNull());
    expect(container.innerHTML).not.toContain(typedSecret);
  });
});