// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../lib/i18n';
import { useParams, useSearchParams } from 'react-router-dom';
import { getAlerts, getLists, getUploadJobStatus } from '../api/endpoints';
import { ListMeta, AlertsWindowMeta } from '../types/results';
import { Loading, EmptyState, ErrorPanel } from './StateViews';
import PostTab from './PostTab';
import AlertsTab from './AlertsTab';
import EfTab from './EfTab';
import { useShowEudrBadge } from '../lib/meta';
import { getLossYears } from '../lib/lossConfig';
import { getPostTclRange } from '../lib/dateRangePresets';
import { getLocale } from '../lib/i18n';
import { isListIncomplete, listCompletenessDisplay } from '../lib/completeness';
import { dataUsedLines, dataUsedSummary } from '../lib/dataUsed';
import { formatCostUsd, formatMegabytes } from '../lib/s3Reads';
import RerunDialog from './RerunDialog';
import '../styles/ResultsShell.css';

const RERUN_POLL_MS = 2000;

// Every job state that is still in flight (mirrors the backend's jobstore.ACTIVE_STATES).
// Any other state is terminal: the poll stops and the list is re-read, so a discarded/interrupted/expired job can
// never leave the page showing "k of N" forever.
const JOB_IN_FLIGHT_STATES = new Set([
  'queued', 'parsing', 'awaiting_window', 'analysing', 'awaiting_commit', 'registering',
  'committing', 'partial_committing', 'discarding',
]);

/** A run's elapsed time, floored to whole seconds: `S s`, then `M min S s`, then `H h M min` (seconds
 *  dropped). The figure is derived from the two stored timestamps only, never from a client-side stopwatch. */
export function formatRunElapsed(totalSeconds: number): string {
  if (totalSeconds < 60) return `${totalSeconds} s`;
  if (totalSeconds < 3600) return `${Math.floor(totalSeconds / 60)} min ${totalSeconds % 60} s`;
  return `${Math.floor(totalSeconds / 3600)} h ${Math.floor((totalSeconds % 3600) / 60)} min`;
}

/** The timestamp's wall clock as 24-hour HH:MM in the BROWSER'S local timezone. */
export function formatRunClock(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** "Processing time 19 min 47 s (14:21-14:41)", or null when either timestamp is unrecorded or the
 *  finish precedes the start (a negative duration is not a run time: never render one). */
export function processingTimeParts(startedAt?: string | null, finishedAt?: string | null) {
  if (!startedAt || !finishedAt) return null;
  const startMs = new Date(startedAt).getTime();
  const finishMs = new Date(finishedAt).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(finishMs)) return null;
  if (finishMs < startMs) return null;
  return {
    elapsed: formatRunElapsed(Math.floor((finishMs - startMs) / 1000)),
    start: formatRunClock(startedAt),
    end: formatRunClock(finishedAt),
  };
}

const ResultsShell: React.FC = () => {
  const { t } = useTranslation('alerts');
  const { listId } = useParams<{ listId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const showEudrBadge = useShowEudrBadge();

  const [list, setList] = useState<ListMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lossYears, setLossYears] = useState<number[]>(() => getLossYears());
  // Alert range starts null on mount; AlertsTab seeds it from the server's data-driven
  // window (floor/stamp) after the first API response. The default range comes from
  // server metadata only (never client-fabricated).
  const [alertRange, setAlertRange] = useState<{ start: string; end: string } | null>(null);
  const [alertsWindow, setAlertsWindow] = useState<AlertsWindowMeta | null>(null);

  const hasSeededRef = useRef<string | null>(null);
  // Remember, per job, whether this page was following an in-place update of an already COMPLETE
  // list. The backend clears `update_in_progress` the instant the job is terminal, so the re-read row can no longer
  // tell us; this record must survive that re-read. `listRef` is the latest list row for the poll's error branch.
  const inPlaceJobIdRef = useRef<string | null>(null);
  const listRef = useRef<ListMeta | null>(null);
  // "Run again with current data": the dialog, and the new list's job (from ?rerun_job=) polled until it
  // finishes, then the list is re-read. Held in state so switching tabs (which rewrites the query) keeps it.
  const [rerunOpen, setRerunOpen] = useState(false);
  const [rerunJobId, setRerunJobId] = useState<string | null>(() => searchParams.get('rerun_job'));
  const [rerunJob, setRerunJob] = useState<{ done: number; total: number; error: string | null } | null>(null);
  // A failed in-place update is held here (its own job id and state), so `rerun.updateFailed` and
  // the previous-run label keep rendering after the poll-driven re-read drops the row's `update_in_progress`.
  const [failedInPlaceJob, setFailedInPlaceJob] = useState<
    { jobId: string; done: number; total: number; error: string | null } | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const activeTab = searchParams.get('tab') || 'post2020';
  const rerunJobParam = searchParams.get('rerun_job');
  // An in-place update navigates to the SAME list id with ?rerun_job=J, so the [listId]-keyed effect
  // below never re-reads the param and the [listId, reloadTick]-keyed fetch never re-runs: the page would sit on a
  // stale update_in_progress and no poll would start. Watch the PARAM itself; a tab rewrite drops it and the held
  // job id is kept (the guard leaves it alone). The ref skips the first render so an initial ?rerun_job= does not
  // trigger a second list fetch.
  const lastRerunParamRef = useRef<string | null>(rerunJobParam);
  useEffect(() => {
    if (rerunJobParam === lastRerunParamRef.current) return;
    lastRerunParamRef.current = rerunJobParam;
    if (!rerunJobParam) return;
    setRerunJobId(rerunJobParam);
    setRerunJob(null);
    setFailedInPlaceJob(null);
    setReloadTick((n) => n + 1);
  }, [rerunJobParam]);

  useEffect(() => {
    setRerunJobId(searchParams.get('rerun_job'));
    setRerunJob(null);
    setFailedInPlaceJob(null);
    // Keyed on the list only: the query is read once per list. A tab switch rewrites the query (dropping
    // ?rerun_job=), and re-running on it would drop the job this page follows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listId]);

  // Capture that the job this page follows is an in-place update (the list it belongs to is already
  // COMPLETE) before the terminal re-read can clear `update_in_progress`.
  useEffect(() => {
    listRef.current = list;
    if (list?.update_in_progress && list.status === 'COMPLETE') {
      inPlaceJobIdRef.current = list.update_in_progress.job_id;
    }
  }, [list]);

  // The job this page follows: the one named in ?rerun_job=, or the list's own in-flight update (an
  // in-place update is opened without the query param once the page is revisited).
  const activeJobId = rerunJobId ?? list?.update_in_progress?.job_id ?? null;

  useEffect(() => {
    if (!activeJobId) {
      setRerunJob(null);
      return;
    }
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      try {
        const st = await getUploadJobStatus(activeJobId);
        if (!active) return;
        if (!JOB_IN_FLIGHT_STATES.has(st.state)) {
          // Every terminal state (done, error, discarded, interrupted, expired) stops the poll and
          // re-reads the list. `error` keeps the failure visible; any other terminal token clears the job like
          // `done` does, so the progress line cannot linger.
          if (st.state === 'error') {
            const failed = { done: st.records_processed ?? 0, total: st.records_total ?? 0,
                             error: st.message ?? st.code ?? 'error' };
            setRerunJob(failed);
            // pin the job id: the re-read below clears `list` for an instant, and without this the failure would
            // be dropped (and the poll restarted) before the fresh row arrives
            setRerunJobId(activeJobId);
            // An in-place failure is held by the failed job's own state, so the previous-run label
            // and `rerun.updateFailed` survive the re-read that clears the row's `update_in_progress`. A COPY's
            // placeholder is never COMPLETE, so it keeps the copy-path `rerun.failed` line.
            const inPlace = inPlaceJobIdRef.current === activeJobId
              || (st.list_id === listId && listRef.current?.status === 'COMPLETE');
            if (inPlace) setFailedInPlaceJob({ jobId: activeJobId, ...failed });
          } else {
            setRerunJob(null);
            setRerunJobId(null);
            setFailedInPlaceJob(null);
          }
          setReloadTick((n) => n + 1);
          return;
        }
        setRerunJob({ done: st.records_processed ?? 0, total: st.records_total ?? 0, error: null });
      } catch {
        if (!active) return;
      }
      timer = setTimeout(poll, RERUN_POLL_MS);
    };
    void poll();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [activeJobId, listId]);

  useEffect(() => {
    // A response for a list the page no longer shows (a fast A -> B navigation) is dropped, so list A can never
    // render under the URL of list B.
    let cancelled = false;
    const fetchList = async () => {
      if (!listId) return;

      try {
        setLoading(true);
        setError(null);
        setList(null);
        setAlertRange(null);
        setAlertsWindow(null);
        // The seed guard is per-list state and must reset at the SAME
        // list-identity boundary as alertRange, so revisiting an alerts list after a
        // no-alerts intermediary re-seeds instead of stranding a permanent-pending.
        hasSeededRef.current = null;

        const lists = await getLists();
        if (cancelled) return;
        const foundList = lists.find(l => l.list_id === listId);

        if (foundList) {
          setList(foundList);
        } else {
          setError(i18n.t('results.listNotFoundId', { ns: 'alerts', id: listId }));
        }
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : i18n.t('results.loadFailed', { ns: 'alerts' }));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    fetchList();
    return () => {
      cancelled = true;
    };
  }, [listId, reloadTick]);

  // Tab-order independent defaulting: seed shared alertRange as soon as list metadata
  // is known (when alerts analysis exists), instead of waiting for AlertsTab to mount.
  useEffect(() => {
    if (!list) return;
    if (!list.analyses.includes('alerts')) return;

    if (hasSeededRef.current === list.list_id) return;

    if (alertRange !== null) {
      hasSeededRef.current = list.list_id;
      return;
    }

    let active = true;

    const preseedAlertRange = async () => {
      try {
        hasSeededRef.current = list.list_id;
        const result = await getAlerts(list.list_id, undefined, undefined);
        if (!active) return;

        if (result?.window) {
          setAlertsWindow(result.window);
        }

        const seed = result?.window ? getPostTclRange(result.window) : null;
        if (!seed) return;

        setAlertRange((prev) => prev ?? seed);
      } catch {
        // Keep UI usable; AlertsTab and MapView have their own seeding fallbacks.
      }
    };

    preseedAlertRange();
    return () => {
      active = false;
    };
  }, [list, alertRange]);

  const handleTabChange = (tab: string) => {
    setSearchParams({ tab });
  };

  if (loading) return <Loading />;
  if (error) return <ErrorPanel error={error} onRetry={() => window.location.reload()} />;
  if (!list) return <EmptyState message={t('results.listNotFound')} />;

  const showPost2020 = list.analyses.includes('post2020');
  const showAlerts = list.analyses.includes('alerts');
  const showEf = list.analyses.includes('ef');
  // An in-place update of a list that already shows a COMPLETE run: the page shows the previous run
  // (the list's own served row) and states that plainly, with the job's honest progress. The poll count feeds this
  // line, never `list-incomplete-note` (which is for a copy's INCOMPLETE placeholder).
  const updateInProgress = list.update_in_progress ?? null;
  // A failed in-place update is held by its own job state (the re-read row's update_in_progress is
  // gone once the job is terminal), so the previous-run label and the updateFailed line still render from it.
  const failedInPlace = failedInPlaceJob && failedInPlaceJob.jobId === activeJobId ? failedInPlaceJob : null;
  const updatingPrevious = (updateInProgress !== null && list.status === 'COMPLETE') || failedInPlace !== null;
  const updateProgress = failedInPlace
    ? failedInPlace
    : updatingPrevious
      ? (rerunJob ?? { done: updateInProgress!.done, total: updateInProgress!.total, error: null })
      : null;
  // While a rerun is in flight the job poll is the authoritative count source for this page: the note
  // shows the latest k of N the poll has received, without waiting for a list re-read (this page re-reads the list
  // only when the job reports done). The backend also advances the placeholder's `computed` mid-run, but this page
  // does not poll the list, so deriving the displayed count from the poll keeps the note climbing (0 of N -> k of N).
  const displayList = !updatingPrevious && rerunJob && rerunJob.error === null && rerunJob.total > 0
    ? { ...list, computed: rerunJob.done, total: rerunJob.total }
    : list;
  const d = listCompletenessDisplay(displayList);
  const runTime = processingTimeParts(list.run_started_at, list.run_finished_at);

  // If the active tab is not available, default to the first available tab
  const effectiveTab = 
    (activeTab === 'post2020' && showPost2020) || 
    (activeTab === 'alerts' && showAlerts) ||
    (activeTab === 'ef' && showEf)
      ? activeTab 
      : showPost2020 ? 'post2020' : showAlerts ? 'alerts' : 'ef';

  return (
    <div className="results-shell">
      <div className="list-header">
        {/* The run-again action shares the title row; it is hidden exactly while an in-place update is
            running (the progress line is rendered, no error). Visible when finished, failed, with no update, and for
            a copy rerun (`list-rerun-status`). */}
        <div className="list-title-row">
          <h1>{list.name}</h1>
          {!(updateProgress && !updateProgress.error) && (
            <button type="button" className="list-rerun-action" data-testid="list-rerun-action" onClick={() => setRerunOpen(true)}>
              {t('rerun.action', { ns: 'lists' })}
            </button>
          )}
        </div>
        {d.incomplete && (
          <p className="results-incomplete-note" data-testid="list-incomplete-note" role="alert">
            {'percent' in d
              ? t('completeness.note', {
                  ns: 'common',
                  computed: d.computed,
                  total: d.total,
                  percent: d.percent,
                })
              : t('completeness.noteUnknown', { ns: 'common' })}
            {showEf && ` · ${t('completeness.efNote', { ns: 'common' })}`}
          </p>
        )}
        <div className="list-meta">
          <span>{t('results.locationsCount', { n: list.location_count })}</span>
          {list.commodity && <span>{t('results.commodityLabel')} {list.commodity}</span>}
          {list.last_run && <span>{t('results.analysisUpdated')} {new Date(list.last_run).toLocaleDateString(getLocale())}</span>}
        </div>
        {/* Which data this list's analysis read: the dataset profile + the span of the
            source datasets' dates (the same statement the PDF block and the CSV sidecar carry) */}
        <p
          className="list-vintage"
          data-testid="list-vintage"
          data-recorded={list.data_used?.recorded ? 'true' : 'false'}
          title={dataUsedLines(t, list.data_used).join('\n')}
        >
          {dataUsedSummary(t, list.data_used)}
        </p>
        {/* The measured S3 reads of this list's run; shown once the analysis is finished (no metrics before
            then), costed server-side at the configured prices */}
        {list.s3_reads && !d.incomplete && (
          <p className="list-s3-reads" data-testid="list-s3-reads">
            {/* The analysis and the map viewing, each measured and costed (the line is complete) */}
            {list.s3_reads.analysis && list.s3_reads.map
              ? t('rerun.readFromWriSplit', {
                  ns: 'lists',
                  amb: formatMegabytes(list.s3_reads.analysis.bytes, getLocale()),
                  an: list.s3_reads.analysis.requests.toLocaleString(getLocale()),
                  acost: formatCostUsd(list.s3_reads.analysis.cost_usd),
                  mmb: formatMegabytes(list.s3_reads.map.bytes, getLocale()),
                  mcost: formatCostUsd(list.s3_reads.map.cost_usd),
                })
              : t('rerun.readFromWri', {
                  ns: 'lists',
                  mb: formatMegabytes(list.s3_reads.bytes, getLocale()),
                  n: list.s3_reads.requests.toLocaleString(getLocale()),
                  cost: formatCostUsd(list.s3_reads.cost_usd),
                })}
            {/* The amount served from the shared local zarr store (unbilled); shown only when > 0,
                so a list that read nothing from the cache keeps the exact line it had before */}
            {list.s3_reads.cache && (list.s3_reads.cache.requests > 0 || list.s3_reads.cache.bytes > 0) && (
              <span>{' '}{t('rerun.readFromWriCached', {
                ns: 'lists',
                cmb: formatMegabytes(list.s3_reads.cache.bytes, getLocale()),
                cn: list.s3_reads.cache.requests.toLocaleString(getLocale()),
              })}</span>
            )}
          </p>
        )}
        {/* How long the run took, from its recorded accept/last-terminal instants; shown under the same
            finished-analysis condition as the S3 line and independently of whether anything was read from S3 */}
        {runTime && !d.incomplete && (
          <p className="list-processing-time" data-testid="list-processing-time">
            {t('rerun.processingTime', {
              ns: 'lists',
              elapsed: runTime.elapsed,
              start: runTime.start,
              end: runTime.end,
            })}
          </p>
        )}
        {updatingPrevious && (
          <p className="list-previous-run" data-testid="list-previous-run">
            {t('rerun.previousRun', {
              ns: 'lists',
              date: list.last_run ? new Date(list.last_run).toLocaleDateString(getLocale()) : '—',
            })}
          </p>
        )}
        {updateProgress && !updateProgress.error && (
          <p className="list-update-progress" data-testid="list-update-progress" role="status">
            {t('rerun.updateProgress', { ns: 'lists', done: updateProgress.done, total: updateProgress.total })}
          </p>
        )}
        {updateProgress && updateProgress.error && (
          <p className="list-update-failed" data-testid="list-update-failed" role="alert">
            {t('rerun.updateFailed', { ns: 'lists', message: updateProgress.error })}
          </p>
        )}
        {rerunJob && !updatingPrevious && (
          <p className="list-rerun-status" data-testid="list-rerun-status" role="status">
            {rerunJob.error
              ? t('rerun.failed', { ns: 'lists', message: rerunJob.error })
              : rerunJob.total > 0
                ? t('rerun.running', { ns: 'lists', done: rerunJob.done, total: rerunJob.total })
                : t('rerun.runningNoCounts', { ns: 'lists' })}
          </p>
        )}
      </div>
      {rerunOpen && (
        <RerunDialog
          listId={list.list_id}
          listName={list.name}
          onClose={() => setRerunOpen(false)}
          onStarted={() => setRerunOpen(false)}
        />
      )}

      <div className="tabs-container">
        {showPost2020 && (
          <button
            className={`tab ${effectiveTab === 'post2020' ? 'active' : ''}`}
            onClick={() => handleTabChange('post2020')}
          >
            {/* [EUDR] badge — hidden by default; renders only when ui.show_eudr_badge is true */}
            {t('results.postTab')}{showEudrBadge && ' [EUDR]'}
          </button>
        )}
        {showAlerts && (
          <button
            className={`tab ${effectiveTab === 'alerts' ? 'active' : ''}`}
            onClick={() => handleTabChange('alerts')}
          >
            {t('tab.recentDisturbanceAlerts')}
          </button>
        )}
        {showEf && (
          <button
            className={`tab ${effectiveTab === 'ef' ? 'active' : ''}`}
            onClick={() => handleTabChange('ef')}
          >
            {t('tab.emissionsFactor')}
          </button>
        )}
      </div>

      <div className="tab-content">
        {effectiveTab === 'post2020' && showPost2020 && (
          <PostTab
            listId={list.list_id}
            listName={list.name}
            analyses={list.analyses}
            lossYears={lossYears}
            onLossYearsChange={setLossYears}
            alertRange={alertRange}
            onAlertRangeChange={setAlertRange}
            alertsWindow={alertsWindow}
            listIncomplete={isListIncomplete(list)}
          />
        )}
        {effectiveTab === 'alerts' && showAlerts && (
          <AlertsTab
            listId={list.list_id}
            listName={list.name}
            analyses={list.analyses}
            lossYears={lossYears}
            onLossYearsChange={setLossYears}
            alertRange={alertRange}
            onAlertRangeChange={setAlertRange}
            alertsWindow={alertsWindow}
            dataUsed={list.data_used}
            isSeeded={hasSeededRef.current === list.list_id}
            listIncomplete={isListIncomplete(list)}
          />
        )}
        {effectiveTab === 'ef' && showEf && (
          <EfTab
            listId={list.list_id}
            listName={list.name}
            analyses={list.analyses}
            lossYears={lossYears}
            onLossYearsChange={setLossYears}
            alertRange={alertRange}
            onAlertRangeChange={setAlertRange}
            alertsWindow={alertsWindow}
            listIncomplete={isListIncomplete(list)}
            halted={isListIncomplete(list) && !activeJobId}
          />
        )}
      </div>
    </div>
  );
};

export default ResultsShell;