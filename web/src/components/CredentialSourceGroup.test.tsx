// SPDX-License-Identifier: Apache-2.0
//
// The Credentials "Details" table, one credential at a time: one row per registered source with its four-state
// status, exactly one row saying it is in use, the actions each row may offer, the sentences a skipped or blocked
// resolution earns, the offer after a switch, and the two guarded deletes.
//
// Idea source: original to LUC Analytics (the UI
// test list of the source design). Every case here drives the component directly, so a rule cannot pass by another surface's
// behaviour.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';

import CredentialSourceGroup, { type GroupActions } from './CredentialSourceGroup';
import i18n from '../lib/i18n';
import { awsPinned, cdseBlocked, googleLocked, planetAuto, planetWarning } from '../test/credentialSources.testSupport';
import type { CredentialStatus } from '../types/results';

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, { ns: 'common', ...opts });

const actions = (): GroupActions => ({
  pinSource: vi.fn(async () => null),
  useAuto: vi.fn(async () => null),
  deleteStored: vi.fn(async () => null),
  removeCredential: vi.fn(async () => null),
  saveNames: vi.fn(async () => null),
  resetNames: vi.fn(async () => null),
  recheck: vi.fn(),
  keepStoredCopy: vi.fn(),
});

const renderGroup = (
  item: CredentialStatus,
  over: { actions?: GroupActions; offer?: boolean; notice?: string | null } = {},
) => {
  const a = over.actions ?? actions();
  const name = t(`settings.credentialName.${item.credential}`);
  render(
    <I18nextProvider i18n={i18n}>
      <table>
        <CredentialSourceGroup
          item={item}
          name={name}
          actions={a}
          offerStoredCopy={Boolean(over.offer)}
          notice={over.notice ?? null}
        />
      </table>
    </I18nextProvider>,
  );
  return { a, name };
};

const rowOf = (item: CredentialStatus, source: string) =>
  screen.getByTestId(`credential-source-${item.credential}-${source}`);

describe('CredentialSourceGroup', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
  });
  afterEach(() => vi.restoreAllMocks());

  it('lists one row per registered source and marks exactly one of them in use', () => {
    renderGroup(planetAuto);
    for (const source of ['env', 'docker_secret', 'credential_manager', 'store']) {
      expect(rowOf(planetAuto, source)).toBeTruthy();
    }
    const inUse = ['env', 'docker_secret', 'credential_manager', 'store']
      .map((s) => rowOf(planetAuto, s))
      .filter((row) => row.getAttribute('data-in-use') === 'true');
    expect(inUse.length).toBe(1);
    expect(inUse[0].getAttribute('data-testid')).toBe('credential-source-planet-env');
    expect(screen.getByTestId('credential-source-state-planet-env').textContent).toBe(t('settings.state.setInUse'));
  });

  it('keeps the credential name in the Source column and each status line in the Status column', () => {
    renderGroup(planetAuto);
    const head = screen.getByTestId('credential-row-planet').querySelector('tr.settings-credential-group-head') as HTMLTableRowElement;
    const nameCell = screen.getByTestId('credential-name-planet').closest('th') as HTMLTableCellElement;
    const origin = screen.getByTestId('credential-origin-planet');
    const mode = screen.getByTestId('credential-source-mode-planet');
    const statusCell = origin.closest('td') as HTMLTableCellElement;

    // the name is its own cell in the Source column; the status lines are a DIFFERENT cell in the Status column
    expect(nameCell.tagName).toBe('TH');
    expect(statusCell.tagName).toBe('TD');
    expect(nameCell).not.toBe(statusCell);
    expect(Array.from(head.cells).indexOf(nameCell)).toBe(0);
    expect(Array.from(head.cells).indexOf(statusCell)).toBe(1);

    // nothing but the name is in the name cell: no "PlanetIn use from: ..." run-together text
    const inUseLine = t('settings.credentialInUseLine', { origin: t('settings.source.env') });
    expect(nameCell.textContent).toBe(t('settings.credentialName.planet'));
    expect(nameCell.textContent).not.toContain(inUseLine);

    // the two status lines are separate elements inside that one cell, each with its own sentence
    expect(statusCell.contains(mode)).toBe(true);
    expect(origin.textContent).toBe(inUseLine);
    expect(mode.textContent).toBe(t('settings.sourceMode.auto'));
    expect(mode.previousElementSibling).toBe(origin);
    expect(statusCell.querySelectorAll('.settings-status').length).toBe(2);
  });

  it('keeps every action button in the right-aligned actions column', () => {
    renderGroup(awsPinned);
    const auto = screen.getByTestId('credential-auto-dataset_source_s3');
    expect(auto.closest('td')?.className).toBe('settings-credential-group-actions');
    const use = screen.getByTestId('credential-use-dataset_source_s3-store');
    expect(use.closest('td')?.className).toBe('settings-credential-actions');
  });

  it('separates the name input, its default text and the Save / Reset buttons', () => {
    renderGroup(awsPinned);
    const input = screen.getByTestId('credential-name-input-dataset_source_s3-credential_manager-id');
    const field = input.closest('.settings-credential-name-field') as HTMLElement;
    expect(field).not.toBeNull();
    expect(input.parentElement).toBe(field);

    // "Default: ..." is its own element beside the input, never text run into the input's label
    const defaultText = field.querySelector('.settings-credential-name-default') as HTMLElement;
    expect(defaultText.textContent).toBe(t('settings.nameDefault', { names: 'AWS_ACCESS_KEY_ID' }));

    // Save / Reset sit in their own row, outside the field that holds the input
    const save = screen.getByTestId('credential-name-save-dataset_source_s3-credential_manager');
    const reset = screen.getByTestId('credential-name-reset-dataset_source_s3-credential_manager');
    const actions = save.closest('.settings-credential-name-actions') as HTMLElement;
    expect(actions).not.toBeNull();
    expect(actions.contains(reset)).toBe(true);
    expect(field.contains(save)).toBe(false);
  });

  it('names the source that is in use and the one that is set but is not', () => {
    renderGroup(planetAuto);
    expect(screen.getByTestId('credential-origin-planet').textContent).toBe(
      t('settings.credentialInUseLine', { origin: t('settings.source.env') }),
    );
    expect(screen.getByTestId('credential-source-state-planet-store').textContent).toBe(
      t('settings.state.setNotUsedAuto', { winner: t('settings.source.env') }),
    );
    // the retired wording is gone: the row names the source that wins instead of "a source above"
    expect(screen.getByTestId('credential-source-state-planet-store').textContent).not.toContain('a source above');
  });

  it('offers "Use this source" only on a set row that is not in use', () => {
    renderGroup(planetAuto);
    expect(screen.queryByTestId('credential-use-planet-env')).toBeNull();
    expect(screen.queryByTestId('credential-use-planet-docker_secret')).toBeNull();
    expect(screen.getByTestId('credential-use-planet-store')).toBeTruthy();
    expect(screen.getByTestId('credential-use-planet-store').textContent).toBe(t('settings.action.use'));
  });

  it('refuses to delete the stored copy while it is in use, and says why', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const storeInUse = planetWarning;
    renderGroup(storeInUse);
    const button = screen.getByTestId('credential-delete-planet') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('title')).toBe(t('settings.action.deleteStoredInUse'));
    fireEvent.click(button);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('the delete confirmation names the credential and the source in use', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { a, name } = renderGroup(planetAuto);
    fireEvent.click(screen.getByTestId('credential-delete-planet'));
    expect(confirm).toHaveBeenCalledTimes(1);
    const asked = String(confirm.mock.calls[0][0]);
    expect(asked).toContain(name);
    expect(asked).toContain(t('settings.source.env'));
    await waitFor(() => expect(a.deleteStored).toHaveBeenCalledWith(t('settings.source.env')));
  });

  it('a declined confirmation deletes nothing', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { a } = renderGroup(planetAuto);
    fireEvent.click(screen.getByTestId('credential-delete-planet'));
    expect(a.deleteStored).not.toHaveBeenCalled();
  });

  it('a locked credential shows the lock and no source control at all', () => {
    renderGroup(googleLocked);
    expect(screen.getByTestId('credential-source-mode-google').textContent).toBe(
      t('settings.sourceMode.locked', { source: t('settings.source.env') }),
    );
    expect(screen.queryByTestId('credential-auto-google')).toBeNull();
    expect(screen.queryByTestId('credential-use-google-store')).toBeNull();
    expect(screen.queryByTestId('credential-use-google-env')).toBeNull();
  });

  it('a pinned credential offers the automatic order, and a lock does not', () => {
    const { a } = renderGroup(awsPinned);
    const auto = screen.getByTestId('credential-auto-dataset_source_s3');
    expect(auto.textContent).toBe(t('settings.action.auto'));
    fireEvent.click(auto);
    expect(a.useAuto).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('credential-source-mode-dataset_source_s3').textContent).toBe(
      t('settings.sourceMode.pinned', { source: t('settings.source.credential_manager') }),
    );
  });

  it('a blocked credential says why in words and offers "Check again"', () => {
    const { a } = renderGroup(cdseBlocked);
    const banner = screen.getByTestId('credential-resolution-cdse');
    expect(banner.getAttribute('data-token')).toBe('pinned_source_unreadable');
    expect(banner.textContent).toContain(t('settings.source.credential_manager'));
    expect(banner.textContent).not.toContain('pinned_source_unreadable');
    // a could-not-look row is never rendered as "not set"
    expect(screen.getByTestId('credential-source-state-cdse-credential_manager').textContent).toBe(
      t('settings.state.couldNotLook.timed_out'),
    );
    fireEvent.click(within(banner).getByTestId('credential-recheck-cdse'));
    expect(a.recheck).toHaveBeenCalledTimes(1);
  });

  it('a skipped higher source is said in one sentence, naming both sources', () => {
    renderGroup(planetWarning);
    const banner = screen.getByTestId('credential-resolution-planet');
    expect(banner.textContent).toBe(
      t('settings.resolution.warning', {
        source: t('settings.source.credential_manager'),
        used: t('settings.source.store'),
      }) + ' ' + t('settings.action.recheck'),
    );
  });

  it('the offer after a switch needs an explicit click', () => {
    const { a } = renderGroup(planetAuto, { offer: true });
    const offer = screen.getByTestId('credential-after-switch-planet');
    expect(offer.textContent).toContain(t('settings.source.env'));
    expect(a.deleteStored).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('credential-after-switch-keep-planet'));
    expect(a.keepStoredCopy).toHaveBeenCalledTimes(1);
    expect(a.deleteStored).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('credential-after-switch-delete-planet'));
    expect(a.deleteStored).toHaveBeenCalledTimes(1);
  });

  it('"Remove credential" is offered even while the copy is in use, and needs the exact typed name', async () => {
    const { a } = renderGroup(planetWarning);
    fireEvent.click(screen.getByTestId('credential-remove-planet'));
    const confirmButton = screen.getByTestId('credential-remove-confirm-button-planet') as HTMLButtonElement;
    expect(confirmButton.disabled).toBe(true);
    const input = screen.getByTestId('credential-remove-input-planet');
    fireEvent.change(input, { target: { value: 'plane' } });
    expect(confirmButton.disabled).toBe(true);
    expect(a.removeCredential).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'planet' } });
    expect(confirmButton.disabled).toBe(false);
    fireEvent.click(confirmButton);
    await waitFor(() => expect(a.removeCredential).toHaveBeenCalledTimes(1));
  });

  it('a name edit the server refuses shows the server error and keeps the editor open', async () => {
    const a = actions();
    vi.mocked(a.saveNames).mockResolvedValue('invalid_name');
    renderGroup(awsPinned, { actions: a });
    const input = screen.getByTestId('credential-name-input-dataset_source_s3-credential_manager-id');
    fireEvent.change(input, { target: { value: 'not a valid name!' } });
    fireEvent.click(screen.getByTestId('credential-name-save-dataset_source_s3-credential_manager'));
    const error = await screen.findByTestId('credential-name-error-dataset_source_s3-credential_manager');
    expect(error.textContent).toBe(t('settings.namesError.invalid_name'));
    expect(a.saveNames).toHaveBeenCalledWith('credential_manager', {
      id: ['not a valid name!'],
      secret: ['N1-AWS-SECRET'],
    });
  });

  it('a name edit sends the whole name set, and "Reset to default" is offered once it differs', async () => {
    const a = actions();
    renderGroup(awsPinned, { actions: a });
    fireEvent.change(screen.getByTestId('credential-name-input-dataset_source_s3-credential_manager-secret'), {
      target: { value: 'Other-App-Secret' },
    });
    fireEvent.click(screen.getByTestId('credential-name-save-dataset_source_s3-credential_manager'));
    await waitFor(() =>
      expect(a.saveNames).toHaveBeenCalledWith('credential_manager', {
        id: ['N1-AWS-ID'],
        secret: ['Other-App-Secret'],
      }));
    const reset = screen.getByTestId('credential-name-reset-dataset_source_s3-credential_manager') as HTMLButtonElement;
    expect(reset.disabled).toBe(false);
    fireEvent.click(reset);
    expect(a.resetNames).toHaveBeenCalledWith('credential_manager');
  });

  it('env names are shown read-only and have no editor', () => {
    renderGroup(planetAuto);
    const names = screen.getByTestId('credential-names-readonly-planet-env');
    expect(names.textContent).toContain('PLANET_API_KEY');
    expect(screen.queryByTestId('credential-names-planet-env')).toBeNull();
  });

  it('a row that does not apply says so instead of looking empty', () => {
    renderGroup(planetAuto);
    expect(screen.getByTestId('credential-source-state-planet-credential_manager').textContent).toBe(
      t('settings.state.notApplicable', {
        source: t('settings.source.credential_manager'),
        name: t('settings.credentialName.planet'),
      }),
    );
  });

  it('offers the empty name slots for a source with no shipped default (the names are the user\'s)', async () => {
    const a = actions();
    renderGroup(planetAuto, { actions: a });
    // the row still says it does not apply (no name is configured), and the slot is there to fill
    expect(rowOf(planetAuto, 'credential_manager').getAttribute('data-state')).toBe('unavailable');
    const input = screen.getByTestId(
      'credential-name-input-planet-credential_manager-single',
    ) as HTMLInputElement;
    expect(input.value).toBe('');
    // nothing differs from the (absent) default yet, so Reset to "no default" has nothing to clear
    expect((screen.getByTestId('credential-name-reset-planet-credential_manager') as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.change(input, { target: { value: 'N1-Planet-API-Key' } });
    fireEvent.click(screen.getByTestId('credential-name-save-planet-credential_manager'));
    await waitFor(() =>
      expect(a.saveNames).toHaveBeenCalledWith('credential_manager', { single: ['N1-Planet-API-Key'] }),
    );
  });
});
