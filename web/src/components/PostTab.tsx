// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useState, useMemo } from 'react';
import { ColumnDef } from '@tanstack/react-table';
import { useTranslation } from 'react-i18next';
import i18n from '../lib/i18n';
import { getPost2020, getExportUrl, downloadCsv, exportErrorMessage } from '../api/endpoints';
import { Post2020Response, Post2020Row, FormatMode, AlertsWindowMeta } from '../types/results';
import { useVizStatuses } from '../hooks/useVizStatuses';
import { HA, pct, yesNo, alertTintClass, finiteNumberOrNull } from '../lib/format';
import { DRIVER_KEYS } from '../lib/drivers';
import { driverLabel, formatDominantDriver } from '../lib/driverDisplay';
import { useDriverLabels } from '../lib/meta';
import { Loading, EmptyState, ErrorPanel } from './StateViews';
import FormatToggle from './FormatToggle';
import LossYearsSelector from './LossYearsSelector';
import { recomputeLossData, makeLossSortingFn } from '../lib/lossYears';
import DataTable from './DataTable';
import LocationDetailDrawer from './LocationDetailDrawer';
import MainMapView from './MainMapView';
import InfoChip from './InfoChip';
import AggregateExcludedChip from './AggregateExcludedChip';
import { isNoDataAggregate, isWithheldAggregate } from '../lib/aggregateRow';
import AreaReconciliationMark from './AreaReconciliationMark';
import AllLocationsMapButton from './AllLocationsMapButton';
import { useAllLocationsJump } from '../hooks/useAllLocationsJump';
import RowActions, { ACTIONS_COLUMN_META } from './RowActions';
import { makeVizStatusColumn } from './vizStatusColumn';
import { getDriversExpanded, setDriversExpanded } from '../lib/prefs';
import {
  LIST_PAGE_SIZES,
  makeListRangeLabel,
  useListTableFilter,
  useListTablePageSize,
} from '../lib/listTable';
import ListTableFilterBar from './ListTableFilterBar';
import { isMeasured, wireStateLabel } from '../lib/wireState';
import { initialScopeOverride, type ScopeOverrideState } from '../lib/scopeOverride';
import { listCsvFilename } from '../lib/exportFilename';
import '../styles/PostTab.css';

interface PostTabProps {
  listId: string;
  /** The list name the CSV download is named from. Absent: the `list-<id>-<analysis>.csv` name. */
  listName?: string;
  analyses?: string[];
  lossYears: number[];
  onLossYearsChange: (years: number[]) => void;
  alertRange: { start: string; end: string } | null;
  onAlertRangeChange: (r: { start: string; end: string } | null) => void;
  alertsWindow?: AlertsWindowMeta | null;
  /** The list has not finished: the list-level CSV is refused until it has (no exports until finished). */
  listIncomplete?: boolean;
}

const PostTab: React.FC<PostTabProps> = ({
  listId,
  listName,
  analyses,
  lossYears,
  onLossYearsChange,
  alertRange,
  onAlertRangeChange,
  alertsWindow,
  listIncomplete = false,
}) => {
  const { t } = useTranslation('common');
  const driverLabels = useDriverLabels();
  const [data, setData] = useState<Post2020Response | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [format, setFormat] = useState<FormatMode>('hectares');
  const [selectedRow, setSelectedRow] = useState<Post2020Row | null>(null);
  const [showDetailDrawer, setShowDetailDrawer] = useState(false);
  const [showMap, setShowMap] = useState(false);
  const [locationScopes, setLocationScopes] = useState<Record<string, ScopeOverrideState>>({});
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const viz = useVizStatuses(listId);

  // Keep this useMemo unconditional, before any early returns
  const displayData = useMemo(
    () => (data ? recomputeLossData(data.rows, data.aggregate, lossYears)
                : { rows: [], aggregate: null }),
    [data, lossYears]
  );

  // The list page's ONE paging/filter mechanism (shared with AlertsTab through lib/listTable): 50/100 rows
  // per page from the prefs store, and a search + status filter over the WHOLE served list, so a page
  // shows a slice of the whole-list result, never the whole list on one page.
  const [pageSize, setPageSize] = useListTablePageSize();
  const listFilter = useListTableFilter(displayData.rows);
  const rangeLabel = useMemo(
    () => makeListRangeLabel(t, displayData.rows.length),
    [t, displayData.rows.length],
  );

  const [driversExpanded, setDriversExpandedState] = useState<boolean>(() => getDriversExpanded());
  const toggleDrivers = () => {
    setDriversExpandedState(prev => {
      const next = !prev;
      setDriversExpanded(next);
      return next;
    });
  };

  const aggregateForTable = useMemo(() => {
    if (!displayData.aggregate) return null;
    return {
      ...displayData.aggregate,
      pending: data?.pending,
      total: data?.total,
      locations_error: data?.locations_error,
    };
  }, [displayData.aggregate, data?.pending, data?.total, data?.locations_error]);

  // The "All locations" rule shared with AlertsTab (lib/aggregateRow): withheld while any member is unfinished
  // ("N of M pending") or when every member is in error ("M of M without data"); otherwise the totals over the
  // members with results, each with the excluded-locations note when some members are in error.
  const isWithheld = (row: Post2020Row): boolean => (
    isWithheldAggregate(row.pending, row.total, row.locations_error)
  );

  const formatNumericOrBlank = (v: number | null | undefined): string => {
    const value = finiteNumberOrNull(v);
    return value == null ? '' : HA(value);
  };

  useEffect(() => {
    // A response for a list the tab no longer shows (a fast switch between lists) is dropped.
    let cancelled = false;
    const fetchResults = async () => {
      try {
        setLoading(true);
        const result = await getPost2020(listId);
        if (cancelled) return;
        setData(result);
        setError(null);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : i18n.t('state.loadResultsFailed', { ns: 'common' }));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    fetchResults();
    return () => {
      cancelled = true;
    };
  }, [listId]);

  const scopeKey = (locId: number) => `${listId}::${locId}`;

  const scopeForSelected: ScopeOverrideState =
    (selectedRow && locationScopes[scopeKey(selectedRow.location_id)]) ?? initialScopeOverride();

  const handleAlertScopeChange = (next: ScopeOverrideState) => {
    if (!selectedRow) return;
    setLocationScopes((prev) => ({ ...prev, [scopeKey(selectedRow.location_id)]: next }));
  };

  const handleRowClick = (row: Post2020Row) => {
    if (row.location_id === -1) return; // Don't open detail for aggregate row
    setSelectedRow(row);
  };

  const handleDetailsClick = (row: Post2020Row) => {
    if (row.location_id === -1) return; // Don't open detail for aggregate row
    setSelectedRow(row);
    setShowDetailDrawer(true);
    setShowMap(false);
  };

  const handleMapClick = (row: Post2020Row) => {
    if (row.location_id === -1) return; // Don't open map for aggregate row
    setSelectedRow(row);
    setShowMap(true);
    setShowDetailDrawer(false);
  };

  // The all-locations map can open a location's map or its details, and come back.
  const allLocations = useAllLocationsJump(displayData.rows, handleMapClick, handleDetailsClick);

  const columns: ColumnDef<Post2020Row>[] = [
    {
      accessorKey: 'load_order',
      header: () => <span>{t('table.order')} <InfoChip id="load_order_vs_id" /></span>,
      // Pinned to the left edge while the table scrolls horizontally (DataTable.css `*--pinned`).
      meta: { numeric: true, pinned: true, sortLabel: t('table.order') },
      cell: ({ row }) => {
        const { load_order, location_id } = row.original;
        if (location_id === -1) return '—';
        // At narrow widths the DETAILS/MAP pair renders here, stacked (see AlertsTab / DataTable.css).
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
      // The measured value is shown UNCHANGED; when the pipeline cannot reconcile
      // it with the requested size the mark is rendered beside it (never in place of it).
      cell: ({ row }) => {
        const isAggregateRow = row.original.location_id === -1;
        const state = row.original.wire_state;
        if (!isAggregateRow && !isMeasured(state)) {
          return wireStateLabel(t, state);
        }
        const area = finiteNumberOrNull(row.original.total_area_ha);
        return (
          <>
            {area == null ? '' : HA(area)}
            <AreaReconciliationMark
              notReconciled={row.original.area_not_reconciled}
              deviation={row.original.area_deviation}
            />
            {isAggregateRow && area != null && <AggregateExcludedChip row={row.original} />}
          </>
        );
      },
    },
    {
      accessorKey: 'sbtn_loss_ha',
      header: () => <span>{t('table.sbtn')} <InfoChip id="post2020_sbtn" /></span>,
      meta: { numeric: true, sortLabel: t('table.sbtn') },
      sortingFn: makeLossSortingFn('sbtn_loss_ha', format),   // sort key === displayed scoped %
      cell: ({ row }) => {
        const isAggregateRow = row.original.location_id === -1;
        const state = row.original.wire_state;
        const pending = row.original.pending;
        const total = row.original.total;
        if (isAggregateRow && isWithheld(row.original)) {
          return (
            <div className="value-cell">
              {isNoDataAggregate(pending, total, row.original.locations_error)
                ? t('table.nOfMNoData', { n: row.original.locations_error, m: total })
                : t('table.nOfMPending', { n: pending, m: total })}
            </div>
          );
        }
        if (!isAggregateRow && !isMeasured(state)) {
          return <div className="value-cell">{wireStateLabel(t, state)}</div>;
        }
        if (lossYears.length === 0) {
          return <div className="value-cell">—</div>;
        }

        const val = finiteNumberOrNull(row.original.sbtn_loss_ha);
        if (val == null) return <div className="value-cell" />;

        // .alerts-cell--present is defined in ../styles/AlertsTab.css (bundled globally by Vite)
        const cls = !isAggregateRow ? alertTintClass(val) : '';
        const note = isAggregateRow ? <AggregateExcludedChip row={row.original} /> : null;
        if (format === 'summary') {
          return <div className={`value-cell ${cls}`.trim()}>{yesNo(val)}{note}</div>;
        }
        if (format === 'hectares') {
          return <div className={`value-cell ${cls}`.trim()}>{HA(val)}{note}</div>;
        }
        return <div className={`value-cell ${cls}`.trim()}>{pct(val, row.original.total_area_ha)}{note}</div>;
      },
    },
    {
      accessorKey: 'jrc_loss_ha',
      header: () => <span>{t('table.jrc')} <InfoChip id="post2020_jrc" /></span>,
      meta: { numeric: true, sortLabel: t('table.jrc') },
      sortingFn: makeLossSortingFn('jrc_loss_ha', format),   // sort key === displayed scoped %
      cell: ({ row }) => {
        const isAggregateRow = row.original.location_id === -1;
        const state = row.original.wire_state;
        if (isAggregateRow && isWithheld(row.original)) {
          return <div className="value-cell" />;
        }
        if (!isAggregateRow && !isMeasured(state)) {
          return <div className="value-cell">{wireStateLabel(t, state)}</div>;
        }
        if (lossYears.length === 0) {
          return <div className="value-cell">—</div>;
        }

        const val = finiteNumberOrNull(row.original.jrc_loss_ha);
        if (val == null) return <div className="value-cell" />;

        // .alerts-cell--present is defined in ../styles/AlertsTab.css (bundled globally by Vite)
        const cls = !isAggregateRow ? alertTintClass(val) : '';
        const note = isAggregateRow ? <AggregateExcludedChip row={row.original} /> : null;
        if (format === 'summary') {
          return <div className={`value-cell ${cls}`.trim()}>{yesNo(val)}{note}</div>;
        }
        if (format === 'hectares') {
          return <div className={`value-cell ${cls}`.trim()}>{HA(val)}{note}</div>;
        }
        return <div className={`value-cell ${cls}`.trim()}>{pct(val, row.original.total_area_ha)}{note}</div>;
      },
    },
    {
      accessorKey: 'dominant_driver',
      header: () => (
        <span className="drivers-accordion-header">
          {t('table.colDominantDriver')} <InfoChip id="dominant_driver" />{' '}
          <button
            type="button"
            className="drivers-accordion-toggle"
            aria-expanded={driversExpanded}
            aria-label={driversExpanded ? t('table.collapseDriverColumns') : t('table.expandDriverColumns')}
            title={driversExpanded ? t('table.collapseDriverClasses') : t('table.expandDriverClasses')}
            onClick={(e) => { e.stopPropagation(); toggleDrivers(); }}
          >
            {driversExpanded ? '⊟' : '⊞'}
          </button>
        </span>
      ),
      meta: { sortLabel: t('table.colDominantDriver') },
      cell: ({ row }) => {
        const original = row.original;
        const isAggregateRow = original.location_id === -1;
        if (isAggregateRow && isWithheld(original)) {
          return '';
        }
        if (!isAggregateRow && !isMeasured(original.wire_state)) {
          return wireStateLabel(t, original.wire_state);
        }
        return (
          <span title={original.is_tie ? t('table.driversTie') : undefined}>
            {formatDominantDriver(t, original, driverLabels)}
          </span>
        );
      },
    },
    ...(driversExpanded ? DRIVER_KEYS.map(key => ({
      accessorKey: `driver_${key}_ha`,
      // Label from the catalog by enum key; column ORDER still from DRIVER_KEYS.
      header: () => (
        <span>{driverLabel(t, key, driverLabels)} <InfoChip id={`driver_${key}`} /></span>
      ),
      meta: { numeric: true, sortLabel: driverLabel(t, key, driverLabels) },
      cell: ({ row }: { row: { original: Post2020Row } }) => {
        const original = row.original;
        const isAggregateRow = original.location_id === -1;
        if (isAggregateRow && isWithheld(original)) {
          return '';
        }
        if (!isAggregateRow && !isMeasured(original.wire_state)) {
          return wireStateLabel(t, original.wire_state);
        }
        const driverKey = `driver_${key}_ha` as keyof Post2020Row;
        const text = formatNumericOrBlank(original[driverKey] as number | null | undefined);
        if (!isAggregateRow || text === '') return text;
        return <>{text}<AggregateExcludedChip row={original} /></>;
      },
    })) : []),
    makeVizStatusColumn<Post2020Row>({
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
  if (error) return <ErrorPanel error={error} onRetry={() => window.location.reload()} />;
  if (!data) return <EmptyState message={t('state.noData')} />;

  return (
    <div className="post-tab">
      <div className="toolbar">
        <FormatToggle value={format} onChange={setFormat} />
        <LossYearsSelector selected={lossYears} onChange={onLossYearsChange} />
        <button
          className="download-button"
          disabled={listIncomplete}
          title={listIncomplete ? t('completeness.exportListIncomplete') : undefined}
          onClick={() => {
            downloadCsv(getExportUrl(listId, "post2020"), listCsvFilename(listName, listId, 'post2020'))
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

      <DataTable<Post2020Row>
        data={listFilter.rows}
        columns={columns}
        aggregateRow={aggregateForTable}
        onRowClick={handleRowClick}
        selectedRowId={selectedRow?.location_id ?? null}
        enablePagination={true}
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
          alertsWindow={alertsWindow}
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
          alertsWindow={alertsWindow}
          mapGroup="post2020_alerts"
        />
      )}

    </div>
  );
};

export default PostTab;