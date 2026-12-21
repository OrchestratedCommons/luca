// SPDX-License-Identifier: Apache-2.0

import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { SourceKind } from '../types/results';
import { enumLabel } from '../lib/driverDisplay';
import DirectoryPicker from './DirectoryPicker';
import { CLI_BUCKET_CHECK, CLI_STS_CHECK, locationOf, locationProblem } from './settingsForm';
import type { SettingsSourcesCtl } from './useSettingsSources';

/** The one Advanced drawer of the Dataset sources section. */
const SettingsAdvancedSources: React.FC<{ ctl: SettingsSourcesCtl }> = ({ ctl }) => {
  const { t } = useTranslation('common');
  const {
    sources,
    sourceFormFor,
    setSourceField,
    sourceSaving,
    sourceErrors,
    sourceProbes,
    setSourceProbes,
    sourceProbing,
    sourceProbeErrors,
    setSourceProbeErrors,
    sourceSaved,
    manifestBusy,
    manifestNotes,
    probeMessage,
    runProbe,
    readManifestFor,
    saveSource,
  } = ctl;
  const [advancedOpen, setAdvancedOpen] = useState(false);
  return (
    <div className="settings-advanced" data-testid="sources-advanced">
      <button
        type="button"
        className="settings-advanced-toggle"
        aria-expanded={advancedOpen}
        aria-controls="sources-advanced-body"
        data-testid="sources-advanced-toggle"
        onClick={() => setAdvancedOpen((v) => !v)}
      >
        {t('settings.wizard.advanced')}
      </button>
      {advancedOpen ? (
        <div id="sources-advanced-body" data-testid="sources-advanced-body">
          {/* The requester-pays cost and privacy disclosure and the two cost markers appear once (not per
              row), whenever any row carries a billed control */}
          {sources.some((src) => sourceFormFor(src).source_kind === 's3' || (src.upstream && src.upstream.state !== 'unknown_origin')) ? (
            <div className="settings-disclosure settings-cost-legend" data-testid="source-cost-disclosure">
              {/* the same two bullets as the wizard, and the legend for the two $ markers the Advanced
                  rows carry */}
              <h3>{t('settings.wizard.costDetails')}</h3>
              <ul>
                <li className="settings-source-warning">{t('settings.wizard.costPay')}</li>
                <li className="settings-source-warning">{t('settings.wizard.costPrivacy')}</li>
              </ul>
              <p className="settings-status" data-testid="cost-legend-dollar">{t('settings.costLegendOnButton')}</p>
              <p className="settings-status" data-testid="cost-legend-per-analysis">{t('settings.costLegendEachAnalysis')}</p>
            </div>
          ) : null}
          <div className="settings-sources-grid">
            {sources.map((source) => {
              const state = sourceFormFor(source);
              const location = locationOf(state);
              const isSaving = Boolean(sourceSaving[source.cfg_key]);
              const disableSave = isSaving || state.source_kind === 'https';
              const probing = Boolean(sourceProbing[source.cfg_key]);
              const probeResult = sourceProbes[source.cfg_key] ?? null;
              const manifestNote = manifestNotes[source.cfg_key];
              // a location of the wrong shape for its kind is refused at the field, before any request
              const shapeProblem = location.trim() && locationProblem(state)?.includes('WrongShape') ? locationProblem(state) : null;
              const otherKind: SourceKind = state.source_kind === 's3' ? 'local' : 's3';
              const otherKept = state.locations[otherKind] ?? '';
              const key = source.cfg_key;
              return (
                <article className="settings-card settings-source-card" key={key} data-testid={`advanced-row-${key}`}>
                  <h3>{key}</h3>

                  {/* The https option is not offered for now (a persisted https source, if any, still
                      shows its own row so the select never lies about the stored value). */}
                  <label>
                    {t('settings.sourceKind')}
                    <select
                      value={state.source_kind}
                      aria-describedby={`source-kind-note-${key}`}
                      data-testid={`source-kind-${key}`}
                      onChange={(e) => {
                        const nextKind = e.target.value as SourceKind;
                        // nothing typed is carried across: each kind keeps its own location draft
                        setSourceField(source, {
                          source_kind: nextKind,
                          requester_pays: nextKind === 's3' ? state.requester_pays : false,
                        });
                        setSourceProbeErrors((prev) => ({ ...prev, [key]: '' }));
                        setSourceProbes((prev) => ({ ...prev, [key]: null }));
                      }}
                    >
                      <option value="local">{enumLabel(t, 'sourceKind', 'local')}</option>
                      <option value="s3">{enumLabel(t, 'sourceKind', 's3')}</option>
                      {state.source_kind === 'https' ? (
                        <option value="https" disabled>
                          {enumLabel(t, 'sourceKind', 'https')}
                        </option>
                      ) : null}
                    </select>
                  </label>
                  <p className="settings-status" id={`source-kind-note-${key}`}>{t('settings.sourceKindNote')}</p>

                  {state.source_kind === 'https' ? (
                    <p className="settings-source-warning">{t('settings.httpsUnsupportedReason')}</p>
                  ) : null}

                  {/* The Location field changes meaning with the kind: a folder on this machine for Local path;
                      the bucket + prefix (the store root) for S3. Each kind has its own draft. */}
                  {state.source_kind === 'local' ? (
                    <DirectoryPicker
                      value={location}
                      onChange={(path) => setSourceField(source, { locations: { ...state.locations, local: path } })}
                      label={t('settings.location')}
                      helper={`${t('settings.sourceFolderLabel')}: ${t('settings.sourceFolderHelper')}`}
                      testId={`source-folder-${key}`}
                      annotateOutsideRoots
                    />
                  ) : (
                    <>
                      <label>
                        {t('settings.location')}
                        <input
                          type="text"
                          data-testid={`source-location-${key}`}
                          value={location}
                          onChange={(e) => setSourceField(source, { locations: { ...state.locations, [state.source_kind]: e.target.value } })}
                        />
                      </label>
                      {state.source_kind === 's3' ? (
                        <p className="settings-status" data-testid={`source-bucket-helper-${key}`}>
                          {t('settings.sourceBucketLabel')}: {t('settings.sourceBucketHelper')}
                        </p>
                      ) : null}
                    </>
                  )}
                  {shapeProblem ? (
                    <p className="settings-error" role="alert" data-testid={`source-location-shape-${key}`}>{t(shapeProblem)}</p>
                  ) : null}
                  {otherKept.trim() && state.source_kind !== 'https' ? (
                    <p className="settings-status" data-testid={`source-other-kind-kept-${key}`}>
                      {t('settings.otherKindKept', { kind: enumLabel(t, 'sourceKind', otherKind), value: otherKept })}
                    </p>
                  ) : null}

                  <p className="settings-status" data-testid={`source-location-origin-${key}`}>
                    {t('settings.locationOriginLabel')}: {t(`settings.locationOrigin.${source.location_origin}`)}
                  </p>
                  <p className="settings-status" data-testid={`source-credential-origin-${key}`}>
                    {t('settings.credentialOriginLabel')}: {t(`settings.credentialOrigin.${source.credential_origin}`)}
                  </p>

                  {state.source_kind === 's3' ? (
                    <>
                      {/* the S3 location comes from the WRI manifest entry: one billed GET */}
                      <div className="settings-manifest-path">
                        <button
                          type="button"
                          className="settings-probe-button"
                          data-testid={`use-manifest-path-${key}`}
                          disabled={Boolean(manifestBusy[key]) || !state.requester_pays || !(source.manifest_entry_name || source.published_location)}
                          aria-describedby={`use-manifest-path-note-${key}`}
                          onClick={() => void readManifestFor(source)}
                        >
                          {t('settings.useManifestPath')}
                          {source.manifest_entry_name ? (
                            <>
                              {' '}<span aria-hidden="true" title={t('settings.wizard.billedHidden')}>$</span>
                              <span className="visually-hidden"> ({t('settings.wizard.billedHidden')})</span>
                            </>
                          ) : null}
                        </button>
                        <p className="settings-status" id={`use-manifest-path-note-${key}`}>
                          {!source.manifest_entry_name ? (!source.published_location ? t('settings.wizard.notInManifest') : state.requester_pays ? t('settings.wizard.optionAPublished') : t('settings.useManifestPathNeedsRp')) : state.requester_pays ? t('settings.useManifestPathNote') : t('settings.useManifestPathNeedsRp')}
                        </p>
                        {manifestNote && manifestNote.text ? (
                          <p
                            className={manifestNote.ok ? 'settings-status' : 'settings-error'}
                            role={manifestNote.ok ? 'status' : 'alert'}
                            data-testid={`manifest-note-${key}`}
                          >
                            {manifestNote.text}
                          </p>
                        ) : null}
                      </div>
                      <p className="settings-status" data-testid={`source-region-${key}`}>
                        {t('settings.regionLine', { region: source.region || t('settings.regionUnknown') })}
                      </p>

                      <label className="settings-source-checkbox">
                        <input
                          type="checkbox"
                          checked={state.requester_pays}
                          data-testid={`source-requester-pays-${key}`}
                          onChange={(e) => setSourceField(source, { requester_pays: e.target.checked })}
                        />
                        <span>{t('settings.requesterPays')}</span>
                      </label>

                      {/* This store with the credential in use (a billed listing); the row's values, never saved */}
                      <button
                        className="settings-probe-button"
                        data-testid={`test-connection-${key}`}
                        disabled={probing || isSaving}
                        aria-describedby={`test-connection-note-${key}`}
                        onClick={() => runProbe(source)}
                      >
                        {t('settings.testConnection')}
                      </button>
                      <p className="settings-status" id={`test-connection-note-${key}`}>
                        <span aria-hidden="true">$ </span>{t('settings.testConnectionNote')}
                      </p>
                      {sourceProbeErrors[key] ? (
                        <p className="settings-error" role="alert" data-testid={`probe-error-${key}`}>{sourceProbeErrors[key]}</p>
                      ) : null}
                      {probeResult ? (
                        <div
                          className={`settings-probe-result ${probeResult.outcome === 'ok' ? 'is-ok' : 'is-error'}`}
                          data-testid={`probe-result-${key}`}
                          data-outcome={probeResult.outcome}
                        >
                          <p>
                            {probeResult.outcome === 'ok'
                              ? t('settings.connectionOk', { detail: probeMessage(probeResult) })
                              : t('settings.connectionFailed', { reason: probeMessage(probeResult) })}
                          </p>
                          {/* the exact URI, the region, whether requester-pays was sent, the AWS code */}
                          <p className="settings-status" data-testid={`probe-detail-${key}`}>
                            {t('settings.probeDetail', {
                              uri: probeResult.probed_uri || location,
                              region: probeResult.region || t('settings.regionUnknown'),
                              payer: probeResult.request_payer_sent ? t('settings.probePayerSent') : t('settings.probePayerNotSent'),
                              code: probeResult.aws_error_code || '—',
                            })}
                          </p>
                          <p className="settings-status">{t('settings.probeInstrument')}</p>
                        </div>
                      ) : null}
                      <details className="settings-cli-check" data-testid={`cli-check-${key}`}>
                        <summary>{t('settings.cliCheckTitle')}</summary>
                        <code>{CLI_STS_CHECK}</code>
                        <code>{CLI_BUCKET_CHECK}</code>
                        <p className="settings-status">{t('settings.cliCheckNote')}</p>
                      </details>
                    </>
                  ) : null}

                  <button disabled={disableSave} data-testid={`save-source-${key}`} onClick={() => saveSource(source)} aria-describedby={state.source_kind === 's3' ? `save-source-note-${key}` : undefined}>
                    {t('settings.saveSource')}
                  </button>
                  {state.source_kind === 's3' ? (
                    <p className="settings-status" id={`save-source-note-${key}`} data-testid={`save-source-per-analysis-${key}`}>
                      <span aria-hidden="true">$ </span>{t('settings.saveSourcePerAnalysisNote')}
                    </p>
                  ) : null}
                  {sourceSaved[key] ? (
                    <p className="settings-probe-result is-ok settings-source-saved" data-testid={`source-saved-${key}`}>
                      {t('settings.sourceSaved')}
                    </p>
                  ) : null}
                  {sourceErrors[key] ? (
                    <p className="settings-error">{sourceErrors[key]}</p>
                  ) : null}
                </article>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
};

export default SettingsAdvancedSources;
