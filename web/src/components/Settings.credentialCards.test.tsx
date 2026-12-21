// SPDX-License-Identifier: Apache-2.0
//
// The Settings credentials and section layout, jsdom half (the served-build half is
// tests/e2e/settings-credential-cards.e2e.mjs):
//   - an AWS card beside Planet / Google / CDSE: "Access key ID" plain text pre-filled with the saved id, "Secret access
//     key" a password input that is ALWAYS empty (on load and after save) with a one-word status, Check credentials +
//     Save on the card;
//   - Planet: Username FIRST (plain text, pre-filled), then API key masked and empty; Google: API key masked and empty;
//   - every card names where its credential is used from in one line;
//   - the Credentials header is the cards + ONE collapsed Details (table, master-key note, Delete stored); the
//     "key beside the data" warning stays visible as one sentence;
//   - section order: Credentials, Dataset sources, Dataset profiles, Memory last.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import Settings from './Settings';
import i18n from '../lib/i18n';
import type { CredentialSource, CredentialStatusList } from '../types/results';

vi.mock('../api/endpoints', () => ({
  getProviderSettings: vi.fn(),
  getSourceSettings: vi.fn(),
  getCredentialSettings: vi.fn(),
  deleteStoredCredential: vi.fn(),
  putProviderCredential: vi.fn(),
  putS3Credential: vi.fn(),
  checkS3Credential: vi.fn(async () => undefined),
  putSourceSetting: vi.fn(),
  probeSourceSetting: vi.fn(),
  probeProviderCredential: vi.fn(),
  getMemorySettings: vi.fn(async () => undefined),
  putMemorySettings: vi.fn(),
  getFsList: vi.fn(async () => ({ roots: [], dir: null, parent: null, entries: [] })),
  getDownloadPreflight: vi.fn(),
  getSourceSize: vi.fn(async (cfg_key: string) => ({ cfg_key, method: 'unknown', bytes: null, files: null, billed: false })),
  startSourceDownload: vi.fn(),
  getSourceDownload: vi.fn(async () => null),
  sourceDownloadAction: vi.fn(),
  getSourceUpdates: vi.fn(async () => ({ checked_at: null, checked: true, datasets: [] })),
  getDatasetProfiles: vi.fn(async () => ({ profiles: [], active: null, state: 'none' })),
  getLocalData: vi.fn(() => Promise.reject(new Error('unmocked getLocalData'))),
  getMapData: vi.fn(() => Promise.reject(new Error('unmocked getMapData'))),
  getMapDataDamaged: vi.fn(() => Promise.reject(new Error('unmocked getMapDataDamaged'))),
  getLists: vi.fn(() => Promise.reject(new Error('unmocked getLists'))),
}));

import {
  checkS3Credential,
  getCredentialSettings,
  getProviderSettings,
  getSourceSettings,
  putProviderCredential,
  putS3Credential,
} from '../api/endpoints';

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, { ns: 'common', ...opts });

// synthetic values only; none has a real key's shape, and no secret-/key-named assignment of a literal sits in source
// (the secret scanner's generic-api-key rule; the id is built by concatenation as in tests/api/test_api_settings.py)
const LEAK_CANARY = 'v37a-secret-canary-must-never-render';
const STORED_KEY_ID = ['V37A', 'SYNTH', 'ID', '0001'].join('-');
const PLANET_USER = 'v37a-planet-user@example.test';

const PROVIDERS = [
  { provider: 'planet', needs_username: true, configured: true, username_configured: true, stored_username: PLANET_USER,
    credential: { kind: 'authenticator', source: 'store', disabled_reason: null } },
  { provider: 'google', needs_username: false, configured: false, username_configured: true,
    credential: { kind: 'authenticator', source: 'none', disabled_reason: null } },
  { provider: 'cdse', needs_username: false, configured: true, username_configured: true,
    credential: { kind: 'identifier', source: 'store', disabled_reason: null, value: 'synthetic-cdse-instance-v37a' } },
];

// The per-source table the Credentials "Details" disclosure renders (the source design). The cards
// below read only `origin`; the rows are here so the payload matches what the API actually sends.
const sourceRow = (id: CredentialSource, over: Record<string, unknown> = {}) => ({
  id, label_key: `settings.source.${id}`, writable: id === 'store', applies: true, state: 'not_set' as const,
  detail: null, names: [] as string[], name_slots: [], in_use: false, can_use: false, can_delete: false, ...over,
});

const CREDENTIALS: CredentialStatusList = {
  master_key: { origin: 'keyfile', path: '/state/secret.key', beside_data: true, os_store_available: true, os_store_detail: null },
  credentials: [
    { credential: 'dataset_source_s3', category: 'dataset_source', origin: 'credential_manager', store_present: true,
      store_shadowed: true, stored_identifier: STORED_KEY_ID, mode: 'auto', pinned_source: null, locked_source: null,
      effective_source: 'credential_manager', resolution: 'ok', resolution_token: null, skipped: [],
      sources: [
        sourceRow('env'),
        sourceRow('docker_secret', { state: 'unavailable', detail: 'no_secrets_dir' }),
        sourceRow('credential_manager', { state: 'set', in_use: true, names: ['N1-AWS-ID', 'N1-AWS-SECRET'] }),
        sourceRow('store', { state: 'set', can_use: true, can_delete: true }),
      ] },
    { credential: 'planet', category: 'basemap', origin: 'store', store_present: true, store_shadowed: false,
      mode: 'auto', pinned_source: null, locked_source: null, effective_source: 'store', resolution: 'ok',
      resolution_token: null, skipped: [],
      sources: [sourceRow('env'), sourceRow('store', { state: 'set', in_use: true })] },
    { credential: 'google', category: 'basemap', origin: 'none', store_present: false, store_shadowed: false,
      mode: 'auto', pinned_source: null, locked_source: null, effective_source: 'none', resolution: 'ok',
      resolution_token: null, skipped: [], sources: [sourceRow('env'), sourceRow('store')] },
    { credential: 'cdse', category: 'basemap', origin: 'store', store_present: true, store_shadowed: false,
      mode: 'auto', pinned_source: null, locked_source: null, effective_source: 'store', resolution: 'ok',
      resolution_token: null, skipped: [],
      sources: [sourceRow('env'), sourceRow('store', { state: 'set', in_use: true })] },
  ],
};

const renderSettings = async (credentials: CredentialStatusList = CREDENTIALS) => {
  // a server regression that put a secret on the wire must still not reach the DOM
  vi.mocked(getCredentialSettings).mockResolvedValue({
    ...credentials,
    credentials: credentials.credentials.map((c) => ({ ...c, secret: LEAK_CANARY })),
  } as unknown as CredentialStatusList);
  vi.mocked(getProviderSettings).mockResolvedValue({
    providers: PROVIDERS.map((p) => ({ ...p, api_key: LEAK_CANARY })),
  } as any);
  const view = render(<Settings />);
  await screen.findByTestId('credential-card-aws');
  await screen.findByTestId('provider-card-planet');
  return view;
};

const awsCard = () => screen.getByTestId('credential-card-aws');

describe('the AWS credential card', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [] } as any);
  });

  it('sits in the Credentials panel beside the Planet / Google / CDSE cards', async () => {
    await renderSettings();
    const panel = screen.getByTestId('credentials-panel');
    for (const id of ['credential-card-aws', 'provider-card-planet', 'provider-card-google', 'provider-card-cdse']) {
      expect(within(panel).getByTestId(id)).toBeTruthy();
    }
    // one grid holds all four cards
    expect(awsCard().parentElement).toBe(screen.getByTestId('provider-card-planet').parentElement);
  });

  it('Access key ID is plain text pre-filled with the saved id; the secret is a password input that starts empty', async () => {
    await renderSettings();
    const id = within(awsCard()).getByLabelText(t('settings.accessKeyId')) as HTMLInputElement;
    expect(id.type).toBe('text');
    expect(id.value).toBe(STORED_KEY_ID);
    const secret = within(awsCard()).getByLabelText(t('settings.secretAccessKey')) as HTMLInputElement;
    expect(secret.type).toBe('password');
    expect(secret.value).toBe('');
    expect(within(awsCard()).getByTestId('credential-secret-status-aws').textContent).toBe(t('settings.savedIndicator'));
    expect(awsCard().textContent).not.toContain('•');
  });

  it('the secret status says "Not saved" when no tier holds the credential', async () => {
    await renderSettings({
      ...CREDENTIALS,
      credentials: CREDENTIALS.credentials.map((c) => (c.credential === 'dataset_source_s3'
        ? { ...c, origin: 'none', store_present: false, store_shadowed: false, stored_identifier: null,
            effective_source: 'none' as const, sources: [sourceRow('env'), sourceRow('store')] } : c)),
    });
    expect(within(awsCard()).getByTestId('credential-secret-status-aws').textContent).toBe(t('settings.notSavedIndicator'));
    expect((within(awsCard()).getByLabelText(t('settings.accessKeyId')) as HTMLInputElement).value).toBe('');
    expect(within(awsCard()).getByTestId('credential-in-use-aws').textContent).toBe(
      t('settings.credentialInUseLine', { origin: t('settings.credentialOriginName.none') }),
    );
  });

  it('names where the credential in use comes from in one line', async () => {
    await renderSettings();
    expect(within(awsCard()).getByTestId('credential-in-use-aws').textContent).toBe(
      t('settings.credentialInUseLine', { origin: t('settings.credentialOriginName.credential_manager') }),
    );
  });

  it('Save stays disabled until Check credentials passed for the SAME typed pair; Save writes it and empties the secret', async () => {
    await renderSettings();
    const card = awsCard();
    const save = within(card).getByRole('button', { name: t('settings.save') }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(within(card).getByLabelText(t('settings.accessKeyId')), { target: { value: 'V37A-SYNTH-KEY-ID-0002' } });
    fireEvent.change(within(card).getByLabelText(t('settings.secretAccessKey')), { target: { value: 'v37a-typed-secret' } });
    expect(save.disabled).toBe(true);

    vi.mocked(checkS3Credential).mockResolvedValue({
      valid: true, outcome: 'ok', principal: 'arn:aws:iam::000000000000:user/synthetic', account_last4: '0000',
      access_key_hint: 'V37A…0002', credential_origin: 'form',
    });
    fireEvent.click(within(card).getByRole('button', { name: t('settings.checkCredentials') }));
    await within(card).findByTestId('credential-check-result-aws');
    expect(checkS3Credential).toHaveBeenCalledWith({ username: 'V37A-SYNTH-KEY-ID-0002', secret: 'v37a-typed-secret' });
    await waitFor(() => expect(save.disabled).toBe(false));

    vi.mocked(putS3Credential).mockResolvedValue({
      ...CREDENTIALS.credentials[0], stored_identifier: 'V37A-SYNTH-KEY-ID-0002',
    });
    vi.mocked(getCredentialSettings).mockResolvedValue({
      ...CREDENTIALS,
      credentials: CREDENTIALS.credentials.map((c) => (c.credential === 'dataset_source_s3'
        ? { ...c, stored_identifier: 'V37A-SYNTH-KEY-ID-0002' } : c)),
    });
    fireEvent.click(save);
    await waitFor(() => expect(putS3Credential).toHaveBeenCalledWith({ username: 'V37A-SYNTH-KEY-ID-0002', secret: 'v37a-typed-secret' }));
    await waitFor(() =>
      expect((within(card).getByLabelText(t('settings.secretAccessKey')) as HTMLInputElement).value).toBe(''));
    await waitFor(() =>
      expect((within(card).getByLabelText(t('settings.accessKeyId')) as HTMLInputElement).value).toBe('V37A-SYNTH-KEY-ID-0002'));
    expect(within(card).getByTestId('credential-secret-status-aws').textContent).toBe(t('settings.savedIndicator'));
  });

  it('an edit after a passed check disables Save again', async () => {
    await renderSettings();
    const card = awsCard();
    fireEvent.change(within(card).getByLabelText(t('settings.secretAccessKey')), { target: { value: 'v37a-typed-secret' } });
    vi.mocked(checkS3Credential).mockResolvedValue({ valid: true, outcome: 'ok', credential_origin: 'form' });
    fireEvent.click(within(card).getByRole('button', { name: t('settings.checkCredentials') }));
    const save = within(card).getByRole('button', { name: t('settings.save') }) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.change(within(card).getByLabelText(t('settings.secretAccessKey')), { target: { value: 'v37a-typed-secreT' } });
    expect(save.disabled).toBe(true);
  });

  it('a failed check keeps Save disabled and names the cause', async () => {
    await renderSettings();
    const card = awsCard();
    fireEvent.change(within(card).getByLabelText(t('settings.secretAccessKey')), { target: { value: 'v37a-typed-secret' } });
    vi.mocked(checkS3Credential).mockResolvedValue({
      valid: false, outcome: 'credentials', aws_error_code: 'InvalidClientTokenId', credential_origin: 'form',
    });
    fireEvent.click(within(card).getByRole('button', { name: t('settings.checkCredentials') }));
    const result = await within(card).findByTestId('credential-check-result-aws');
    expect(result.getAttribute('data-outcome')).toBe('credentials');
    expect(result.textContent).toContain('InvalidClientTokenId');
    expect((within(card).getByRole('button', { name: t('settings.save') }) as HTMLButtonElement).disabled).toBe(true);
    expect(putS3Credential).not.toHaveBeenCalled();
  });

  it('a half pair is refused by the TRANSLATED rule (settings.credentialPairRequired) before any request', async () => {
    await renderSettings();
    vi.mocked(checkS3Credential).mockClear(); // the page's one key check on load is not this press
    const card = awsCard();
    fireEvent.change(within(card).getByLabelText(t('settings.accessKeyId')), { target: { value: '' } });
    fireEvent.change(within(card).getByLabelText(t('settings.secretAccessKey')), { target: { value: 'v37a-typed-secret' } });
    fireEvent.click(within(card).getByRole('button', { name: t('settings.checkCredentials') }));
    const rule = await within(card).findByText(t('settings.credentialPairRequired'));
    expect(rule.textContent).toBe('Enter both the access key ID and the secret access key, or neither.');
    expect(rule.textContent).not.toContain('settings.');
    expect(checkS3Credential).not.toHaveBeenCalled();
    // the key the card uses is the one the source cards already use, present in every locale
    for (const lng of ['en', 'es', 'fr', 'id', 'pt']) {
      expect(i18n.exists('settings.credentialPairRequired', { ns: 'common', lng }), `${lng} lacks the key`).toBe(true);
    }
  });

  it('with no secret typed, Check credentials checks the credential in use (no body)', async () => {
    await renderSettings();
    vi.mocked(checkS3Credential).mockResolvedValue({ valid: true, outcome: 'ok', credential_origin: 'credential_manager' });
    fireEvent.click(within(awsCard()).getByRole('button', { name: t('settings.checkCredentials') }));
    await within(awsCard()).findByTestId('credential-check-result-aws');
    expect(vi.mocked(checkS3Credential).mock.calls[0]).toEqual([]);
  });

  it('never renders a secret', async () => {
    const { container } = await renderSettings();
    expect(container.innerHTML).not.toContain(LEAK_CANARY);
    const filled = Array.from(container.querySelectorAll('input[type="password"]')).filter((e) => (e as HTMLInputElement).value);
    expect(filled.length).toBe(0);
  });
});

describe('the Planet / Google / CDSE cards', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [] } as any);
  });

  it('Planet: Username FIRST (plain text, pre-filled with the saved username), then the API key masked and empty', async () => {
    await renderSettings();
    const card = screen.getByTestId('provider-card-planet');
    const user = within(card).getByLabelText(t('settings.username')) as HTMLInputElement;
    const key = within(card).getByLabelText(t('settings.apiKey')) as HTMLInputElement;
    expect(user.type).toBe('text');
    expect(user.value).toBe(PLANET_USER);
    expect(key.type).toBe('password');
    expect(key.value).toBe('');
    // DOCUMENT_POSITION_FOLLOWING: the key field comes after the username field
    expect(user.compareDocumentPosition(key) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(card).getByTestId('credential-secret-status-planet').textContent).toBe(t('settings.savedIndicator'));
    expect(card.textContent).not.toContain('•');
  });

  it('Planet: an empty key with the pre-filled username tests the credential in use (no half pair sent)', async () => {
    const { probeProviderCredential } = await import('../api/endpoints');
    await renderSettings();
    vi.mocked(probeProviderCredential).mockResolvedValue(
      { provider: 'planet', outcome: 'ok', detail_code: 'ok', credential_origin: 'store' } as any,
    );
    const card = screen.getByTestId('provider-card-planet');
    fireEvent.click(within(card).getByRole('button', { name: t('settings.testConnection') }));
    await screen.findByTestId('provider-probe-result-planet');
    expect(vi.mocked(probeProviderCredential).mock.calls[0]).toEqual(['planet']);
  });

  it('Planet: Save sends the username with the typed key; afterwards the key field is empty and the username stays', async () => {
    const { probeProviderCredential } = await import('../api/endpoints');
    await renderSettings();
    const card = screen.getByTestId('provider-card-planet');
    fireEvent.change(within(card).getByLabelText(t('settings.apiKey')), { target: { value: 'v37a-planet-key' } });
    vi.mocked(probeProviderCredential).mockResolvedValue(
      { provider: 'planet', outcome: 'ok', detail_code: 'ok', credential_origin: 'form' } as any,
    );
    fireEvent.click(within(card).getByRole('button', { name: t('settings.testConnection') }));
    await screen.findByTestId('provider-probe-result-planet');
    expect(probeProviderCredential).toHaveBeenCalledWith('planet', { api_key: 'v37a-planet-key', username: PLANET_USER });
    vi.mocked(putProviderCredential).mockResolvedValue({ provider: 'planet', configured: true, message: null });
    const save = within(card).getByRole('button', { name: t('settings.save') }) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(putProviderCredential).toHaveBeenCalledWith('planet', { api_key: 'v37a-planet-key', username: PLANET_USER }));
    await waitFor(() => expect((within(card).getByLabelText(t('settings.apiKey')) as HTMLInputElement).value).toBe(''));
    expect((within(card).getByLabelText(t('settings.username')) as HTMLInputElement).value).toBe(PLANET_USER);
  });

  it('Google: API key masked and empty, status "Not saved" when nothing holds it', async () => {
    await renderSettings();
    const card = screen.getByTestId('provider-card-google');
    const key = within(card).getByLabelText(t('settings.apiKey')) as HTMLInputElement;
    expect(key.type).toBe('password');
    expect(key.value).toBe('');
    expect(within(card).getByTestId('credential-secret-status-google').textContent).toBe(t('settings.notSavedIndicator'));
  });

  it('CDSE: Instance ID stays plain text, pre-filled (unchanged)', async () => {
    await renderSettings();
    const card = screen.getByTestId('provider-card-cdse');
    const id = within(card).getByLabelText(t('settings.instanceId')) as HTMLInputElement;
    expect(id.type).toBe('text');
    expect(id.value).toBe('synthetic-cdse-instance-v37a');
    expect(within(card).queryByTestId('credential-secret-status-cdse')).toBeNull();
  });

  it('every card names where its credential is used from in ONE line', async () => {
    await renderSettings();
    const expected: Record<string, string> = { planet: 'store', google: 'none', cdse: 'store' };
    for (const [p, origin] of Object.entries(expected)) {
      const line = within(screen.getByTestId(`provider-card-${p}`)).getAllByTestId(`credential-in-use-${p}`);
      expect(line.length).toBe(1);
      expect(line[0].textContent).toBe(
        t('settings.credentialInUseLine', { origin: t(`settings.credentialOriginName.${origin}`) }),
      );
    }
  });
});

describe('the simplified Credentials header', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [] } as any);
  });

  it('the explanation paragraphs are gone; ONE collapsed Details holds the table, the master-key note and Delete stored', async () => {
    await renderSettings();
    const panel = screen.getByTestId('credentials-panel');
    expect(within(panel).queryByText(t('settings.credentialsIntro'))).toBeNull();
    const details = within(panel).getAllByTestId('credentials-details');
    expect(details.length).toBe(1);
    expect(details[0].tagName).toBe('DETAILS');
    expect((details[0] as HTMLDetailsElement).open).toBe(false);
    expect(within(details[0]).getByRole('table', { hidden: true })).toBeTruthy();
    expect(within(details[0]).getByTestId('master-key-status')).toBeTruthy();
    expect(within(details[0]).getByTestId('credential-delete-planet')).toBeTruthy();
    // no table and no master-key line outside Details
    expect(panel.querySelectorAll('table').length).toBe(1);
    expect(details[0].querySelector('table')).not.toBeNull();
  });

  it('the "key beside the data" warning stays visible (outside Details) as one sentence', async () => {
    await renderSettings();
    const warning = screen.getByTestId('master-key-beside-data');
    expect(screen.getByTestId('credentials-details').contains(warning)).toBe(false);
    expect(warning.textContent).toContain('beside the saved credentials');
    const sentences = (warning.textContent || '').trim().split(/(?<=[.!?])\s+/).filter(Boolean);
    expect(sentences.length).toBe(1);
  });

  it('no beside-the-data warning when the key is not beside the data', async () => {
    await renderSettings({ ...CREDENTIALS, master_key: { origin: 'env', path: null, beside_data: false } });
    expect(screen.queryByTestId('master-key-beside-data')).toBeNull();
  });
});

describe('section order', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [] } as any);
  });

  it('Credentials, Dataset sources, Dataset profiles, then Memory LAST', async () => {
    await renderSettings();
    const order = ['credentials-panel', 'settings-section-sources', 'dataset-profiles', 'settings-section-memory']
      .map((id) => screen.getByTestId(id));
    for (let i = 1; i < order.length; i += 1) {
      expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    // Memory is the last section of the page
    const page = order[0].closest('.settings-page') as HTMLElement;
    const sections = Array.from(page.querySelectorAll(':scope > section'));
    expect(sections[sections.length - 1]).toBe(order[3]);
  });

  it('every new string exists in all five locales', () => {
    for (const lng of ['en', 'es', 'fr', 'id', 'pt']) {
      for (const key of ['settings.credentialInUseLine', 'settings.credentialsDetails', 'settings.awsCardTitle',
        'settings.saveNeedsCheck', 'settings.masterKey.besideDataRemedy']) {
        expect(i18n.exists(key, { ns: 'common', lng }), `${lng} is missing ${key}`).toBe(true);
      }
    }
  });
});
