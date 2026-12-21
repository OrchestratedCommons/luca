// SPDX-License-Identifier: Apache-2.0
//
// Idea source: original to LUC Analytics (the
// lookup names of a named credential source are the user's to change, with "Reset to default" restoring the
// shipped ones). This editor changes only WHICH entry the app reads: it never writes to the external store, and it
// shows names, never a value.
//
// One row per source, one input per SLOT (a pair credential's id/secret/token, or a single-value one's name). A
// refusal from the server is a static token, so the error is translated from the token and nothing is echoed.

import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { CredentialSourceRow } from '../types/results';

interface Props {
  credential: string;
  credentialName: string;
  sourceName: string;
  row: CredentialSourceRow;
  /** Persist the WHOLE name set (keyed by slot); resolves to a refusal token, or null on success. */
  onSave: (names: Record<string, string[]>) => Promise<string | null>;
  /** Restore the shipped/config defaults; resolves to a refusal token, or null on success. */
  onReset: () => Promise<string | null>;
}

const splitNames = (text: string): string[] => text.split(',').map((n) => n.trim()).filter(Boolean);

const CredentialNameEditor: React.FC<Props> = ({ credential, credentialName, sourceName, row, onSave, onReset }) => {
  const { t } = useTranslation('common');
  // null = untouched: each input shows what the source reads now, and re-seeds after a save or a reset
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const valueOf = (slot: string, names: string[]) => draft?.[slot] ?? names.join(', ');
  const overridden = row.name_slots.some(
    (slot) => slot.names.join(',') !== slot.defaults.join(','),
  );

  const run = async (action: () => Promise<string | null>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const token = await action();
      if (token) setError(t(`settings.namesError.${token}`, { defaultValue: t('settings.namesError.failed') }));
      else {
        setDraft(null);
        setSaved(true);
      }
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    const names: Record<string, string[]> = {};
    for (const slot of row.name_slots) names[slot.slot] = splitNames(valueOf(slot.slot, slot.names));
    void run(() => onSave(names));
  };

  return (
    <div className="settings-credential-names" data-testid={`credential-names-${credential}-${row.id}`}>
      {row.name_slots.map((slot) => (
        <label key={slot.slot} className="settings-credential-name-field">
          <span className="settings-credential-name-slot">
            {t(`settings.nameSlot.${slot.slot}`, { defaultValue: slot.slot })}
          </span>
          <input
            type="text"
            autoComplete="off"
            spellCheck={false}
            value={valueOf(slot.slot, slot.names)}
            data-testid={`credential-name-input-${credential}-${row.id}-${slot.slot}`}
            aria-label={t('settings.nameInputAria', {
              slot: t(`settings.nameSlot.${slot.slot}`, { defaultValue: slot.slot }),
              source: sourceName,
              credential: credentialName,
            })}
            onChange={(e) => {
              setDraft({ ...(draft ?? {}), [slot.slot]: e.target.value });
              setError(null);
              setSaved(false);
            }}
          />
          <span className="settings-status settings-credential-name-default">
            {t('settings.nameDefault', { names: slot.defaults.join(', ') })}
          </span>
        </label>
      ))}
      <div className="settings-credential-name-actions">
        <button
          type="button"
          disabled={busy}
          data-testid={`credential-name-save-${credential}-${row.id}`}
          aria-label={t('settings.nameSaveAria', { source: sourceName, credential: credentialName })}
          onClick={save}
        >
          {t('settings.save')}
        </button>
        <button
          type="button"
          disabled={busy || !overridden}
          data-testid={`credential-name-reset-${credential}-${row.id}`}
          aria-label={t('settings.nameResetAria', { source: sourceName, credential: credentialName })}
          onClick={() => void run(onReset)}
        >
          {t('settings.nameReset')}
        </button>
      </div>
      {error ? (
        <p className="settings-error" role="alert" data-testid={`credential-name-error-${credential}-${row.id}`}>
          {error}
        </p>
      ) : null}
      {saved && !error ? (
        <p className="settings-status" role="status" data-testid={`credential-name-saved-${credential}-${row.id}`}>
          {t('settings.nameSaved')}
        </p>
      ) : null}
    </div>
  );
};

export default CredentialNameEditor;
