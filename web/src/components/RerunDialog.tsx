// SPDX-License-Identifier: Apache-2.0
//
// "Run again with current data": the SAME locations are run on today's sources. The user chooses to update the
// list IN PLACE (the same id, swapped atomically at completion) or to make a COPY (a new list; the original stays
// as it is). The dialog reads as three numbered sections: the data for this run (dataset grid, run-only switch,
// the Global Settings in use and what changed), where the results go, and the cost. The switch only changes this
// run: it re-reads the preview with the switch flag and never writes Settings.

import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { ApiError } from '../api/client';
import { getDatasetProfiles, getRerunPreview, startRerun } from '../api/endpoints';
import { getUploadErrorCopy, isUploadsDisabledError } from '../lib/uploadErrors';
import type {
  ProfileActive,
  RerunAccepted,
  RerunMode,
  RerunPreview,
  RunDatasetRow,
} from '../types/results';
import { getLocale } from '../lib/i18n';
import { formatCostUsd, formatMegabytes } from '../lib/s3Reads';
import { ageOf, day } from '../lib/dataUsed';
import { LATEST_PROFILE } from '../lib/profileSwitch';
import DatasetStatusGrid, { fromForTarget, type DatasetStatusGridRow } from './DatasetStatusGrid';
import RadioOption from './RadioOption';
import RunSetupNotice, { RunListCheckNotice } from './RunSetupNotice';
import { useModalFocus } from '../hooks/useModalFocus';
import '../styles/RerunDialog.css';

interface Props {
  listId: string;
  listName: string;
  onClose: () => void;
  /** Called once the new list's run has started; the dialog then opens the new list (its run is followed there). */
  onStarted?: (accepted: RerunAccepted) => void;
  /** "Add emissions factors": the dialog adds this analysis to the list IN PLACE (no mode choice), and the preview
   *  and cost are those of that pass alone. */
  addAnalyses?: 'ef'[];
}

type StartRerunBody = Parameters<typeof startRerun>[1];

const RerunDialog: React.FC<Props> = ({ listId, listName, onClose, onStarted, addAnalyses }) => {
  const adding = (addAnalyses?.length ?? 0) > 0;
  const { t } = useTranslation('lists');
  const tc = (key: string, opts?: Record<string, unknown>) => t(key, { ns: 'common', ...(opts ?? {}) });
  const navigate = useNavigate();
  const [preview, setPreview] = useState<RerunPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(true);
  const [switchOn, setSwitchOn] = useState(false);
  const [activeProfile, setActiveProfile] = useState<ProfileActive | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rereadError, setRereadError] = useState<string | null>(null);
  const hasLoadedRef = useRef(false);
  const [ack, setAck] = useState(false);
  const [mode, setMode] = useState<RerunMode | null>(adding ? 'in_place' : null);   // no default: the user must choose
  // The carry-over choice, CHECKED by default. It is only offered for a COPY with
  // carried tags (`viz_tags > 0`); with null/0 or an in-place update there is no checkbox and no field sent.
  const [carryViz, setCarryViz] = useState(true);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  // The refusal keeps the exact body of the refused request; the earlier-list retry resends it plus
  // use_list_from, never rebuilding it from live dialog state (such as the live switch).
  const [startRefusal, setStartRefusal] = useState<{
    cause: string | null;
    usedListFrom: string | null;
    body: StartRerunBody;
  } | null>(null);
  // Uploads are disabled in the server config: the translated notice replaces the raw refusal text.
  const [startRefusedByConfig, setStartRefusedByConfig] = useState(false);

  // The load date and as-of date come from the existing profile list read (read only; nothing is written).
  useEffect(() => {
    let active = true;
    void getDatasetProfiles()
      .then((list) => { if (active && list) setActiveProfile(list.active); })
      .catch(() => { /* a failed profile list leaves dates named as not recorded */ });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    setLoadError(null);
    setRereadError(null);
    setPreviewLoading(true);
    const request = adding
      ? getRerunPreview(listId, addAnalyses)
      : switchOn
        ? getRerunPreview(listId, undefined, true)
        : getRerunPreview(listId);
    Promise.resolve(request)
      .then((p) => {
        if (active) {
          setPreview(p);
          hasLoadedRef.current = true;
        }
      })
      .catch((err) => {
        if (active) {
          const message = err instanceof Error ? err.message : String(err);
          if (hasLoadedRef.current) setRereadError(message);
          else {
            setPreview(null);
            setLoadError(message);
          }
        }
      })
      .finally(() => { if (active) setPreviewLoading(false); });
    return () => { active = false; };
  }, [listId, addAnalyses, adding, switchOn]);

  const rowName = (key: string) =>
    t(`settings.datasetName.${key}`, { ns: 'common', defaultValue: key });

  const name = preview?.name ?? listName;
  const rows: RunDatasetRow[] = preview?.dataset_rows ?? [];
  const mainRows = rows.filter((r) => r.group === 'main');
  const efRows = rows.filter((r) => r.group === 'emissions_factor');
  const hasLocal = rows.some((r) => r.from === 'local');
  const unknown = preview ? preview.datasets.filter((d) => d.changed === null || d.changed === undefined) : [];
  const gridRow = (row: RunDatasetRow, group: 'emissions' | null): DatasetStatusGridRow => {
    const source = row.from ? fromForTarget(tc, row.from) : { text: '', billed: false, local: false };
    return {
      key: row.dataset,
      dataset: rowName(row.dataset),
      group,
      now: row.last_date ?? t('rerun.notRecorded'),
      next: row.this_date ?? t('rerun.notRecorded'),
      nextTitle: row.reason === 'not_in_list' ? tc('settings.card.statusNotInManifest') : undefined,
      nextSymbol: row.newer === true ? 'newer' : row.newer === false ? 'same' : undefined,
      from: source.text,
      billed: source.billed,
      local: source.local,
      note: row.last_from === 'local' && row.from !== 'local' ? t('rerun.latest.rowLastLocal') : undefined,
    };
  };
  const gridRows: DatasetStatusGridRow[] = [
    ...mainRows.map((row) => gridRow(row, null)),
    ...efRows.map((row) => gridRow(row, 'emissions')),
  ];
  const newerRows = rows.filter((r) => r.newer === true);
  const allSame = rows.length > 0 && rows.every((r) => r.newer === false);
  const billed = preview ? preview.datasets.filter((d) => d.billed) : [];
  const billedCount = billed.length;
  const willReadList = preview?.will_read_list === true;
  const needsAck = billedCount > 0 || willReadList;
  const carriedTags = preview?.viz_tags ?? 0;
  const showCarry = mode === 'copy' && carriedTags > 0;
  const listCheckCost = preview?.list_check_cost ?? null;
  const updating = previewLoading && preview !== null;
  const stale = preview !== null && (previewLoading || rereadError !== null);
  const showListCheck = willReadList;
  const analysisCost = preview?.estimate
    ? t('rerun.analysisCost', { cost: formatCostUsd(preview.estimate.cost_usd, getLocale()) })
    : t('rerun.analysisCostUnknown');

  const setup = preview?.setup ?? { kind: 'none' as const, name: null };
  const isLatestSetup = setup.kind === 'latest';
  const isLatestName = isLatestSetup || setup.name === LATEST_PROFILE;
  const setupDisplayName = isLatestName ? tc('dataUsed.latestProfile') : (setup.name ?? '');
  const setupMatchesActive = Boolean(setup.name && activeProfile && activeProfile.name === setup.name);
  const setupAsOf = setupMatchesActive && activeProfile?.as_of ? activeProfile.as_of : null;
  const isDated = setup.kind !== 'none' && setup.kind !== 'modified' && setupAsOf !== null;

  const sendRun = async (body: StartRerunBody) => {
    setStarting(true);
    setStartError(null);
    setStartRefusal(null);
    try {
      const accepted = await startRerun(listId, body);
      onStarted?.(accepted);
      // An in-place update follows the SAME list id; a copy follows the new list.
      const target = body.mode === 'in_place' ? listId : accepted.list_id;
      navigate(`/lists/${target}?rerun_job=${encodeURIComponent(accepted.job_id)}`);
    } catch (err) {
      setStartError(err instanceof ApiError ? err.message : String(err));
      setStartRefusedByConfig(isUploadsDisabledError(err));
      if (err instanceof ApiError && err.code === 'RERUN_LIST_CHECK_FAILED') {
        const cause = typeof err.detail?.cause === 'string' ? err.detail.cause : null;
        const usedListFrom = typeof err.detail?.used_list_from === 'string' ? err.detail.used_list_from : null;
        setStartRefusal({ cause, usedListFrom, body });
      }
      setStarting(false);
    }
  };

  const onRun = async () => {
    if (!preview || mode === null || previewLoading || rereadError !== null) return;
    await sendRun({
      acknowledge_cost: needsAck ? ack : false,
      mode,
      ...(showCarry ? { carry_viz_tags: carryViz } : {}),
      ...(adding ? { add_analyses: addAnalyses } : {}),
      ...(switchOn && !isLatestSetup ? { switch_to_latest: true } : {}),
    });
  };

  const onRetryEarlierList = async () => {
    if (!startRefusal?.usedListFrom) return;
    const { body, usedListFrom } = startRefusal;
    await sendRun({ ...body, use_list_from: usedListFrom });
  };

  const toggleSwitch = () => {
    if (previewLoading || isLatestSetup) return;
    setAck(false);
    setStartError(null);
    setStartRefusal(null);
    setRereadError(null);
    setPreviewLoading(true);
    setSwitchOn((v) => !v);
  };

  const listRead = preview && (
    <p data-testid="rerun-list-read">
      {preview.list_checked_at
        ? t('rerun.listCheckedAt', { date: day(preview.list_checked_at) })
        : t('rerun.listNotRead')}
    </p>
  );

  const costBlock = preview ? (
    <>
      {!stale && (billedCount > 0 ? (
        <p data-testid="rerun-billed-count">{t('rerun.billedCount', { count: billedCount })}</p>
      ) : (
        <p data-testid="rerun-no-billing">{t('rerun.noBilling')}</p>
      ))}
      <RunListCheckNotice
        willReadList={showListCheck}
        listCheckCost={listCheckCost}
        showCost={showListCheck}
        showCaption={showListCheck && hasLocal}
        showAck={needsAck}
        localMayBill={preview.local_may_bill === true}
        analysisCost={analysisCost}
        ackChecked={ack}
        onAckChange={setAck}
        ackTestId="rerun-ack"
        costTestId="rerun-list-check-cost"
        captionTestId="rerun-list-check-caption"
        updating={updating}
        hidden={stale && !updating}
      />
      {!stale && billedCount > 0 && (
        <p data-testid="rerun-estimate">
          {preview.estimate
            ? t('rerun.estimate', {
                mb: formatMegabytes(preview.estimate.bytes, getLocale()),
                n: Math.round(preview.estimate.requests).toLocaleString(getLocale()),
                cost: formatCostUsd(preview.estimate.cost_usd, getLocale()),
              })
            : t('rerun.costUnknown')}
        </p>
      )}
      {!stale && preview.local_may_bill === true && (
        <p data-testid="rerun-estimate-known-only">{t('rerun.estimateKnownOnly')}</p>
      )}
    </>
  ) : null;

  const switchDisplayOn = switchOn || isLatestSetup;
  const switchControl = preview ? (
    <button
      type="button"
      className={`rerun-latest-switch ${switchDisplayOn ? 'on' : 'off'}`}
      data-testid="rerun-latest-switch"
      aria-pressed={switchDisplayOn}
      aria-disabled={isLatestSetup ? true : undefined}
      title={isLatestSetup ? t('rerun.latest.lockedTitle') : undefined}
      disabled={!isLatestSetup && previewLoading}
      onClick={toggleSwitch}
    >
      {switchDisplayOn ? <><span aria-hidden="true">✓ </span>{t('runSetup.switchOn')}</> : t('runSetup.switch')}
    </button>
  ) : null;

  const dataSection = preview ? (
    <section className="rerun-section" data-testid="rerun-section-data">
      <h3>{t('rerun.section.data')}</h3>
      {stale ? (
        <>
          {switchControl}
          {rereadError && (
            <p className="rerun-error" role="alert" data-testid="rerun-reread-error">
              {t('rerun.loadFailed', { message: rereadError })}
            </p>
          )}
        </>
      ) : (
      <>
      {!isLatestSetup && (
        <p className="rerun-heading-sentence" data-testid="rerun-latest-heading">{t('rerun.latest.heading')}</p>
      )}
      {listRead}
      {gridRows.length > 0 && (
        <>
          <DatasetStatusGrid
            labels={{
              dataset: t('rerun.latest.colDataset'),
              now: t('rerun.latest.colLastRun'),
              next: t('rerun.latest.colThisRun'),
              from: t('rerun.latest.colFrom'),
            }}
            rows={gridRows}
            groupLabel={t('rerun.latest.groupEf')}
            groupTestId="rerun-dataset-group-ef"
            testIdPrefix="rerun-dataset"
            sameLabel={t('rerun.latest.symSameLastRun')}
          />
          {newerRows.length > 0 ? (
            <p data-testid="rerun-newer-summary">
              {t('rerun.newerSummary', {
                count: newerRows.length,
                datasets: newerRows.map((r) => rowName(r.dataset)).join(', '),
              })}
            </p>
          ) : allSame ? (
            <p data-testid="rerun-same-summary">
              {preview.will_read_list === true && preview.list_checked_at
                ? t('rerun.sameSummary', { date: day(preview.list_checked_at) })
                : t('rerun.sameSummarySettings')}
            </p>
          ) : null}
        </>
      )}
      {hasLocal && <p className="rerun-note" data-testid="rerun-local-note">{t('rerun.latest.localNote')}</p>}
      {switchControl}
      {!isLatestSetup && (
        <p className="rerun-hint" data-testid="rerun-latest-switch-explain">{t('rerun.latest.switchExplain')}</p>
      )}
      <RunSetupNotice setup={preview.setup} active={activeProfile} surface="dialog" switched={switchOn} />
      {isDated && !switchOn && (
        <p className="rerun-hint" data-testid="rerun-dated-keep">{t('rerun.latest.datedKeep', { name: setupDisplayName })}</p>
      )}
      {isDated && switchOn && (
        <p className="rerun-warn" role="note" data-testid="rerun-dated-override">
          {t('rerun.latest.datedOverride', { name: setupDisplayName })}
        </p>
      )}
      {unknown.length > 0 && (
        <p className="rerun-changed" data-testid="rerun-changed-unknown">
          {t('rerun.changedUnknown', { count: unknown.length, name })}
        </p>
      )}
      </>
      )}
    </section>
  ) : null;

  const resultsSection = preview && !adding ? (
    <section className="rerun-section" data-testid="rerun-section-results">
      <h3>{t('rerun.section.results')}</h3>
      <fieldset className="rerun-mode" data-testid="rerun-mode">
        <legend>{t('rerun.modeLegend')}</legend>
        <RadioOption
          id="rerun-mode-in-place"
          name="rerun-mode"
          checked={mode === 'in_place'}
          onChange={() => setMode('in_place')}
          label={t('rerun.modeUpdate')}
          help={t('rerun.modeUpdateHint')}
          testId="rerun-mode-in-place"
          value="in_place"
        />
        <RadioOption
          id="rerun-mode-copy"
          name="rerun-mode"
          checked={mode === 'copy'}
          onChange={() => setMode('copy')}
          label={t('rerun.modeCopy')}
          help={t('rerun.modeCopyHint', { newName: preview.new_name, name })}
          testId="rerun-mode-copy"
          value="copy"
        />
      </fieldset>
      {showCarry && (
        <div className="rerun-carry" data-testid="rerun-carry">
          <p>{t('rerun.carryVizTags', { count: carriedTags })}</p>
          <label className="rerun-ack">
            <input
              type="checkbox"
              checked={carryViz}
              onChange={(e) => setCarryViz(e.target.checked)}
              data-testid="rerun-carry-yes"
            />
            {t('rerun.carryVizTagsYes')}
          </label>
          <p className="rerun-help" data-testid="rerun-carry-help">{t('rerun.carryVizTagsHelp')}</p>
        </div>
      )}
    </section>
  ) : null;

  const costSection = preview && !adding ? (
    <section className="rerun-section rerun-cost" data-testid="rerun-section-cost">
      {(!stale || updating) && <h3>{t('rerun.section.cost')}</h3>}
      {costBlock}
    </section>
  ) : null;

  const addEfContent = preview && adding ? (
    <>
      <RunSetupNotice setup={preview.setup} active={activeProfile} surface="dialog" switched={false} />
      {listRead}
      <div className="rerun-billed" data-testid="rerun-billed">{costBlock}</div>
      <p className="rerun-help" data-testid="rerun-add-note">{t('rerun.addEf.note')}</p>
    </>
  ) : null;

  // Escape is the Cancel button, so it does nothing while the run is starting (Cancel is disabled then).
  const dialogRef = useModalFocus<HTMLDivElement>(() => { if (!starting) onClose(); });

  return (
    <div className="rerun-dialog-backdrop" role="presentation">
      <div ref={dialogRef} tabIndex={-1} className="rerun-dialog" role="dialog" aria-modal="true" aria-labelledby="rerun-dialog-title" data-testid="rerun-dialog">
        <h2 id="rerun-dialog-title">{adding ? t('rerun.addEf.title', { name }) : t('rerun.title', { name })}</h2>
        {loadError ? (
          <p className="rerun-error" role="alert">{t('rerun.loadFailed', { message: loadError })}</p>
        ) : !preview ? (
          <p>{t('rerun.loading')}</p>
        ) : (
          <>
            <p data-testid="rerun-intro">
              {adding
                ? t('rerun.addEf.intro', { name, count: preview.location_count })
                : t('rerun.intro', { name, count: preview.location_count })}
            </p>
            {adding ? addEfContent : (
              <>
                {dataSection}
                {!stale && resultsSection}
                {costSection}
              </>
            )}
          </>
        )}
        {startError && startRefusedByConfig && (
          <p className="rerun-error" role="alert" data-testid="rerun-uploads-disabled">
            {getUploadErrorCopy('UPLOADS_DISABLED').body} {getUploadErrorCopy('UPLOADS_DISABLED').action}
          </p>
        )}
        {startError && !startRefusedByConfig && startRefusal && (
          <div className="rerun-error" role="alert" data-testid="rerun-list-check-refused">
            <p>
              {startRefusal.cause
                ? t('rerun.listCheckFailed', { cause: startRefusal.cause })
                : t('rerun.listCheckFailedNoCause')}
            </p>
            {startRefusal.usedListFrom && (
              <>
                <button
                  type="button"
                  data-testid="rerun-use-earlier-list"
                  onClick={() => void onRetryEarlierList()}
                  disabled={starting}
                >
                  {t('rerun.useEarlierListAge', {
                    date: day(startRefusal.usedListFrom) ?? '',
                    age: ageOf(t, startRefusal.usedListFrom).text,
                  })}
                </button>
                <p className="rerun-hint" data-testid="rerun-use-earlier-list-hint">{t('rerun.useEarlierListHint')}</p>
              </>
            )}
          </div>
        )}
        {startError && !startRefusedByConfig && !startRefusal && <p className="rerun-error" role="alert">{t('rerun.startFailed', { message: startError })}</p>}
        <div className="rerun-actions">
          <button type="button" onClick={onClose} disabled={starting}>{t('rerun.cancel')}</button>
          <button
            type="button"
            className="rerun-confirm"
            data-testid="rerun-confirm"
            onClick={() => void onRun()}
            disabled={!preview || previewLoading || rereadError !== null || starting || mode === null || (needsAck && !ack)}
          >
            {adding
              ? t('rerun.addEf.run')
              : mode === 'in_place'
                ? t('rerun.runUpdate')
                : mode === 'copy'
                  ? t('rerun.runCopy')
                  : t('rerun.run')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default RerunDialog;
