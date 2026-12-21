// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { SourceConfigItem, SourceDownloadJob } from '../types/results';
import { getDatasetProfiles } from '../api/endpoints';
import { useSharedS3Check } from '../lib/sharedS3Check';
import { ACTIVE_JOB_STATES, listReadState } from '../lib/sourceCard';
import CredentialsPanel from './CredentialsPanel';
import DatasetSourceCard from './DatasetSourceCard';
import SettingsAdvancedSources from './SettingsAdvancedSources';
import SettingsCsvFormat from './SettingsCsvFormat';
import SettingsLocalData from './SettingsLocalData';
import SettingsMemory from './SettingsMemory';
import SettingsProviderCards from './SettingsProviderCards';
import SourcesHeader from './SourcesHeader';
import SourceWizard from './SourceWizard';
import { useSettingsProviders } from './useSettingsProviders';
import { useSettingsSources } from './useSettingsSources';
import '../styles/Settings.css';
import DataPrivacyNotice from './DataPrivacyNotice';

const Settings: React.FC = () => {
  const { t } = useTranslation('common');
  // bumped after every re-read of the cards, so the Credentials panel re-reads the origins too
  const [credentialsTick, setCredentialsTick] = useState(0);
  const providerCtl = useSettingsProviders(setCredentialsTick);
  const sourceCtl = useSettingsSources(setCredentialsTick);
  const { errors, setErrors, refreshProviders } = providerCtl;
  const { sources, sourcesState, refreshSources } = sourceCtl;

  const refresh = async () => {
    await Promise.all([refreshProviders(), refreshSources()]);
  };

  useEffect(() => {
    refresh().catch(() => {
      setErrors((prev) => ({ ...prev, _global: t('settings.loadFailed') }));
    });
  }, [t]);

  // ── collapsed cards, the per-dataset wizard, one Advanced drawer ───────────────────────────
  const [wizardKey, setWizardKey] = useState<string | null>(null);
  // one check of the shared AWS key per page load, reused by every wizard (re-run only on a credential change)
  const s3Check = useSharedS3Check();
  const [jobs, setJobs] = useState<Record<string, SourceDownloadJob | null>>({});
  const changeRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const closeWizard = () => {
    const key = wizardKey;
    setWizardKey(null);
    // focus returns to the card's Change button
    if (key) setTimeout(() => changeRefs.current[key]?.focus(), 0);
  };
  const onJob = (key: string, job: SourceDownloadJob | null) => setJobs((prev) => (prev[key] === job ? prev : { ...prev, [key]: job }));

  // the six core datasets, then the emissions-factor ones under their own heading (the server sets `group`)
  const [latestApplied, setLatestApplied] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const list = await getDatasetProfiles();
        if (!cancelled) setLatestApplied(list?.state === 'applied' && list?.active?.name === '__latest__');
      } catch {
        if (!cancelled) setLatestApplied(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [sources]);
  const readState = listReadState(sources);
  // equal cards share the header date; mixed cards each keep their own; none means every word stays undated
  const listReadAt = readState.kind === 'one' ? readState.date : readState.kind === 'mixed' ? undefined : null;
  const coreSources = sources.filter((s) => s.group !== 'emissions');
  const emissionsSources = sources.filter((s) => s.group === 'emissions');
  const sourceCard = (source: SourceConfigItem) => (
    <DatasetSourceCard
      key={source.cfg_key}
      ref={(el) => { changeRefs.current[source.cfg_key] = el; }}
      source={source}
      onChange={() => setWizardKey(source.cfg_key)}
      onSourcesChanged={refreshSources}
      onJob={onJob}
      listReadAt={listReadAt}
      latestApplied={latestApplied}
    />
  );

  return (
    <section className="settings-page">
      <h1>{t('page.settingsTitle')}</h1>
      {errors._global ? <p className="settings-error">{errors._global}</p> : null}
      <CredentialsPanel
        reloadKey={credentialsTick}
        onChanged={(credential) => {
          // the shared AWS key check runs again only when that credential changed
          if (!credential || credential === 'dataset_source_s3') s3Check.recheck();
          refresh().catch(() => setErrors((prev) => ({ ...prev, _global: t('settings.loadFailed') })));
        }}
        onS3Checked={s3Check.record}
      >
        <SettingsProviderCards ctl={providerCtl} />
      </CredentialsPanel>

      <section className="settings-sources" data-testid="settings-section-sources">
        <h2>{t('settings.sourcesTitle')}</h2>
        <DataPrivacyNotice />
        {/* the header: Check for updates $ / Update all to latest and the saved setups (Save this setup
            holds the as-of date); the page-open update check lives there too */}
        <SourcesHeader sources={sources} onSourcesChanged={refreshSources} />
        {/* six collapsed cards (2 lines + Change; the description as a third line until a dataset is set
            up), the per-dataset wizard behind Change, and one collapsed Advanced drawer below. */}
        {sourcesState === 'loading' ? (
          <p className="settings-status settings-source-skeleton" data-testid="sources-loading">{t('settings.card.loading')}</p>
        ) : null}
        {sourcesState === 'error' ? (
          <p className="settings-error" role="alert" data-testid="sources-load-error">
            {t('settings.card.loadError')}{' '}
            <button type="button" data-testid="sources-retry" onClick={() => { void refreshSources().catch(() => undefined); }}>
              {t('settings.card.retry')}
            </button>
          </p>
        ) : null}
        <div className="settings-sources-grid" data-testid="source-cards">{coreSources.map(sourceCard)}</div>
        {emissionsSources.length > 0 ? (
          <>
            <h3 data-testid="source-group-emissions">{t('settings.sourcesEmissionsTitle')}</h3>
            <div className="settings-sources-grid" data-testid="source-cards-emissions">{emissionsSources.map(sourceCard)}</div>
          </>
        ) : null}
        {wizardKey && sources.some((s) => s.cfg_key === wizardKey) ? (
          <SourceWizard
            key={wizardKey}
            source={sources.find((s) => s.cfg_key === wizardKey) as SourceConfigItem}
            downloadRunning={Boolean(jobs[wizardKey] && ACTIVE_JOB_STATES.has((jobs[wizardKey] as SourceDownloadJob).state))}
            onClose={closeWizard}
            onDone={refreshSources}
            s3Check={s3Check}
          />
        ) : null}

        {/* One Advanced drawer per page: the escape hatch for what the wizard cannot express. Its rows are not in the
            DOM until it is opened; the wizard never writes through it. */}
        <SettingsAdvancedSources ctl={sourceCtl} />
      </section>
      {/* Local data sits between Dataset sources and Memory: it is the storage side of the sources
          above, and Memory is a separate machine-resource concern. */}
      <SettingsLocalData />
      {/* The CSV dialect every download asks for: a file-format preference, so it sits beside the storage and machine
          sections rather than inside a dataset card. */}
      <SettingsCsvFormat />
      <SettingsMemory />
    </section>
  );
};

export default Settings;
