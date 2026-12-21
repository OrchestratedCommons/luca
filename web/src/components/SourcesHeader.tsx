// SPDX-License-Identifier: Apache-2.0
//
// The Dataset sources header:
//   [ Check for updates $ ]  [ Update copies on this computer ]
//   Saved setups: ( … v ) [ Go back to this setup ] [ Save this setup ]     (DatasetProfileBar)
// Check for updates $ is ONE billed WRI-list GET, with the S3 datasets, that refreshes every card's status word and
// says when WRI's list was read and how old it is. Update copies on this computer covers LOCAL COPIES only and never downloads a dataset whose
// copy already has the latest production date / hash: its ONE confirm names every dataset that changes, and every
// one skipped with the reason, before anything runs; only the confirmed downloads start. The page-open check keeps
// its old, no-WRI-list request.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getSourceUpdates, getUpdatePlan, postUpdateAll } from '../api/endpoints';
import type { SourceConfigItem, SourceUpdatePlan, SourceUpdatePlanItem } from '../types/results';
import { cardStatus, datasetName, fmtGb, listReadState } from '../lib/sourceCard';
import { ageOf, day } from '../lib/dataUsed';
import DatasetProfileBar from './DatasetProfileBar';
import SettingsDialog from './SettingsDialog';

type Props = {
  sources: SourceConfigItem[];
  onSourcesChanged: () => Promise<void> | void;
};

const NEWER = new Set(['stale', 'moved']);

const SourcesHeader: React.FC<Props> = ({ sources, onSourcesChanged }) => {
  const { t } = useTranslation('common');
  const [checking, setChecking] = useState(false);
  const [checkNote, setCheckNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [plan, setPlan] = useState<SourceUpdatePlan | null>(null);
  // A plan that could not be read is its own state (could-not-look), never "up to date"
  const [planFailed, setPlanFailed] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; lines: string[] } | null>(null);
  const updateRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const refreshPlan = useCallback(async () => {
    try {
      setPlan(await getUpdatePlan());
      setPlanFailed(false);
    } catch {
      setPlan(null);
      setPlanFailed(true);
    }
  }, []);

  const sourcesKey = JSON.stringify(sources.map((s) => [s.cfg_key, s.source_kind, s.location, s.upstream?.state ?? null, s.manifest_read_at ?? null]));
  const readState = listReadState(sources);
  const listReadDay = readState.kind === 'one' ? day(readState.date) : null;
  const listAge = listReadDay ? ageOf(t, listReadDay) : null;

  // The page-open check: billed only when a local copy exists (the server makes no request otherwise)
  useEffect(() => {
    let cancelled = false;
    getSourceUpdates(true)
      .then(async (res) => { if (!cancelled && res && res.datasets.length > 0) await onSourcesChanged(); })
      .catch(() => { /* the cards keep their recorded state */ });
    return () => { cancelled = true; };
    // Once per page open: the check can be billed, and `onSourcesChanged` is the parent's callback, re-created on
    // its renders, so depending on it would repeat the check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // the plan follows the cards (a check, a wizard confirm or a finished download re-reads them)
  useEffect(() => { void refreshPlan(); }, [sourcesKey, refreshPlan]);

  const checkForUpdates = async () => {
    setChecking(true);
    setCheckNote(null);
    try {
      const res = await getSourceUpdates(true, true, true);
      const readAt = res.list_read_at ?? null;
      const listOk = res.list_ok === true;
      if (!listOk) {
        const cause = t(`settings.upstreamCause.${res.list_failure_cause ?? 'unknown'}`, {
          defaultValue: res.list_failure_cause ?? '',
        });
        setCheckNote({ ok: false, text: t('settings.manifestReadFailed', { cause }) });
      }
      await onSourcesChanged();
      const fresh = await getUpdatePlan().catch(() => null);
      setPlan(fresh);
      setPlanFailed(fresh === null);
      if (listOk) {
        if (fresh === null) {
          setCheckNote({ ok: false, text: t('settings.header.planFailed') });
        } else {
          const newer = fresh.datasets.filter((d) => NEWER.has(d.state));
          const s3Lines = res.datasets
            .filter((d) => d.source_kind === 's3' && NEWER.has(d.state))
            .map((d) => t(d.moves_on_next_run ? 'settings.header.s3MovesOn' : 'settings.header.s3Stays', {
              name: datasetName(t, d.cfg_key),
            }));
          const readDate = day(readAt);
          setCheckNote({
            ok: true,
            text: [
              readDate
                ? t('settings.header.checked', { count: newer.length, date: readDate })
                : t('settings.header.checkedNoDate', { count: newer.length }),
              ...s3Lines,
            ].join(' '),
          });
        }
      }
    } catch (err: unknown) {
      setCheckNote({ ok: false, text: t('settings.probeRefused', { detail: err instanceof Error && err.message ? err.message : String(err) }) });
    } finally {
      setChecking(false);
    }
  };

  const newer = (plan?.datasets ?? []).filter((d) => NEWER.has(d.state));
  const downloads = newer.filter((d) => d.action === 'download');
  const anyCardNewer = sources.some((s) => cardStatus(s, null) === 'newer');
  const anyCardNotChecked = sources.some((s) => cardStatus(s, null) === 'not_checked');
  const disabledReason = planFailed
    ? t('settings.header.planFailed')
    : newer.length > 0 ? '' : anyCardNewer ? t('settings.header.updateAllOnlyCopies')
      : anyCardNotChecked ? t('settings.profiles.scopeCompare')
        : listReadDay
          ? t('settings.header.updateAllNone', { date: listReadDay, age: listAge?.text })
          : t('settings.header.updateAllNoneNoDate');

  const line = (d: SourceUpdatePlanItem): string => {
    const name = datasetName(t, d.cfg_key);
    if (d.action === 'download') return d.bytes > 0 ? t('settings.header.updateDownload', { name, gb: fmtGb(d.bytes) }) : t('settings.header.updateDownloadUnknown', { name });
    if (d.reason === 'same_version_on_disk') return t('settings.header.updateSkipSame', { name });
    if (d.reason === 'download_active') return t('settings.header.updateSkipActive', { name });
    return t('settings.header.updateSkipNoDest', { name });
  };

  const closeConfirm = () => {
    setConfirmOpen(false);
    setAck(false);
    setTimeout(() => updateRef.current?.focus(), 0);
  };

  const runUpdate = async () => {
    if (busy || !ack || downloads.length === 0) return;
    setBusy(true);
    try {
      const out = await postUpdateAll(downloads.map((d) => d.cfg_key));
      const lines = [t('settings.header.updateStarted', { count: out.started.length })];
      for (const [key, code] of Object.entries(out.refused)) {
        lines.push(t('settings.header.updateRefused', { name: datasetName(t, key), reason: t(`settings.header.reason.${code}`, { defaultValue: t('settings.header.reason.other') }) }));
      }
      setResult({ ok: Object.keys(out.refused).length === 0, lines });
      closeConfirm();
      await onSourcesChanged();
      await refreshPlan();
    } catch (err: unknown) {
      const code = err instanceof Error ? err.message : '';
      setResult({ ok: false, lines: [code ? t(`settings.downloadRefused.${code}`, { defaultValue: code }) : t('settings.downloadFailed')] });
      closeConfirm();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-sources-header" data-testid="sources-header">
      <p className="settings-status" data-testid="global-scope">{t('settings.header.globalScope')}</p>
      <div className="settings-sources-header-row">
        <button type="button" className="settings-probe-button" data-testid="check-updates" disabled={checking} onClick={() => void checkForUpdates()}>
          {checking ? t('settings.header.checking') : t('settings.header.checkUpdates')} <span aria-hidden="true" title={t('settings.wizard.billedHidden')}>$</span>
          <span className="visually-hidden"> ({t('settings.wizard.billedHidden')})</span>
        </button>
        <button
          type="button"
          ref={updateRef}
          data-testid="update-all"
          disabled={newer.length === 0}
          aria-describedby={disabledReason ? 'update-all-reason' : undefined}
          onClick={() => { setResult(null); setConfirmOpen(true); }}
        >
          {t('settings.header.updateAll')}
        </button>
        {disabledReason ? <span className="settings-status" id="update-all-reason" data-testid="update-all-reason">{disabledReason}</span> : null}
        <span
          className={`settings-status settings-list-age${listAge?.old ? ' is-old is-amber' : ''}`}
          data-testid="list-read"
          data-old={listAge?.old ? 'true' : undefined}
        >
          {listReadDay
            ? t('settings.header.listReadOn', { date: listReadDay, age: listAge?.text })
            : readState.kind === 'mixed'
              ? t('settings.header.listReadMixed')
              : t('settings.header.listNeverRead')}
        </span>
      </div>
      <p className="settings-status" data-testid="check-updates-help">{t('settings.header.checkHelp')}</p>
      {checkNote ? (
        <p className={checkNote.ok ? 'settings-status' : 'settings-error'} role={checkNote.ok ? 'status' : 'alert'} data-testid="check-updates-note">{checkNote.text}</p>
      ) : null}
      {result ? (
        <div className={result.ok ? 'settings-status' : 'settings-memory-warning'} role="status" data-testid="update-all-result">
          {result.lines.map((l) => <p key={l}>{l}</p>)}
        </div>
      ) : null}
      <DatasetProfileBar sources={sources} onSourcesChanged={onSourcesChanged} />

      {confirmOpen ? (
        <SettingsDialog labelledBy="update-all-title" testId="update-all-dialog" onClose={closeConfirm} headingRef={headingRef}>
          <h2 id="update-all-title" ref={headingRef} tabIndex={-1}>
            {listReadDay && listAge
              ? t('settings.header.updateTitle', { date: listReadDay, age: listAge.text })
              : t('settings.header.updateTitleNoDate')}
          </h2>
          <ul className="settings-update-list" data-testid="update-all-list">
            {newer.map((d) => (
              <li key={d.cfg_key} data-testid={`update-all-item-${d.cfg_key}`} data-action={d.action} data-reason={d.reason ?? ''}>{line(d)}</li>
            ))}
          </ul>
          {downloads.length > 0 ? (
            <>
              <p className="settings-status">{t('settings.header.updateCost')}</p>
              <label className="settings-source-checkbox">
                <input type="checkbox" checked={ack} data-testid="update-all-ack" onChange={(e) => setAck(e.target.checked)} />
                <span>{t('settings.header.updateAck')}</span>
              </label>
            </>
          ) : (
            <p className="settings-status" data-testid="update-all-nothing">{t('settings.header.updateNothing')}</p>
          )}
          <div className="settings-wizard-actions">
            <button type="button" data-testid="update-all-cancel" onClick={closeConfirm}>{t('settings.wizard.cancel')}</button>
            <button
              type="button"
              data-testid="update-all-confirm"
              disabled={busy || !ack || downloads.length === 0}
              aria-describedby={downloads.length > 0 && !ack ? 'update-all-ack-reason' : undefined}
              onClick={() => void runUpdate()}
            >
              {busy ? t('settings.wizard.working') : t('settings.header.updateButton', { count: downloads.length })} <span aria-hidden="true" title={t('settings.wizard.billedHidden')}>$</span>
              <span className="visually-hidden"> ({t('settings.wizard.billedHidden')})</span>
            </button>
          </div>
          {downloads.length > 0 && !ack ? (
            <p className="settings-status" id="update-all-ack-reason">{t('settings.wizard.ackMissing')}</p>
          ) : null}
        </SettingsDialog>
      ) : null}
    </div>
  );
};

export default SourcesHeader;
