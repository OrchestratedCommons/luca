// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ColumnDef } from '@tanstack/react-table';
import { useTranslation } from 'react-i18next';
import i18n from '../lib/i18n';
import { getEf, patchEfYield, getExportUrl, downloadCsv, exportErrorMessage } from '../api/endpoints';
import { EfResponse, EfRow, AlertsWindowMeta } from '../types/results';
import { useVizStatuses } from '../hooks/useVizStatuses';
import { HA, fixed, upTo, finiteNumberOrNull } from '../lib/format';
import { EF_GAS_SYMBOLS, EF_UNIT } from '../lib/efUnits';
import { getEfGasesExpanded, setEfGasesExpanded } from '../lib/prefs';
import { Loading, EmptyState, ErrorPanel } from './StateViews';
import DataTable from './DataTable';
import LocationDetailDrawer from './LocationDetailDrawer';
import InfoChip from './InfoChip';
import RowActions, { ACTIONS_COLUMN_META } from './RowActions';
import { makeVizStatusColumn } from './vizStatusColumn';
import EfMethodDrawer from './EfMethodDrawer';
import EfYieldCell from './EfYieldCell';
import {
  LIST_PAGE_SIZES,
  makeListRangeLabel,
  useListTableFilter,
  useListTablePageSize,
} from '../lib/listTable';
import ListTableFilterBar from './ListTableFilterBar';
import { initialScopeOverride, type ScopeOverrideState } from '../lib/scopeOverride';
import { listCsvFilename } from '../lib/exportFilename';
import { useMeta } from '../lib/meta';
import { defaultEfRange } from '../lib/efLookback';
import MainMapView from './MainMapView';
import AllLocationsMapButton from './AllLocationsMapButton';
import { useAllLocationsJump } from '../hooks/useAllLocationsJump';
import '../styles/EfTab.css';

interface EfTabProps {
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
  /** The list was committed part-way through this pass (no run is still computing it): a plot with no result is
   *  "not complete", never "processing", and the finished plots show their own numbers. */
  halted?: boolean;
}

/** The years of emissions behind a reporting year (the year and the 19 before it). */
const LOOKBACK_YEARS = 19;

const EMPTY_ROWS: EfRow[] = [];

const EfTab: React.FC<EfTabProps> = ({
  listId,
  listName,
  analyses,
  lossYears,
  alertRange,
  alertsWindow,
  listIncomplete = false,
  halted = false,
}) => {
  const { t } = useTranslation('common');
  const [data, setData] = useState<EfResponse | null>(null);
  const [year, setYear] = useState<number | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [gasesExpanded, setGasesExpandedState] = useState<boolean>(() => getEfGasesExpanded());
  const [selectedRow, setSelectedRow] = useState<EfRow | null>(null);
  const [showDetailDrawer, setShowDetailDrawer] = useState(false);
  const [showMethod, setShowMethod] = useState(false);
  const [locationScopes, setLocationScopes] = useState<Record<string, ScopeOverrideState>>({});
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [showMap, setShowMap] = useState(false);
  // The EF map exists only when the server published `ef_lookback` (the filtered-TCL source is configured).
  const efLookbackMeta = useMeta()?.ef_lookback ?? null;
  const viz = useVizStatuses(listId);

  const rows = data?.rows ?? EMPTY_ROWS;
  const [pageSize, setPageSize] = useListTablePageSize();
  const listFilter = useListTableFilter(rows);
  const rangeLabel = useMemo(() => makeListRangeLabel(t, rows.length), [t, rows.length]);

  // The list and year the user has selected now (the loaded year only while none was chosen), read at response time by a yield save.
  const shownRef = useRef({ listId, year: year ?? data?.year });
  shownRef.current = { listId, year: year ?? data?.year };

  useEffect(() => {
    // A response for a list or year the tab no longer shows is dropped.
    let cancelled = false;
    const fetchResults = async () => {
      try {
        setLoading(true);
        const result = await getEf(listId, year);
        if (cancelled) return;
        setData(result);
        setError(null);
      } catch (err) {
        if (cancelled) return;
        setData(null);
        setError(err instanceof Error ? err.message : i18n.t('state.loadResultsFailed', { ns: 'common' }));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    fetchResults();
    return () => {
      cancelled = true;
    };
  }, [listId, year]);

  const toggleGases = () => {
    setGasesExpandedState((prev) => {
      const next = !prev;
      setEfGasesExpanded(next);
      return next;
    });
  };

  // No factor is shown, and no download is allowed, until every location has finished (no metrics before finished).
  const processing = (data?.pending ?? 0) > 0 && !halted;
  const shownYear = data?.year ?? year ?? null;

  const scopeKey = (locId: number) => `${listId}::${locId}`;
  const scopeForSelected: ScopeOverrideState =
    (selectedRow && locationScopes[scopeKey(selectedRow.location_id)]) ?? initialScopeOverride();
  const handleAlertScopeChange = (next: ScopeOverrideState) => {
    if (!selectedRow) return;
    setLocationScopes((prev) => ({ ...prev, [scopeKey(selectedRow.location_id)]: next }));
  };
  const handleMapClick = (row: EfRow) => {
    setSelectedRow(row);
    setShowMap(true);
    setShowDetailDrawer(false);
  };
  const mapActionProps = (row: EfRow) => (efLookbackMeta
    ? { onMap: () => handleMapClick(row), mapLabel: String(t('actions.map')) }
    : {});
  // The EF map's group and look-back range, only when the server reports an ef_lookback window.
  const efMapProps = efLookbackMeta
    ? {
        mapGroup: 'ef' as const,
        efLookback: {
          years: shownYear != null ? defaultEfRange(shownYear, efLookbackMeta.window_years, efLookbackMeta.years) : [],
          pool: efLookbackMeta.years,
        },
      }
    : {};
  const handleDetailsClick = (row: EfRow) => {
    setSelectedRow(row);
    setShowDetailDrawer(true);
    setShowMap(false);
  };

  // The all-locations map can open a location's map (where this tab has one) or its details, and come back.
  const allLocations = useAllLocationsJump(rows, efLookbackMeta ? handleMapClick : null, handleDetailsClick);

  const saveYield = async (row: EfRow, yieldKgHa: number) => {
    const requestedYear = shownYear!;
    const updated = await patchEfYield(listId, row.location_id, { year: requestedYear, yield_kg_ha: yieldKgHa });
    // Apply the response only if the tab still shows the list and year it was made for.
    if (shownRef.current.listId !== listId || shownRef.current.year !== requestedYear) return;
    setData((prev) => (prev
      ? { ...prev, rows: prev.rows.map((r) => (r.location_id === updated.location_id ? updated : r)) }
      : prev));
  };

  // The columns are memoised so a cell keeps its identity across renders: an open "Add yield" input would
  // otherwise be remounted (and lose its text and focus) by any unrelated state change. The save handler is read
  // through a ref for the same reason.
  const saveRef = useRef(saveYield);
  saveRef.current = saveYield;

  /** A numeric cell: blank while processing, the row's own state word when it has no factor. */
  const numberCell = (row: EfRow, render: (r: EfRow) => React.ReactNode) => {
    if (processing || row.status !== 'ok') return <div className="ef-cell-value" />;
    return <div className="ef-cell-value">{render(row)}</div>;
  };

  const gasColumn = (key: 'co2' | 'ch4' | 'n2o'): ColumnDef<EfRow> => ({
    id: `ef_${key}`,
    header: () => <span>{EF_GAS_SYMBOLS[key]}<span className="ef-unit">{EF_UNIT}</span></span>,
    meta: { numeric: true, sortLabel: EF_GAS_SYMBOLS[key] },
    accessorFn: (row) => row.ef?.[key] ?? null,
    cell: ({ row }) => numberCell(row.original, (r) => {
      const v = finiteNumberOrNull(r.ef?.[key]);
      return v == null ? '' : fixed(v, 4);
    }),
  });

  const columns = useMemo<ColumnDef<EfRow>[]>(() => [
    {
      accessorKey: 'load_order',
      header: () => <span>{t('table.order')} <InfoChip id="load_order_vs_id" /></span>,
      meta: { numeric: true, pinned: true, sortLabel: t('table.order') },
      cell: ({ row }) => {
        const { load_order } = row.original;
        return (
          <>
            {load_order == null ? '' : load_order + 1}
            <RowActions
              placement="narrow"
              detailsLabel={String(t('actions.details'))}
              onDetails={() => handleDetailsClick(row.original)}
              {...mapActionProps(row.original)}
            />
          </>
        );
      },
    },
    { accessorKey: 'name', header: t('table.colLocationName'), size: 200 },
    {
      accessorKey: 'commodity',
      header: () => (
        <span>
          {t('table.colCommodity', { ns: 'lists' })}{' '}
          <InfoChip id="ef_commodity" />
        </span>
      ),
      meta: { sortLabel: t('table.colCommodity', { ns: 'lists' }) },
      cell: ({ row }) => row.original.commodity ?? '',
    },
    {
      accessorKey: 'status',
      header: t('upload.table.status', { ns: 'lists' }),
      meta: { sortLabel: t('upload.table.status', { ns: 'lists' }) },
      cell: ({ row }) => {
        const r = row.original;
        if (r.status === 'pending' && halted) return t('ef.notComplete');
        if (r.status === 'pending' || processing) return t('wire.state.processing');
        if (r.status === 'yield_needed') return <EfYieldCell onSave={(v) => saveRef.current(r, v)} />;
        if (r.status === 'error') {
          return (
            <span>
              {t('state.error')}
              {r.error && <span className="ef-cell-note">{r.error}</span>}
            </span>
          );
        }
        return t('enums.status.ok');
      },
    },
    {
      id: 'ef_total',
      accessorFn: (row) => row.ef?.total ?? null,
      header: () => (
        <span className="drivers-accordion-header">
          <span>
            {t('ef.col.total')}{' '}
            <InfoChip id="ef_total" />
            <span className="ef-unit">{EF_UNIT}</span>
          </span>
          <button
            type="button"
            className="drivers-accordion-toggle"
            aria-expanded={gasesExpanded}
            aria-label={gasesExpanded ? t('ef.collapseGases') : t('ef.expandGases')}
            title={gasesExpanded ? t('ef.collapseGases') : t('ef.expandGases')}
            onClick={(e) => { e.stopPropagation(); toggleGases(); }}
          >
            {gasesExpanded ? '⊟' : '⊞'}
          </button>
        </span>
      ),
      meta: { numeric: true, sortLabel: t('ef.col.total') },
      cell: ({ row }) => {
        const r = row.original;
        if (processing || r.status !== 'ok') return <div className="ef-cell-value" />;
        const total = finiteNumberOrNull(r.ef?.total);
        if (total == null) return <div className="ef-cell-value" />;
        return (
          <div className="ef-cell-value">
            {r.outside_tcl_coverage && (
              <span className="ef-coverage-warning" role="img" aria-label={t('ef.outsideCoverage')} title={t('ef.outsideCoverage')}>⚠</span>
            )}
            {fixed(total, 4)}
            {total === 0 && shownYear != null && (
              <span className="ef-cell-note">{t('ef.noLoss', { start: shownYear - LOOKBACK_YEARS, end: shownYear })}</span>
            )}
          </div>
        );
      },
    },
    ...(gasesExpanded ? [gasColumn('co2'), gasColumn('ch4'), gasColumn('n2o')] : []),
    {
      accessorKey: 'total_area_ha',
      header: t('ef.col.area'),
      meta: { numeric: true, sortLabel: t('ef.col.area') },
      cell: ({ row }) => {
        const area = finiteNumberOrNull(row.original.total_area_ha);
        return area == null || processing ? '' : HA(area);
      },
    },
    {
      accessorKey: 'yield_kg_ha',
      header: t('ef.col.yield'),
      meta: { numeric: true, sortLabel: t('ef.col.yield') },
      cell: ({ row }) => {
        const v = finiteNumberOrNull(row.original.yield_kg_ha);
        return v == null || processing ? '' : upTo(v, 4);
      },
    },
    {
      accessorKey: 'production_mg',
      header: t('ef.col.production'),
      meta: { numeric: true, sortLabel: t('ef.col.production') },
      cell: ({ row }) => numberCell(row.original, (r) => {
        const v = finiteNumberOrNull(r.production_mg);
        return v == null ? '' : HA(v);
      }),
    },
    makeVizStatusColumn<EfRow>({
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
          onDetails={() => handleDetailsClick(row.original)}
          {...mapActionProps(row.original)}
        />
      ),
    },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [t, processing, halted, gasesExpanded, shownYear, efLookbackMeta, viz.statuses, viz.actingId, viz.tag, viz.retry, viz.cancel]);

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorPanel error={error} onRetry={() => window.location.reload()} />;
  if (!data) return <EmptyState message={t('state.noData')} />;

  const downloadBlocked = listIncomplete || processing;

  return (
    <div className="ef-tab">
      <div className="toolbar">
        <div className="loss-years-selector-container">
          <label className="selector-label" htmlFor="ef-year-select">
            {t('ef.year.label')} <InfoChip id="loss_years" />
          </label>
          <select
            id="ef-year-select"
            className="ef-year-select"
            value={data.year}
            onChange={(e) => setYear(Number(e.target.value))}
          >
            {data.years_processed.map((y, i) => (
              <option key={y} value={y}>{i === 0 ? t('ef.year.latest', { year: y }) : y}</option>
            ))}
          </select>
        </div>
        <button
          className="download-button"
          disabled={downloadBlocked}
          title={downloadBlocked ? t('completeness.exportListIncomplete') : undefined}
          onClick={() => {
            downloadCsv(
              getExportUrl(listId, 'ef', undefined, undefined, data.year),
              listCsvFilename(listName, listId, `ef-${data.year}`),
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

      <p className="ef-helper">{t('ef.helper', { year: data.year, start: data.year - LOOKBACK_YEARS })}</p>
      {processing && <p className="ef-processing-note" role="status">{t('ef.processing')}</p>}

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

      <DataTable<EfRow>
        data={listFilter.rows}
        columns={columns}
        onRowClick={(row) => setSelectedRow(row)}
        selectedRowId={selectedRow?.location_id ?? null}
        enablePagination={true}
        initialSorting={[{ id: 'viz_status', desc: false }]}
        pageSizeOptions={[...LIST_PAGE_SIZES]}
        pageSize={pageSize}
        onPageSizeChange={setPageSize}
        rangeLabel={rangeLabel}
      />

      <p className="ef-note">{t('ef.note')}</p>
      <button type="button" className="ef-method-link" onClick={() => setShowMethod(true)}>
        {t('ef.method.link')} →
      </button>
      {showMethod && <EfMethodDrawer onClose={() => setShowMethod(false)} />}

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
          // The EF group and its default look-back range, so the drawer's map shows the EF layer.
          {...efMapProps}
        />
      )}

      {showMap && selectedRow && efLookbackMeta && (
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
          // The EF group's profile opens the map on the look-back layer with loss and alerts hidden.
          {...efMapProps}
        />
      )}

    </div>
  );
};

export default EfTab;
