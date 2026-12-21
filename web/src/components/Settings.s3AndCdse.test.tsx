// SPDX-License-Identifier: Apache-2.0
//
// Settings page: an S3 source configured through Test connection and Save survives navigating away and back,
// and the CDSE card's Instance ID field is shown, editable and pre-filled.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import Settings from './Settings';
import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import { openAdvanced } from '../test/settingsSources';
import { META, MEMORY_PAYLOAD } from './Settings.testSupport';

vi.mock('../api/endpoints', () => ({
  getProviderSettings: vi.fn(),
  getSourceSettings: vi.fn(),
  // The Credentials panel: a quiet default (no credentials listed)
  getCredentialSettings: vi.fn(async () => ({ master_key: { origin: 'none', path: null, beside_data: false }, credentials: [] })),
  deleteStoredCredential: vi.fn(),
  putProviderCredential: vi.fn(),
  putSourceSetting: vi.fn(),
  probeSourceSetting: vi.fn(),
  probeProviderCredential: vi.fn(),
  getMemorySettings: vi.fn(async () => undefined),
  putMemorySettings: vi.fn(),
  // The local-copy panels: quiet defaults so tests that ignore them see the card unchanged
  getFsList: vi.fn(async () => ({ roots: [], dir: null, parent: null, entries: [] })),
  getDownloadPreflight: vi.fn(),
  getSourceSize: vi.fn(async (cfg_key: string) => ({ cfg_key, method: 'unknown', bytes: null, files: null, billed: false })),
  startSourceDownload: vi.fn(),
  getSourceDownload: vi.fn(async () => null),
  sourceDownloadAction: vi.fn(),
  getSourceUpdates: vi.fn(async () => ({ checked_at: null, checked: true, datasets: [] })),
  getLocalData: vi.fn(() => Promise.reject(new Error('unmocked getLocalData'))),
  getMapData: vi.fn(() => Promise.reject(new Error('unmocked getMapData'))),
  getMapDataDamaged: vi.fn(() => Promise.reject(new Error('unmocked getMapDataDamaged'))),
  getLists: vi.fn(() => Promise.reject(new Error('unmocked getLists'))),
  checkS3Credential: vi.fn(() => Promise.reject(new Error('unmocked checkS3Credential'))),
}));

import {
  getMemorySettings,
  getProviderSettings,
  getSourceSettings,
  probeProviderCredential,
  probeSourceSetting,
  putProviderCredential,
  putSourceSetting,
} from '../api/endpoints';


// ── S3 bucket configuration survives a round trip, and the CDSE Instance ID field ─────────────────────────────
// Set S3, Test connection, leave the page and come back: the Source kind must show S3 bucket with the saved fields.
// Test connection must probe the FORM values (not the persisted source) and Save must persist them; otherwise the
// form, held only in component state, is lost on the next mount and the page comes back showing Local.
describe('the S3 source survives Test connection + navigating away and back', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  /** A stateful stand-in for the settings API: GET returns whatever PUT stored. */
  function statefulSourceApi() {
    const store = {
      cfg_key: 'pixel_area',
      source_kind: 'local' as 'local' | 's3' | 'https',
      location: './data/local/pixel_area.zarr',
      location_origin: 'config' as 'config' | 'store',
      credential_origin: 'none' as 'none' | 'stored',
      credential_configured: false,
      username_configured: false,
      manifest_entry_name: 'pixel_area_zarr',
      // the API carries the stored access key ID (never the secret)
      username: null as string | null,
      requester_pays: undefined as boolean | undefined,
    };
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
    vi.mocked(getSourceSettings).mockImplementation(async () => ({ sources: [{ ...store }] }) as any);
    vi.mocked(putSourceSetting).mockImplementation(async (_key: string, body: any) => {
      store.source_kind = body.source_kind;
      store.location = body.location;
      store.location_origin = 'store';
      store.requester_pays = body.source_kind === 's3' ? Boolean(body.requester_pays) : undefined;
      if (body.username && body.secret) {
        store.credential_configured = true;
        store.username_configured = true;
        store.credential_origin = 'stored';
        store.username = body.username;
      }
      return { source: { ...store } } as any;
    });
    vi.mocked(probeSourceSetting).mockImplementation(async () => ({
      cfg_key: 'pixel_area', outcome: 'ok', gate: 'none', source_kind: store.source_kind, requester_pays: store.requester_pays,
      credential_origin: store.credential_origin, credential_configured: store.credential_configured, detail_code: 'ok',
    }) as any);
    return store;
  }

  it('set S3, Test connection, Save, leave and return: the Advanced row shows S3 bucket and the saved bucket', async () => {
    const store = statefulSourceApi();
    const first = render(<Settings />);
    await openAdvanced();

    const kind = (await screen.findByLabelText(i18n.t('settings.sourceKind', { ns: 'common' }))) as HTMLSelectElement;
    fireEvent.change(kind, { target: { value: 's3' } });
    fireEvent.change(screen.getByLabelText(i18n.t('settings.location', { ns: 'common' })), { target: { value: 's3://my-bucket/pixel_area.zarr' } });
    // the user tests the connection first — the FORM values are probed, nothing is saved yet
    fireEvent.click(screen.getByRole('button', { name: /test connection/i }));
    expect(await screen.findByText(i18n.t('settings.connectionOk', { ns: 'common', detail: i18n.t('settings.probeOk', { ns: 'common' }) }))).toBeTruthy();
    expect(probeSourceSetting).toHaveBeenCalledWith('pixel_area', expect.objectContaining({ source_kind: 's3', location: 's3://my-bucket/pixel_area.zarr' }));
    expect(store.source_kind, 'the test alone saves nothing').toBe('local');
    // then Save source persists the tested values and the page SAYS so
    fireEvent.click(screen.getByRole('button', { name: i18n.t('settings.saveSource', { ns: 'common' }) }));
    expect(await screen.findByText(i18n.t('settings.sourceSaved', { ns: 'common' }))).toBeTruthy();
    expect(store.source_kind).toBe('s3');

    // navigate away (the Settings route unmounts) and back (a fresh mount reads the API again)
    first.unmount();
    vi.mocked(getSourceSettings).mockClear();
    render(<Settings />);
    // the collapsed card says what the dataset now reads
    const using = (await screen.findByTestId('source-using-pixel_area')).textContent;
    expect(using).toBe(i18n.t('settings.card.usingS3', { ns: 'common' }));
    expect(using).toBe('Using: WRI online — billed per analysis');
    expect(using).not.toContain('latest');
    await openAdvanced();
    const kindAgain = (await screen.findByLabelText(i18n.t('settings.sourceKind', { ns: 'common' }))) as HTMLSelectElement;
    expect(kindAgain.value).toBe('s3');
    expect((screen.getByLabelText(i18n.t('settings.location', { ns: 'common' })) as HTMLInputElement).value).toBe('s3://my-bucket/pixel_area.zarr');
    expect(screen.getByText(`${i18n.t('settings.locationOriginLabel', { ns: 'common' })}: ${i18n.t('settings.locationOrigin.store', { ns: 'common' })}`)).toBeTruthy();
  });

  it('the memory section seeds from a FRESH GET on mount, not from the boot-time meta copy', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [] } as any);
    // the API (what was persisted) says 2.0 / 300000; the boot-time meta copy still carries the old defaults
    vi.mocked(getMemorySettings).mockResolvedValue({ ...MEMORY_PAYLOAD, memory_budget_gb: 2.0, max_cells_native: 300000, effective_ceiling: 300000 } as any);
    render(
      <MetaValueProvider value={{ ...META, memory: MEMORY_PAYLOAD }}>
        <Settings />
      </MetaValueProvider>,
    );
    const budget = (await screen.findByLabelText(i18n.t('settings.memoryParentLabel', { ns: 'common' }))) as HTMLInputElement;
    await waitFor(() => expect(budget.value).toBe('2'));
    expect((screen.getByLabelText(i18n.t('settings.memoryMaxCellsNative', { ns: 'common' })) as HTMLInputElement).value).toBe('300000');
    expect(getMemorySettings).toHaveBeenCalledTimes(1);
  });

  it('Save source (without a connection test) also persists and says so; a local source has no connection test', async () => {
    const store = statefulSourceApi();
    render(<Settings />);
    await openAdvanced();
    const kind = (await screen.findByLabelText(i18n.t('settings.sourceKind', { ns: 'common' }))) as HTMLSelectElement;
    expect(kind.value).toBe('local');
    expect(screen.queryByRole('button', { name: /test connection/i }), 'no connection test for a local source').toBeNull();
    fireEvent.change(screen.getByLabelText(i18n.t('settings.location', { ns: 'common' })), { target: { value: './data/elsewhere/pixel_area.zarr' } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('settings.saveSource', { ns: 'common' }) }));
    expect(await screen.findByText(i18n.t('settings.sourceSaved', { ns: 'common' }))).toBeTruthy();
    expect(store.location).toBe('./data/elsewhere/pixel_area.zarr');
    expect(probeSourceSetting).not.toHaveBeenCalled();
  });
});

// The cdse card's field is titled "Instance ID", UNMASKED, editable, pre-filled with the stored value; a new id
// round-trips through GET; planet and google cards are unchanged.
describe('the cdse card edits an Instance ID, not an API key', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  const cdse = (value: string) => ({
    provider: 'cdse', needs_username: false, configured: true, username_configured: true,
    credential: { kind: 'identifier', source: 'store', disabled_reason: null, value },
  });
  const planet = { provider: 'planet', needs_username: true, configured: true, username_configured: true, credential: { kind: 'authenticator', source: 'store', disabled_reason: null } };

  it('renders the field unmasked, titled Instance ID, pre-filled with the stored id; planet keeps a masked API key', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [cdse('SYNTH-CDSE-INSTANCE-0001'), planet] } as any);
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [] } as any);
    render(<Settings />);

    const field = (await screen.findByLabelText(/instance id/i)) as HTMLInputElement;
    expect(field.type).toBe('text');
    expect(field.value).toBe('SYNTH-CDSE-INSTANCE-0001');
    expect(field.readOnly).toBe(false);
    // exactly one Instance ID field, and the planet card still carries a masked API key
    expect(screen.getAllByLabelText(/instance id/i)).toHaveLength(1);
    const planetKey = screen.getByLabelText(/api key/i) as HTMLInputElement;
    expect(planetKey.type).toBe('password');
    expect(planetKey.value).toBe('');
  });

  it('saving a new id PUTs it as the provider credential and the reloaded card shows the new id in the field', async () => {
    vi.mocked(getProviderSettings)
      .mockResolvedValueOnce({ providers: [cdse('SYNTH-CDSE-INSTANCE-0001')] } as any)
      .mockResolvedValueOnce({ providers: [cdse('cdse-instance-second')] } as any);
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [] } as any);
    vi.mocked(putProviderCredential).mockResolvedValue({ provider: 'cdse', configured: true, message: null } as any);
    vi.mocked(probeProviderCredential).mockResolvedValue({ provider: 'cdse', outcome: 'ok', detail_code: 'ok', credential_origin: 'form' } as any);
    render(<Settings />);

    const field = (await screen.findByLabelText(/instance id/i)) as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'cdse-instance-second' } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('settings.testConnection', { ns: 'common' }) }));
    await screen.findByTestId('provider-probe-result-cdse');
    fireEvent.click(screen.getByRole('button', { name: i18n.t('settings.save', { ns: 'common' }) }));

    expect(putProviderCredential).toHaveBeenCalledWith('cdse', { api_key: 'cdse-instance-second' });
    await waitFor(() => expect((screen.getByLabelText(/instance id/i) as HTMLInputElement).value).toBe('cdse-instance-second'));
    // the pre-filled field IS the display of the stored id (the status line does not repeat it)
    expect(screen.queryByText('cdse-instance-second', { selector: '.settings-identifier' })).toBeNull();
  });

  it('refuses a value that is not an instance id shape before any PUT, naming the rule', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [cdse('SYNTH-CDSE-INSTANCE-0001')] } as any);
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [] } as any);
    vi.mocked(probeProviderCredential).mockResolvedValue({ provider: 'cdse', outcome: 'ok', detail_code: 'ok', credential_origin: 'form' } as any);
    render(<Settings />);
    const field = (await screen.findByLabelText(/instance id/i)) as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'not an id!' } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('settings.testConnection', { ns: 'common' }) }));
    await screen.findByTestId('provider-probe-result-cdse');
    fireEvent.click(screen.getByRole('button', { name: i18n.t('settings.save', { ns: 'common' }) }));
    expect(await screen.findByText(i18n.t('settings.instanceIdInvalid', { ns: 'common' }))).toBeTruthy();
    expect(putProviderCredential).not.toHaveBeenCalled();
  });
});

// A provider turned OFF in the server's configuration (maps.cdse_enabled: false)
// answers the new `disabled` outcome, and the card renders THAT message — not the old "misconfigured on the server"
// line, which sent the user hunting a broken server for a one-line switch.
describe('a CDSE provider that is turned off in the server configuration', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  const cdse = (value: string) => ({
    provider: 'cdse', needs_username: false, configured: true, username_configured: true,
    credential: { kind: 'identifier', source: 'store', disabled_reason: null, value },
  });

  it('renders the disabled message, never the misconfigured one', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [cdse('SYNTH-CDSE-INSTANCE-0001')] } as any);
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [] } as any);
    vi.mocked(probeProviderCredential).mockResolvedValue({
      provider: 'cdse', outcome: 'disabled', detail_code: 'disabled', credential_origin: 'form',
    } as any);
    render(<Settings />);

    fireEvent.click(await screen.findByRole('button', { name: i18n.t('settings.testConnection', { ns: 'common' }) }));

    const result = await screen.findByTestId('provider-probe-result-cdse');
    expect(result.getAttribute('data-outcome')).toBe('disabled');
    expect(result.textContent).toContain(i18n.t('settings.providerProbeDisabled', { ns: 'common' }));
    expect(result.textContent).not.toContain(i18n.t('settings.providerProbeMisconfigured', { ns: 'common' }));
    // the message names the setting an administrator must change, and no credential value
    expect(result.textContent).toContain('maps.cdse_enabled');
  });

  it('the disabled message exists in all five locales and is not an English copy', () => {
    for (const lng of ['en', 'es', 'fr', 'id', 'pt']) {
      const message = i18n.getResource(lng, 'common', 'settings.providerProbeDisabled') as string;
      expect(typeof message, `${lng}: providerProbeDisabled is missing`).toBe('string');
      expect(message.length, `${lng}: providerProbeDisabled is empty`).toBeGreaterThan(0);
      if (lng !== 'en') expect(message).not.toBe(i18n.getResource('en', 'common', 'settings.providerProbeDisabled'));
    }
  });

  it('the Instance ID card carries the help line saying no Copernicus login is needed', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [cdse('SYNTH-CDSE-INSTANCE-0001')] } as any);
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [] } as any);
    render(<Settings />);

    const help = await screen.findByTestId('credential-instance-id-help-cdse');
    expect(help.textContent).toBe(i18n.t('settings.instanceIdHelp', { ns: 'common' }));
    expect(help.textContent).toMatch(/username/i);
    // no NEW field was added for it: the card still has exactly one text input (the Instance ID)
    const card = screen.getByTestId('provider-card-cdse');
    expect(card.querySelectorAll('input').length).toBe(1);
  });
});
