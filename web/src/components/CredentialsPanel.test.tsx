// SPDX-License-Identifier: Apache-2.0
//
// The Settings Credentials panel: the cards, the ONE collapsed "Details" holding every credential's source table,
// the master-key line (whose wording follows the HOST CAPABILITY the API reports), and the four actions the panel
// drives — pin a source, return to the Automatic order, delete an unused stored copy, remove a stored copy after a
// typed confirmation. It never renders a secret; the only identifier it could show is the AWS card's seed.
// (jsdom half; the served-build half is tests/e2e/credential-origin.e2e.mjs)

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';

import CredentialsPanel from './CredentialsPanel';
import i18n from '../lib/i18n';
import { ApiError } from '../api/client';
import { awsPinned, credential, listing, planetAuto, sourceRow } from '../test/credentialSources.testSupport';
import type { CredentialStatusList } from '../types/results';

vi.mock('../api/endpoints', () => ({
  getCredentialSettings: vi.fn(),
  deleteStoredCredential: vi.fn(),
  putCredentialSource: vi.fn(),
  putCredentialNames: vi.fn(),
  resetCredentialNames: vi.fn(),
  removeStoredCredential: vi.fn(),
}));

import {
  deleteStoredCredential,
  getCredentialSettings,
  putCredentialSource,
  removeStoredCredential,
} from '../api/endpoints';

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, { ns: 'common', ...opts });

// Synthetic values only; none has a real key's shape.
const LEAK_CANARY = 'n1-secret-canary-must-never-render';

const EMPTY = credential({ credential: 'google' });
const LIST: CredentialStatusList = listing([planetAuto, awsPinned, EMPTY]);

const renderPanel = (onChanged = vi.fn()) =>
  render(
    <I18nextProvider i18n={i18n}>
      <CredentialsPanel reloadKey={0} onChanged={onChanged} />
    </I18nextProvider>,
  );

const details = () => screen.getByTestId('credentials-details');

describe('CredentialsPanel', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
    vi.mocked(getCredentialSettings).mockReset();
    vi.mocked(deleteStoredCredential).mockReset();
    vi.mocked(putCredentialSource).mockReset();
    vi.mocked(removeStoredCredential).mockReset();
    // A server regression that put a secret on the wire must still not reach the DOM.
    vi.mocked(getCredentialSettings).mockResolvedValue({
      ...LIST,
      credentials: LIST.credentials.map((c) => ({ ...c, secret: LEAK_CANARY })),
    } as unknown as CredentialStatusList);
  });
  afterEach(() => vi.restoreAllMocks());

  it('renders one group per credential, each with one row per source', async () => {
    renderPanel();
    await screen.findByTestId('credentials-panel');
    for (const c of ['planet', 'dataset_source_s3', 'google']) {
      expect(screen.getByTestId(`credential-row-${c}`)).toBeTruthy();
    }
    expect(screen.getByTestId('credential-source-planet-env')).toBeTruthy();
    expect(screen.getByTestId('credential-source-planet-store')).toBeTruthy();
    expect(screen.getByTestId('credential-source-planet-credential_manager')).toBeTruthy();
    // exactly one IN USE row per credential
    expect(screen.getByTestId('credential-source-state-planet-env').textContent).toBe(t('settings.state.setInUse'));
    expect(screen.getByTestId('credential-source-state-dataset_source_s3-credential_manager').textContent).toBe(
      t('settings.state.setInUse'),
    );
  });

  it('never renders a secret', async () => {
    const { container } = renderPanel();
    await screen.findByTestId('credentials-panel');
    expect(container.innerHTML).not.toContain(LEAK_CANARY);
    const inputs = Array.from(container.querySelectorAll('input'));
    expect(inputs.filter((i) => i.type === 'password' && i.value).length).toBe(0);
  });

  it('the stored AWS access key ID is not in Details (the AWS card still seeds its field with it)', async () => {
    renderPanel();
    await screen.findByTestId('credentials-panel');
    expect(details().textContent ?? '').not.toContain('N1-STORED-KEY-ID');
    const seeded = within(screen.getByTestId('credential-card-aws')).getByLabelText(t('settings.accessKeyId')) as HTMLInputElement;
    expect(seeded.value).toBe('N1-STORED-KEY-ID');
  });

  it('the master-key line follows the host capability the API reports (no OS store)', async () => {
    vi.mocked(getCredentialSettings).mockResolvedValue({
      ...LIST,
      master_key: { origin: 'generated', path: '/data/state/secret.key', beside_data: false, os_store_available: false, os_store_detail: 'no_powershell' },
    });
    renderPanel();
    const line = await screen.findByTestId('master-key-status');
    expect(line.textContent).toBe(t('settings.masterKey.generated_noOsStore', { path: '/data/state/secret.key' }));
  });

  it('the master-key line names the OS credential store when the host has one', async () => {
    vi.mocked(getCredentialSettings).mockResolvedValue({
      ...LIST,
      master_key: { origin: 'os_store', path: null, beside_data: false, os_store_available: true, os_store_detail: null },
    });
    renderPanel();
    const line = await screen.findByTestId('master-key-status');
    expect(line.textContent).toBe(t('settings.masterKey.os_store'));
    expect(line.textContent).toContain('Windows Credential Manager');
    // a key in the OS store is not beside the data, so no beside-the-data warning is rendered
    expect(screen.queryByTestId('master-key-beside-data')).toBeNull();
  });

  it('shows no beside-the-data warning for a key from the environment', async () => {
    vi.mocked(getCredentialSettings).mockResolvedValue({
      ...LIST,
      master_key: { origin: 'env', path: null, beside_data: false, os_store_available: true, os_store_detail: null },
    });
    renderPanel();
    const line = await screen.findByTestId('master-key-status');
    expect(line.textContent).toContain('LUC_ANALYTICS_SECRET_KEY');
    expect(screen.queryByTestId('master-key-beside-data')).toBeNull();
  });

  it('says plainly when the master key is a file beside the data', async () => {
    renderPanel();
    const line = await screen.findByTestId('master-key-status');
    expect(line.textContent).toContain('/state/secret.key');
    const warning = screen.getByTestId('master-key-beside-data').textContent ?? '';
    expect(warning).toContain('beside the saved credentials');
    expect(warning).toMatch(/stored in \/state,/); // the key file's absolute FOLDER, not the file
  });

  it('pins a source, then offers the stored copy without deleting it', async () => {
    const pinned = {
      ...planetAuto, mode: 'pinned' as const, pinned_source: 'store', effective_source: 'store' as const, origin: 'store' as const,
    };
    vi.mocked(getCredentialSettings).mockResolvedValue(listing([planetAuto, awsPinned, EMPTY]));
    vi.mocked(putCredentialSource).mockImplementation(async () => {
      // the switch is live: the next read answers the pinned credential
      vi.mocked(getCredentialSettings).mockResolvedValue(listing([pinned, awsPinned, EMPTY]));
      return { ...pinned, store_copy_deletable: true };
    });
    const onChanged = vi.fn();
    renderPanel(onChanged);
    fireEvent.click(await screen.findByTestId('credential-use-planet-store'));
    await waitFor(() => expect(putCredentialSource).toHaveBeenCalledWith('planet', { mode: 'pinned', source: 'store' }));
    const offer = await screen.findByTestId('credential-after-switch-planet');
    expect(offer.textContent).toBe(
      `${t('settings.afterSwitch.offer', { source: t('settings.source.store') })} ${t('settings.action.deleteStored')}${t('settings.action.keep')}`,
    );
    expect(deleteStoredCredential).not.toHaveBeenCalled();
    expect(getCredentialSettings).toHaveBeenCalledTimes(2);
    expect(onChanged).toHaveBeenCalledWith('planet');
  });

  it('"Use automatic order" clears the pin', async () => {
    vi.mocked(putCredentialSource).mockResolvedValue({ ...awsPinned, mode: 'auto', pinned_source: null, store_copy_deletable: false });
    renderPanel();
    fireEvent.click(await screen.findByTestId('credential-auto-dataset_source_s3'));
    await waitFor(() =>
      expect(putCredentialSource).toHaveBeenCalledWith('dataset_source_s3', { mode: 'auto' }));
  });

  it('a server refusal on a pin is shown in words, never as a raw token', async () => {
    vi.mocked(putCredentialSource).mockRejectedValue(new ApiError(409, 'locked'));
    renderPanel();
    fireEvent.click(await screen.findByTestId('credential-use-planet-store'));
    const refused = await screen.findByTestId('credential-refused-planet');
    expect(refused.textContent).toBe(t('settings.useRefused.locked'));
    expect(refused.textContent).not.toBe('locked');
  });

  it('a stored copy that is in use cannot be deleted, and the server refusal is explained', async () => {
    vi.mocked(deleteStoredCredential).mockRejectedValue(new ApiError(409, 'in_use'));
    // the row says the copy may be deleted (a stale page), so the click reaches the server's guard
    vi.mocked(getCredentialSettings).mockResolvedValue(
      listing([credential({
        credential: 'planet', effective_source: 'env', origin: 'env', store_present: true,
        sources: [sourceRow({ id: 'env', state: 'set', in_use: true }), sourceRow({ id: 'store', state: 'set', can_delete: true })],
      })]),
    );
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderPanel();
    fireEvent.click(await screen.findByTestId('credential-delete-planet'));
    const refused = await screen.findByTestId('credential-refused-planet');
    expect(refused.textContent).toBe(t('settings.deleteRefused.in_use'));
    expect(deleteStoredCredential).toHaveBeenCalledWith('planet');
  });

  it('delete asks first; a declined confirm deletes nothing', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderPanel();
    fireEvent.click(await screen.findByTestId('credential-delete-planet'));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(String(confirm.mock.calls[0][0])).toContain(t('settings.credentialName.planet'));
    expect(deleteStoredCredential).not.toHaveBeenCalled();
  });

  it('a confirmed delete removes that one entry, re-reads, and tells the page', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(deleteStoredCredential).mockResolvedValue({ ...planetAuto, origin: 'none', store_present: false });
    const onChanged = vi.fn();
    renderPanel(onChanged);
    fireEvent.click(await screen.findByTestId('credential-delete-planet'));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(deleteStoredCredential).toHaveBeenCalledWith('planet');
    expect(getCredentialSettings).toHaveBeenCalledTimes(2);
    expect((await screen.findByTestId('credential-notice-planet')).textContent).toBe(t('settings.credentialDeleted'));
  });

  it('"Remove credential" drops the stored copy and says what resolves the credential now', async () => {
    vi.mocked(removeStoredCredential).mockResolvedValue({ ...planetAuto, effective_source: 'none', resolution: 'ok', removed: true, store_copy_deletable: false });
    renderPanel();
    fireEvent.click(await screen.findByTestId('credential-remove-planet'));
    fireEvent.change(screen.getByTestId('credential-remove-input-planet'), { target: { value: 'planet' } });
    fireEvent.click(screen.getByTestId('credential-remove-confirm-button-planet'));
    await waitFor(() => expect(removeStoredCredential).toHaveBeenCalledWith('planet'));
    expect((await screen.findByTestId('credential-notice-planet')).textContent).toBe(t('settings.removeDoneUnset'));
  });

  it('"Remove credential" says which source resolves it when one still does', async () => {
    vi.mocked(removeStoredCredential).mockResolvedValue({ ...planetAuto, effective_source: 'env', removed: true, store_copy_deletable: false });
    renderPanel();
    fireEvent.click(await screen.findByTestId('credential-remove-planet'));
    fireEvent.change(screen.getByTestId('credential-remove-input-planet'), { target: { value: 'planet' } });
    fireEvent.click(screen.getByTestId('credential-remove-confirm-button-planet'));
    expect((await screen.findByTestId('credential-notice-planet')).textContent).toBe(
      t('settings.removeDoneSource', { source: t('settings.source.env') }),
    );
  });

  it('only a stored copy offers the two deletes', async () => {
    renderPanel();
    await screen.findByTestId('credentials-panel');
    expect(screen.queryByTestId('credential-delete-google')).toBeNull();
    expect(screen.queryByTestId('credential-remove-google')).toBeNull();
  });

  it('a skipped higher source is said in words, and "Check again" re-reads the list', async () => {
    vi.mocked(getCredentialSettings).mockResolvedValue(listing([credential({
      credential: 'planet', effective_source: 'store', origin: 'store', resolution: 'warning', store_present: true,
      skipped: [{ source: 'credential_manager', detail: 'timed_out' }],
      sources: [
        sourceRow({ id: 'credential_manager', state: 'could_not_look', detail: 'timed_out' }),
        sourceRow({ id: 'store', state: 'set', in_use: true }),
      ],
    })]));
    renderPanel();
    const banner = await screen.findByTestId('credential-resolution-planet');
    expect(banner.textContent).toContain(t('settings.source.credential_manager'));
    expect(banner.textContent).toContain(t('settings.source.store'));
    fireEvent.click(within(banner).getByTestId('credential-recheck-planet'));
    await waitFor(() => expect(getCredentialSettings).toHaveBeenCalledTimes(2));
  });
});
