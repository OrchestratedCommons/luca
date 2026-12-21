// SPDX-License-Identifier: Apache-2.0
//
// Settings page: dataset-source and basemap-provider cards (credential status, Test connection and Save
// flows, S3 requester-pays wording). The memory tree and the S3/CDSE round-trips are in the sibling
// Settings.*.test.tsx files.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';

import Settings from './Settings';
import i18n from '../lib/i18n';
import { openAdvanced } from '../test/settingsSources';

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
  getProviderSettings,
  getSourceSettings,
  probeProviderCredential,
  probeSourceSetting,
  putProviderCredential,
  putSourceSetting,
} from '../api/endpoints';

describe('Settings', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [] } as any);
  });

  it('value-locks and renders localized page title heading', async () => {
    expect(i18n.t('page.settingsTitle', { ns: 'common' })).toBe('Settings');

    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);

    render(<Settings />);

    expect(await screen.findByRole('heading', {
      level: 1,
      name: i18n.t('page.settingsTitle', { ns: 'common' }),
    })).toBeTruthy();
  });

  it('settings catalog values are byte-identical to source', () => {
    expect(i18n.t('settings.apiKey', { ns: 'common' })).toBe('API key');
    expect(i18n.t('settings.username', { ns: 'common' })).toBe('Username');
    expect(i18n.t('settings.save', { ns: 'common' })).toBe('Save');
    expect(i18n.t('settings.configured', { ns: 'common' })).toBe('Configured');
  });

  it.each(['es', 'pt', 'fr', 'id'] as const)('settings keys differ from EN for %s', (lng) => {
    for (const key of ['settings.apiKey', 'settings.username', 'settings.save'] as const) {
      expect(i18n.t(key, { ns: 'common', lng })).not.toBe(
        i18n.t(key, { ns: 'common', lng: 'en' }),
      );
    }
  });

  it('renders masked field + not-configured indicator', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({
      providers: [{ provider: 'planet', needs_username: true, configured: false, username_configured: false }],
    } as any);

    render(<Settings />);

    // A missing secret reads as a one-word status, plus the in-use line
    expect((await screen.findByTestId('credential-secret-status-planet')).textContent).toBe('Not saved');
    expect(screen.getByTestId('credential-in-use-planet').textContent).toBe('In use from: Not set');
    const key = screen.getByLabelText(/api key/i) as HTMLInputElement;
    expect(key.type).toBe('password');
    expect(screen.getByLabelText(/username/i)).toBeTruthy();
  });

  it('configured identifier renders its value visibly with a text input', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({
      providers: [{
        provider: 'cdse',
        needs_username: false,
        configured: true,
        username_configured: true,
        credential: {
          kind: 'identifier',
          source: 'store',
          disabled_reason: null,
          value: 'SYNTH-CDSE-INSTANCE-0001',
        },
      }],
    } as any);

    render(<Settings />);

    // The identifier's field is titled Instance ID (no "API key" on the cdse card);
    // the value is visible IN that field (pre-filled), not repeated on a status line
    const key = (await screen.findByLabelText(/instance id/i)) as HTMLInputElement;
    expect(key.type).toBe('text');
    await waitFor(() => expect(key.value).toBe('SYNTH-CDSE-INSTANCE-0001'));
  });

  it('configured authenticator renders "Saved" (never a mask glyph) with an empty password input', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({
      providers: [{
        provider: 'planet',
        needs_username: true,
        configured: true,
        username_configured: true,
        credential: {
          kind: 'authenticator',
          source: 'store',
          disabled_reason: null,
        },
      }],
    } as any);

    render(<Settings />);

    expect((await screen.findByTestId('credential-secret-status-planet')).textContent).toBe('Saved');
    expect(screen.queryByText('••••••')).toBeNull();
    expect(screen.getByTestId('credential-in-use-planet').textContent).toBe('In use from: Encrypted store');
    const key = screen.getByLabelText(/api key/i) as HTMLInputElement;
    expect(key.type).toBe('password');
    expect(key.value).toBe('');
  });

  it('an authenticator payload with a planted value never reaches the DOM (negative control)', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({
      providers: [{
        provider: 'planet',
        needs_username: true,
        configured: true,
        username_configured: true,
        credential: { kind: 'authenticator', value: 'PLANTED-AUTH-VALUE' } as any,
      }],
    } as any);

    const { container } = render(<Settings />);

    await screen.findByTestId('credential-secret-status-planet');
    expect(screen.queryByText('PLANTED-AUTH-VALUE')).toBeNull();
    expect(container.innerHTML).not.toContain('PLANTED-AUTH-VALUE');
  });

  it('an item with no credential renders masked', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({
      providers: [{ provider: 'planet', needs_username: true, configured: true, username_configured: true }],
    } as any);

    render(<Settings />);

    expect((await screen.findByTestId('credential-secret-status-planet')).textContent).toBe('Saved');
    // no descriptor: the tier is unknown, so no in-use line claims one
    expect(screen.queryByTestId('credential-in-use-planet')).toBeNull();
    const key = screen.getByLabelText(/api key/i) as HTMLInputElement;
    expect(key.type).toBe('password');
  });

  it('a configured identifier with null value surfaces disabled_reason (never a blank card)', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({
      providers: [{
        provider: 'cdse',
        needs_username: false,
        configured: true,
        username_configured: true,
        credential: {
          kind: 'identifier',
          source: 'store',
          disabled_reason: 'key_unreadable',
          value: null,
        },
      }],
    } as any);

    render(<Settings />);

    // The CONFIGURED-BUT-DARK state (kind=identifier AND source=store AND
    // disabled_reason present at once) must render the REASON the API already
    // sends — the card is not blank.
    expect(await screen.findByText('key_unreadable')).toBeTruthy();
    const key = screen.getByLabelText(/instance id/i) as HTMLInputElement;
    expect(key.type).toBe('text');
  });

  it('google card has no username input', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({
      providers: [{ provider: 'google', needs_username: false, configured: false, username_configured: true }],
    } as any);

    render(<Settings />);
    await screen.findByTestId('provider-card-google');
    expect(screen.queryByLabelText(/username/i)).toBeNull();
  });

  it('save calls PUT and input is cleared after success', async () => {
    vi.mocked(getProviderSettings)
      .mockResolvedValueOnce({
        providers: [{ provider: 'planet', needs_username: true, configured: false, username_configured: false }],
      } as any)
      .mockResolvedValueOnce({
        providers: [{ provider: 'planet', needs_username: true, configured: true, username_configured: true }],
      } as any);
    vi.mocked(putProviderCredential).mockResolvedValue({ provider: 'planet', configured: true, message: null } as any);
    // a typed credential is savable only after a successful test of the same values
    vi.mocked(probeProviderCredential).mockResolvedValue({ provider: 'planet', outcome: 'ok', detail_code: 'ok', credential_origin: 'form' } as any);

    render(<Settings />);
    const key = (await screen.findByLabelText(/api key/i)) as HTMLInputElement;
    const username = screen.getByLabelText(/username/i) as HTMLInputElement;
    fireEvent.change(key, { target: { value: 'APIKEY123' } });
    fireEvent.change(username, { target: { value: 'user@org' } });
    fireEvent.click(screen.getByRole('button', { name: /test connection/i }));
    await screen.findByTestId('provider-probe-result-planet');
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(putProviderCredential).toHaveBeenCalledWith('planet', {
      api_key: 'APIKEY123',
      username: 'user@org',
    });

    await waitFor(() => expect(screen.getByTestId('credential-secret-status-planet').textContent).toBe('Saved'));
    expect((screen.getByLabelText(/api key/i) as HTMLInputElement).value).toBe('');
  });

  it('save button disabled while in-flight', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({
      providers: [{ provider: 'google', needs_username: false, configured: false, username_configured: true }],
    } as any);

    let resolvePut: () => void = () => {};
    vi.mocked(putProviderCredential).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePut = resolve as () => void;
        }) as any,
    );

    vi.mocked(probeProviderCredential).mockResolvedValue({ provider: 'google', outcome: 'ok', detail_code: 'ok', credential_origin: 'form' } as any);

    render(<Settings />);
    const key = (await screen.findByLabelText(/api key/i)) as HTMLInputElement;
    fireEvent.change(key, { target: { value: 'GKEY' } });
    fireEvent.click(screen.getByRole('button', { name: /test connection/i }));
    await screen.findByTestId('provider-probe-result-google');

    const save = screen.getByRole('button', { name: /^save$/i }) as HTMLButtonElement;
    fireEvent.click(save);
    fireEvent.click(save);

    expect(save.disabled).toBe(true);
    expect(putProviderCredential).toHaveBeenCalledTimes(1);

    resolvePut();
  });

  it('renders localized Save button in DOM via es i18n provider instance', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({
      providers: [{ provider: 'planet', configured: false, username_configured: false, needs_username: true }],
    } as any);
    const esI18n = i18n.cloneInstance({ lng: 'es' });

    render(
      <I18nextProvider i18n={esI18n}>
        <Settings />
      </I18nextProvider>,
    );

    expect(
      await screen.findByRole('button', {
        name: i18n.t('settings.save', { ns: 'common', lng: 'es' }),
      }),
    ).toBeTruthy();
  });

  it('renders localized Configured status in es locale', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({
      providers: [{ provider: 'planet', needs_username: true, configured: true, username_configured: true }],
    } as any);
    const esI18n = i18n.cloneInstance({ lng: 'es' });

    render(
      <I18nextProvider i18n={esI18n}>
        <Settings />
      </I18nextProvider>,
    );

    // a set secret reads as a one-word status (no masked "Configured" line)
    expect((await screen.findByTestId('credential-secret-status-planet')).textContent).toBe(
      i18n.t('settings.savedIndicator', { ns: 'common', lng: 'es' }),
    );
  });

  it('sources section keeps requester-pays unchecked until explicit toggle and shows the disclosure block', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
    vi.mocked(getSourceSettings).mockResolvedValue({
      sources: [{
        cfg_key: 'pixel_area',
        source_kind: 's3',
        location: 's3://bucket/pixel_area.zarr',
        location_origin: 'config',
        credential_origin: 'none',
        credential_configured: false,
        username_configured: false,
        requester_pays: false,
      }],
    } as any);

    render(<Settings />);
    await openAdvanced();

    const requesterPays = await screen.findByRole('checkbox', {
      name: i18n.t('settings.requesterPays', { ns: 'common' }),
    }) as HTMLInputElement;
    expect(requesterPays.checked).toBe(false);

    // BOTH cost classes + the privacy statement are at the control, in this locale
    // (the plain-copy cost bullet and privacy bullet).
    expect(await screen.findByText(i18n.t('settings.wizard.costPay', { ns: 'common' }))).toBeTruthy();
    expect(screen.getByText(i18n.t('settings.wizard.costPrivacy', { ns: 'common' }))).toBeTruthy();

    fireEvent.change(screen.getByLabelText(i18n.t('settings.location', { ns: 'common' })), {
      target: { value: 's3://bucket/updated.zarr' },
    });
    expect(requesterPays.checked).toBe(false);

    fireEvent.click(requesterPays);
    expect(requesterPays.checked).toBe(true);
  });

  it('local-routed entry renders NONE of the disclosure statements', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
    vi.mocked(getSourceSettings).mockResolvedValue({
      sources: [{
        cfg_key: 'pixel_area',
        source_kind: 'local',
        location: './data/local/pixel_area.zarr',
        location_origin: 'config',
        credential_origin: 'none',
        credential_configured: false,
        username_configured: false,
      }],
    } as any);

    render(<Settings />);
    await openAdvanced();

    await screen.findByLabelText(i18n.t('settings.location', { ns: 'common' }));
    expect(screen.queryByText(i18n.t('settings.wizard.costPay', { ns: 'common' }))).toBeNull();
    expect(screen.queryByText(i18n.t('settings.wizard.costPrivacy', { ns: 'common' }))).toBeNull();
  });

  it('the sources section renders no secret field and no stored value — the shared key is typed in the wizard', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
    vi.mocked(getSourceSettings).mockResolvedValue({
      sources: [{
        cfg_key: 'pixel_area',
        source_kind: 's3',
        location: 's3://bucket/pixel_area.zarr',
        location_origin: 'config',
        credential_origin: 'stored',
        credential_configured: true,
        username_configured: true,
        requester_pays: false,
        username: 'SHOULD-NEVER-RENDER-AS-FIELD',
      }],
    } as any);

    render(<Settings />);
    await openAdvanced();
    const section = await screen.findByTestId('settings-section-sources');
    expect(within(section).queryByLabelText(i18n.t('settings.secretAccessKey', { ns: 'common' }))).toBeNull();
    expect(within(section).queryByLabelText(i18n.t('settings.accessKeyId', { ns: 'common' }))).toBeNull();
    expect(within(section).queryByDisplayValue('SHOULD-NEVER-RENDER-AS-FIELD')).toBeNull();
    expect(screen.queryByText('SHOULD-NEVER-RENDER')).toBeNull();
  });

  it('probe renders a named gate failure for gate2_requester_pays_disabled', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
    vi.mocked(getSourceSettings).mockResolvedValue({
      sources: [{
        cfg_key: 'pixel_area',
        source_kind: 's3',
        location: 's3://bucket/pixel_area.zarr',
        location_origin: 'config',
        credential_origin: 'stored',
        credential_configured: true,
        username_configured: true,
        requester_pays: false,
      }],
    } as any);
    vi.mocked(probeSourceSetting).mockResolvedValue({
      cfg_key: 'pixel_area',
      outcome: 'gate2_requester_pays_disabled',
      gate: '2',
      source_kind: 's3',
      requester_pays: false,
      credential_origin: 'stored',
      credential_configured: true,
      detail_code: 'gate2_requester_pays_disabled',
    } as any);

    render(<Settings />);
    await openAdvanced();

    fireEvent.click(await screen.findByRole('button', {
      name: i18n.t('settings.testConnection', { ns: 'common' }),
    }));

    // The failure names Gate 2 — pointing at OUR setting, not at AWS.
    expect(await screen.findByText(
      i18n.t('settings.connectionFailed', { ns: 'common', reason: i18n.t('settings.probeGate2RequesterPaysDisabled', { ns: 'common' }) }),
    )).toBeTruthy();
    // the test probes the FORM values (a body), never the persisted source alone
    expect(probeSourceSetting).toHaveBeenCalledWith('pixel_area', expect.objectContaining({ source_kind: 's3', location: 's3://bucket/pixel_area.zarr' }));
  });

  it('probe renders distinct named failure for gate1_unauthorized', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
    vi.mocked(getSourceSettings).mockResolvedValue({
      sources: [{
        cfg_key: 'pixel_area',
        source_kind: 's3',
        location: 's3://bucket/pixel_area.zarr',
        location_origin: 'config',
        credential_origin: 'stored',
        credential_configured: true,
        username_configured: true,
        requester_pays: true,
      }],
    } as any);
    vi.mocked(probeSourceSetting).mockResolvedValue({
      cfg_key: 'pixel_area',
      outcome: 'gate1_unauthorized',
      gate: '1',
      source_kind: 's3',
      requester_pays: true,
      credential_origin: 'stored',
      credential_configured: true,
      detail_code: 'gate1_unauthorized',
    } as any);

    render(<Settings />);
    await openAdvanced();

    fireEvent.click(await screen.findByRole('button', {
      name: i18n.t('settings.testConnection', { ns: 'common' }),
    }));

    expect(await screen.findByText(
      i18n.t('settings.connectionFailed', { ns: 'common', reason: i18n.t('settings.probeGate1Unauthorized', { ns: 'common' }) }),
    )).toBeTruthy();
  });

  it('timed_out probe outcome renders its distinct message (never a hang or generic error)', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
    vi.mocked(getSourceSettings).mockResolvedValue({
      sources: [{
        cfg_key: 'pixel_area',
        source_kind: 's3',
        location: 's3://bucket/pixel_area.zarr',
        location_origin: 'config',
        credential_origin: 'stored',
        credential_configured: true,
        username_configured: true,
        requester_pays: false,
      }],
    } as any);
    vi.mocked(probeSourceSetting).mockResolvedValue({
      cfg_key: 'pixel_area',
      outcome: 'timed_out',
      gate: 'none',
      source_kind: 's3',
      requester_pays: false,
      credential_origin: 'stored',
      credential_configured: true,
      detail_code: 'timed_out_at_30.0',
    } as any);

    render(<Settings />);
    await openAdvanced();

    fireEvent.click(await screen.findByRole('button', {
      name: i18n.t('settings.testConnection', { ns: 'common' }),
    }));

    expect(await screen.findByText(
      i18n.t('settings.connectionFailed', { ns: 'common', reason: i18n.t('settings.probeTimedOut', { ns: 'common' }) }),
    )).toBeTruthy();
  });

  // Credential-bearing saves (only after a passed test; a half pair is refused; an edit re-disables) are covered with
  // the key fields in the wizard tests (SourceWizard.cards.test.tsx: credential step, and a failed store test saves
  // nothing). The Advanced row carries no key fields, so its Save never carries a credential.

  it('does not auto-probe when the save carried no credential', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
    vi.mocked(getSourceSettings).mockResolvedValue({
      sources: [{
        cfg_key: 'pixel_area',
        source_kind: 's3',
        location: 's3://bucket/pixel_area.zarr',
        location_origin: 'config',
        credential_origin: 'stored',
        credential_configured: true,
        username_configured: true,
        requester_pays: false,
      }],
    } as any);
    vi.mocked(putSourceSetting).mockResolvedValue({ source: {} } as any);

    render(<Settings />);
    await openAdvanced();

    fireEvent.change((await screen.findByLabelText(
      i18n.t('settings.location', { ns: 'common' }),
    )) as HTMLInputElement, { target: { value: 's3://bucket/other.zarr' } });
    fireEvent.click(screen.getByRole('button', {
      name: i18n.t('settings.saveSource', { ns: 'common' }),
    }));

    expect(await screen.findByText(i18n.t('settings.sourceSaved', { ns: 'common' }))).toBeTruthy();
    expect(probeSourceSetting).not.toHaveBeenCalled();
  });

  it('the https option is REMOVED from the source kind selector; a persisted https row still shows its own (disabled) value and blocks save', async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
    vi.mocked(getSourceSettings).mockResolvedValue({
      sources: [{
        cfg_key: 'pixel_area',
        source_kind: 's3',
        location: 's3://bucket/pixel_area.zarr',
        location_origin: 'config',
        credential_origin: 'none',
        credential_configured: false,
        username_configured: false,
        requester_pays: false,
      }, {
        cfg_key: 'sbtn_area',
        source_kind: 'https',
        location: 'https://example.com/sbtn.zarr',
        location_origin: 'config',
        credential_origin: 'none',
        credential_configured: false,
        username_configured: false,
      }],
    } as any);

    render(<Settings />);
    await openAdvanced();

    const selectors = await screen.findAllByLabelText(i18n.t('settings.sourceKind', { ns: 'common' }));
    const s3Options = Array.from((selectors[0] as HTMLSelectElement).options).map((o) => o.value);
    expect(s3Options).toEqual(['local', 's3']);
    const httpsOptions = Array.from((selectors[1] as HTMLSelectElement).options).map((o) => o.value);
    expect(httpsOptions).toEqual(['local', 's3', 'https']);
    const saves = screen.getAllByRole('button', { name: i18n.t('settings.saveSource', { ns: 'common' }) }) as HTMLButtonElement[];
    expect(saves[1].disabled).toBe(true);
    expect(await screen.findByText(i18n.t('settings.httpsUnsupportedReason', { ns: 'common' }))).toBeTruthy();
    expect(putSourceSetting).not.toHaveBeenCalled();
  });
});

// ── "Test connection" on every basemap provider card ─────────────────
//
// The dataset-source two-button model carried to the three provider cards.
// Each card renders exactly Test connection + Save, the probe carries the value
// typed into THAT card and issues no PUT, and the inline result carries the stable
// outcome token on the locators the tests measure. Save is the only writer, and a
// typed credential is savable only after a probe of EXACTLY those values returned ok.
describe('a Test connection on every basemap provider card', () => {
  const PROVIDERS = [
    {
      provider: 'planet', needs_username: true, configured: true, username_configured: true,
      credential: { kind: 'authenticator', source: 'store', disabled_reason: null },
    },
    {
      provider: 'google', needs_username: false, configured: true, username_configured: true,
      credential: { kind: 'authenticator', source: 'store', disabled_reason: null },
    },
    {
      provider: 'cdse', needs_username: false, configured: true, username_configured: true,
      credential: { kind: 'identifier', source: 'store', disabled_reason: null, value: 'synthetic-cdse-instance-fixture' },
    },
  ];

  const probeResult = (provider: string, outcome: string) => ({
    provider, outcome, detail_code: outcome, credential_origin: 'form',
  });

  const renderProviders = async () => {
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: PROVIDERS } as any);
    render(<Settings />);
    await screen.findByTestId('provider-card-google');
  };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [] } as any);
  });

  it('every provider card carries exactly Test connection + Save', async () => {
    await renderProviders();
    for (const provider of ['planet', 'google', 'cdse']) {
      const card = screen.getByTestId(`provider-card-${provider}`);
      const labels = within(card).getAllByRole('button').map((b) => b.textContent);
      expect(labels).toEqual([
        i18n.t('settings.testConnection', { ns: 'common' }),
        i18n.t('settings.save', { ns: 'common' }),
      ]);
    }
  });

  it('probing sends the value typed into the card, issues no PUT, and renders the outcome token', async () => {
    await renderProviders();
    vi.mocked(probeProviderCredential).mockResolvedValue(probeResult('google', 'unauthorized') as any);

    const card = screen.getByTestId('provider-card-google');
    fireEvent.change(within(card).getByLabelText(/api key/i), {
      target: { value: 'synthetic-google-key-fixture' },
    });
    fireEvent.click(within(card).getByRole('button', { name: /test connection/i }));

    const result = await screen.findByTestId('provider-probe-result-google');
    expect(probeProviderCredential).toHaveBeenCalledWith('google', { api_key: 'synthetic-google-key-fixture' });
    expect(putProviderCredential).not.toHaveBeenCalled();
    expect(result.getAttribute('data-outcome')).toBe('unauthorized');
    expect(result.textContent).toContain('Connection failed:');
    expect(result.textContent).toContain(i18n.t('settings.providerProbeUnauthorized', { ns: 'common' }));
    // the typed credential is nowhere in the rendered result text
    expect(result.textContent).not.toContain('synthetic-google-key-fixture');
  });

  it('the planet probe carries both the key and the username as typed, and an ok outcome renders Connection OK', async () => {
    await renderProviders();
    vi.mocked(probeProviderCredential).mockResolvedValue(probeResult('planet', 'ok') as any);

    const card = screen.getByTestId('provider-card-planet');
    fireEvent.change(within(card).getByLabelText(/api key/i), {
      target: { value: 'synthetic-planet-key-fixture' },
    });
    fireEvent.change(within(card).getByLabelText(/username/i), {
      target: { value: 'synthetic-planet-user-fixture' },
    });
    fireEvent.click(within(card).getByRole('button', { name: /test connection/i }));

    const result = await screen.findByTestId('provider-probe-result-planet');
    expect(probeProviderCredential).toHaveBeenCalledWith('planet', {
      api_key: 'synthetic-planet-key-fixture',
      username: 'synthetic-planet-user-fixture',
    });
    expect(result.getAttribute('data-outcome')).toBe('ok');
    expect(result.textContent).toContain('Connection OK.');
    expect(result.textContent).toContain(i18n.t('settings.providerProbeOk', { ns: 'common' }));
  });

  it('every closed outcome token renders a localized reason', async () => {
    const outcomes = ['ok', 'unauthorized', 'unreachable', 'timed_out', 'misconfigured', 'not_configured'] as const;
    const keys = {
      ok: 'settings.providerProbeOk',
      unauthorized: 'settings.providerProbeUnauthorized',
      unreachable: 'settings.providerProbeUnreachable',
      timed_out: 'settings.providerProbeTimedOut',
      misconfigured: 'settings.providerProbeMisconfigured',
      not_configured: 'settings.providerProbeNotConfigured',
    } as const;
    for (const lng of ['en', 'es', 'fr', 'id', 'pt']) {
      for (const outcome of outcomes) {
        expect(i18n.exists(keys[outcome], { ns: 'common', lng }), `${lng} is missing ${keys[outcome]}`).toBe(true);
      }
    }

    for (const outcome of outcomes) {
      vi.resetAllMocks();
      vi.mocked(getSourceSettings).mockResolvedValue({ sources: [] } as any);
      vi.mocked(getProviderSettings).mockResolvedValue({ providers: PROVIDERS } as any);
      vi.mocked(probeProviderCredential).mockResolvedValue(probeResult('google', outcome) as any);
      const { unmount } = render(<Settings />);
      const card = await screen.findByTestId('provider-card-google');
      fireEvent.change(within(card).getByLabelText(/api key/i), { target: { value: 'synthetic-google-key-fixture' } });
      fireEvent.click(within(card).getByRole('button', { name: /test connection/i }));
      const result = await screen.findByTestId('provider-probe-result-google');
      const reason = i18n.t(keys[outcome], { ns: 'common' });
      expect(result.textContent).toContain(outcome === 'ok' ? 'Connection OK.' : 'Connection failed:');
      expect(result.textContent).toContain(reason);
      unmount();
    }
  });

  it('Save is disabled with the saveNeedsTest line until the exact values test ok; a failure never enables it', async () => {
    await renderProviders();
    const card = screen.getByTestId('provider-card-google');
    const save = within(card).getByRole('button', { name: /save/i }) as HTMLButtonElement;
    // nothing typed into the card: no test needed
    expect(save.disabled).toBe(false);

    fireEvent.change(within(card).getByLabelText(/api key/i), {
      target: { value: 'synthetic-google-key-fixture' },
    });
    expect(save.disabled).toBe(true);
    expect(within(card).getByText(i18n.t('settings.saveNeedsTest', { ns: 'common' }))).toBeTruthy();

    vi.mocked(probeProviderCredential).mockResolvedValue(probeResult('google', 'unauthorized') as any);
    fireEvent.click(within(card).getByRole('button', { name: /test connection/i }));
    await screen.findByTestId('provider-probe-result-google');
    expect(save.disabled).toBe(true);
    expect(putProviderCredential).not.toHaveBeenCalled();

    vi.mocked(probeProviderCredential).mockResolvedValue(probeResult('google', 'ok') as any);
    fireEvent.click(within(card).getByRole('button', { name: /test connection/i }));
    await waitFor(() => expect(save.disabled).toBe(false));

    fireEvent.click(save);
    expect(putProviderCredential).toHaveBeenCalledWith('google', { api_key: 'synthetic-google-key-fixture' });
  });

  it('editing the field again (including away and back) re-disables Save', async () => {
    await renderProviders();
    const card = screen.getByTestId('provider-card-google');
    const input = within(card).getByLabelText(/api key/i);
    const save = within(card).getByRole('button', { name: /save/i }) as HTMLButtonElement;

    fireEvent.change(input, { target: { value: 'synthetic-google-key-fixture' } });
    vi.mocked(probeProviderCredential).mockResolvedValue(probeResult('google', 'ok') as any);
    fireEvent.click(within(card).getByRole('button', { name: /test connection/i }));
    await waitFor(() => expect(save.disabled).toBe(false));

    fireEvent.change(input, { target: { value: 'synthetic-google-key-fixture-edited' } });
    expect(save.disabled).toBe(true);
    fireEvent.change(input, { target: { value: 'synthetic-google-key-fixture' } });
    expect(save.disabled).toBe(true);
    expect(within(card).getByText(i18n.t('settings.saveNeedsTest', { ns: 'common' }))).toBeTruthy();
  });
});
