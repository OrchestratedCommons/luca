// SPDX-License-Identifier: Apache-2.0
//
// Idea source: original to LUC Analytics (the words
// for one credential's source table). The API answers TOKENS (a state, a detail, a refusal); every word the page
// shows is chosen here, so a state can never be rendered as a different one and no sentence is built twice.
//
// Nothing here reads or invents a VALUE: the words name sources, states and NAMES only (the API never carries a
// credential value, and this module has no field to put one in).

import type { TFunction } from 'i18next';

import type { CredentialSourceRow, CredentialStatus, MasterKeyStatus } from '../types/results';

/** The name of one source ("Environment", "Credential Manager", ...). `none` is the absence of a source. */
export function sourceLabel(t: TFunction, id: string | null | undefined): string {
  if (!id || id === 'none') return t('settings.credentialOriginName.none');
  return t(`settings.source.${id}`, { defaultValue: t(`settings.credentialOriginName.${id}`) });
}

/** "Source: Automatic (first one set, top to bottom)" / "You chose X" / "Locked to X by the deployer's config". */
export function sourceModeText(t: TFunction, item: CredentialStatus): string {
  const locked = item.locked_source;
  if (locked === 'auto') return t('settings.sourceMode.lockedAuto');
  if (locked) return t('settings.sourceMode.locked', { source: sourceLabel(t, locked) });
  if (item.mode === 'pinned' && item.pinned_source) {
    return t('settings.sourceMode.pinned', { source: sourceLabel(t, item.pinned_source) });
  }
  return t('settings.sourceMode.auto');
}

/** The deployer's config overrode the user's pin: said in words, because the header alone would hide it. */
export function pinOverriddenText(t: TFunction, item: CredentialStatus): string | null {
  if (!item.locked_source || item.locked_source === 'auto' || !item.pinned_source) return null;
  if (item.pinned_source === item.locked_source) return null;
  return t('settings.sourceMode.pinOverridden', { source: sourceLabel(t, item.pinned_source) });
}

/** One source row's status. The four states keep four different sentences: "could not check" is never "not set",
 *  and a row that does not apply says so instead of pretending to be empty. */
export function sourceStateText(t: TFunction, item: CredentialStatus, row: CredentialSourceRow, name: string): string {
  if (!row.applies) return t('settings.state.notApplicable', { source: sourceLabel(t, row.id), name });
  switch (row.state) {
    case 'set':
      if (row.in_use) return t('settings.state.setInUse');
      if (item.locked_source && item.locked_source !== 'auto') {
        return t('settings.state.setNotUsedLocked', { chosen: sourceLabel(t, item.locked_source) });
      }
      if (item.mode === 'pinned' && item.pinned_source) {
        return t('settings.state.setNotUsedPinned', { chosen: sourceLabel(t, item.pinned_source) });
      }
      return t('settings.state.setNotUsedAuto', { winner: sourceLabel(t, item.effective_source) });
    case 'not_set':
      return row.detail === 'incomplete' ? t('settings.state.incomplete') : t('settings.state.notSet');
    case 'unavailable':
      return t(`settings.state.unavailable.${row.detail ?? 'no_powershell'}`);
    case 'could_not_look':
      return t(`settings.state.couldNotLook.${row.detail ?? 'failed'}`);
    default:
      return t('settings.state.notSet');
  }
}

/** The one sentence above the table when the resolution is not plain "ok": a skipped higher source (a warning) or
 *  a blocked credential. `null` when there is nothing to say. */
export function resolutionText(t: TFunction, item: CredentialStatus): string | null {
  if (item.resolution === 'warning') {
    const skipped = item.skipped[0];
    return t('settings.resolution.warning', {
      source: sourceLabel(t, skipped?.source ?? 'credential_manager'),
      used: sourceLabel(t, item.effective_source),
    });
  }
  if (item.resolution !== 'blocked') return null;
  const token = item.resolution_token ?? 'could_not_look';
  const chosen = item.locked_source && item.locked_source !== 'auto' ? item.locked_source : item.pinned_source;
  const skipped = item.skipped[0]?.source ?? null;
  return t(`settings.resolution.blocked.${token}`, {
    source: sourceLabel(t, chosen ?? skipped),
    defaultValue: t('settings.resolution.blocked.could_not_look', { source: sourceLabel(t, skipped) }),
  });
}

/** Does the encrypted store hold a copy right now? (The deprecated `store_present` is the server's own answer; the
 *  store row's state is the same fact, so a payload carrying either one is enough.) */
export function storeCopyPresent(item: CredentialStatus): boolean {
  const row = item.sources.find((s) => s.id === 'store');
  if (row) return row.state === 'set' || row.detail === 'key_unreadable';
  return item.store_present;
}

/** The store row, when the payload carries the per-source table. */
export function storeRow(item: CredentialStatus): CredentialSourceRow | null {
  return item.sources.find((s) => s.id === 'store') ?? null;
}

/** The refusal a route answered, as a token: `ApiError.message` is the static `detail` string the API sends. */
export function refusalToken(err: unknown): string {
  const message = err instanceof Error ? err.message : '';
  return /^[a-z_]+$/.test(message) ? message : 'failed';
}

/** One translated refusal: the locale key and its parameters. The page never shows a raw server token. */
export interface Refusal {
  key: string;
  params?: Record<string, unknown>;
}

/** "Use this source" / "Use automatic order" refused: the token is the server's static `detail`. */
export function useRefusal(token: string, source: string): Refusal {
  return { key: `settings.useRefused.${token}`, params: { source } };
}

/** "Delete stored copy" refused: in_use and cannot_confirm_other_source each say what to do next. */
export function deleteRefusal(token: string, source: string): Refusal {
  if (token === 'in_use') return { key: 'settings.deleteRefused.in_use' };
  if (token === 'cannot_confirm_other_source') return { key: 'settings.deleteRefused.cannot_confirm_other_source', params: { source } };
  return { key: 'settings.deleteRefused.failed' };
}

/** "Delete stored copy" is offered only for a copy that is NOT in use (the server says so per row); this is the
 *  reason the disabled button gives, or null when the action is legal. */
export function deleteBlockedReason(t: TFunction, item: CredentialStatus): string | null {
  const row = storeRow(item);
  if (!row || !storeCopyPresent(item)) return null;
  if (row.in_use) return t('settings.action.deleteStoredInUse');
  if (!row.can_delete) return t('settings.action.deleteStoredInUse');
  return null;
}

/** The master-key line. The wording follows the HOST CAPABILITY the API reports (`os_store_available`), never a
 *  guess about the operating system: on a host with no OS credential store the page must not promise one. */
export function masterKeyText(t: TFunction, mk: MasterKeyStatus): string {
  const noOsStore = mk.os_store_available === false;
  if (noOsStore && (mk.origin === 'none' || mk.origin === 'generated')) {
    return t(`settings.masterKey.${mk.origin}_noOsStore`, { path: mk.path ?? '' });
  }
  return t(`settings.masterKey.${mk.origin}`, { path: mk.path ?? '' });
}

/** The remedy sentence under the master-key line, when the key file sits beside the data. */
export function masterKeyRemedyText(t: TFunction, mk: MasterKeyStatus): string | null {
  if (!mk.beside_data) return null;
  return mk.os_store_available === false
    ? t('settings.masterKey.besideDataRemedy_noOsStore')
    : t('settings.masterKey.besideDataRemedy');
}
