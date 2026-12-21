// SPDX-License-Identifier: Apache-2.0
//
// Idea source: original to LUC Analytics (the Credentials "Details"
// table, redesigned as ONE group per credential with one row per registered source). This component is the group:
// it renders the credential's header (which mode is in force and which source is in use), one row per source with
// its four-state status, the actions that are legal on each row, the blocked/skipped sentence, the "offer to
// delete the stored copy" after a switch, and the two guarded deletes with their confirmations.
//
// It renders NAMES and TOKENS only: the API carries no value and this file has no field that could hold one.

import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  deleteBlockedReason,
  type Refusal,
  pinOverriddenText,
  resolutionText,
  sourceLabel,
  sourceModeText,
  sourceStateText,
  storeCopyPresent,
  storeRow,
} from '../lib/credentialSources';
import type { CredentialSourceRow, CredentialStatus } from '../types/results';
import CredentialNameEditor from './CredentialNameEditor';

/** What the group can ask the panel to do. Each answers a refusal (null on success); the NAME routes answer the
 *  server's token, which the name editor translates as its own error. */
export interface GroupActions {
  pinSource: (source: string) => Promise<Refusal | null>;
  useAuto: () => Promise<Refusal | null>;
  deleteStored: (inUseName: string) => Promise<Refusal | null>;
  removeCredential: () => Promise<Refusal | null>;
  saveNames: (source: string, names: Record<string, string[]>) => Promise<string | null>;
  resetNames: (source: string) => Promise<string | null>;
  recheck: () => void;
  keepStoredCopy: () => void;
}

interface Props {
  item: CredentialStatus;
  /** the translated credential name ("AWS (shared by every S3 dataset source)") */
  name: string;
  actions: GroupActions;
  /** the after-switch offer: the store still holds a copy the credential no longer uses */
  offerStoredCopy: boolean;
  /** a delete or a removal that just succeeded, as the words the server's answer implies */
  notice: string | null;
}

const CredentialSourceGroup: React.FC<Props> = ({ item, name, actions, offerStoredCopy, notice }) => {
  const { t } = useTranslation('common');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Refusal | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [typed, setTyped] = useState('');

  const locked = item.mode === 'locked';
  const blocked = item.resolution === 'blocked';
  const banner = resolutionText(t, item);
  const overridden = pinOverriddenText(t, item);
  const store = storeRow(item);
  const copyPresent = storeCopyPresent(item);
  const deleteBlocked = deleteBlockedReason(t, item);

  const run = async (action: () => Promise<Refusal | null>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const refusal = await action();
      if (refusal) setError(refusal);
    } finally {
      setBusy(false);
    }
  };

  const inUseName = item.effective_source === 'none' ? t('settings.credentialOriginName.none') : sourceLabel(t, item.effective_source);

  const rowActions = (row: CredentialSourceRow) => (
    <>
      {row.can_use && !locked ? (
        <button
          type="button"
          disabled={busy}
          data-testid={`credential-use-${item.credential}-${row.id}`}
          aria-label={t('settings.useSourceAria', { source: sourceLabel(t, row.id), credential: name })}
          onClick={() => void run(() => actions.pinSource(row.id))}
        >
          {t('settings.action.use')}
        </button>
      ) : null}
      {row.writable && copyPresent ? (
        <>
          <button
            type="button"
            disabled={busy || deleteBlocked !== null}
            title={deleteBlocked ?? undefined}
            data-testid={`credential-delete-${item.credential}`}
            aria-label={t('settings.deleteStoredAria', { credential: name })}
            onClick={() => {
              if (!window.confirm(t('settings.deleteConfirm', { name, inUse: inUseName }))) return;
              void run(() => actions.deleteStored(inUseName));
            }}
          >
            {t('settings.action.deleteStored')}
          </button>
          <button
            type="button"
            disabled={busy}
            data-testid={`credential-remove-${item.credential}`}
            aria-label={t('settings.removeCredentialAria', { credential: name })}
            onClick={() => {
              setTyped('');
              setRemoveOpen(true);
              setError(null);
            }}
          >
            {t('settings.action.remove')}
          </button>
        </>
      ) : null}
    </>
  );

  return (
    <tbody
      className="settings-credential-group"
      data-testid={`credential-row-${item.credential}`}
      data-origin={item.effective_source}
      data-mode={item.mode}
      data-resolution={item.resolution}
    >
      {/* One cell per column: the NAME sits in the Source column, the two (or three) status lines sit in the
          Status column, each on its own line, so the header never reads as one run-together sentence. */}
      <tr className="settings-credential-group-head">
        <th scope="rowgroup">
          <span className="settings-credential-name" data-testid={`credential-name-${item.credential}`}>
            {name}
          </span>
        </th>
        <td className="settings-credential-status">
          <span className="settings-status" data-testid={`credential-origin-${item.credential}`} data-origin={item.effective_source}>
            {blocked
              ? t('settings.credentialBlockedInUse')
              : t('settings.credentialInUseLine', { origin: sourceLabel(t, item.effective_source) })}
          </span>
          <span className="settings-status" data-testid={`credential-source-mode-${item.credential}`} data-mode={item.mode}>
            {sourceModeText(t, item)}
          </span>
          {overridden ? (
            <span className="settings-status" data-testid={`credential-pin-overridden-${item.credential}`}>
              {overridden}
            </span>
          ) : null}
        </td>
        <td className="settings-credential-group-actions">
          {item.mode === 'pinned' && !locked ? (
            <button
              type="button"
              disabled={busy}
              data-testid={`credential-auto-${item.credential}`}
              aria-label={t('settings.useAutoAria', { credential: name })}
              onClick={() => void run(actions.useAuto)}
            >
              {t('settings.action.auto')}
            </button>
          ) : null}
        </td>
      </tr>

      {banner ? (
        <tr>
          <td colSpan={3} className={blocked ? 'settings-error' : 'settings-source-warning'} role="alert"
            data-testid={`credential-resolution-${item.credential}`} data-token={item.resolution_token ?? ''}>
            {banner}{' '}
            <button
              type="button"
              data-testid={`credential-recheck-${item.credential}`}
              aria-label={t('settings.recheckAria', { credential: name })}
              onClick={actions.recheck}
            >
              {t('settings.action.recheck')}
            </button>
          </td>
        </tr>
      ) : null}

      {item.sources.map((row) => (
        <React.Fragment key={row.id}>
          <tr
            data-testid={`credential-source-${item.credential}-${row.id}`}
            data-state={row.state}
            data-detail={row.detail ?? ''}
            data-in-use={row.in_use ? 'true' : 'false'}
            className={row.applies ? undefined : 'settings-credential-source-not-applicable'}
          >
            <th scope="row">{t(row.label_key, { defaultValue: sourceLabel(t, row.id) })}</th>
            <td>
              <span data-testid={`credential-source-state-${item.credential}-${row.id}`}>
                {sourceStateText(t, item, row, name)}
              </span>
              {row.names.length && !row.name_slots.some((slot) => slot.editable) ? (
                <div className="settings-status" data-testid={`credential-names-readonly-${item.credential}-${row.id}`}>
                  {t('settings.namesReadOnly', { names: row.names.join(', ') })}
                </div>
              ) : null}
            </td>
            <td className="settings-credential-actions">{rowActions(row)}</td>
          </tr>
          {row.name_slots.some((slot) => slot.editable) ? (
            <tr>
              <td colSpan={3}>
                {/* A source that does not apply yet (no name configured) still renders its editor: the names
                    are the user's and a shipped default is optional. */}
                <CredentialNameEditor
                  credential={item.credential}
                  credentialName={name}
                  sourceName={sourceLabel(t, row.id)}
                  row={row}
                  onSave={(names) => actions.saveNames(row.id, names)}
                  onReset={() => actions.resetNames(row.id)}
                />
              </td>
            </tr>
          ) : null}
        </React.Fragment>
      ))}

      {offerStoredCopy && store && copyPresent ? (
        <tr>
          <td colSpan={3} role="note" data-testid={`credential-after-switch-${item.credential}`}>
            {t('settings.afterSwitch.offer', { source: sourceLabel(t, item.effective_source) })}{' '}
            <button
              type="button"
              data-testid={`credential-after-switch-delete-${item.credential}`}
              onClick={() => void run(() => actions.deleteStored(inUseName))}
            >
              {t('settings.action.deleteStored')}
            </button>
            <button
              type="button"
              data-testid={`credential-after-switch-keep-${item.credential}`}
              onClick={actions.keepStoredCopy}
            >
              {t('settings.action.keep')}
            </button>
          </td>
        </tr>
      ) : null}

      {removeOpen ? (
        <tr>
          <td colSpan={3} data-testid={`credential-remove-confirm-${item.credential}`}>
            <label>
              {t('settings.removeCredentialPrompt', { name: item.credential })}
              <input
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={typed}
                data-testid={`credential-remove-input-${item.credential}`}
                aria-label={t('settings.removeCredentialInputAria', { credential: name })}
                onChange={(e) => {
                  setTyped(e.target.value);
                  setError(null);
                }}
              />
            </label>
            <button
              type="button"
              disabled={busy || typed !== item.credential}
              data-testid={`credential-remove-confirm-button-${item.credential}`}
              onClick={() =>
                void run(async () => {
                  const refusal = await actions.removeCredential();
                  if (!refusal) setRemoveOpen(false);
                  return refusal;
                })
              }
            >
              {t('settings.action.remove')}
            </button>
            <button
              type="button"
              data-testid={`credential-remove-cancel-${item.credential}`}
              onClick={() => {
                setRemoveOpen(false);
                setTyped('');
              }}
            >
              {t('settings.action.cancel')}
            </button>
          </td>
        </tr>
      ) : null}

      {error || notice ? (
        <tr>
          <td colSpan={3}>
            <p
              className={error ? 'settings-error' : 'settings-probe-result is-ok'}
              role={error ? 'alert' : 'status'}
              data-testid={error ? `credential-refused-${item.credential}` : `credential-notice-${item.credential}`}
            >
              {error ? t(error.key, error.params) : notice}
            </p>
          </td>
        </tr>
      ) : null}
    </tbody>
  );
};

export default CredentialSourceGroup;
