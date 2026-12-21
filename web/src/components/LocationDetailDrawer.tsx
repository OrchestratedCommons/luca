// SPDX-License-Identifier: Apache-2.0

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../lib/i18n';
import { getEfLocationYears, getLocationDetail, updateLocation } from '../api/endpoints';
import { LocationDetail, type AlertsWindowMeta } from '../types/results';
import { HA, pct, finiteNumberOrNull, type DateRange } from '../lib/format';
import { useDriverLabels, useMeta } from '../lib/meta';
import { defaultEfRange } from '../lib/efLookback';
import { efYearFromMeta } from './MapLayers.paint';
import { cellWindowForBounds } from '../lib/renderBands';
import { useCellDetailMode } from '../lib/useCellDetailMode';
import { driverLabelMap, formatDominantDriver } from '../lib/driverDisplay';
import type { InfoKey } from '../lib/infoRegistry';
import { Loading, ErrorPanel } from './StateViews';
import { getDriversExpanded, setDriversExpanded } from '../lib/prefs';
import { assembleDriverPie, GNW_DRIVER_GROUPS } from '../lib/lossChart';
import { assemblePdfDataSections, efYearsUnfinished, type PdfDataSections, type PdfEfInput } from '../lib/pdfReportData';
import { buildPdfReportLabels, legendValueSuffix } from '../lib/pdfReportLabels';
import InfoChip from './InfoChip';
import LocationMapSurface from './LocationMapSurface';
import { setZarrVeil } from '../lib/pdfCapture';
import { buildLegendSnapshot, type MapKeyLiveState } from '../lib/pdfLegend';
import { useModalFocus } from '../hooks/useModalFocus';
import '../styles/LocationDetailDrawer.css';
import { isMeasured, wireStateLabel } from '../lib/wireState';
import { commitIfCurrent, makeGate, nextRequestId } from '../lib/scopedCommit';
import { vizgridAnalysisStateFor } from '../lib/captureAnalysisInput';
import { useVizgridMap } from '../hooks/useVizgridMap';
import { resetCellDetailModeOnOpen } from '../lib/cellDetailMode';
import { useDevicePixelRatio } from '../lib/rleaflet';
// The Clear flow (the two routes, the consent dialog and the outcome sentences) lives in
// `hooks/useVizClear`, so the drawer and the map's Clear chip drive the same code. What stays
// here is the drawer's own rendering: the status line beside the map box and the panel node the
// Clear chip hosts in its sheet.
import { useVizClear } from '../hooks/useVizClear';
import MapClearPanel from './MapClearPanel';
import {
  initialScopeOverride,
  isAlertsOverridden,
  resolveEffectiveAlerts,
  type ScopeOverrideState,
} from '../lib/scopeOverride';
import { useDrawerReadinessPublisher, useDrawerTileEpoch } from './LocationDetailDrawer.readiness';
import { AlertsSection, EfSection, IdentitySection, LossSection, type LocationDetailWireSafe } from './LocationDetailDrawer.sections';
import { DrawerHeader, type DrawerPdfGroups } from './LocationDetailDrawer.header';
import { drawerMapMounted, useDrawerMapGroup } from './LocationDetailDrawer.mapGroup';
import type { MapGroupId } from '../lib/mapGroups';
import type { EfLookbackProp } from './MapView.efLookback';
import { useVizgridProp, vizgridBoundsFor, vizgridStatusTextFor } from './LocationDetailDrawer.vizgrid';

interface LocationDetailDrawerProps {
  listId: string;
  /** The list name, when the host already holds it, used to name the location CSV download.
   *  When absent, the name is built from the location id alone. */
  listName?: string;
  locationId: number;
  isOpen: boolean;
  onClose: () => void;
  analyses?: string[];
  alertScope?: ScopeOverrideState | null;
  onAlertScopeChange?: (next: ScopeOverrideState) => void;
  inheritedAlertRange?: DateRange | null;
  alertsWindow?: AlertsWindowMeta | null;
  /** The active loss-years range (the list-level filter the legend reports). */
  lossYears?: number[];
  /** The map group of the tab that raised the drawer (default post2020_alerts) and, for the EF group, its look-back. */
  mapGroup?: MapGroupId;
  efLookback?: EfLookbackProp;
}

const LocationDetailDrawer: React.FC<LocationDetailDrawerProps> = ({
  listId,
  listName,
  locationId,
  isOpen,
  onClose,
  analyses,
  alertScope,
  onAlertScopeChange,
  inheritedAlertRange,
  alertsWindow,
  mapGroup,
  efLookback,
  lossYears,
}) => {
  void onAlertScopeChange;
  void alertsWindow;
  const { t } = useTranslation(['lists', 'map']);
  const driverLabels = useDriverLabels();
  const [detail, setDetail] = useState<LocationDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [nameDraft, setNameDraft] = useState('');
  const [annotationDraft, setAnnotationDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const activeRequestIdRef = useRef(0);
  const liveRef = useRef(true);
  const gate = useMemo(() => makeGate(activeRequestIdRef, liveRef), []);
  // The boundary-map root is held as state (set via a ref callback), not a plain ref: reading
  // `ref.current` during render yields null before the commit assigns it, which would pass
  // mapRoot=null to PdfReportButton and make the location PDF fail closed on every click. A
  // state bump on mount re-renders the button with the live node.
  const [boundaryMapRoot, setBoundaryMapRoot] = useState<HTMLDivElement | null>(null);
  // The map-key snapshot holder. A ref, not state: MapLayers publishes on every opacity drag
  // and a state setter here would re-render the drawer on every drag.
  const mapKeyStateRef = useRef<MapKeyLiveState | null>(null);

  const {
    source,
    analysisRef,
    epochRef,
    basemapId,
    publishReadinessNow,
    handleReadinessSubstrate,
  } = useDrawerReadinessPublisher();

  // The master analysis-layers ON/OFF toggle is a view veil, not a settings edit: local
  // component state defaulting ON on every drawer open, never persisted, never written to
  // prefs or the template. The single writer re-applies the veil whenever the root identity
  // changes or the toggle flips. Because the effect returns setZarrVeil's restore closure,
  // changing the root or toggle (or unmounting) hands the node back to its prior veil state.
  const [zarrOn, setZarrOn] = useState<boolean>(true);
  // The slot below the map box where the map's chip sheet opens. Held as state so the map
  // re-renders with the node once it mounts.
  const [mapSheetSlot, setMapSheetSlot] = useState<HTMLDivElement | null>(null);
  // The PDF button's refusal and failure lines render in a full-width strip below the header
  // buttons, never inline in the button row: a refusal that names what is pending is a
  // sentence, and the header row must keep its buttons on one line.
  const [pdfMessageSlot, setPdfMessageSlot] = useState<HTMLDivElement | null>(null);

  // The drawer stays mounted while `isOpen` toggles or the location changes, so `zarrOn` is
  // reset to its default (ON) on every open and on every location or list change, never
  // persisted. A carried-over OFF is indistinguishable from a location with no data (a false
  // negative); persistence is the opposite of the fix.
  useEffect(() => {
    setZarrOn(true);
  }, [isOpen, locationId, listId]);

  // The opening rule on this surface too: every Location map opens with the user's cell-detail
  // choice at the default (Max), even if Auto was chosen earlier in the session. A drawer opened
  // at a fit zoom where native cannot be drawn therefore opens in the forced Auto state (the
  // choice is Max, the screen cannot show it, and the reason statement says so) instead of
  // inheriting an earlier Auto. One declaration (`resetCellDetailModeOnOpen`), shared with the
  // dialog's own open effect.
  //
  // This fires on a closed-to-open transition (or a Location change while open), never on the
  // initial mount. The ref compares `listId` too: a List switch is a new Location map, and the
  // `zarrOn` reset above treats it as one, so the two effects agree on what "opened" means.
  const prevCellDetailOpenRef = useRef<{ open: boolean; locationId: number | null; listId: string }>({
    open: isOpen,
    locationId,
    listId,
  });
  useEffect(() => {
    const prev = prevCellDetailOpenRef.current;
    const opened = isOpen && (!prev.open || prev.locationId !== locationId || prev.listId !== listId);
    prevCellDetailOpenRef.current = { open: isOpen, locationId, listId };
    if (opened) resetCellDetailModeOnOpen();
  }, [isOpen, locationId, listId]);

  // One writer: veil = NOT zarrOn (zarrOn true means analysis layers shown, so unveiled). The
  // cleanup closes the veil, so the effect re-runs cleanly on every [root, zarrOn] change.
  useEffect(() => setZarrVeil(boundaryMapRoot, !zarrOn), [boundaryMapRoot, zarrOn]);

  useEffect(() => {
    liveRef.current = true;
    return () => {
      liveRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (detail) {
      setNameDraft(detail.name ?? '');
      setAnnotationDraft(detail.annotation ?? '');
    }
  }, [detail]);

  const handleSave = async () => {
    const name = nameDraft.trim();
    if (!name) {
      setSaveError(t('drawer.nameRequired'));
      return;
    }

    const requestId = activeRequestIdRef.current;

    try {
      setSaving(true);
      setSaveError(null);
      const updated = await updateLocation(listId, locationId, { name, annotation: annotationDraft });
      commitIfCurrent(gate, requestId, updated, (u) => {
        setDetail((prev) => {
          if (!prev || prev.location_id !== u.location_id) {
            return prev;
          }
          if (prev.name === u.name && prev.annotation === u.annotation) {
            return prev;
          }
          return { ...prev, name: u.name, annotation: u.annotation };
        });
      });
    } catch (err) {
      commitIfCurrent(gate, requestId, err instanceof Error ? err.message : t('drawer.saveFailed'), setSaveError);
    } finally {
      setSaving(false);
    }
  };

  const [driversExpanded, setDriversExpandedState] = useState<boolean>(() => getDriversExpanded());
  const toggleDrivers = () => {
    setDriversExpandedState(prev => {
      const next = !prev;
      setDriversExpanded(next);
      return next;
    });
  };

  const scope = alertScope ?? initialScopeOverride();
  const effectiveAlerts = resolveEffectiveAlerts(scope, inheritedAlertRange ?? null);
  const rangeArg = isAlertsOverridden(scope) ? (effectiveAlerts.range ?? undefined) : undefined;

  // The drawer is one of the two surfaces that render the analysis grid. It owns the grid
  // request; the map that knows the zoom is its child, so the zoom arrives here through
  // `onZoomChange` rather than being read here.
  const cellDetailMode = useCellDetailMode();
  // The display's pixel ratio is an input to the one client path (the drawer's map child reads
  // its own ratio for the chip's claim; this one drives the request).
  const devicePixelRatio = useDevicePixelRatio();
  // `null` until the child's map instance exists. The drawer has no zoom state of its own, and
  // in Auto the request does not carry the zoom at all.
  const [mapZoom, setMapZoom] = useState<number | null>(null);
  // The map's settled visible bbox, reported by LocationBoundaryMap on the same `zoomend
  // moveend` events as the zoom. The grid request's `view` and `zoom` must come from the same
  // source: pinning `view` to the geometry bbox while `zoom` was the live map zoom made a
  // zoom-in ask for the whole Location (an oversized bbox) and made a pan show cells only
  // inside the geometry. `null` until the map reports, so no drawn request is built before the
  // view is known.
  const [mapView, setMapView] = useState<[number, number, number, number] | null>(null);
  // A stable handler that ignores an unchanged bbox: Leaflet fires `moveend` on every gesture,
  // and a fresh tuple would re-run the request effect and re-issue a byte-identical fetch.
  // Primitive comparison keeps the effect keyed on the view, not on the event count.
  const handleViewChange = useCallback((view: [number, number, number, number] | null) => {
    setMapView((prev) => {
      if (prev === null && view === null) return prev;
      if (
        prev !== null &&
        view !== null &&
        prev[0] === view[0] &&
        prev[1] === view[1] &&
        prev[2] === view[2] &&
        prev[3] === view[3]
      ) {
        return prev;
      }
      return view;
    });
  }, []);

  // A Location or List switch discards the held view during render (React's documented
  // prop-change state adjustment), so no effect can issue a request built from the previous
  // Location's bbox before the remounted map reports its own view. An effect-based reset would
  // run too late: the hook's own effects run in the same commit and would still read the stale
  // view. The conditional guarantees a single extra render.
  const scopeKey = `${listId}:${locationId}`;
  const [viewScope, setViewScope] = useState(scopeKey);
  if (viewScope !== scopeKey) {
    setViewScope(scopeKey);
    setMapView(null);
  }

  // The zoom is read at request time, not depended on. The vizgrid request hook below reads the
  // current zoom to build Max's wire tuple, but the request effect must not re-run when the zoom
  // changes: in Auto the request does not carry the zoom at all. `mapZoom` is a plain state value
  // passed into `useVizgridMap`; its own keying decides when to re-ask.

  // The snapshot holder writer: MapLayers publishes live map-key state into this ref. Stable
  // callback so the MapLayers publish effect does not re-run on every drawer render.
  const handleMapKeyState = useCallback((s: MapKeyLiveState) => {
    mapKeyStateRef.current = s;
  }, []);

  // The snapshot reader. The drawer never calls readLegend itself; it hands it to
  // PdfReportButton, which hands it to `capture` (invoked exactly once). It composes the held
  // map-key state with the drawer's active loss-years and alert range, and returns `null` when
  // no MapLayers publish has landed yet.
  const readLegend = useCallback(() => {
    if (!mapKeyStateRef.current) return null;
    return buildLegendSnapshot(mapKeyStateRef.current, {
      lossYears,
      alertRange: effectiveAlerts.range,
    });
  }, [lossYears, effectiveAlerts.range]);

  useEffect(() => {
    const requestId = nextRequestId(activeRequestIdRef);
    if (!isOpen) return;

    const fetchDetail = async () => {
      try {
        setLoading(true);
        const result = await getLocationDetail(listId, locationId, rangeArg);
        commitIfCurrent(gate, requestId, result, setDetail);
        commitIfCurrent(gate, requestId, null, setError);
      } catch (err) {
        commitIfCurrent(gate, requestId, err instanceof Error ? err.message : i18n.t('drawer.loadFailed', { ns: 'lists' }), setError);
      } finally {
        commitIfCurrent(gate, requestId, false, setLoading);
      }
    };

    fetchDetail();
  }, [listId, locationId, isOpen, rangeArg?.start, rangeArg?.end]);



  // `currentDetail` is derived before the early return so the hooks below it are unconditional.
  // A mounted drawer that toggles `isOpen` must keep a stable hook count, or React throws
  // "rendered fewer hooks than expected"; the close/reopen test keeps the drawer mounted.
  const isCurrentDetail = !!detail && detail.location_id === locationId && !loading;
  const currentDetail = isCurrentDetail ? (detail as LocationDetailWireSafe) : null;

  const epoch = useDrawerTileEpoch(
    Boolean(currentDetail?.geometry_geojson),
    locationId,
    basemapId,
    epochRef,
    publishReadinessNow,
  );

  // The PDF report data sections, memoised on the single `currentDetail`. The label bridge
  // (`buildPdfReportLabels`) reuses the same `driverLabelMap` the screen builds, so the PDF and
  // screen cannot drift. `currentDetail` is the single detail object joined on its own
  // `location_id`, which preserves the identity join.
  const pdfLabels = useMemo(
    () => (currentDetail ? buildPdfReportLabels(t, driverLabels) : null),
    [currentDetail, t, driverLabels],
  );
  // The alerts finished-state and scope signals are threaded into the assembler. This memo sits above the early
  // return so the mounted close/reopen hook count stays stable.
  const pdfAssemble = useCallback((ef?: PdfEfInput) => {
    if (!currentDetail || !pdfLabels) return undefined;
    const as = currentDetail.alerts_wire_state;
    return assemblePdfDataSections(currentDetail, pdfLabels, {
      inScope: analyses?.includes('alerts') ?? false,
      alertsState: as,
      stateText: isMeasured(as) ? '' : wireStateLabel(t, as),
    }, ef);
  }, [currentDetail, pdfLabels, analyses, t]);
  const pdfSections = useMemo(() => pdfAssemble(), [pdfAssemble]);
  // A list with the emissions factors: the report's button checks that analysis and rebuilds the sections with the
  // location's per-year factors, fetched when the report is made.
  const pdfEf = useMemo(
    () => (analyses?.includes('ef') ? { assemble: (input: PdfEfInput) => pdfAssemble(input) as PdfDataSections } : undefined),
    [analyses, pdfAssemble],
  );

  // The location's emissions factors for the Details pane: fetched once the detail is current, committed under the
  // drawer's current request id (never advanced here), so a superseded response is dropped and the detail fetch is
  // never invalidated by it. `years: null` is a failed fetch.
  const hasEf = analyses?.includes('ef') ?? false;
  const currentDetailId = currentDetail?.location_id ?? null;
  const [efFetched, setEfFetched] = useState<{ locationId: number; years: PdfEfInput['years'] | null } | null>(null);
  useEffect(() => {
    if (!isOpen || !hasEf || currentDetailId == null) return;
    const requestId = activeRequestIdRef.current;
    setEfFetched(null);
    getEfLocationYears(listId, currentDetailId).then(
      (years) => commitIfCurrent(gate, requestId, { locationId: currentDetailId, years }, setEfFetched),
      () => commitIfCurrent(gate, requestId, { locationId: currentDetailId, years: null }, setEfFetched),
    );
  }, [listId, currentDetailId, isOpen, hasEf]);
  const efView = useMemo(() => {
    if (!hasEf || !currentDetail || !pdfLabels) return null;
    if (!efFetched || efFetched.locationId !== currentDetail.location_id) return { kind: 'loading' as const };
    if (efFetched.years === null) return { kind: 'failed' as const };
    if (efYearsUnfinished(efFetched.years)) return { kind: 'pending' as const, heading: pdfLabels.efHeading };
    const section = pdfAssemble({ inScope: true, years: efFetched.years })?.ef;
    if (!section || section.payload.kind !== 'measured') return null;
    return { kind: 'table' as const, section, rows: section.payload.rows };
  }, [hasEf, currentDetail, pdfLabels, efFetched, pdfAssemble]);

  // The drawer's global-grid path. It lives above the early return because `useVizgridMap` is a
  // hook. The grid store is the only path, so every value below is live whenever the drawer is
  // open and the Location has geometry. `vizgridBounds` is null when it does not, and that null
  // is the one input the export gate reads below (`vizgridExportReady`).
  const vizgridBounds = useMemo(
    () => vizgridBoundsFor(currentDetail?.geometry_geojson),
    [currentDetail?.geometry_geojson],
  );

  // The drawer's Clear flow, from the one shared hook. `reloadKey` is the one signal that
  // re-reads the map: every completed, refused or unconfirmed clear bumps it, so the hook drops
  // this Location's session rasters and asks the store again. The consent dialog is the one
  // `MapClearDialog`, opened only after the overlap read answers, and it lives inside the Clear
  // chip's panel (`MapClearPanel`); the drawer renders that panel as the `clearPanel` node the
  // boundary map hosts in its sheet.
  const vizClear = useVizClear(listId, locationId);

  // The drawer map's `view` and `zoom` come from the same source: both are the live map's
  // settled values, reported by LocationBoundaryMap. The readiness read covers the whole
  // footprint independently of either.
  // The EF look-back request a Post-raised drawer needs when the report switches its map to EF: built from the one
  // `ef_lookback` meta read (EfTab's) through `defaultEfRange`, seeded at the first fetched year, only when no prop came.
  const efLookbackMeta = useMeta()?.ef_lookback ?? null;
  const efFirstYear = efFetched?.years?.[0]?.year;
  const efLookbackForMap = useMemo(
    () =>
      efLookback ??
      (efLookbackMeta && efFirstYear != null
        ? { years: defaultEfRange(efFirstYear, efLookbackMeta.window_years, efLookbackMeta.years), pool: efLookbackMeta.years }
        : undefined),
    [efLookback, efLookbackMeta, efFirstYear],
  );
  const drawerGroup = useDrawerMapGroup(mapGroup, efLookbackForMap, isOpen, locationId);
  const vizgrid = useVizgridMap({
    enabled: isOpen,
    listId,
    locationId,
    locationBounds: vizgridBounds,
    zoom: mapZoom,
    view: mapView,
    // The drawer carries no in-map temporal filter: the server's pinned defaults apply.
    selection: null,
    // The readiness read is the drawer's, and it is the only one.
    readiness: true,
    // The same shared mode the dialog uses, so the two surfaces ask the same tier at the same zoom.
    cellDetailMode,
    // The same ratio input the dialog passes: Max asks for native wherever a native cell reaches
    // a screen pixel, and the ratio rides every cells request the drawer makes (drawn and readiness).
    devicePixelRatio,
    // The clear's re-read signal (see above).
    reloadKey: vizClear.reloadKey,
    // The EF group's look-back rides both the drawn and the readiness read; other groups send none.
    ...(drawerGroup.efLookback ? { efLookback: drawerGroup.efLookback } : {}),
  });

  const vizgridDrawnFactor = vizgrid.servedFactor ?? vizgrid.requestedFactor ?? null;
  // The window MapLayers calls "the view" is the same live settled view the drawn request uses,
  // never the geometry bbox: `cellWindowForBounds(mapView, f)`. Building it from `vizgridBounds`
  // let the key claim "This whole view is inside the mapped area" over cells the drawn request
  // never computed whenever the visible map was larger than the geometry window (padding, a
  // zoom-out or a pan), and suppressed the row wrongly when zoomed in. The geometry bbox is only
  // the fallback until the map first reports its view (and the hook issues no drawn request
  // before then, so the fallback is honest).
  const vizgridViewWindow = useMemo(() => {
    if (vizgridDrawnFactor == null) return null;
    const bounds = mapView ?? vizgridBounds;
    if (bounds == null) return null;
    return cellWindowForBounds(bounds, vizgridDrawnFactor);
  }, [mapView, vizgridBounds, vizgridDrawnFactor]);

  const vizgridProp = useVizgridProp(isOpen, vizgrid, vizgridViewWindow);

  // The PDF button follows the grid readiness: DOWNSAMPLED is a ready state for the export
  // (`composeCaptureReadiness` declares it, `downsampledPolicy: 'declare'`), and every other
  // state keeps the button not ready.
  //
  // A Location with no geometry has no whole-footprint read to wait for. `vizgridBounds` is null
  // exactly then, so the readiness loop never runs and `vizgridAnalysisStateFor` answers PENDING
  // forever; gating on the derivation alone would disable the PDF button for good. That
  // Location's export path is the fail-fast one (`mapRoot === null` gives the capture refusal):
  // it never needed the grid read, so no-geometry counts as ready for export.
  //
  // The derivation scans every cell of the footprint per counted layer, so it is memoised on the
  // state that can change it: a drawer re-render (including each keystroke in the name and notes
  // inputs) reuses the result instead of re-scanning millions of cells. `vizgrid` identity is
  // stable across those re-renders (the hook returns its state object).
  const vizgridAnalysis = useMemo(
    () => vizgridAnalysisStateFor(vizgrid, locationId),
    [vizgrid, locationId],
  );
  const vizgridExportReady =
    vizgridBounds == null || vizgridAnalysis === 'READY' || vizgridAnalysis === 'DOWNSAMPLED';

  // The analysis ref is the one carrier the readiness publisher reads. The vizgrid derivation is
  // the one derivation; this effect only publishes it.
  useEffect(() => {
    analysisRef.current = vizgridAnalysis;
    publishReadinessNow();
  }, [vizgridAnalysis, publishReadinessNow]);

  // The per-group legend read of the report choice. The EF range is read at CAPTURE time (the report switches the map
  // to EF first), so it is held in a ref, not closed over at click time.
  const efRangeRef = useRef<number[]>([]);
  efRangeRef.current = drawerGroup.efRange;
  const readLegendFor = useCallback((group: MapGroupId) => {
    if (!mapKeyStateRef.current) return null;
    const paint = group === 'ef' ? efYearFromMeta() : undefined;
    return buildLegendSnapshot(mapKeyStateRef.current, {
      lossYears,
      alertRange: effectiveAlerts.range,
      group,
      ...(paint ? { ef: { years: efRangeRef.current, ...paint } } : {}),
    });
  }, [lossYears, effectiveAlerts.range]);
  // While the report drives the sidebar map through each group, an overlay blocks map input.
  const [pdfPreparing, setPdfPreparing] = useState(false);
  const efYearsHere = efFetched && efFetched.locationId === currentDetailId ? efFetched.years : null;
  const pdfGroups = useMemo<DrawerPdfGroups>(() => ({
    hasEf,
    efLookbackMeta,
    efYears: efYearsHere,
    efPending: efView?.kind === 'pending',
    efMeasured: efView?.kind === 'table',
    shownGroup: drawerGroup.shownGroup,
    setShownGroup: drawerGroup.setShownGroup,
    readLegendFor,
    onPreparing: setPdfPreparing,
  }), [hasEf, efLookbackMeta, efYearsHere, efView?.kind, drawerGroup.shownGroup, drawerGroup.setShownGroup, readLegendFor]);

  const overlayRef = useModalFocus<HTMLDivElement>(onClose, isOpen);

  if (!isOpen) return null;

  const totalAreaForPct = finiteNumberOrNull(currentDetail?.total_area_ha) ?? 0;

  const post2020State = currentDetail?.post2020_wire_state;
  const post2020Measured = isMeasured(post2020State);
  const alertsState = currentDetail?.alerts_wire_state;

  // The drawer map's state text.
  const vizgridStatusText = !isOpen ? null : vizgridStatusTextFor(t, vizgrid);

  const driverSlices = currentDetail
    ? assembleDriverPie(currentDetail.drivers ?? null, driverLabelMap(t, driverLabels))
    : [];

  return (
    <div ref={overlayRef} tabIndex={-1} className="drawer-overlay" role="dialog" aria-modal="true" aria-labelledby="location-drawer-title" onClick={onClose}>
      <div className="drawer-content" onClick={e => e.stopPropagation()}>
        <DrawerHeader
          listId={listId}
          listName={listName}
          locationId={locationId}
          analyses={analyses}
          rangeArg={rangeArg}
          isCurrentDetail={isCurrentDetail}
          currentDetail={currentDetail}
          vizgridExportReady={vizgridExportReady}
          pdfGroups={pdfGroups}
          boundaryMapRoot={boundaryMapRoot}
          pdfSections={pdfSections}
          pdfEf={pdfEf}
          pdfLabels={pdfLabels}
          readLegend={readLegend}
          source={source}
          pdfMessageSlot={pdfMessageSlot}
          setPdfMessageSlot={setPdfMessageSlot}
          downloadError={downloadError}
          setDownloadError={setDownloadError}
          onClose={onClose}
        />

        {loading && <Loading />}
        {error && <ErrorPanel error={error} onRetry={() => window.location.reload()} />}
        {isCurrentDetail && currentDetail && (
          <div className="drawer-body">
            {currentDetail.geometry_geojson && drawerMapMounted({ post2020Measured, hasGeometry: true, shownGroup: drawerGroup.shownGroup, efMeasured: efView?.kind === 'table' }) && (
              <>
              <div className="location-boundary-map map-token-host" data-testid="drawer-boundary-map">
                {/* The master analysis-layers ON/OFF control is the one-tap Analysis layers chip in
                    the map's chip block, on every map surface. It sits under the capture root in
                    the bottom-left chip zone, which the PDF capture strips on both panels. It is
                    local state, defaulting ON: a view veil, never a persisted setting. */}
                {/* The side panel and the PDF path both read through the one LocationMapSurface
                    wrapper. `onCaptureRoot` is the single capture-root channel: the same node is
                    (a) painted here, (b) veiled by the Analysis layers chip on it (setZarrVeil),
                    and (c) handed to PdfReportButton's mapRoot for rasterisation. The wrapper is
                    a zero-DOM-delta pass-through, so the capture contract (captureContract.ts)
                    and the rendered boundary and palette are unchanged. */}
                <LocationMapSurface
                  geometry={currentDetail.geometry_geojson}
                  onCaptureRoot={setBoundaryMapRoot}
                  onMapKeyState={handleMapKeyState}
                  vizgrid={vizgridProp}
                  mapGroup={drawerGroup.shownGroup}
                  efShownYears={drawerGroup.efShownYears}
                  tileHandlers={epoch?.handlers}
                  tileEpochBasemapId={epoch ? basemapId : null}
                  onReadinessSubstrate={handleReadinessSubstrate}
                  zarrOn={zarrOn}
                  onZarrOnChange={setZarrOn}
                  sheetContainer={mapSheetSlot}
                  // The Clear chip's panel. Built here from the drawer's one clear flow and hosted by
                  // the boundary map's chip block in the sheet slot below this box. The chip is offered
                  // whenever the surface was handed this panel, so the control and the panel it opens
                  // cannot disagree about whether clearing is available.
                  clearPanel={<MapClearPanel clear={vizClear} testId="drawer-vizgrid" />}
                  // The map knows the zoom; the drawer owns the request. This is the only channel by
                  // which the Cell-detail chip's Max state can become a legal (zoom, band, agg) tuple
                  // on this surface. It changes nothing in Auto: the value is held, and the request
                  // omits it.
                  onZoomChange={setMapZoom}
                  onViewChange={handleViewChange}
                />
                {pdfPreparing && (
                  <div
                    role="status"
                    data-testid="drawer-capture-overlay"
                    style={{ position: 'absolute', inset: 0, zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(255,255,255,0.6)' }}
                  >
                    {t('report.preparing', { ns: 'map' })}
                  </div>
                )}
                {/* The map's state text (loading, computing and so on) is visible here. It is a
                    sibling of the capture root (`LocationMapSurface` -> `.map-container`), so the
                    PDF capture never sees it. The Clear actions and their outcome line live in the
                    Clear chip's panel (`MapClearPanel`), which opens in the sheet slot below the
                    map box; this box keeps only the map's own state text. */}
                <div className="map-grid-status drawer-map-vizgrid-status" data-testid="drawer-vizgrid-mapbox">
                  <div role="status" data-testid="drawer-vizgrid-status">
                    {vizgridStatusText}
                  </div>
                </div>
              </div>
              {/* The map's chip sheet opens here, below the map box and outside the capture root. */}
              <div ref={setMapSheetSlot} className="location-map-sheet-slot" />
              </>
            )}
            {/* Section order: identity, Post-2020 loss, Alerts (only when in scope), Drivers. */}
            <IdentitySection
              currentDetail={currentDetail}
              nameDraft={nameDraft}
              setNameDraft={setNameDraft}
              annotationDraft={annotationDraft}
              setAnnotationDraft={setAnnotationDraft}
              saving={saving}
              saveError={saveError}
              onSave={handleSave}
            />

            <LossSection currentDetail={currentDetail} totalAreaForPct={totalAreaForPct} post2020State={post2020State} />

            {analyses?.includes('alerts') && (
              <AlertsSection currentDetail={currentDetail} totalAreaForPct={totalAreaForPct} alertsState={alertsState} />
            )}

            <div className="section">
              <h3 className="drivers-accordion-header">
                {t('info.driversGroup.title', { ns: 'common' })} <InfoChip id="drivers_group" />{' '}
                {post2020Measured && (
                  <button
                    type="button"
                    className="drivers-accordion-toggle"
                    aria-expanded={driversExpanded}
                    aria-label={driversExpanded ? t('drawer.collapseDrivers') : t('drawer.expandDrivers')}
                    onClick={toggleDrivers}
                  >
                    {driversExpanded ? '⊟' : '⊞'}
                  </button>
                )}
              </h3>
              {post2020Measured ? (
                <>
                  {driversExpanded && (
                    driverSlices.length === 0 ? (
                      <p className="drivers-empty">{t('drawer.driversEmpty')}</p>
                    ) : (
                      <div className="drivers-pie-container">
                        <svg className="drivers-pie-svg" viewBox="0 0 100 100" role="img"
                             aria-label={t('drawer.driversAriaLabel')}>
                          {driverSlices.map(s => <path key={s.key} d={s.path} fill={s.color} />)}
                        </svg>
                        <div className="drivers-pie-legend-groups">
                          {GNW_DRIVER_GROUPS.map(group => {
                            const groupSlices = driverSlices.filter(slice => group.keys.includes(slice.key));
                            if (groupSlices.length === 0) return null;

                            return (
                              <div key={group.groupKey} className="drivers-pie-legend-group">
                                <div className="drivers-pie-legend-group-title">
                                  {t(group.titleKey)}
                                </div>
                                <ul className="drivers-pie-legend">
                                  {groupSlices.map(s => (
                                    <li key={s.key} className="drivers-pie-legend-item">
                                      <span className="drivers-pie-swatch" style={{ background: s.color }} />
                                      <span className="drivers-pie-legend-label">
                                        {s.label} <InfoChip id={`driver_${s.key}` as InfoKey} />
                                      </span>
                                      <span className="drivers-pie-legend-value">
                                        {HA(s.value)} ha ({pct(s.value, totalAreaForPct)} {legendValueSuffix(t)})
                                      </span>
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )
                  )}
                  {/* Indicative-historical caption, shown verbatim. */}
                  <p className="drivers-indicative-caption">
                    {t('drawer.driversIndicativeCaption')}
                  </p>

                  {/* dominant_driver is calculated on the backend (_attach_dominant) and sent as part of
                      the detail row; the block is gated on its presence. */}
                  {currentDetail.dominant_driver != null && (
                    <div className="dominant-driver">
                      <strong>{t('drawer.dominantDriver')}</strong>{' '}
                      <span title={currentDetail.is_tie ? t('table.driversTie', { ns: 'common' }) : undefined}>
                        {formatDominantDriver(t, currentDetail, driverLabels)} <InfoChip id="dominant_driver" />
                      </span>
                    </div>
                  )}
                </>
              ) : (
                <p>{wireStateLabel(t, post2020State)}</p>
              )}
            </div>

            {efView && <EfSection view={efView} />}
          </div>
        )}
      </div>

      {/* The Hard clear consent dialog is rendered by `MapClearPanel` (the Clear chip's panel),
          which is a node of this tree: the dialog renders inside `.drawer-overlay`, whose onClick
          closes the drawer, so the panel wraps it in a propagation stop. Two renderings of one
          dialog would be two places for that rule to be forgotten. */}
    </div>
  );
};

export default LocationDetailDrawer;
