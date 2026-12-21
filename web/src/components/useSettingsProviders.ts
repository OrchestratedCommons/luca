// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getProviderSettings, probeProviderCredential, putProviderCredential } from '../api/endpoints';
import type {
  ProviderProbeOutcome,
  ProviderProbeRequest,
  ProviderProbeResult,
  ProviderStatus,
} from '../types/results';
import { FormState, INSTANCE_ID_SHAPE } from './settingsForm';

export const useSettingsProviders = (setCredentialsTick: React.Dispatch<React.SetStateAction<number>>) => {
  const { t } = useTranslation('common');
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [forms, setForms] = useState<Record<string, FormState>>({});
  const [saving, setSaving] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  // Two-button model for the basemap provider cards (Test connection, Save): the probe result, its
  // in-flight flag, its transport error, and the fingerprint of the values whose test succeeded ('' = none).
  const [providerProbes, setProviderProbes] = useState<Record<string, ProviderProbeResult | null>>({});
  const [providerProbing, setProviderProbing] = useState<Record<string, boolean>>({});
  const [providerProbeErrors, setProviderProbeErrors] = useState<Record<string, string>>({});
  const [providerTested, setProviderTested] = useState<Record<string, string>>({});
  // What the last probe of each card tested: the values typed into it, or (empty card) the stored credential
  // the server resolves through its one chain.
  const [providerProbeScope, setProviderProbeScope] = useState<Record<string, 'typed' | 'stored'>>({});

  const refreshProviders = async () => {
    const data = await getProviderSettings();
    setProviders(data.providers || []);
    setCredentialsTick((n) => n + 1);
  };

  // An identifier credential (cdse's instance id) is not a secret: its field starts pre-filled with the stored
  // value the API already returns (IdentifierFieldDescriptor.value), so the user edits what is in use; an
  // authenticator's field always starts empty (its value never reaches the client).
  const identifierValueFor = (provider: string): string => {
    const status = providers.find((p) => p.provider === provider);
    return status?.credential?.kind === 'identifier' ? status.credential.value ?? '' : '';
  };
  // A username provider's (planet) Username is not a secret either: it starts pre-filled with the username
  // the store holds (ProviderStatus.stored_username); the key's field still always starts empty.
  const storedUsernameFor = (provider: string): string =>
    providers.find((p) => p.provider === provider)?.stored_username ?? '';
  const formFor = (provider: string): FormState =>
    forms[provider] || { api_key: identifierValueFor(provider), username: storedUsernameFor(provider) };

  const setField = (provider: string, patch: Partial<FormState>) => {
    setForms((prev) => ({ ...prev, [provider]: { ...formFor(provider), ...patch } }));
    // An edit invalidates a previous successful test, even if the value is edited back to what it
    // was: Save must never write a value whose current form was not the one that tested ok.
    setProviderTested((prev) => ({ ...prev, [provider]: '' }));
  };

  const save = async (provider: ProviderStatus) => {
    if (saving[provider.provider]) return;
    const current = formFor(provider.provider);
    const isIdentifier = provider.credential?.kind === 'identifier';
    // Save is the only writer, and a typed credential saves only after a successful test of the
    // same values. The button is disabled too; this names the rule if the path is reached anyway.
    if (providerSaveBlockedByTest(provider, current)) {
      setErrors((prev) => ({ ...prev, [provider.provider]: t('settings.saveNeedsTest') }));
      return;
    }
    // an instance id is validated as a shape (the same rule the API applies), never as a secret
    if (isIdentifier && !INSTANCE_ID_SHAPE.test(current.api_key.trim())) {
      setErrors((prev) => ({ ...prev, [provider.provider]: t('settings.instanceIdInvalid') }));
      return;
    }
    setSaving((prev) => ({ ...prev, [provider.provider]: true }));
    setErrors((prev) => ({ ...prev, [provider.provider]: '' }));
    try {
      const body: { api_key: string; username?: string } = { api_key: isIdentifier ? current.api_key.trim() : current.api_key };
      if (provider.needs_username) body.username = current.username;
      await putProviderCredential(provider.provider, body);
      // the card re-seeds from what the API now returns: a secret's field empty, an identifier (and planet's
      // username) pre-filled with the stored value
      setForms((prev) => {
        const next = { ...prev };
        delete next[provider.provider];
        return next;
      });
      await refreshProviders();
    } catch (err: unknown) {
      setErrors((prev) => ({
        ...prev,
        [provider.provider]: err instanceof Error ? err.message : t('settings.saveFailed'),
      }));
    } finally {
      setSaving((prev) => ({ ...prev, [provider.provider]: false }));
    }
  };

  // ── the basemap provider "Test connection" ─────────────────────────
  // Every probe outcome maps to its own i18n key, with no shared or generic fallback. The record is
  // complete over the closed union, so indexing is total, and the response carries no prose.
  const PROVIDER_PROBE_MESSAGE_KEYS: Record<ProviderProbeOutcome, string> = {
    ok: 'settings.providerProbeOk',
    unauthorized: 'settings.providerProbeUnauthorized',
    unreachable: 'settings.providerProbeUnreachable',
    timed_out: 'settings.providerProbeTimedOut',
    misconfigured: 'settings.providerProbeMisconfigured',
    not_configured: 'settings.providerProbeNotConfigured',
    disabled: 'settings.providerProbeDisabled',
  };
  const providerProbeMessage = (result: ProviderProbeResult): string =>
    t(PROVIDER_PROBE_MESSAGE_KEYS[result.outcome]);

  /** The card's values as the probe body: the key always, the username only for a pair provider. */
  const providerProbeBody = (provider: ProviderStatus, state: FormState): ProviderProbeRequest => {
    const body: ProviderProbeRequest = { api_key: state.api_key };
    if (provider.needs_username) body.username = state.username;
    return body;
  };
  const providerFingerprint = (provider: ProviderStatus, state: FormState): string =>
    JSON.stringify(providerProbeBody(provider, state));
  const providerCarriesCredential = (state: FormState): boolean => state.api_key.trim() !== '';
  /** The card's values were tested successfully and have not changed since. */
  const providerTestedOk = (provider: ProviderStatus, state: FormState): boolean =>
    providerTested[provider.provider] === providerFingerprint(provider, state);
  const providerSaveBlockedByTest = (provider: ProviderStatus, state: FormState): boolean =>
    providerCarriesCredential(state) && !providerTestedOk(provider, state);

  /** The field(s) an empty card would need, named by their own labels (planet needs the pair). */
  const providerMissingFields = (provider: ProviderStatus): string => {
    if (provider.needs_username) {
      return t('settings.providerProbeMissingPair', { key: t('settings.apiKey'), username: t('settings.username') });
    }
    return provider.credential?.kind === 'identifier' ? t('settings.instanceId') : t('settings.apiKey');
  };

  const runProviderProbe = async (provider: ProviderStatus) => {
    if (providerProbing[provider.provider]) return;
    const state = formFor(provider.provider);
    const body = providerProbeBody(provider, state);
    // A half planet pair is sent as typed (the API refuses it with a 422), never silently completed or dropped.
    // An entirely empty card tests the stored credential: the probe is sent without a body, so the server
    // resolves the credential in use through its one chain and says where it came from.
    // Planet's Username is pre-filled with the stored one, so an empty key beside an untouched username is
    // still an empty card (a typed username without its key stays a half pair, sent as typed).
    const usernameTyped = Boolean(body.username) && body.username !== storedUsernameFor(provider.provider);
    const scope: 'typed' | 'stored' = !body.api_key && !usernameTyped ? 'stored' : 'typed';
    setProviderProbing((prev) => ({ ...prev, [provider.provider]: true }));
    setProviderProbeErrors((prev) => ({ ...prev, [provider.provider]: '' }));
    setProviderProbes((prev) => ({ ...prev, [provider.provider]: null }));
    try {
      // a typed card's probe body carries the CARD's values: the user tests what is typed, and testing saves nothing
      const result = scope === 'stored'
        ? await probeProviderCredential(provider.provider)
        : await probeProviderCredential(provider.provider, body);
      setProviderProbes((prev) => ({ ...prev, [provider.provider]: result }));
      setProviderProbeScope((prev) => ({ ...prev, [provider.provider]: scope }));
      setProviderTested((prev) => ({
        ...prev,
        [provider.provider]: scope === 'typed' && result.outcome === 'ok' ? providerFingerprint(provider, state) : '',
      }));
    } catch (err: unknown) {
      setProviderProbeErrors((prev) => ({
        ...prev,
        [provider.provider]: err instanceof Error ? err.message : t('settings.probeFailed'),
      }));
    } finally {
      setProviderProbing((prev) => ({ ...prev, [provider.provider]: false }));
    }
  };

  return {
    providers,
    errors,
    setErrors,
    saving,
    refreshProviders,
    formFor,
    setField,
    save,
    providerProbing,
    providerProbes,
    providerProbeErrors,
    providerProbeScope,
    providerSaveBlockedByTest,
    providerProbeMessage,
    providerMissingFields,
    runProviderProbe,
  };
};

export type SettingsProvidersCtl = ReturnType<typeof useSettingsProviders>;
