// SPDX-License-Identifier: Apache-2.0

// Status screens and result views of the new-list flow (upload progress, review, success, error)
// and the source-CRS picker shown beside an upload error.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import { getRecordErrorExplanation, getUploadErrorCopy } from '../lib/uploadErrors';
import { filterRecords, naturalCompare, type RecordStatusFilter } from '../lib/listsSort';
import { getImportReviewPageSize, setImportReviewPageSize, IMPORT_REVIEW_PAGE_SIZES } from '../lib/prefs';
import { importErrorsCsvFilename } from '../lib/exportFilename';
import { downloadCsv, getUploadErrorsExportUrl } from '../api/endpoints';
import DataTable from './DataTable';
import InfoChip from './InfoChip';
import type { CrsDeclaration } from '../lib/crsDeclaration';
import { enumLabel } from '../lib/driverDisplay';
import { listCompletenessDisplay } from '../lib/completeness';
import type { RecordReportItem, UploadError, UploadJobStatus, UploadResult } from '../types/results';
import { Loading } from './StateViews';
import MapClearDialog from './MapClearDialog';

/** The ONE completeness predicate for the upload review: awaiting_commit with records and counts that sum to the total. */
export const isReviewComplete = (j: UploadJobStatus): boolean =>
  j.state === 'awaiting_commit'
  && j.records != null
  && (j.locations_ok ?? 0) + (j.locations_error ?? 0) === (j.records_total ?? j.records.length);

type StepState = 'done' | 'running' | 'pending';

const PROCESSING_STATES = new Set(['queued', 'parsing', 'awaiting_window', 'analysing']);

export const UploadingView: React.FC<{ fileName: string | undefined }> = ({ fileName }) => {
  const { t } = useTranslation('lists');
  return (
    <div className="new-list-shell">
      <h1>{t('upload.uploadingTitle')}</h1>
      <Loading />
      <p className="new-list-upload-hint">{t('upload.analysingHint', { fileName })}</p>
    </div>
  );
};

export const AnalysingView: React.FC<{
  jobStatus: UploadJobStatus;
  softNote: string | null;
  onCancel: () => void | Promise<void>;
  onHalt: () => void | Promise<void>;
}> = ({ jobStatus, softNote, onCancel, onHalt }) => {
  const { t } = useTranslation(['lists', 'alerts']);
  const [confirmingHalt, setConfirmingHalt] = useState(false);
  const isProcessing = PROCESSING_STATES.has(jobStatus.state);
  const total = jobStatus.records_total || 0;
  const done = jobStatus.records_processed || 0;
  const rows = jobStatus.analysis_progress ?? [];
  const multi = rows.length > 1;
  const saving = jobStatus.progress_step === 'saving';
  const preparing = jobStatus.state === 'awaiting_commit';
  const savingState: StepState = preparing ? 'done' : saving ? 'running' : 'pending';
  const reviewState: StepState = preparing ? 'running' : 'pending';
  const steps: { key: string; label: string; state: StepState }[] = [
    { key: 'saving', label: t('lists:upload.stepSaving'), state: savingState },
    { key: 'review', label: t('lists:upload.stepPreparingReview'), state: reviewState },
  ];
  const rowLabel = (keys: string[]) => {
    const names = keys.map((k) => t(`alerts:${k}`));
    return names.length === 2 ? t('lists:upload.labelJoin', { a: names[0], b: names[1] }) : names.join(' + ');
  };
  // The EF pass is the second row: once the first is done, a halt keeps every post2020/alerts result.
  const efRow = multi ? rows.find((r) => r.ids.includes('ef')) : undefined;
  const inEfPass = efRow !== undefined && rows[0].state === 'done';
  const hint = saving
    ? t('lists:upload.haltHintWriting')
    : multi && rows.some((r) => r.state === 'running')
      ? t('lists:upload.haltHint')
      : null;

  return (
    <div className="new-list-shell">
      <h1>{t('upload.analysingTitle')}</h1>
      <p className="new-list-upload-hint">{t('upload.largeLists')}</p>
      {jobStatus.state === 'queued' && <p className="new-list-upload-hint">{t('upload.queued')}</p>}

      {multi && jobStatus.state !== 'queued' ? (
        rows.map((r) => {
          const label = rowLabel(r.label_keys);
          return (
            <div
              key={r.ids.join('+')}
              data-testid={`upload-progress-${r.ids.join('+')}`}
              data-row-state={r.state}
              className={r.state === 'pending' ? 'new-list-progress-row is-pending' : 'new-list-progress-row'}
              style={r.state === 'pending' ? { opacity: 0.5 } : undefined}
            >
              <p className="new-list-upload-hint">
                {label}
                {r.state === 'done' ? ' ✓' : ''}
              </p>
              <progress
                data-testid="upload-progress"
                aria-label={label}
                max={r.total}
                value={Math.min(r.done, r.total)}
                className="new-list-progress"
              />
              <p className="new-list-upload-hint">
                {t('lists:upload.plotsAnalysed', { done: r.done, total: r.total })}
              </p>
            </div>
          );
        })
      ) : total > 0 && jobStatus.state !== 'queued' ? (
        <>
          <progress
            data-testid="upload-progress"
            max={total}
            value={Math.min(done, total)}
            className="new-list-progress"
          />
          <p className="new-list-upload-hint">{t('upload.plotsAnalysed', { done, total })}</p>
        </>
      ) : (
        <progress data-testid="upload-progress" className="new-list-progress" />
      )}

      <ul data-testid="upload-steps" className="new-list-steps">
        {steps.map((st) => (
          <li
            key={st.key}
            data-testid={`upload-step-${st.key}`}
            data-step-state={st.state}
            style={st.state === 'pending' ? { opacity: 0.5 } : undefined}
          >
            {st.state === 'done' ? '✓ ' : st.state === 'running' ? '⟳ ' : '○ '}
            {st.label}
          </li>
        ))}
      </ul>

      <div className="new-list-actions">
        <button
          type="button"
          className="new-list-submit"
          onClick={() => void onCancel()}
          disabled={!isProcessing}
        >
          {t('upload.cancel')}
        </button>
        <button
          type="button"
          className="new-list-submit"
          onClick={() => setConfirmingHalt(true)}
          disabled={!isProcessing || saving}
        >
          {t('upload.haltAndCommit')}
        </button>
      </div>

      {confirmingHalt && !saving && (
        <MapClearDialog
          testId="halt-confirm"
          title={t('lists:upload.haltConfirmTitle')}
          message={inEfPass
            ? t('lists:upload.haltConfirmBodyEf', { done: efRow.done, total: efRow.total })
            : t('lists:upload.haltConfirmBody')}
          confirmLabel={t('lists:upload.haltConfirmConfirm')}
          cancelLabel={t('lists:upload.haltConfirmBack')}
          onCancel={() => setConfirmingHalt(false)}
          onConfirm={() => {
            setConfirmingHalt(false);
            void onHalt();
          }}
        />
      )}

      {hint && <p className="new-list-upload-hint">{hint}</p>}
      {softNote && <p className="new-list-upload-hint">{softNote}</p>}
    </div>
  );
};

export const ReviewView: React.FC<{
  jobStatus: UploadJobStatus;
  /** The name typed for this list, used only for the error CSV's download name. */
  listName?: string;
  onCommit: () => void | Promise<void>;
  onDiscard: () => void | Promise<void>;
}> = ({ jobStatus, listName, onCommit, onDiscard }) => {
  const { t, i18n } = useTranslation(['lists', 'common']);
  const records = jobStatus.records;
  const allRecords = records ?? [];
  const total = jobStatus.records_total ?? allRecords.length;
  const okCount = allRecords.filter((r) => r.status === 'ok').length;
  const errorCount = allRecords.filter((r) => r.status === 'error').length;
  // The bar's stats and the commit note state the FINISHED analysis's counts (jobStatus), which are the
  // denominators F-1 allows; the chips below count the records the filter actually operates on.
  const okStat = jobStatus.locations_ok ?? okCount;
  const errorStat = jobStatus.locations_error ?? errorCount;
  // F-1: this screen shows counts only for a FINISHED analysis. awaiting_commit is reached after every
  // record is processed (section 7), so ok+error===total holds; a fixture that breaks it must not show
  // the counts (T8 negative control).
  const finished = isReviewComplete(jobStatus);

  // D6: open on Errors when there are error ROWS to review. The records set is what the filter
  // operates on, so an import whose error count is stale (or whose records are still arriving) opens
  // on All rather than on an empty table.
  const [statusFilter, setStatusFilter] = useState<RecordStatusFilter>(() =>
    errorCount > 0 ? 'error' : 'all');
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [pageSize, setPageSize] = useState<number>(() => getImportReviewPageSize());
  const [commitRequested, setCommitRequested] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState(false);
  const tableRegionRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedQuery(query), 150);
    return () => window.clearTimeout(id);
  }, [query]);

  // The explanation as the reader sees it (localized from the error code, D9/Q3) and led by the code's
  // standard number, so the screen, the error CSV and the user guide's "Error codes" section agree. One
  // function feeds the cell, the column accessor (so sorting follows the displayed text) and the search.
  const explanationOf = useCallback((r: RecordReportItem) => getRecordErrorExplanation(
    r.error_codes && r.error_codes.length ? r.error_codes : r.error_code,
    r.explanation,
    { row: r.load_order + 1, name: r.name },
    r.error_codes && r.error_codes.length ? r.error_numbers : [r.error_number],
  ), [i18n.language]);

  const rows = useMemo(
    () => filterRecords(allRecords, statusFilter, debouncedQuery, explanationOf),
    [allRecords, statusFilter, debouncedQuery, explanationOf],
  );

  const fmt = (n: number) => n.toLocaleString(i18n.language);

  const columns = useMemo<ColumnDef<RecordReportItem>[]>(() => [
    {
      id: 'load_order',
      accessorFn: (r) => r.load_order,
      // D10: the results table's own header, info chip included (PostTab/AlertsTab precedent).
      header: () => <span>{t('table.order', { ns: 'common' })} <InfoChip id="load_order_vs_id" /></span>,
      cell: ({ row }) => row.original.load_order + 1,
      meta: { numeric: true, pinned: true, sortLabel: t('table.order', { ns: 'common' }) },
    },
    {
      accessorKey: 'name',
      header: t('upload.table.name'),
      sortingFn: (a, b) => naturalCompare(a.original.name, b.original.name, i18n.language),
    },
    {
      accessorKey: 'phase',
      header: t('upload.table.phase'),
      cell: ({ getValue }) => enumLabel(t, 'phase', getValue() as string),
    },
    {
      accessorKey: 'status',
      header: t('upload.table.status'),
      // Ascending puts the errors first: the rows that need attention lead.
      sortingFn: (a, b) =>
        (a.original.status === 'error' ? 0 : 1) - (b.original.status === 'error' ? 0 : 1),
      cell: ({ getValue }) => enumLabel(t, 'status', getValue() as string),
    },
    {
      id: 'explanation',
      accessorFn: (r) => explanationOf(r),
      header: t('upload.table.explanation'),
      cell: ({ row }) => explanationOf(row.original),
    },
  ], [t, i18n.language, explanationOf]);

  const rangeLabel = (from: number, to: number, count: number) => {
    const key = statusFilter === 'error'
      ? 'upload.review.rangeErrors'
      : statusFilter === 'ok'
        ? 'upload.review.rangeOk'
        : 'upload.review.rangeAll';
    return t(key, { from, to, count, total });
  };

  const clearFilters = () => {
    setStatusFilter('all');
    setQuery('');
    setDebouncedQuery('');
  };

  const jumpToErrors = () => {
    setStatusFilter('error');
    setQuery('');
    setDebouncedQuery('');
    const region = tableRegionRef.current;
    region?.focus();
    region?.scrollIntoView?.({ block: 'start' });
  };

  const commit = () => {
    if (commitRequested || !finished || total === 0) return;
    setCommitRequested(true);
    void onCommit();
  };

  const discard = () => {
    if (!finished) return;
    if (!window.confirm(t('upload.review.discardConfirm', { total }))) return;
    void onDiscard();
  };

  const downloadErrors = async () => {
    if (downloading) return;
    setDownloading(true);
    setDownloadError(false);
    try {
      const tail = t('upload.review.errorsFilenameTail', {
        errors: errorStat,
        total,
        date: new Date().toISOString().slice(0, 10),
      });
      await downloadCsv(getUploadErrorsExportUrl(jobStatus.job_id), importErrorsCsvFilename(listName, jobStatus.job_id, tail));
    } catch {
      setDownloadError(true);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="new-list-shell new-list-shell--review">
      <h1>{t('upload.reviewTitle')}</h1>

      <div className="new-list-review-bar">
        {finished ? (
          <dl className="new-list-runstatus" data-testid="run-status">
            <div><dt>{t('upload.stats.locations')}</dt><dd>{fmt(total)}</dd></div>
            <div><dt>{t('upload.stats.analysedOk')}</dt><dd data-testid="locations-ok">{fmt(okStat)}</dd></div>
            <div>
              <dt>{t('upload.stats.errors')}</dt>
              <dd data-testid="locations-error">
                {errorStat > 0 ? (
                  <button
                    type="button"
                    className="new-list-review-stat-button"
                    aria-label={t('upload.review.errorsJump', { count: errorStat })}
                    onClick={jumpToErrors}
                  >
                    {fmt(errorStat)}
                  </button>
                ) : fmt(errorStat)}
              </dd>
            </div>
          </dl>
        ) : (
          <p className="new-list-runstatus-pending" data-testid="run-status-pending">
            {t('upload.review.pendingCounts', {
              done: jobStatus.records_processed ?? 0,
              total,
            })}
          </p>
        )}

        {finished && (
          <p className="new-list-review-note">
            {errorCount > 0
              ? t('upload.review.commitNoteErrors', { count: errorCount })
               : t('upload.review.noErrors', { total })}
          </p>
        )}

        <div className="new-list-actions new-list-review-actions">
          <button type="button" className="new-list-submit" onClick={commit} disabled={!finished || commitRequested || total === 0}>
            {t('upload.commitList')}
          </button>
          <button type="button" className="new-list-submit" onClick={discard} disabled={!finished}>
            {t('upload.discard')}
          </button>
          {finished && errorStat > 0 && (
            <button
              type="button"
              className="new-list-submit new-list-review-download"
              onClick={() => void downloadErrors()}
              disabled={downloading}
            >
              {t('upload.review.downloadErrors')}
            </button>
          )}
        </div>
        {downloadError && <p className="new-list-upload-hint" role="alert">{t('completeness.exportFailed', { ns: 'common' })}</p>}
      </div>

      {finished && (
        <div className="new-list-review-toolbar">
          <div className="new-list-review-chips" role="group" aria-label={t('upload.review.filterGroup')}>
            <button type="button" aria-pressed={statusFilter === 'all'} onClick={() => setStatusFilter('all')}>
              {t('upload.review.filterAll', { count: total })}
            </button>
            <button
              type="button"
              aria-pressed={statusFilter === 'error'}
              onClick={() => setStatusFilter('error')}
              disabled={errorCount === 0}
            >
              {t('upload.review.filterErrors', { count: errorCount })}
            </button>
            <button
              type="button"
              aria-pressed={statusFilter === 'ok'}
              onClick={() => setStatusFilter('ok')}
              disabled={okCount === 0}
            >
              {t('upload.review.filterOk', { count: okCount })}
            </button>
          </div>
          <input
            type="search"
            className="lists-search new-list-review-search"
            aria-label={t('upload.review.searchLabel')}
            placeholder={t('upload.review.searchPlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setQuery('');
                setDebouncedQuery('');
              }
            }}
          />
        </div>
      )}

      <div className="new-list-review-table-region" ref={tableRegionRef} tabIndex={-1}>
        {!finished ? (
          <Loading />
        ) : rows.length === 0 ? (
          <div className="new-list-review-nomatch">
            <p>{debouncedQuery.trim()
              ? t('upload.review.noMatch', { query: debouncedQuery.trim() })
              : t('upload.review.noMatchFilter')}</p>
            <button type="button" className="new-list-submit" onClick={clearFilters}>
              {t('upload.review.clearFilters')}
            </button>
          </div>
        ) : (
          <div data-testid="upload-report-table">
            <DataTable
              data={rows}
            columns={columns}
            enablePagination
            initialSorting={[{ id: 'load_order', desc: false }]}
            pageSizeOptions={[...IMPORT_REVIEW_PAGE_SIZES]}
            pageSize={pageSize}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setImportReviewPageSize(size);
            }}
              rangeLabel={rangeLabel}
            />
          </div>
        )}
      </div>
    </div>
  );
};

export const CommittingView: React.FC = () => {
  const { t } = useTranslation('lists');
  return (
    <div className="new-list-shell">
      <h1>{t('upload.committingTitle')}</h1>
      <Loading />
    </div>
  );
};

export const SourceCrsField: React.FC<{
  crs: CrsDeclaration;
  onPick: (value: string) => void;
}> = ({ crs, onPick }) => {
  const { t } = useTranslation('lists');
  if (crs.state === 'unset') return null;

  const value = crs.state === 'picked' || crs.state === 'submitted' ? crs.value : '';

  return (
    <fieldset className="new-list-source-crs" data-testid="source-crs-field">
      <legend>{t('upload.sourceCrs.legend')}</legend>
      <label className="new-list-field">
        <span>{t('upload.sourceCrs.label')}</span>
        <select
          data-testid="source-crs-select"
          aria-label={t('upload.sourceCrs.ariaLabel')}
          value={value}
          onChange={(e) => onPick(e.target.value)}
        >
          <option value="">{t('upload.sourceCrs.placeholder')}</option>
          {crs.choices.map((choice) => (
            <option key={choice} value={choice}>
              {choice}
              {crs.hint === choice ? ` — ${t('upload.sourceCrs.hintSuffix')}` : ''}
            </option>
          ))}
        </select>
      </label>
      <p className="new-list-upload-hint">{t('upload.sourceCrs.help')}</p>
      {crs.state === 'required' && (
        <p className="new-list-upload-hint" data-testid="source-crs-blocked">
          {t('upload.sourceCrs.blocked')}
        </p>
      )}
      {crs.state === 'rejected' && (
        <p className="new-list-upload-hint" data-testid="source-crs-rejected">
          {t('upload.sourceCrs.rejected', { crs: crs.rejectedValue })}
        </p>
      )}
    </fieldset>
  );
};

export const UploadSuccessView: React.FC<{ result: UploadResult }> = ({ result }) => {
  const { t } = useTranslation('lists');
  const { list_id, name, location_count, locations_ok, locations_error } = result;
  const hasRunStatus = locations_ok !== null || locations_error !== null;
  const partial = (locations_error ?? 0) > 0;
  const d = listCompletenessDisplay(result);
  return (
    <div className="new-list-shell">
      <h1>{t('upload.successTitle')}</h1>
      <p className="new-list-success-name">{name}</p>
      {d.incomplete && (
        <p className="new-list-incomplete-warning" data-testid="upload-incomplete-warning" role="alert">
          {'percent' in d
            ? t('completeness.uploadNote', { ns: 'common', computed: d.computed, total: d.total })
            : t('completeness.noteUnknown', { ns: 'common' })}
        </p>
      )}
      {hasRunStatus ? (
        <dl className={`new-list-runstatus${partial ? ' new-list-runstatus-partial' : ''}`} data-testid="run-status">
          <div><dt>{t('upload.stats.locations')}</dt><dd>{location_count}</dd></div>
          <div><dt>{t('upload.stats.analysedOk')}</dt><dd data-testid="locations-ok">{locations_ok ?? '—'}</dd></div>
          <div><dt>{t('upload.stats.errors')}</dt><dd data-testid="locations-error">{locations_error ?? '—'}</dd></div>
        </dl>
      ) : (
        <p className="new-list-runstatus-pending">{t('upload.analysisPending')}</p>
      )}
      <div className="new-list-actions">
        <Link to={`/lists/${list_id}`} className="new-list-submit new-list-view-link">
          {t('upload.viewList')}
        </Link>
        <Link to="/" className="list-link">{t('upload.backToLists')}</Link>
      </div>
    </div>
  );
};

export const UploadErrorView: React.FC<{ error: UploadError }> = ({ error }) => {
  const { t } = useTranslation('lists');
  const detail = (error.detail && typeof error.detail === 'object') ? error.detail : {};
  const detailEntries = Object.entries(detail);
  const friendly = getUploadErrorCopy(error.code);
  return (
    <div className="new-list-error" role="alert">
      <div data-testid="upload-error-user-facing">
        <p className="new-list-error-title" data-testid="upload-error-title">{friendly.title}</p>
        <p className="new-list-error-message" data-testid="upload-error-friendly">{friendly.body}</p>
        <p className="new-list-error-action" data-testid="upload-error-action">{friendly.action}</p>
      </div>
      <details className="new-list-error-technical-details" data-testid="upload-error-technical-details">
        <summary className="new-list-error-technical-summary" data-testid="upload-error-technical-summary">
          {t('upload.detail.technicalDetails')}
        </summary>
        <p className="new-list-error-technical" data-testid="upload-error-technical">
          <span className="new-list-error-code">{error.code}</span>
          {error.message ? <span className="new-list-error-raw">{error.message}</span> : null}
        </p>
        {detailEntries.length > 0 && (
          <dl className="new-list-error-detail">
            {detailEntries.map(([k, v]) => (
              <React.Fragment key={k}>
                <dt>{k}</dt>
                <dd>{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd>
              </React.Fragment>
            ))}
          </dl>
        )}
      </details>
    </div>
  );
};
