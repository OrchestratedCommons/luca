// SPDX-License-Identifier: Apache-2.0
//
// The source table's words exist in all five locales, and the two things R3 retires stay retired:
// "Saved, not in use (a source above takes precedence)" and the stored access key ID line in Details.
//
// Idea source: original to LUC Analytics (the new wording ships in es/fr/id/pt
// in the same run, and the 'Stored access key ID' line in Details is removed).
// Key PARITY across locales is owned by src/lib/i18n.parity.test.ts; this file owns the new keys' presence and the
// retirements, so a missing translation fails by name instead of rendering a raw key.

import { describe, it, expect } from 'vitest';

import i18n, { resources } from '../lib/i18n';

const LANGS = ['en', 'es', 'fr', 'id', 'pt'] as const;

/** Every locale key the source table renders. */
const NEW_KEYS = [
  'settings.source.env',
  'settings.source.docker_secret',
  'settings.source.credential_manager',
  'settings.source.store',
  'settings.sourceMode.auto',
  'settings.sourceMode.pinned',
  'settings.sourceMode.locked',
  'settings.sourceMode.lockedAuto',
  'settings.sourceMode.pinOverridden',
  'settings.state.setInUse',
  'settings.state.setNotUsedAuto',
  'settings.state.setNotUsedPinned',
  'settings.state.setNotUsedLocked',
  'settings.state.notSet',
  'settings.state.incomplete',
  'settings.state.notApplicable',
  'settings.state.unavailable.no_powershell',
  'settings.state.unavailable.no_secrets_dir',
  'settings.state.couldNotLook.timed_out',
  'settings.state.couldNotLook.failed',
  'settings.state.couldNotLook.key_unreadable',
  'settings.resolution.warning',
  'settings.resolution.blocked.pinned_source_not_set',
  'settings.resolution.blocked.pinned_source_incomplete',
  'settings.resolution.blocked.pinned_source_unavailable',
  'settings.resolution.blocked.pinned_source_unreadable',
  'settings.resolution.blocked.pinned_source_unknown',
  'settings.resolution.blocked.could_not_look',
  'settings.action.use',
  'settings.action.auto',
  'settings.action.recheck',
  'settings.action.deleteStored',
  'settings.action.deleteStoredInUse',
  'settings.action.keep',
  'settings.action.remove',
  'settings.action.cancel',
  'settings.afterSwitch.offer',
  'settings.deleteConfirm',
  'settings.deleteRefused.in_use',
  'settings.deleteRefused.cannot_confirm_other_source',
  'settings.deleteRefused.failed',
  'settings.useRefused.source_not_set',
  'settings.useRefused.source_unavailable',
  'settings.useRefused.source_unreadable',
  'settings.useRefused.not_applicable',
  'settings.useRefused.locked',
  'settings.useRefused.unknown_source',
  'settings.useRefused.source_required',
  'settings.useRefused.failed',
  'settings.sourceColumn',
  'settings.statusColumn',
  'settings.actionsColumn',
  'settings.credentialBlockedInUse',
  'settings.switchedTo',
  'settings.switchedToAuto',
  'settings.namesReadOnly',
  'settings.nameSlot.id',
  'settings.nameSlot.secret',
  'settings.nameSlot.token',
  'settings.nameSlot.single',
  'settings.nameInputAria',
  'settings.nameDefault',
  'settings.nameSaveAria',
  'settings.nameResetAria',
  'settings.nameReset',
  'settings.nameSaved',
  'settings.namesError.invalid_name',
  'settings.namesError.empty',
  'settings.namesError.unknown_slot',
  'settings.namesError.missing_slot',
  'settings.namesError.not_editable',
  'settings.namesError.locked',
  'settings.namesError.failed',
  'settings.removeCredentialPrompt',
  'settings.removeCredentialInputAria',
  'settings.removeCredentialAria',
  'settings.removeConfirmMismatch',
  'settings.removeDoneUnset',
  'settings.removeDoneSource',
  'settings.removeFailed',
  'settings.useSourceAria',
  'settings.useAutoAria',
  'settings.recheckAria',
  'settings.deleteStoredAria',
  'settings.masterKey.os_store',
  'settings.masterKey.none_noOsStore',
  'settings.masterKey.generated_noOsStore',
  'settings.masterKey.besideDataRemedy_noOsStore',
  'settings.credentialsFailed.pinned_source_not_set',
  'settings.credentialsFailed.pinned_source_incomplete',
  'settings.credentialsFailed.pinned_source_unavailable',
  'settings.credentialsFailed.pinned_source_unreadable',
  'settings.credentialsFailed.pinned_source_unknown',
  'settings.credentialsFailed.could_not_look',
];

/** Keys R3 retires: the confusing "shadowed" wording and the identifier line Details used to render. */
const RETIRED_KEYS = [
  'settings.credentialStoreShadowed',
  'settings.credentialStoreSaved',
  'settings.credentialStoredIdentifier',
  'settings.credentialDeleteConfirm',
];

const flatStrings = (node: unknown, prefix = ''): string[] => {
  if (typeof node === 'string') return [`${prefix}::${node}`];
  if (!node || typeof node !== 'object') return [];
  return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) =>
    key === '_meta' && prefix === '' ? [] : flatStrings(value, prefix ? `${prefix}.${key}` : key));
};

describe('the source table wording', () => {
  for (const lng of LANGS) {
    it(`${lng} carries every new key`, () => {
      for (const key of NEW_KEYS) {
        expect(i18n.exists(key, { ns: 'common', lng }), `${lng} is missing ${key}`).toBe(true);
      }
    });

    it(`${lng} no longer carries the retired keys`, () => {
      for (const key of RETIRED_KEYS) {
        expect(i18n.exists(key, { ns: 'common', lng }), `${lng} still has ${key}`).toBe(false);
      }
    });
  }

  it('the confusing phrase is gone from every locale catalog', () => {
    for (const lng of LANGS) {
      const catalog = ((resources as Record<string, Record<string, unknown>>)[lng]?.['common'] ?? {});
      const joined = flatStrings(catalog).join('\n');
      expect(joined).not.toContain('a source above takes precedence');
      expect(joined).not.toContain('una fuente anterior tiene prioridad');
      expect(joined).not.toContain('une source au-dessus est prioritaire');
      expect(joined).not.toContain('sumber di atas lebih diutamakan');
      expect(joined).not.toContain('uma fonte acima tem prioridade');
    }
  });
});
