// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { useTranslation } from 'react-i18next';

import type { SettingsProvidersCtl } from './useSettingsProviders';

/** The basemap provider credential cards, rendered inside the credentials panel. */
const SettingsProviderCards: React.FC<{ ctl: SettingsProvidersCtl }> = ({ ctl }) => {
  const { t } = useTranslation('common');
  const {
    providers,
    errors,
    saving,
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
  } = ctl;
  return (
    <>
  {providers.map((provider) => {
    const state = formFor(provider.provider);
    const isSaving = Boolean(saving[provider.provider]);
    const probing = Boolean(providerProbing[provider.provider]);
    const probeResult = providerProbes[provider.provider] ?? null;
    // A missing or unknown descriptor falls closed to masked (identifier === null).
    const identifier =
      provider.credential?.kind === 'identifier' ? provider.credential : null;
    // Where the credential in use comes from, in one line (a missing descriptor reads "Not set"
    // only when nothing is configured; a configured provider without one names no tier it cannot know).
    const origin = provider.credential?.source ?? (provider.configured ? null : 'none');
    return (
      <article className="settings-card" key={provider.provider} data-testid={`provider-card-${provider.provider}`}>
        <h2>{t(`settings.credentialName.${provider.provider}`, { defaultValue: provider.provider })}</h2>
        {origin ? (
          <p className="settings-status" data-testid={`credential-in-use-${provider.provider}`} data-origin={origin}>
            {t('settings.credentialInUseLine', { origin: t(`settings.credentialOriginName.${origin}`) })}
          </p>
        ) : null}
        {/* A configured-but-dark identifier (kind=identifier and source=store and disabled_reason
            present at once) renders the reason the API already sends; the card is never blank. */}
        {provider.configured && identifier?.disabled_reason ? (
          <p className="settings-status">
            <span className="settings-disabled-reason">{identifier.disabled_reason}</span>
          </p>
        ) : null}
        {provider.configured && !provider.username_configured ? (
          <p className="settings-status">{t('settings.usernameRequired')}</p>
        ) : null}
        {/* A username provider (planet) shows its Username first: plain text, pre-filled with the
            username the store holds; the key follows. */}
        {provider.needs_username ? (
          <label>
            {t('settings.username')}
            <input
              type="text"
              value={state.username}
              onChange={(e) => setField(provider.provider, { username: e.target.value })}
            />
          </label>
        ) : null}
        {/* An identifier (cdse) is edited as "Instance ID": unmasked, pre-filled with the stored value,
            validated as a shape; an authenticator (planet, google) stays a masked "API key" whose field is
            always empty (never the value, never dots standing for it; a one-word status says whether one
            is set). */}
        <label>
          {identifier ? t('settings.instanceId') : t('settings.apiKey')}
          <input
            type={identifier ? 'text' : 'password'}
            value={state.api_key}
            onChange={(e) => setField(provider.provider, { api_key: e.target.value })}
          />
        </label>
        {/* The Instance ID is the WHOLE CDSE credential: no Copernicus login is involved, and saying so here is what
            stops a user typing a username and password that the provider never asks for. No new field. */}
        {identifier ? (
          <p className="settings-status" data-testid={`credential-instance-id-help-${provider.provider}`}>
            {t('settings.instanceIdHelp')}
          </p>
        ) : null}
        {!identifier ? (
          <p className="settings-status" data-testid={`credential-secret-status-${provider.provider}`}>
            {provider.configured ? t('settings.savedIndicator') : t('settings.notSavedIndicator')}
          </p>
        ) : null}
        {/* Two-button model: Test connection probes the card's values and saves nothing; Save is
            the only writer, and only after a successful test of those values. */}
        <button
          className="settings-probe-button"
          disabled={probing || isSaving}
          onClick={() => runProviderProbe(provider)}
        >
          {t('settings.testConnection')}
        </button>
        <button
          disabled={isSaving || providerSaveBlockedByTest(provider, state)}
          onClick={() => save(provider)}
          title={providerSaveBlockedByTest(provider, state) ? t('settings.saveNeedsTest') : undefined}
        >
          {t('settings.save')}
        </button>
        {providerProbeErrors[provider.provider] ? (
          <p className="settings-error">{providerProbeErrors[provider.provider]}</p>
        ) : null}
        {probeResult ? (
          <p
            className={`settings-probe-result ${probeResult.outcome === 'ok' ? 'is-ok' : 'is-error'}`}
            data-testid={`provider-probe-result-${provider.provider}`}
            data-outcome={probeResult.outcome}
            data-scope={providerProbeScope[provider.provider] ?? 'typed'}
          >
            {providerProbeScope[provider.provider] === 'stored' && probeResult.outcome === 'not_configured'
              ? t('settings.providerProbeNothingToTest', { missing: providerMissingFields(provider) })
              : probeResult.outcome === 'ok'
                ? t('settings.connectionOk', { detail: providerProbeMessage(probeResult) })
                : t('settings.connectionFailed', { reason: providerProbeMessage(probeResult) })}
            {providerProbeScope[provider.provider] === 'stored' && probeResult.credential_origin !== 'none'
              && probeResult.credential_origin !== 'form' ? (
                <>
                  {' '}
                  <span data-testid={`provider-probe-origin-${provider.provider}`}>
                    {t('settings.providerProbeTestedStored', {
                      origin: t(`settings.credentialOriginName.${probeResult.credential_origin}`),
                    })}
                  </span>
                </>
              ) : null}
          </p>
        ) : null}
        {providerSaveBlockedByTest(provider, state) ? (
          <p className="settings-status settings-save-needs-test">{t('settings.saveNeedsTest')}</p>
        ) : null}
        {errors[provider.provider] ? (
          <p className="settings-error">{errors[provider.provider]}</p>
        ) : null}
      </article>
    );
  })}
    </>
  );
};

export default SettingsProviderCards;
