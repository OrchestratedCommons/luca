// SPDX-License-Identifier: Apache-2.0
//
// The Settings "Credentials" panel: per credential, WHERE the value in use comes from and EVERY source the app can
// read, each with its own state. The source in use is named; the user can pin a source or return to the Automatic
// order, edit the lookup names of a named source, delete a stored copy that is not in use, or remove the stored
// copy outright after typing the credential's name. The API carries no secret; nothing here can render one.
//
// Idea source: original to LUC Analytics (the redesign of the
// "Details" disclosure and the rule that a credential may be removed even while in use). The panel
// still shows the credential CARDS (the page's basemap cards, passed as children, plus the AWS card) and ONE
// collapsed "Details" disclosure holding the per-credential source tables and the master-key note.
//
// Every call this panel makes is one of the source routes R2 built (`settings_credential_sources.py`); it adds no
// client-side resolution of its own, so what it shows is what the server would use.

import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  deleteStoredCredential,
  getCredentialSettings,
  putCredentialNames,
  putCredentialSource,
  removeStoredCredential,
  resetCredentialNames,
} from '../api/endpoints';
import { deleteRefusal, masterKeyRemedyText, masterKeyText, refusalToken, sourceLabel, useRefusal } from '../lib/credentialSources';
import type { Refusal } from '../lib/credentialSources';
import type { CredentialStatus, CredentialStatusList, S3CredentialCheckResult } from '../types/results';
import AwsCredentialCard from './AwsCredentialCard';
import CredentialSourceGroup from './CredentialSourceGroup';

interface Props {
  /** bumped by the page after any credential-bearing save, so the sources re-read */
  reloadKey: number;
  /** called after a delete or an AWS save (naming the credential that changed), so the provider and source cards
   *  re-read their status */
  onChanged: (credential?: string) => void;
  /** The AWS card checked the key IN USE (no typed pair): the page keeps that result as its one shared check */
  onS3Checked?: (result: S3CredentialCheckResult) => void;
  /** the page's basemap credential cards; they share the panel's card grid with the AWS card */
  children?: React.ReactNode;
}

function keyFolder(path: string | null): string {
  const p = path ?? '';
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return i > 0 ? p.slice(0, i) : p;
}

const CredentialsPanel: React.FC<Props> = ({ reloadKey, onChanged, onS3Checked, children }) => {
  const { t } = useTranslation('common');
  const [data, setData] = useState<CredentialStatusList | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // per credential: the sentence a switch or a removal just earned, and the offer to delete a leftover copy
  const [notices, setNotices] = useState<Record<string, string>>({});
  const [offers, setOffers] = useState<Record<string, boolean>>({});

  const load = async () => {
    try {
      setData(await getCredentialSettings());
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  };

  useEffect(() => {
    load();
  }, [reloadKey]);

  const nameOf = (c: CredentialStatus) => t(`settings.credentialName.${c.credential}`, { defaultValue: c.credential });
  const setNotice = (credential: string, text: string | null) =>
    setNotices((prev) => {
      const next = { ...prev };
      if (text) next[credential] = text;
      else delete next[credential];
      return next;
    });

  /** Every successful change re-reads the table AND tells the page, so the cards cannot keep a stale origin. */
  const after = async (credential: string, offer: boolean) => {
    setOffers((prev) => ({ ...prev, [credential]: offer }));
    await load();
    onChanged(credential);
  };

  const pinSource = async (c: CredentialStatus, source: string): Promise<Refusal | null> => {
    try {
      const update = await putCredentialSource(c.credential, { mode: 'pinned', source });
      setNotice(c.credential, t('settings.switchedTo', { source: sourceLabel(t, source) }));
      await after(c.credential, update.store_copy_deletable);
      return null;
    } catch (err: unknown) {
      return useRefusal(refusalToken(err), sourceLabel(t, source));
    }
  };

  const useAuto = async (c: CredentialStatus): Promise<Refusal | null> => {
    try {
      const update = await putCredentialSource(c.credential, { mode: 'auto' });
      setNotice(c.credential, t('settings.switchedToAuto'));
      await after(c.credential, update.store_copy_deletable);
      return null;
    } catch (err: unknown) {
      return useRefusal(refusalToken(err), t('settings.sourceMode.auto'));
    }
  };

  const deleteStored = async (c: CredentialStatus, inUseName: string): Promise<Refusal | null> => {
    try {
      await deleteStoredCredential(c.credential);
      setNotice(c.credential, t('settings.credentialDeleted'));
      await after(c.credential, false);
      return null;
    } catch (err: unknown) {
      return deleteRefusal(refusalToken(err), inUseName);
    }
  };

  const removeCredential = async (c: CredentialStatus): Promise<Refusal | null> => {
    try {
      const result = await removeStoredCredential(c.credential);
      setNotice(
        c.credential,
        result.effective_source === 'none'
          ? t('settings.removeDoneUnset')
          : t('settings.removeDoneSource', { source: sourceLabel(t, result.effective_source) }),
      );
      await after(c.credential, false);
      return null;
    } catch (err: unknown) {
      const token = refusalToken(err);
      return token === 'confirm_mismatch'
        ? { key: 'settings.removeConfirmMismatch' }
        : { key: 'settings.removeFailed' };
    }
  };

  const saveNames = async (c: CredentialStatus, source: string, names: Record<string, string[]>) => {
    try {
      await putCredentialNames(c.credential, source, { names });
      await after(c.credential, false);
      return null;
    } catch (err: unknown) {
      return refusalToken(err);
    }
  };

  const resetNames = async (c: CredentialStatus, source: string) => {
    try {
      await resetCredentialNames(c.credential, source);
      await after(c.credential, false);
      return null;
    } catch (err: unknown) {
      return refusalToken(err);
    }
  };

  const mk = data?.master_key ?? null;
  const s3 = data?.credentials.find((c) => c.credential === 'dataset_source_s3') ?? null;
  return (
    <section className="settings-credentials" data-testid="credentials-panel">
      <h2>{t('settings.credentialsTitle')}</h2>
      {loadFailed ? <p className="settings-error">{t('settings.credentialsLoadFailed')}</p> : null}
      {mk?.beside_data ? (
        <p className="settings-source-warning" role="note" data-testid="master-key-beside-data">
          {t('settings.masterKey.besideData', { folder: keyFolder(mk.path) })}
        </p>
      ) : null}
      <div className="settings-grid">
        {children}
        {s3 ? (
          <AwsCredentialCard
            status={s3}
            onSaved={async () => {
              await load();
              onChanged(s3.credential);
            }}
            onStoredCheck={onS3Checked}
          />
        ) : null}
      </div>
      {data && mk ? (
        <details className="settings-credentials-details" data-testid="credentials-details">
          <summary>{t('settings.credentialsDetails')}</summary>
          <p className="settings-status" data-testid="master-key-status" data-origin={mk.origin}>
            {masterKeyText(t, mk)}
            {masterKeyRemedyText(t, mk) ? <> {masterKeyRemedyText(t, mk)}</> : null}
          </p>
          <table className="settings-credentials-table">
            <thead>
              <tr>
                <th scope="col">{t('settings.sourceColumn')}</th>
                <th scope="col">{t('settings.statusColumn')}</th>
                <th scope="col" aria-label={t('settings.actionsColumn')} />
              </tr>
            </thead>
            {data.credentials.map((c) => (
              <CredentialSourceGroup
                key={c.credential}
                item={c}
                name={nameOf(c)}
                offerStoredCopy={Boolean(offers[c.credential])}
                notice={notices[c.credential] ?? null}
                actions={{
                  pinSource: (source) => pinSource(c, source),
                  useAuto: () => useAuto(c),
                  deleteStored: (inUseName) => deleteStored(c, inUseName),
                  removeCredential: () => removeCredential(c),
                  saveNames: (source, names) => saveNames(c, source, names),
                  resetNames: (source) => resetNames(c, source),
                  recheck: () => {
                    setNotice(c.credential, null);
                    void load();
                  },
                  keepStoredCopy: () => setOffers((prev) => ({ ...prev, [c.credential]: false })),
                }}
              />
            ))}
          </table>
        </details>
      ) : null}
    </section>
  );
};

export default CredentialsPanel;
