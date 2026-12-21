// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ColumnDef } from '@tanstack/react-table';
import { useTranslation } from 'react-i18next';
import i18n from '../lib/i18n';
import { getAlerts, getExportUrl, downloadCsv, exportErrorMessage } from '../api/endpoints';
import { AlertsResponse, AlertsRow, DataUsed, FormatMode, AlertsWindowMeta } from '../types/results';
import { useVizStatuses } from '../hooks/useVizStatuses';
import { HA, pct, yesNo, alertTintClass, finiteNumberOrNull } from '../lib/format';
import { getPostTclRange } from '../lib/dateRangePresets';
import { Loading, EmptyState, ErrorPanel } from './StateViews';
import FormatToggle from './FormatToggle';
import AlertsWindowChip from './AlertsWindowChip';
import DataTable from './DataTable';
import MainMapView from './MainMapView';
import LocationDetailDrawer from './LocationDetailDrawer';
import InfoChip from './InfoChip';
import AggregateExcludedChip from './AggregateExcludedChip';
import { isNoDataAggregate, isWithheldAggregate } from '../lib/aggregateRow';
import AreaReconciliationMark from './AreaReconciliationMark';
import AllLocationsMapButton from './AllLocationsMapButton';
import { useAllLocationsJump } from '../hooks/useAllLocationsJump';
import { makeVizStatusColumn } from './vizStatusColumn';
import RowActions, { ACTIONS_COLUMN_META } from './RowActions';
import { isMeasured, wireStateLabel } from '../lib/wireState';
import {
  LIST_PAGE_SIZES,
  makeListRangeLabel,
  useListTableFilter,
  useListTablePageSize,
} from '../lib/listTable';
import ListTableFilterBar from './ListTableFilterBar';
import { initialScopeOverride, type ScopeOverrideState } from '../lib/scopeOverride';
import { listCsvFilename } from '../lib/exportFilename';
import '../styles/AlertsTab.css';

interface AlertsTabProps {
  listId: string;
  /** The list name the CSV download is named from. When absent, the name is built from the list id and the analysis. */
  listName?: string;
  analyses?: string[];
  lossYears: number[];
  onLossYearsChange: (years: number[]) => void;
  alertRange: { start: string; end: string } | null;
  onAlertRangeChange: (r: { start: string; end: string } | null) => void;
  alertsWindow?: AlertsWindowMeta | null;
  dataUsed?: DataUsed | null;
  isSeeded?: boolean;
  /** The list has not finished: the list-level CSV is refused until it has (no exports until finished). */
  listIncomplete?: boolean;
}

const requestKeyFor = (listId: string, alertRange: { start: string; end: string } | null) =>
  `${listId}::${alertRange?.start ?? ''}::${alertRange?.end ?? ''}`;

/** A stable empty row set while the response is absent, so the filter's memo does not churn every render. */
const EMPTY_ROWS: AlertsRow[] = [];

const AlertsTab: React.FC<AlertsTabProps> = ({
  listId,
  listName,
  analyses,
  lossYears,
  onLossYearsChange,
  alertRange,
  onAlertRangeChange,
  alertsWindow,
  dataUsed,
  isSeeded,
  listIncomplete = false,
}) => {
  const { t } = useTranslation('common');
  const [data, setData] = useState<AlertsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [format, setFormat] = useState<FormatMode>('hectares');
  const [selectedRow, setSelectedRow] = useState<AlertsRow | null>(null);
  const [showDetailDrawer, setShowDetailDrawer] = useState(false);
  const [showMap, setShowMap] = useState(false);
  const [locationScopes, setLocationScopes] = useState<Record<string, ScopeOverrideState>>({});
  const [downloadError, setDownloadError] = useState<string | null>(null);
  // The list page's ONE paging/filter mechanism (shared with PostTab through lib/listTable): 50/100 rows
  // per page from the prefs store, and a search + status filter over the WHOLE served list.
  const rows = data?.rows ?? EMPTY_ROWS;
  const [pageSize, setPageSize] = useListTablePageSize();
  const listFilter = useListTableFilter(rows);
  const rangeLabel = useMemo(() => makeListRangeLabel(t, rows.length), [t, rows.length]);
  const viz = useVizStatuses(listId);
  const pendingBackgroundSeedRefetchKeyRef = useRef<string | null>(null);
  const activeRequestIdRef = useRef(0);

  const hasSeededRef = useRef<string | null>(null);

  useEffect(() => {
    const requestId = ++activeRequestIdRef.current;
    const requestKey = requestKeyFor(listId, alertRange);
    const suppressErrorForSeedRefetch = pendingBackgroundSeedRefetchKeyRef.current === requestKey;

    if (suppressErrorForSeedRefetch) {
      pendingBackgroundSeedRefetchKeyRef.current = null;
    }

    let cancelled = false;

    const fetchResults = async () => {
      try {
        setLoading(true);
        setError(null);

        // Foreground fetches must clear stale rows so a failed request cannot render
        // previous data as current. Seed-triggered background refetch keeps rows.
        if (!suppressErrorForSeedRefetch) {
          setData(null);
        }

        const result = await getAlerts(listId, alertRange?.start, alertRange?.end);
        if (cancelled || requestId !== activeRequestIdRef.current) return;

        setData(result);
      } catch (err) {
        if (cancelled || requestId !== activeRequestIdRef.current) return;

        if (!suppressErrorForSeedRefetch) {
          setError(err instanceof Error ? err.message : i18n.t('state.loadResultsFailed', { ns: 'common' }));
        }
      } finally {
        if (cancelled || requestId !== activeRequestIdRef.current) return;
        setLoading(false);
      }
    };

    fetchResults();

    return () => {
      cancelled = true;
    };
  }, [listId, alertRange]);

  // Seed the default active alert range from the server's data-driven window (server-provided bounds only).
  // alertRange is in the deps to avoid stale-closure overwrites: if a user/custom range lands before the
  // window metadata arrives, guard out.
  useEffect(() => {
    if (isSeeded) {
      hasSeededRef.current = listId;
    }

    if (hasSeededRef.current === listId) return;

    if (alertRange !== null) {
      hasSeededRef.current = listId;
      return;
    }

    if (!data?.window) return;

    const seed = getPostTclRange(data.window);
    if (!seed) return;

    hasSeededRef.current = listId;
    pendingBackgroundSeedRefetchKeyRef.current = requestKeyFor(listId, seed);
    onAlertRangeChange(seed);
  }, [alertRange, data?.window, listId, onAlertRangeChange, isSeeded]);

  const scopeKey = (locId: number) => `${listId}::${locId}`;

  const scopeForSelected: ScopeOverrideState =
    (selectedRow && locationScopes[scopeKey(selectedRow.location_id)]) ?? initialScopeOverride();

  const handleAlertScopeChange = (next: ScopeOverrideState) => {
    if (!selectedRow) return;
    setLocationScopes((prev) => ({ ...prev, [scopeKey(selectedRow.location_id)]: next }));
  };

  const handleMapClick = (row: AlertsRow) => {
    if (row.location_id === -1) return; // Don't open map for aggregate row
    setSelectedRow(row);
    setShowMap(true);
    setShowDetailDrawer(false);
  };

  const handleDetailsClick = (row: AlertsRow) => {
    if (row.location_id === -1) return; // Don't open detail for aggregate row
    setSelectedRow(row);
    setShowDetailDrawer(true);
    setShowMap(false);
  };

  // The all-locations map can open a location's map or its details, and come back.
  const allLocations = useAllLocationsJump(rows, handleMapClick, handleDetailsClick);

  const aggregateForTable = useMemo(() => {
    if (!data?.aggregate) return null;
    return {
      ...data.aggregate,
      pending: data?.pending,
      total: data?.total,
      locations_error: data?.locations_error,
    };
  }, [data?.aggregate, data?.pending, data?.total, data?.locations_error]);

  // The "All locations" rule, shared with PostTab (lib/aggregateRow): `pending` counts only genuinely-unfinished
  // members (classify() puts FAILED members in ALERTS_CLASS_EXCLUDED). Any unfinished member -> "N of M pending";
  // none unfinished and every member in error -> "M of M without data"; otherwise the totals over the members with
  // results, each carrying the excluded-locations note when some members are in error.
  const isWithheld = (row: AlertsRow): boolean => (
    isWithheldAggregate(row.pending, row.total, row.locations_error)
  );

  const columns: ColumnDef<AlertsRow>[] = [
    {
      accessorKey: 'load_order',
      header: () => <span>{t('table.order')} <InfoChip id="load_order_vs_id" /></span>,
      // Pinned to the left edge while the table scrolls horizontally (DataTable.css `*--pinned`).
      meta: { numeric: true, pinned: true, sortLabel: t('table.order') },
      cell: ({ row }) => {
        const { load_order, location_id } = row.original;
        if (location_id === -1) return '—';
        // At narrow widths the DETAILS/MAP pair renders here, stacked, so MAP lies within the first
        // viewport width without horizontal scroll (DataTable.css shows exactly one placement at a time).
        return (
          <>
            {load_order == null ? '' : load_order + 1}
            <RowActions
              placement="narrow"
              detailsLabel={String(t('actions.details'))}
              mapLabel={String(t('actions.map'))}
              onDetails={() => handleDetailsClick(row.original)}
              onMap={() => handleMapClick(row.original)}
            />
          </>
        );
      },
    },
    {
      accessorKey: 'name',
      header: t('table.colLocationName'),
      size: 200,
    },
    {
      accessorKey: 'total_area_ha',
      header: t('table.colSizeHa'),
      meta: { numeric: true },
      // Same mark, same component, same rule as PostTab's Size column.
      cell: ({ row }) => {
        const area = finiteNumberOrNull(row.original.total_area_ha);
        return (
          <>
            {area == null ? '' : HA(area)}
            <AreaReconciliationMark
              notReconciled={row.original.area_not_reconciled}
              deviation={row.original.area_deviation}
            />
            {row.original.location_id === -1 && area != null && <AggregateExcludedChip row={row.original} />}
          </>
        );
      },
    },
    {
      header: t('alertsHeaders.disturbanceCaption'),
      columns: [
        {
          accessorKey: 'sbtn_alert_area_ha',
          header: t('alertsHeaders.naturalForestSbtn'),
          meta: { numeric: true },
          cell: ({ row }) => {
            const original = row.original;
            const isAggregateRow = original.location_id === -1;
            if (isAggregateRow && isWithheld(original)) {
              return (
                <div className="alerts-cell-value">
                  {isNoDataAggregate(original.pending, original.total, original.locations_error)
                    ? t('table.nOfMNoData', { n: original.locations_error, m: original.total })
                    : t('table.nOfMPending', { n: original.pending, m: original.total })}
                </div>
              );
            }
            if (!isAggregateRow && !isMeasured(original.wire_state)) {
              return <div className="alerts-cell-value">{wireStateLabel(t, original.wire_state)}</div>;
            }
            const val = finiteNumberOrNull(original.sbtn_alert_area_ha);
            if (val == null) return <div className="alerts-cell-value" />;

            const cls = !isAggregateRow ? alertTintClass(val) : '';
            let content: string;
            if (format === 'summary') {
              content = yesNo(val);
            } else if (format === 'hectares') {
              content = HA(val);
            } else {
              content = pct(val, original.total_area_ha);
            }
            return (
              <div className={`alerts-cell-value ${cls}`.trim()}>
                {content}
                {isAggregateRow && <AggregateExcludedChip row={original} />}
              </div>
            );
          },
        },
        {
          accessorKey: 'jrc_alert_area_ha',
          header: t('alertsHeaders.jrcForest'),
          meta: { numeric: true },
          cell: ({ row }) => {
            const original = row.original;
            const isAggregateRow = original.location_id === -1;
            if (isAggregateRow && isWithheld(original)) {
              return <div className="alerts-cell-value" />;
            }
            if (!isAggregateRow && !isMeasured(original.wire_state)) {
              return <div className="alerts-cell-value">{wireStateLabel(t, original.wire_state)}</div>;
            }
            const val = finiteNumberOrNull(original.jrc_alert_area_ha);
            if (val == null) return <div className="alerts-cell-value" />;

            const cls = !isAggregateRow ? alertTintClass(val) : '';
            let content: string;
            if (format === 'summary') {
              content = yesNo(val);
            } else if (format === 'hectares') {
              content = HA(val);
            } else {
              content = pct(val, original.total_area_ha);
            }
            return (
              <div className={`alerts-cell-value ${cls}`.trim()}>
                {content}
                {isAggregateRow && <AggregateExcludedChip row={original} />}
              </div>
            );
          },
        },
        {
          accessorKey: 'alert_area_ha',
          header: t('alertsHeaders.allAlerts'),
          meta: { numeric: true },
          cell: ({ row }) => {
            const original = row.original;
            const isAggregateRow = original.location_id === -1;
            if (isAggregateRow && isWithheld(original)) {
              return <div className="alerts-cell-value" />;
            }
            if (!isAggregateRow && !isMeasured(original.wire_state)) {
              return <div className="alerts-cell-value">{wireStateLabel(t, original.wire_state)}</div>;
            }
            const val = finiteNumberOrNull(original.alert_area_ha);
            if (val == null) return <div className="alerts-cell-value" />;

            const cls = !isAggregateRow ? alertTintClass(val) : '';
            let content: string;
            if (format === 'summary') {
              content = yesNo(val);
            } else if (format === 'hectares') {
              content = HA(val);
            } else {
              content = pct(val, original.total_area_ha);
            }
            return (
              <div className={`alerts-cell-value ${cls}`.trim()}>
                {content}
                {isAggregateRow && <AggregateExcludedChip row={original} />}
              </div>
            );
          },
        }
      ]
    },
    makeVizStatusColumn<AlertsRow>({
      statuses: viz.statuses,
      actingId: viz.actingId,
      onTag: viz.tag,
      onRetry: viz.retry,
      onCancel: viz.cancel,
      t: (key: string) => String(t(key)),
    }),
    {
      id: 'actions',
      header: '',
      meta: ACTIONS_COLUMN_META,
      cell: ({ row }) => (
        <RowActions
          placement="wide"
          detailsLabel={String(t('actions.details'))}
          mapLabel={String(t('actions.map'))}
          onDetails={() => handleDetailsClick(row.original)}
          onMap={() => handleMapClick(row.original)}
        />
      ),
    },
  ];

  if (loading) return <Loading />;
  if (error && !data) return <ErrorPanel error={error} onRetry={() => window.location.reload()} />;
  if (!data) return <EmptyState message={t('state.noData')} />;

  const alertsEditionDate = dataUsed?.datasets.find((d) => d.dataset === 'alerts')?.edition_date ?? null;

  return (
    <div className="alerts-tab">
      <div className="toolbar">
        <FormatToggle value={format} onChange={setFormat} />
        <AlertsWindowChip
          window={data.window ?? null}
          onChange={(start, end) => onAlertRangeChange({ start, end })}
          editionDate={alertsEditionDate}
        />
        <button
          className="download-button"
          disabled={listIncomplete}
          title={listIncomplete ? t('completeness.exportListIncomplete') : undefined}
          onClick={() => {
            downloadCsv(
              getExportUrl(listId, 'alerts', alertRange?.start, alertRange?.end),
              listCsvFilename(listName, listId, 'alerts'),
            )
              .then(() => setDownloadError(null))
              .catch((e) => setDownloadError(exportErrorMessage(e, t)));
          }}
        >
          {t('actions.downloadCsv')}
        </button>
        <AllLocationsMapButton
          listId={listId}
          selectedLocationId={selectedRow?.location_id ?? null}
          {...allLocations.buttonProps}
        />
        {downloadError && <span className="error-text">{downloadError}</span>}
      </div>

      {viz.error && (
        <div className="viz-load-hint" role="status">
          {t('viz.loadError')}{' '}
          <button type="button" className="action-button" onClick={viz.refetch}>
            {t('state.retry')}
          </button>
        </div>
      )}

      <ListTableFilterBar
        query={listFilter.query}
        onQueryChange={listFilter.setQuery}
        status={listFilter.status}
        onStatusChange={listFilter.setStatus}
        counts={listFilter.counts}
      />
      {listFilter.rows.length === 0 && (
        <p className="list-filter-nomatch" role="status">{t('table.noMatchLocations')}</p>
      )}

      <DataTable<AlertsRow>
        data={listFilter.rows}
        columns={columns}
        aggregateRow={aggregateForTable}
        enablePagination={true}
        onRowClick={(row) => { if (row.location_id !== -1) setSelectedRow(row); }}
        selectedRowId={selectedRow?.location_id ?? null}
        initialSorting={[{ id: 'viz_status', desc: false }]}
        pageSizeOptions={[...LIST_PAGE_SIZES]}
        pageSize={pageSize}
        onPageSizeChange={setPageSize}
        rangeLabel={rangeLabel}
      />

      {showDetailDrawer && selectedRow && (
        <LocationDetailDrawer
          listId={listId}
          listName={listName}
          locationId={selectedRow.location_id}
          isOpen={showDetailDrawer}
          onClose={() => setShowDetailDrawer(false)}
          analyses={analyses}
          alertScope={scopeForSelected}
          onAlertScopeChange={handleAlertScopeChange}
          inheritedAlertRange={alertRange}
          alertsWindow={alertsWindow ?? data.window ?? null}
          lossYears={lossYears}
          mapGroup="post2020_alerts"
        />
      )}

      {showMap && selectedRow && (
        <MainMapView
          listId={listId}
          location={selectedRow}
          isOpen={showMap}
          onClose={() => { setShowMap(false); allLocations.leave(); }}
          {...(allLocations.cameFromAll
            ? {
                onBackToAllLocations: () => { setShowMap(false); allLocations.backToAll(); },
                onOpenDetails: () => { allLocations.leave(); handleDetailsClick(selectedRow); },
              }
            : {})}
          lossYears={lossYears}
          onLossYearsChange={onLossYearsChange}
          alertRange={alertRange}
          onAlertRangeChange={onAlertRangeChange}
          alertsWindow={alertsWindow ?? data.window ?? null}
          mapGroup="post2020_alerts"
        />
      )}
    </div>
  );
};

export default AlertsTab;
