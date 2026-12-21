// SPDX-License-Identifier: Apache-2.0

// The AWS credential card: the ONE shared S3 credential, edited beside the basemap cards. "Access key ID" is an
// identifier, shown plain and pre-filled with the id the encrypted store holds; "Secret access key" is a password
// input that is ALWAYS empty (on load and after save: the secret never reaches the client) with a one-word status.
// The same two-button model as every other card: Check credentials (AWS STS, free) tests the typed pair and saves
// nothing; Save writes only the pair whose check passed and has not changed since.

import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { checkS3Credential, putS3Credential } from '../api/endpoints';
import { s3CheckMessage } from '../lib/s3CheckMessage';
import type { CredentialStatus, S3CredentialCheckResult } from '../types/results';

interface Props {
  /** the dataset_source_s3 row of GET /api/settings/credentials */
  status: CredentialStatus;
  /** called after a save, so the page re-reads every credential status */
  onSaved: () => Promise<void> | void;
  /** The result of a check of the key IN USE (no typed pair), so the page's one shared check follows it */
  onStoredCheck?: (result: S3CredentialCheckResult) => void;
}

type Draft = { keyId: string; secret: string };

const AwsCredentialCard: React.FC<Props> = ({ status, onSaved, onStoredCheck }) => {
  const { t } = useTranslation('common');
  const seededId = status.stored_identifier ?? '';
  // null = untouched: the Access key ID field shows what the store holds (and follows it after a save)
  const [draft, setDraft] = useState<Draft | null>(null);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [check, setCheck] = useState<S3CredentialCheckResult | null>(null);
  const [checkedPair, setCheckedPair] = useState('');
  const [error, setError] = useState('');

  const form: Draft = draft ?? { keyId: seededId, secret: '' };
  const keyId = form.keyId.trim();
  const secret = form.secret.trim();
  const pairKey = JSON.stringify([keyId, secret]);
  const hasPair = keyId !== '' && secret !== '';
  const saveBlocked = !hasPair || checkedPair !== pairKey;

  const edit = (patch: Partial<Draft>) => {
    setDraft({ ...form, ...patch });
    setCheckedPair(''); // an edit invalidates a passed check, even an edit back to the same value
    setError('');
  };

  const runCheck = async () => {
    if (checking) return;
    // no secret typed and the id untouched: check the credential in use (the chain resolves it, nothing is sent)
    const stored = secret === '' && keyId === seededId.trim();
    if (!stored && !hasPair) {
      setError(t('settings.credentialPairRequired'));
      return;
    }
    setChecking(true);
    setError('');
    setCheck(null);
    try {
      const result = stored ? await checkS3Credential() : await checkS3Credential({ username: keyId, secret });
      setCheck(result);
      setCheckedPair(!stored && result.valid ? pairKey : '');
      if (stored) onStoredCheck?.(result);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('settings.probeFailed'));
    } finally {
      setChecking(false);
    }
  };

  const save = async () => {
    if (saving) return;
    if (saveBlocked) {
      setError(t('settings.saveNeedsCheck'));
      return;
    }
    setSaving(true);
    setError('');
    try {
      await putS3Credential({ username: keyId, secret });
      setDraft(null); // the secret field empties; the id field re-seeds from what the store now holds
      setCheckedPair('');
      await onSaved();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('settings.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <article className="settings-card" data-testid="credential-card-aws">
      <h2>{t('settings.awsCardTitle')}</h2>
      <p className="settings-status" data-testid="credential-in-use-aws" data-origin={status.origin}>
        {t('settings.credentialInUseLine', { origin: t(`settings.credentialOriginName.${status.origin}`) })}
      </p>
      <label>
        {t('settings.accessKeyId')}
        <input
          type="text"
          autoComplete="off"
          spellCheck={false}
          value={form.keyId}
          onChange={(e) => edit({ keyId: e.target.value })}
        />
      </label>
      <label>
        {t('settings.secretAccessKey')}
        <input
          type="password"
          autoComplete="new-password"
          value={form.secret}
          onChange={(e) => edit({ secret: e.target.value })}
        />
      </label>
      <p className="settings-status" data-testid="credential-secret-status-aws">
        {status.origin !== 'none' ? t('settings.savedIndicator') : t('settings.notSavedIndicator')}
      </p>
      <button className="settings-probe-button" disabled={checking || saving} onClick={() => void runCheck()}>
        {t('settings.checkCredentials')}
      </button>
      <button
        disabled={saving || saveBlocked}
        onClick={() => void save()}
        title={saveBlocked && hasPair ? t('settings.saveNeedsCheck') : undefined}
      >
        {t('settings.save')}
      </button>
      {check ? (
        <p
          className={`settings-probe-result ${check.valid ? 'is-ok' : 'is-error'}`}
          data-testid="credential-check-result-aws"
          data-outcome={check.outcome}
        >
          {s3CheckMessage(t, check)}
        </p>
      ) : null}
      {hasPair && saveBlocked ? (
        <p className="settings-status settings-save-needs-test">{t('settings.saveNeedsCheck')}</p>
      ) : null}
      {error ? <p className="settings-error">{error}</p> : null}
    </article>
  );
};

export default AwsCredentialCard;
