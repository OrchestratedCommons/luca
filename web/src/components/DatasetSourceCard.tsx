// SPDX-License-Identifier: Apache-2.0
//
// One collapsed dataset card: the friendly name (its description is the tooltip, and a visible third line while the
// dataset is not set up), one `Using: …` line, the honest status word (its full currency sentence as tooltip and
// visually-hidden text) and one button, Change. No `$`, no paths, no fields: everything else lives in the wizard or
// the Advanced drawer. While a download runs the card carries a temporary third line with Pause / Resume / Stop:
// Stop asks first, warning that the partial copy is discarded and the next download starts over.

import { forwardRef, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getSourceDownload, sourceDownloadAction } from '../api/endpoints';
import type { SourceConfigItem, SourceDownloadJob } from '../types/results';
import {
  ACTIVE_JOB_STATES,
  INCOMPLETE_JOB_STATES,
  cardStatus,
  statusWord,
  currencySentence,
  datasetAbout,
  datasetName,
  fmtGb,
  isConfigured,
  seeVersions,
  usedByLine,
  usingLine,
} from '../lib/sourceCard';
import { day } from '../lib/dataUsed';
import SettingsDialog from './SettingsDialog';

type Props = {
  source: SourceConfigItem;
  onChange: () => void;
  onSourcesChanged: () => Promise<void> | void;
  /** reports the latest download job, so the wizard can open read-only while one runs */
  onJob?: (key: string, job: SourceDownloadJob | null) => void;
  pollMs?: number;
  /** the page's one saved WRI-list read time, shared with the header so both show the same date */
  listReadAt?: string | null;
  /** whether the applied Global Settings is the built-in Latest setup */
  latestApplied?: boolean;
};

const DatasetSourceCard = forwardRef<HTMLButtonElement, Props>(({ source, onChange, onSourcesChanged, onJob, pollMs = 2000, listReadAt, latestApplied = false }, changeRef) => {
  const { t } = useTranslation('common');
  const key = source.cfg_key;
  const [job, setJob] = useState<SourceDownloadJob | null>(null);
  const [jobError, setJobError] = useState('');
  const [stopAsk, setStopAsk] = useState(false);
  const stopRef = useRef<HTMLButtonElement>(null);
  const stopHeadingRef = useRef<HTMLHeadingElement>(null);
  const completed = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshJob = async () => {
    try {
      const latest = await getSourceDownload(key);
      setJob(latest);
      onJob?.(key, latest);
      if (latest && latest.state === 'done' && completed.current !== latest.job_id) {
        completed.current = latest.job_id;
        if (source.source_kind !== 'local') await onSourcesChanged();
      }
      if (latest && ACTIVE_JOB_STATES.has(latest.state)) timer.current = setTimeout(() => void refreshJob(), pollMs);
    } catch {
      /* the card keeps its last known state */
    }
  };

  useEffect(() => {
    void refreshJob();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
    // `refreshJob` is re-created on every render; the poll restarts only when the source itself changes (its key,
    // kind or location), never on an unrelated re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, source.source_kind, source.location]);

  const action = async (name: 'pause' | 'resume' | 'cancel') => {
    if (!job) return;
    setJobError('');
    try {
      const next = await sourceDownloadAction(key, job.job_id, name);
      setJob(next);
      onJob?.(key, next);
      if (ACTIVE_JOB_STATES.has(next.state)) timer.current = setTimeout(() => void refreshJob(), pollMs);
    } catch (err: unknown) {
      const code = err instanceof Error ? err.message : '';
      setJobError(code ? t(`settings.downloadRefused.${code}`, { defaultValue: code }) : t('settings.downloadFailed'));
    }
  };

  const name = datasetName(t, key);
  const about = datasetAbout(t, key);
  const usedBy = usedByLine(t, key);
  const status = cardStatus(source, job);
  const word = statusWord(t, source, job, listReadAt, latestApplied);
  const sentence = currencySentence(t, source);
  const editionDate = day(source.edition_date);
  const jobActive = Boolean(job && ACTIVE_JOB_STATES.has(job.state) && source.source_kind === 's3');
  const jobIncomplete = Boolean(job && INCOMPLETE_JOB_STATES.has(job.state) && source.source_kind === 's3');

  return (
    <article className="settings-card settings-source-card is-collapsed" data-testid={`source-card-${key}`} aria-labelledby={`source-card-name-${key}`}>
      <h3 id={`source-card-name-${key}`} title={about || undefined} data-testid={`source-card-name-${key}`}>{name}</h3>
      <p className="settings-source-using" data-testid={`source-using-${key}`}>{usingLine(t, source, job)}</p>
      {editionDate ? (
        <p className="settings-status" data-testid={`source-edition-${key}`}>{t('settings.card.edition', { date: editionDate })}</p>
      ) : null}
      {usedBy ? <p className="settings-status" data-testid={`source-used-by-${key}`}>{usedBy}</p> : null}
      {!isConfigured(source) && about ? (
        <p className="settings-status" data-testid={`source-about-${key}`}>{about}</p>
      ) : null}
      <div className="settings-source-card-row">
        {status ? (
          <span
            className={`settings-source-status-word is-${status}`}
            data-testid={`source-status-word-${key}`}
            data-status={status}
            data-state={source.upstream?.state ?? 'none'}
            title={sentence || undefined}
          >
            {word}
          </span>
        ) : null}
        {sentence ? (
          <span className="visually-hidden" data-testid={`source-currency-${key}`} data-state={source.upstream?.state}>
            {sentence}
          </span>
        ) : null}
        <button
          type="button"
          ref={changeRef}
          className="settings-source-change"
          data-testid={`source-change-${key}`}
          aria-label={`${t('settings.card.change')} — ${name}`}
          onClick={onChange}
        >
          {t('settings.card.change')}
        </button>
        <button
          type="button"
          className="settings-source-change"
          data-testid={`source-see-versions-${key}`}
          aria-label={`${t('settings.card.seeVersions')} — ${name}`}
          onClick={() => seeVersions(key)}
        >
          {t('settings.card.seeVersions')}
        </button>
      </div>
      {job && (jobActive || jobIncomplete) ? (
        <div className="settings-download-job" data-testid={`download-job-${key}`} data-state={job.state}>
          {jobActive ? (
            <progress
              max={job.bytes_total || 1}
              value={job.bytes_done}
              aria-label={t('settings.card.statusDownloading')}
              aria-valuetext={`${fmtGb(job.bytes_done)} / ${fmtGb(job.bytes_total)} GB`}
              data-testid={`download-progress-${key}`}
            />
          ) : (
            <p className="settings-memory-warning" role="status" data-testid={`download-incomplete-${key}`}>
              {t('settings.downloadIncomplete', {
                reason: t(`settings.downloadIncompleteReason.${job.state}`),
                done: fmtGb(job.bytes_done),
                total: fmtGb(job.bytes_total),
                filesDone: job.files_done,
                filesTotal: job.files_total,
              })}
            </p>
          )}
          <div className="settings-dirpicker-actions">
            {job.state === 'queued' || job.state === 'running' ? (
              <button type="button" data-testid={`download-pause-${key}`} onClick={() => void action('pause')}>{t('settings.downloadPause')}</button>
            ) : null}
            {jobIncomplete ? (
              <button type="button" data-testid={`download-resume-${key}`} onClick={() => void action('resume')}>{t('settings.downloadResume')}</button>
            ) : null}
            {job.state !== 'cancelling' ? (
              <button type="button" ref={stopRef} data-testid={`download-stop-${key}`} onClick={() => setStopAsk(true)}>{t('settings.card.stop')}</button>
            ) : null}
          </div>
        </div>
      ) : null}
      {jobError ? <p className="settings-error" role="alert" data-testid={`download-error-${key}`}>{jobError}</p> : null}
      {stopAsk ? (
        <SettingsDialog
          role="alertdialog"
          labelledBy={`download-stop-title-${key}`}
          testId={`download-stop-dialog-${key}`}
          headingRef={stopHeadingRef}
          onClose={() => { setStopAsk(false); setTimeout(() => stopRef.current?.focus(), 0); }}
        >
          <h2 id={`download-stop-title-${key}`} ref={stopHeadingRef} tabIndex={-1}>{t('settings.card.stopTitle')}</h2>
          <p className="settings-source-warning" data-testid={`download-stop-warning-${key}`}>{t('settings.card.stopWarning')}</p>
          <div className="settings-wizard-actions">
            <button type="button" data-testid={`download-stop-keep-${key}`} onClick={() => { setStopAsk(false); setTimeout(() => stopRef.current?.focus(), 0); }}>
              {t('settings.card.stopKeep')}
            </button>
            <button type="button" data-testid={`download-stop-confirm-${key}`} onClick={() => { setStopAsk(false); void action('cancel'); }}>
              {t('settings.card.stopConfirm')}
            </button>
          </div>
        </SettingsDialog>
      ) : null}
    </article>
  );
});
DatasetSourceCard.displayName = 'DatasetSourceCard';

export default DatasetSourceCard;
