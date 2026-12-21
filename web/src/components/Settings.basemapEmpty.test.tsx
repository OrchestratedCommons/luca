// SPDX-License-Identifier: Apache-2.0

// Test connection on an empty basemap card tests the stored credential (the API's body-less probe resolves
// it through the one credential chain) and says which source it tested, or names what is missing when nothing is
// stored. A card with typed values keeps probing exactly what is typed.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';

import Settings from './Settings';
import i18n from '../lib/i18n';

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

import { getProviderSettings, getSourceSettings, probeProviderCredential, putProviderCredential } from '../api/endpoints';

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, { ns: 'common', ...opts });

const PROVIDERS = [
  { provider: 'planet', needs_username: true, configured: false, username_configured: false,
    credential: { kind: 'authenticator', source: 'none', disabled_reason: null } },
  { provider: 'google', needs_username: false, configured: true, username_configured: true,
    credential: { kind: 'authenticator', source: 'credential_manager', disabled_reason: null } },
  { provider: 'cdse', needs_username: false, configured: true, username_configured: true,
    credential: { kind: 'identifier', source: 'store', disabled_reason: null, value: 'synthetic-cdse-instance-fixture' } },
];

const renderProviders = async () => {
  vi.mocked(getProviderSettings).mockResolvedValue({ providers: PROVIDERS } as any);
  render(<Settings />);
  await screen.findByTestId('provider-card-google');
};

describe('Test connection on an empty basemap card', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [] } as any);
  });

  it('an empty card probes the STORED credential (no body) and names the source it tested', async () => {
    await renderProviders();
    vi.mocked(probeProviderCredential).mockResolvedValue(
      { provider: 'google', outcome: 'ok', detail_code: 'ok', credential_origin: 'credential_manager' } as any,
    );
    const card = screen.getByTestId('provider-card-google');
    fireEvent.click(within(card).getByRole('button', { name: /test connection/i }));

    const result = await screen.findByTestId('provider-probe-result-google');
    expect(probeProviderCredential).toHaveBeenCalledTimes(1);
    expect(vi.mocked(probeProviderCredential).mock.calls[0]).toEqual(['google']); // no body: the stored credential
    expect(result.getAttribute('data-outcome')).toBe('ok');
    expect(result.getAttribute('data-scope')).toBe('stored');
    expect(result.textContent).toContain('Connection OK.');
    expect(within(card).getByTestId('provider-probe-origin-google').textContent).toBe(
      t('settings.providerProbeTestedStored', { origin: t('settings.credentialOriginName.credential_manager') }),
    );
    expect(within(card).queryByText(t('settings.probeFailed'))).toBeNull();
    expect(putProviderCredential).not.toHaveBeenCalled();
  });

  it('with nothing stored, an empty card names what is missing (planet: the key AND the username)', async () => {
    await renderProviders();
    vi.mocked(probeProviderCredential).mockResolvedValue(
      { provider: 'planet', outcome: 'not_configured', detail_code: 'not_configured', credential_origin: 'none' } as any,
    );
    const card = screen.getByTestId('provider-card-planet');
    fireEvent.click(within(card).getByRole('button', { name: /test connection/i }));

    const result = await screen.findByTestId('provider-probe-result-planet');
    expect(vi.mocked(probeProviderCredential).mock.calls[0]).toEqual(['planet']);
    expect(result.getAttribute('data-outcome')).toBe('not_configured');
    const missing = t('settings.providerProbeMissingPair', { key: t('settings.apiKey'), username: t('settings.username') });
    expect(result.textContent).toContain(t('settings.providerProbeNothingToTest', { missing }));
  });

  it('a cdse card whose pre-filled Instance ID is cleared tests the stored identifier', async () => {
    await renderProviders();
    vi.mocked(probeProviderCredential).mockResolvedValue(
      { provider: 'cdse', outcome: 'unauthorized', detail_code: 'unauthorized', credential_origin: 'store' } as any,
    );
    const card = screen.getByTestId('provider-card-cdse');
    fireEvent.change(within(card).getByLabelText(/instance id/i), { target: { value: '' } });
    fireEvent.click(within(card).getByRole('button', { name: /test connection/i }));

    const result = await screen.findByTestId('provider-probe-result-cdse');
    expect(vi.mocked(probeProviderCredential).mock.calls[0]).toEqual(['cdse']);
    expect(result.textContent).toContain('Connection failed:');
    expect(result.textContent).toContain(
      t('settings.providerProbeTestedStored', { origin: t('settings.credentialOriginName.store') }),
    );
  });

  it('a TYPED cdse Instance ID is probed as typed (the field is the card\'s api_key; there is no instance_id)', async () => {
    await renderProviders();
    vi.mocked(probeProviderCredential).mockResolvedValue(
      { provider: 'cdse', outcome: 'ok', detail_code: 'ok', credential_origin: 'form' } as any,
    );
    const card = screen.getByTestId('provider-card-cdse');
    fireEvent.change(within(card).getByLabelText(/instance id/i), { target: { value: 'synthetic-cdse-instance-typed-n5' } });
    fireEvent.click(within(card).getByRole('button', { name: /test connection/i }));

    const result = await screen.findByTestId('provider-probe-result-cdse');
    expect(probeProviderCredential).toHaveBeenCalledWith('cdse', { api_key: 'synthetic-cdse-instance-typed-n5' });
    expect(result.getAttribute('data-scope')).toBe('typed');
    expect(within(card).queryByTestId('provider-probe-origin-cdse')).toBeNull();
  });

  it('a card with typed values still probes exactly what is typed (scope "typed", no stored-source line)', async () => {
    await renderProviders();
    vi.mocked(probeProviderCredential).mockResolvedValue(
      { provider: 'google', outcome: 'unauthorized', detail_code: 'unauthorized', credential_origin: 'form' } as any,
    );
    const card = screen.getByTestId('provider-card-google');
    fireEvent.change(within(card).getByLabelText(/api key/i), { target: { value: 'synthetic-google-key-n5' } });
    fireEvent.click(within(card).getByRole('button', { name: /test connection/i }));

    const result = await screen.findByTestId('provider-probe-result-google');
    expect(probeProviderCredential).toHaveBeenCalledWith('google', { api_key: 'synthetic-google-key-n5' });
    expect(result.getAttribute('data-scope')).toBe('typed');
    expect(within(card).queryByTestId('provider-probe-origin-google')).toBeNull();
  });

  it('every new string exists in all five locales', () => {
    for (const lng of ['en', 'es', 'fr', 'id', 'pt']) {
      for (const key of ['settings.providerProbeTestedStored', 'settings.providerProbeNothingToTest', 'settings.providerProbeMissingPair']) {
        expect(i18n.exists(key, { ns: 'common', lng }), `${lng} is missing ${key}`).toBe(true);
      }
    }
  });
});
