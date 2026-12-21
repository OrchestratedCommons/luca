// SPDX-License-Identifier: Apache-2.0

// The header of the location detail drawer: the CSV and PDF actions, the explanation for a
// disabled action and the strip that carries PDF refusals.

import React from 'react';
import { useTranslation } from 'react-i18next';
import { downloadCsv, exportErrorMessage, getLocationExportUrl } from '../api/endpoints';
import { locationCsvFilename } from '../lib/exportFilename';
import type { DateRange } from '../lib/format';
import { resolveCaptureReadinessBudgetMs } from '../lib/captureReadinessConfig';
import { isMeasured, wireStateLabel, type NonMeasuredState } from '../lib/wireState';
import { buildPdfReportLabels } from '../lib/pdfReportLabels';
import { availableReportGroups, isEfOnlyReport } from '../lib/pdfReportChoice';
import { drawerMapMounted } from './LocationDetailDrawer.mapGroup';
import PdfReportButton from './PdfReportButton';
import type { useCaptureReadinessSource } from '../hooks/useCaptureReadinessSource';
import type { LocationDetailWireSafe } from './LocationDetailDrawer.sections';

type PdfButtonProps = React.ComponentProps<typeof PdfReportButton>;

/** What the drawer hands the header for the report choice; the header adds the groups this location has. */
export type DrawerPdfGroups = Omit<NonNullable<PdfButtonProps['groups']>, 'available' | 'dataUsedEf'> & {
  hasEf: boolean;
  efLookbackMeta: unknown;
  efYears: readonly unknown[] | null;
  /** The EF analysis is finished for this location (the drawer's `efView` is a table). */
  efMeasured: boolean;
};

interface DrawerHeaderProps {
  listId: string;
  listName?: string;
  locationId: number;
  analyses?: string[];
  rangeArg: DateRange | undefined;
  isCurrentDetail: boolean;
  currentDetail: LocationDetailWireSafe | null;
  vizgridExportReady: boolean;
  /** The group wiring for the report choice (absent: today's single button). */
  pdfGroups?: DrawerPdfGroups;
  boundaryMapRoot: HTMLDivElement | null;
  pdfSections: PdfButtonProps['sections'];
  pdfEf?: PdfButtonProps['ef'];
  pdfLabels: ReturnType<typeof buildPdfReportLabels> | null;
  readLegend: PdfButtonProps['readLegend'];
  source: ReturnType<typeof useCaptureReadinessSource>;
  pdfMessageSlot: HTMLDivElement | null;
  setPdfMessageSlot: (node: HTMLDivElement | null) => void;
  downloadError: string | null;
  setDownloadError: (message: string | null) => void;
  onClose: () => void;
}

export const DrawerHeader: React.FC<DrawerHeaderProps> = ({
  listId,
  listName,
  locationId,
  analyses,
  rangeArg,
  isCurrentDetail,
  currentDetail,
  vizgridExportReady,
  pdfGroups,
  boundaryMapRoot,
  pdfSections,
  pdfEf,
  pdfLabels,
  readLegend,
  source,
  pdfMessageSlot,
  setPdfMessageSlot,
  downloadError,
  setDownloadError,
  onClose,
}) => {
  const { t } = useTranslation(['lists', 'map']);
  const post2020State = currentDetail?.post2020_wire_state;
  const alertsState = currentDetail?.alerts_wire_state;
  // The client CSV gate mirrors the server chokepoint (`assert_detail_export_finished` in
  // `app/results/integrity.py`): the CSV is exportable iff every detail analysis the list
  // declares is finished, and an absent or empty declared set means both are in scope, exactly
  // as the server treats an empty declared set. An alerts-only list therefore keeps its CSV
  // once alerts is Complete.
  const detailExportAnalyses = (['post2020', 'alerts'] as const).filter(
    (a) => !analyses || analyses.length === 0 || analyses.includes(a),
  );
  const stateOf = (a: 'post2020' | 'alerts') =>
    a === 'alerts' ? alertsState : post2020State;
  // `isMeasured` narrows to 'Complete', so an unfinished analysis yields its own state.
  const unfinishedState = (a: 'post2020' | 'alerts'): NonMeasuredState | undefined => {
    const s = stateOf(a);
    return isMeasured(s) ? undefined : s;
  };
  const firstUnfinishedExport = detailExportAnalyses.find((a) => unfinishedState(a) !== undefined);
  const csvEnabled = firstUnfinishedExport === undefined;
  // The PDF's content is post2020-based: render it only when post2020 is in scope, and keep it
  // disabled until that analysis is measured.
  const pdfInScope = detailExportAnalyses.includes('post2020');
  // The same predicate as the drawer's map mount (never a second copy that can disagree).
  const boundaryMounted = drawerMapMounted({
    post2020Measured: isMeasured(post2020State),
    hasGeometry: !!currentDetail?.geometry_geojson,
    shownGroup: pdfGroups?.shownGroup ?? 'post2020_alerts',
    efMeasured: pdfGroups?.efMeasured ?? false,
  });
  // The report choice: a second group (EF) exists only with the EF analysis, the map meta and fetched EF years.
  const reportGroups = pdfGroups
    ? availableReportGroups({
        pdfInScope,
        hasEf: pdfGroups.hasEf,
        efLookbackMeta: pdfGroups.efLookbackMeta,
        efYears: pdfGroups.efYears,
        // Post-2020 unfinished but the EF map is mounted on a finished EF analysis: the EF report alone.
        efReportOnly: !isMeasured(post2020State) && boundaryMounted,
      })
    : [];
  const efOnlyReport = isEfOnlyReport(reportGroups);
  const pdfEnabled = (isMeasured(post2020State) || efOnlyReport) && vizgridExportReady;
  // The header explanation names the first unfinished in-scope analysis (the same
  // `wireStateLabel` text the body renders) and is the accessible reason for each disabled
  // button via `aria-describedby`.
  const headerStateLabel = firstUnfinishedExport
    ? wireStateLabel(t, unfinishedState(firstUnfinishedExport))
    : null;
  const HEADER_STATE_ID = 'drawer-header-state';
  // The readiness gate is supplied only when the boundary map is mounted. The no-geometry path
  // keeps failing fast via `mapRoot === null` instead of waiting out a budget. An unfinished
  // drawer offers the PDF button, but disabled: only a measured post2020 drawer supplies the
  // readiness gate.

  return (
    <>
      <div className="drawer-header">
        <h2 id="location-drawer-title">{t('drawer.title')}</h2>
        <div className="drawer-header-actions">
          {isCurrentDetail && (
            <>
              {downloadError && <span className="location-edit-error" style={{ marginRight: '8px' }}>{downloadError}</span>}
              {/* The CSV action names its format and is offered only once every declared
                  detail analysis is finished (the server predicate mirrored, see
                  `detailExportAnalyses` above). The download name comes from
                  `locationCsvFilename`. The server-side refusal of unfinished analyses
                  (app/api/routers/detail.py) stays the backstop. */}
              <button
                className="download-button"
                disabled={!csvEnabled}
                aria-describedby={csvEnabled ? undefined : HEADER_STATE_ID}
                onClick={() => {
                  downloadCsv(getLocationExportUrl(listId, locationId, rangeArg), locationCsvFilename(listName, locationId))
                    .then(() => setDownloadError(null))
                    .catch((e) => setDownloadError(exportErrorMessage(e, t)));
                }}
              >
                {t('actions.downloadCsv', { ns: 'common' })}
              </button>
              {currentDetail && (pdfInScope || efOnlyReport) && (
                <PdfReportButton
                  listId={listId}
                  locId={currentDetail.location_id}
                  analysis={efOnlyReport ? 'ef' : 'post2020'}
                  mapRoot={boundaryMapRoot}
                  disabled={!pdfEnabled}
                  ariaDescribedBy={pdfEnabled || !headerStateLabel ? undefined : HEADER_STATE_ID}
                  title={`${currentDetail.name || t('drawer.locationFallbackName', { id: currentDetail.location_id })} — ${currentDetail.location_id}`}
                  filenameBase={`location-${currentDetail.location_id}-report.pdf`}
                  sections={pdfSections}
                  ef={pdfEf}
                  groups={
                    pdfGroups && (reportGroups.length > 1 || efOnlyReport)
                      ? { ...pdfGroups, available: reportGroups, dataUsedEf: currentDetail.data_used_ef }
                      : undefined
                  }
                  totalAreaLabel={pdfLabels?.totalAreaLabel}
                  dataUsed={currentDetail.data_used}
                  // The report footer names the list and the location, with the location's order in the tables
                  // (`load_order + 1`, as the table's Order column shows it); a location with no order prints the names
                  // alone, never its id in the order's parentheses (an id is not an order).
                  footerInfo={{
                    listName: listName ?? '',
                    locationName:
                      currentDetail.name || t('drawer.locationFallbackName', { id: currentDetail.location_id }),
                    order: currentDetail.load_order != null ? currentDetail.load_order + 1 : null,
                  }}
                  readLegend={readLegend}
                  readiness={
                    boundaryMounted
                      ? {
                          readReadiness: source.readReadiness,
                          subscribeReadiness: source.subscribeReadiness,
                          // The budget is a resolver, read at click time (never a resolved
                          // number that would freeze for the component's life).
                          resolveBudgetMs: resolveCaptureReadinessBudgetMs,
                        }
                      : undefined
                  }
                  messageSlot={pdfMessageSlot}
                />
              )}
            </>
          )}
          <button className="close-button" aria-label={t('actions.close', { ns: 'common' })} onClick={onClose}>×</button>
        </div>
        {/* The processing explanation, in the header area beside the two disabled downloads:
            the same `wireStateLabel` text the body renders, naming the first unfinished
            in-scope analysis. `aria-describedby` on each disabled button points here so the
            reason is programmatically available. */}
        {currentDetail && headerStateLabel && (
          <span id={HEADER_STATE_ID} className="drawer-header-state">{headerStateLabel}</span>
        )}
      </div>
      {/* The PDF refusal strip: directly below the header's buttons, full width, hidden while empty. */}
      <div ref={setPdfMessageSlot} className="drawer-header-message" data-testid="drawer-header-message" />
    </>
  );
};
