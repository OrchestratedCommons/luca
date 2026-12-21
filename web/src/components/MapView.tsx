// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useState, useMemo, useRef } from 'react';
import { MapContainer, TileLayer, Pane, useDevicePixelRatio } from '../lib/rleaflet';
import type * as L from 'leaflet';
import { useTranslation } from 'react-i18next';
import type { AlertsWindowMeta, PreflightResponse } from '../types/results';
import MapSurfaceShell from './MapSurfaceShell';
import MapLayers from './MapLayers';
import AnalysisLayersToggleChip from './AnalysisLayersToggleChip';
import ImageryPeriodPrompt from './ImageryPeriodPrompt';
import { SwipeClip, SwipeSeam, SWIPE_PANE } from './MapSwipe';
import ZoomLevelIndicator from './ZoomLevelIndicator';
import MapRail from './MapRail';
import { CHIP_ZONES, MAP_CHIP_ORDER, MapChipBlock, useMapChipBlock } from './mapChips';
import type { MapKeySection } from './MapKey';
import AttributionHeightWatcher from './AttributionHeightWatcher';
import { setZarrVeil } from '../lib/pdfCapture';
import { compute2xBboxBounds } from '../lib/mapBounds';
import { resolveExtent } from '../lib/extentReady';
import { getMapMaxOverZoom } from '../lib/basemaps';
import { getActiveMapKeyTemplate } from '../lib/prefs';
import { useRenderBands } from '../lib/meta';
import { useVizgridMap } from '../hooks/useVizgridMap';
import { useVizClear } from '../hooks/useVizClear';
import MapClearPanel from './MapClearPanel';
import { cellWindowForBounds } from '../lib/renderBands';
import CellDetailChip from './CellDetailChip';
import { useCellDetailMode } from '../lib/useCellDetailMode';
import { useActiveMapKeyTemplate, useConfigChipDetail } from '../lib/useActiveMapKeyTemplate';
import { setCellDetailMode } from '../lib/cellDetailMode';
import MapTimeFilterBar from './MapTimeFilterBar';
import { useEfLookbackRange } from './MapView.efLookback';
import { readMapViewProps, type MapViewProps } from './MapView.types';
import { FitBounds, ZoomTracker, sameRange, sameYears } from './MapView.helpers';
import { useBasemapTileStatus, type TileViewportBounds } from './MapView.tileStatus';
import { useOverlayData } from './MapView.overlayData';
import { OverlayMapBody } from './MapView.overlayBody';
import { useVizgridNotice } from './MapView.vizgridNotice';
import { useMapsConfig } from './MapView.mapsConfig';
import { useBasemapResolution } from './MapView.basemap';
import { GridStatusLane } from './MapView.gridStatus';
import { useImageryState } from './MapView.imageryState';
import { startLocationLoad } from './MapView.locationLoad';
import {
  listDefaultAlertRange, resolveTemporalSeed, useBandSelection, useCellDetailResetOnOpen, useChooseImageryDate,
  useVizgridFrame,
} from './MapView.hooks';
import { KeySheetPortal } from './MapView.sheetPortal';
import { createMapHandlers } from './MapView.handlers';
import { deriveLocationView } from './MapView.locationView';
import { BasemapSheetBody } from './MapView.basemapSheet';
import { CentroidFallback } from './MapView.centroidFallback';
import { useModalFocus } from '../hooks/useModalFocus';
import '../styles/MapView.css';
import '../styles/OverlayMapView.css';
import '../styles/MapOverlaySurface.css';

export type { TileViewportBounds, BasemapTileStatus, TileFinding, TileStatusSlot } from './MapView.tileStatus';
export { tileBoundsForCoords, selectTileStatusWriteBaseSlot, resolveTileStatus } from './MapView.tileStatus';

const MapView: React.FC<MapViewProps> = (props) => {
  const { t } = useTranslation('map');
  const { listId, isOpen, onClose, parityState } = props;
  const surface = props.surface ?? 'location';
  /** The single discriminant-derived boolean for all chrome switches; `surface` is the only discriminant. */
  const showAnalysisChrome = surface !== 'overlay';
  const {
    location, kind, selectedLocationId, lossYears, onLossYearsChange, alertRange, onAlertRangeChange,
    initialLayerVisibility, alertsWindow, efLookback, mapGroup,
    onBackToAllLocations, onOpenDetails, initialView, onOpenLocationMap, onOpenLocationDetails,
  } = readMapViewProps(props);
  const efRange = useEfLookbackRange(efLookback, isOpen, location?.location_id);
  // The location arm consumes showAnalysisChrome; the overlay arm consumes kind/selectedLocationId.
  void selectedLocationId;
  const [parityFromHealth, setParityFromHealth] = useState<string>('post2020_w2_validated');
  const overlay = useOverlayData({ surface, isOpen, listId, kind, setParityFromHealth });
  const [mapCenter, setMapCenter] = useState<[number, number]>([4.6, -74.1]);
  const [hasValidCoords, setHasValidCoords] = useState(false);
  const [geometry, setGeometry] = useState<any>(null);
  const [preflight, setPreflight] = useState<PreflightResponse | null>(null);
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [preflightError, setPreflightError] = useState<string | null>(null);
  const [preflightRetry, setPreflightRetry] = useState(0);
  const [extentSettled, setExtentSettled] = useState(false);
  const [extentSettledLocationId, setExtentSettledLocationId] = useState<number | null>(null);

  const imagery = useImageryState();
  const { imageryYm, imageryYear, imageryAsOf, imageryYmB, imageryYearB, imageryAsOfB } = imagery;
  const [mapZoom, setMapZoom] = useState<number>(12);
  const [committedZoom, setCommittedZoom] = useState<number>(12);
  // The live centre latitude (the screen m/px operand), published by ZoomTracker; the initial value is a
  // placeholder, corrected on the first whenReady.
  const [centerLat, setCenterLat] = useState<number>(mapCenter[0]);
  const [viewportBounds, setViewportBounds] = useState<TileViewportBounds | null>(null);

  const renderBandsSurface = useRenderBands();
  const selectedBandId = useBandSelection(committedZoom, renderBandsSurface);

  // The cell-detail mode is read from the shared store, not held here, so the drawer and this map cannot disagree.
  const cellDetailMode = useCellDetailMode();
  // The display's pixel ratio is a request input, like the mode.
  const devicePixelRatio = useDevicePixelRatio();
  useCellDetailResetOnOpen(isOpen, location?.location_id);
  // No band table is read here: the vizgrid hook chooses the tier from the render-band factors at the settled
  // zoom. The state below is the map-local temporal selection only (loss years, alert window).
  const [detailAlertsWindow, setDetailAlertsWindow] = useState<AlertsWindowMeta | null>(null);
  const effectiveAlertsWindow = alertsWindow ?? detailAlertsWindow;

  // ONE seed path: the initial state, the seed effect below and the "Use list default" control all read
  // `resolveTemporalSeed` (whose list default is `listDefaultAlertRange`), so the map's opening range cannot
  // disagree with the range that control restores. BOTH temporal states start FROM that seed, years as well as
  // range: a configuration's years are what the first render draws, so nothing is briefly labelled as the
  // configuration's while carrying the list's own years, and no request can leave on the list's years before the
  // seed effect runs.
  const seedTemporal = () => resolveTemporalSeed(lossYears, alertRange, effectiveAlertsWindow);
  const [localLossYears, setLocalLossYears] = useState<number[]>(() => [...seedTemporal().effectiveSeedYears]);
  const [localAlertRange, setLocalAlertRange] = useState<{ start: string; end: string } | null>(
    () => seedTemporal().effectiveSeedRange,
  );
  // True while the range on screen is a saved configuration's `alertRange` rather than the list default. Cleared the
  // moment the user picks a range by hand (or asks for the list default), so the "(from …)" label never outlives
  // the range it describes. The NAME is read live from the pointer, because the panel writes the pointer as it
  // applies.
  const [configRangeInUse, setConfigRangeInUse] = useState<boolean>(() => seedTemporal().seedRangeFromConfig !== null);
  // The same flag for the LOSS YEARS: true while the years on screen are a saved configuration's `lossYears` rather
  // than the list's own set. Same lifecycle as `configRangeInUse` — cleared the moment the user picks years by hand
  // (or asks for the list default), so the "(from …)" label never outlives the years it describes.
  const [configYearsInUse, setConfigYearsInUse] = useState<boolean>(() => seedTemporal().seedYearsFromConfig !== null);
  const activeConfigRecord = useActiveMapKeyTemplate(mapGroup);
  const configRangeName = configRangeInUse ? (activeConfigRecord?.name ?? null) : null;
  const configYearsName = configYearsInUse ? (activeConfigRecord?.name ?? null) : null;
  const userTouchedRef = useRef(false);
  const prevIsOpenRef = useRef(false);
  const prevLocIdRef = useRef<number | null>(null);

  // Analysis-layers toggle: per-mount state, never persisted, with one setZarrVeil writer over this surface's own
  // .map-container. The capture root is held as state via the ref callback (ref.current is null before commit).
  const ANALYSIS_LANE = '37px';
  // The bottom lane the Map Key must stay clear of (the overview and the readouts above it); consumed by
  // `.map-key { max-height: calc(100% - ... - var(--map-key-bottom-lane)) }` in MapLayers.css.
  const MAP_KEY_BOTTOM_LANE = '200px';
  const [zarrOn, setZarrOn] = useState<boolean>(true);
  // The chip block's state and effects live in ONE hook every map surface calls (mapChips/useMapChipBlock.ts).
  const chipBlock = useMapChipBlock();
  const {
    activeSheet, liveZoomOpen, handleLiveZoomOpenChange, keySheetNode, setKeySheetNode,
  } = chipBlock;
  // The sheet sections MapLayers hosts (it owns the layer rows, legend rows and served response, so their
  // content is portalled from there).
  const keySheetSection: MapKeySection | null =
    activeSheet === 'layers' || activeSheet === 'style' || activeSheet === 'config' || activeSheet === 'datasets'
      ? activeSheet
      : null;
  // The Configuration chip's detail. Hooks stay above `if (!isOpen) return null`: a hook after an early return
  // changes the hook count between an open and a closed render.
  const configChipDetail = useConfigChipDetail(mapGroup);
  const chooseImageryDate = useChooseImageryDate(chipBlock);
  const [mapContainerRoot, setMapContainerRoot] = useState<HTMLDivElement | null>(null);
  // The live Leaflet map (from MapContainer.onMapReady); the rail is outside the map context and is handed it.
  const [leafletMap, setLeafletMap] = useState<L.Map | null>(null);
  // Reset to default (ON) on every open AND every location/list change — never persisted.
  useEffect(() => {
    setZarrOn(true);
  }, [isOpen, location?.location_id, listId]);
  // One writer: veil = NOT zarrOn (zarrOn true ⇒ analysis layers shown ⇒ unveiled).
  useEffect(() => setZarrVeil(mapContainerRoot, !zarrOn), [mapContainerRoot, zarrOn]);

  // The grid store is the only map path; the List (overlay) surface is the one surface that draws no grid.
  const vizgridOn = surface !== 'overlay';

  const { vizgridView, vizgridBounds } = useVizgridFrame(viewportBounds, geometry);

  // The server's defaults apply until a user or a template made a choice for this open Location.
  const vizgridSelection = useMemo(() => {
    const record = getActiveMapKeyTemplate(mapGroup);
    const fromTemplate = record != null && ('lossYears' in record || 'alertRange' in record);
    if (!userTouchedRef.current && !fromTemplate) return null;
    return {
      ...(localLossYears.length ? { tcl_years: [...localLossYears] } : {}),
      ...(localAlertRange ? { alert_start: localAlertRange.start, alert_end: localAlertRange.end } : {}),
    };
  }, [isOpen, location?.location_id, localLossYears, localAlertRange]);

  // The Clear chip's flow is the drawer's own hook; `reloadKey` is its re-read signal for the request hook. It is
  // called unconditionally with `0` when there is no Location; no request is made until an action is taken.
  const vizClear = useVizClear(listId, location?.location_id ?? 0);

  const vizgrid = useVizgridMap({
    enabled: vizgridOn,
    listId,
    locationId: location?.location_id ?? null,
    locationBounds: vizgridBounds,
    // Keyed on `committedZoom`, never the live zoom, which would rebuild the request mid-gesture.
    zoom: committedZoom,
    view: vizgridView,
    selection: vizgridSelection,
    // The readiness read is the drawer's; this surface makes no readiness request.
    readiness: false,
    cellDetailMode,
    devicePixelRatio,
    reloadKey: vizClear.reloadKey,
    ...(efLookback ? { efLookback: { years: efRange.years } } : {}),
  });

  // The view window the Map key's whole-view row reads: the visible cells at the drawn tier, rim excluded. It is
  // a hook and lives above the band-table early return.
  const vizgridDrawnFactor = vizgrid.servedFactor ?? vizgrid.requestedFactor ?? null;
  const vizgridViewWindow = useMemo(
    () => (vizgridView != null && vizgridDrawnFactor != null
      ? cellWindowForBounds(vizgridView, vizgridDrawnFactor)
      : null),
    [vizgridView, vizgridDrawnFactor],
  );

  const { vizgridNotice, vizgridLoadingText } = useVizgridNotice({ vizgridOn, vizgrid, mapZoom });

  useEffect(() => {
    const timer = setTimeout(() => setCommittedZoom(mapZoom), 350);
    return () => clearTimeout(timer);
  }, [mapZoom]);

  // onLossYearsChange / onAlertRangeChange are intentionally NOT invoked: in-map
  // temporal filters are map-local and must never re-filter the parent table.
  void onLossYearsChange;
  void onAlertRangeChange;

  useEffect(() => {
    // Overlay or no location: nothing to seed.
    if (surface === 'overlay' || location == null) return;
    const opened = isOpen && !prevIsOpenRef.current;
    const locChanged = isOpen && prevLocIdRef.current !== location?.location_id;
    prevIsOpenRef.current = isOpen;
    prevLocIdRef.current = location?.location_id;

    if (!isOpen) return;

    const { effectiveSeedYears, effectiveSeedRange, seedRangeFromConfig, seedYearsFromConfig } = resolveTemporalSeed(
      lossYears, alertRange, effectiveAlertsWindow,
    );
    const fromConfig = seedRangeFromConfig !== null;
    const yearsFromConfig = seedYearsFromConfig !== null;

    if (opened || locChanged) {
      userTouchedRef.current = false;
      setLocalLossYears((prev) => (sameYears(prev, effectiveSeedYears) ? prev : [...effectiveSeedYears]));
      setLocalAlertRange((prev) => (sameRange(prev, effectiveSeedRange) ? prev : effectiveSeedRange));
      setConfigRangeInUse(fromConfig);
      setConfigYearsInUse(yearsFromConfig);
      return;
    }

    if (!userTouchedRef.current) {
      setLocalLossYears((prev) => (sameYears(prev, effectiveSeedYears) ? prev : [...effectiveSeedYears]));
      setLocalAlertRange((prev) => (sameRange(prev, effectiveSeedRange) ? prev : effectiveSeedRange));
      setConfigRangeInUse(fromConfig);
      setConfigYearsInUse(yearsFromConfig);
    }
  }, [isOpen, location?.location_id, lossYears, alertRange, effectiveAlertsWindow]);

  const { mapsConfig, layer } = useMapsConfig({ surface, isOpen, group: mapGroup });

  useEffect(() => {
    // Every location-scoped fetch (preflight / detail / extent) is inert in overlay mode.
    if (surface === 'overlay' || location == null) return;
    if (!isOpen) return;
    return startLocationLoad({
      listId,
      locationId: location.location_id,
      setParityFromHealth,
      setGeometry,
      setDetailAlertsWindow,
      setExtentSettled,
      setExtentSettledLocationId,
      setPreflight,
      setPreflightError,
      setPreflightLoading,
    });
  }, [listId, location?.location_id, isOpen, preflightRetry]);

  const bounds = useMemo(() => compute2xBboxBounds(geometry), [geometry]);
  const aoiCentroid = useMemo<[number, number] | null>(() => {
    // Presence conjunct: `'x' in undefined` throws TypeError and `?.` has no form for `in`.
    const hasCentroid = location != null && 'centroid_lat' in location && 'centroid_lon' in location;
    const clat = hasCentroid ? location?.centroid_lat : null;
    const clon = hasCentroid ? location?.centroid_lon : null;
    return clat != null && clon != null ? [clat, clon] : null;
  }, [location]);
  const extentBelongsToCurrentLocation = extentSettledLocationId === location?.location_id;
  const extent = useMemo(
    () => resolveExtent({ bounds, centroid: aoiCentroid, settled: extentSettled && extentBelongsToCurrentLocation }),
    [bounds, aoiCentroid, extentSettled, extentBelongsToCurrentLocation],
  );
  const mapSurfaceReady = extent.ready;
  const effectiveParityState = parityState ?? parityFromHealth;

  const basemap = useBasemapResolution({
    layer,
    mapsConfig,
    imageryYm,
    imageryYear,
    imageryAsOf,
    imageryYmB,
    imageryYearB,
    imageryAsOfB,
  });
  const {
    effectiveLayer,
    resolved,
    availableBasemapOptions,
    activeProvider,
    imageryYearSafe,
    temporalPeriodPicked,
    resolvedB,
  } = basemap;

  const { currentTileStatus, tileEventHandlers } = useBasemapTileStatus({
    effectiveLayer,
    temporalTileUrl: basemap.temporalTileUrl,
    imageryYearSafe,
    viewportBounds,
  });

  useEffect(() => {
    // Overlay or no location: nothing to centre on. `'...' in location` throws on undefined, so the head guard
    // is required.
    if (surface === 'overlay' || location == null) return;
    const hasCentroid = location != null && 'centroid_lat' in location && 'centroid_lon' in location;
    const clat = hasCentroid ? location?.centroid_lat : null;
    const clon = hasCentroid ? location?.centroid_lon : null;
    if (clat != null && clon != null) {
      setMapCenter([clat, clon]);
      setHasValidCoords(true);
    } else {
      setMapCenter([4.6, -74.1]);
      setHasValidCoords(false);
    }
  }, [location]);

  useEffect(() => {
    if (!hasValidCoords && geometry) {
      if (geometry.type === 'Polygon' && geometry.coordinates && geometry.coordinates[0]?.[0]) {
        const pt = geometry.coordinates[0][0];
        if (typeof pt[1] === 'number' && typeof pt[0] === 'number') {
          setMapCenter([pt[1], pt[0]]);
        }
      } else if (geometry.type === 'MultiPolygon' && geometry.coordinates && geometry.coordinates[0]?.[0]?.[0]) {
        const pt = geometry.coordinates[0][0][0];
        if (typeof pt[1] === 'number' && typeof pt[0] === 'number') {
          setMapCenter([pt[1], pt[0]]);
        }
      }
    }
  }, [geometry, hasValidCoords]);

  const {
    handleSelectLayer, handleMapLossYearsChange, handleMapAlertRangeChange, handleTemplateExtras,
  } = createMapHandlers({
    layer, imagery, userTouchedRef, setLocalLossYears, setLocalAlertRange, setConfigRangeInUse,
    setConfigYearsInUse, listAlertRange: alertRange, effectiveAlertsWindow, leafletMap, group: mapGroup,
  });

  // "Use list default": back to the range this list's map opens with (the alerts tab's default), WITHOUT touching
  // the saved configuration — the config stays saved and stays active, its range is simply no longer applied. The
  // touch flag is set so the seed effect does not put the configuration's range straight back.
  const handleUseListDefault = () => {
    userTouchedRef.current = true;
    setLocalAlertRange(listDefaultAlertRange(alertRange, effectiveAlertsWindow));
    setConfigRangeInUse(false);
  };

  // "Use list default" for the loss years: back to the set this list's map opens with (the `lossYears` prop, the
  // same value `resolveTemporalSeed` falls back to when no configuration carries years), WITHOUT touching the saved
  // configuration. The touch flag is set so the seed effect does not put the configuration's years straight back.
  const handleUseListDefaultYears = () => {
    userTouchedRef.current = true;
    setLocalLossYears([...(lossYears ?? [])]);
    setConfigYearsInUse(false);
  };

  const overlayRef = useModalFocus<HTMLDivElement>(onClose, isOpen);
  if (!isOpen) return null;

  // The overlay surface branch. The chrome switches, the band-table validator and the location extent path are
  // location-surface concerns.
  if (surface === 'overlay') {
    return (
      <div ref={overlayRef} tabIndex={-1} className="map-overlay" role="dialog" aria-modal="true" data-surface="overlay" aria-labelledby="map-overlay-title" onClick={onClose}>
        <div className="map-content" onClick={(e) => e.stopPropagation()}>
          <div className="map-header map-header--title-close">
            <h3 id="map-overlay-title">{t('overlay.polygonsTitle')}</h3>
            <div className="map-header-controls">
              <button className="close-button" aria-label={t('overlay.closeMap')} onClick={onClose}>
                ×
              </button>
            </div>
          </div>

          <OverlayMapBody
            overlay={overlay}
            basemap={basemap}
            layer={layer}
            chipBlock={chipBlock}
            keySheetSection={keySheetSection}
            chooseImageryDate={chooseImageryDate}
            leafletMap={leafletMap}
            setLeafletMap={setLeafletMap}
            mapsConfig={mapsConfig}
            imageryAsOf={imageryAsOf}
            setImageryYear={imagery.setImageryYear}
            setImageryYm={imagery.setImageryYm}
            setImageryAsOf={imagery.setImageryAsOf}
            handleSelectLayer={handleSelectLayer}
            effectiveParityState={effectiveParityState}
            selectedLocationId={selectedLocationId}
            initialView={initialView}
            onOpenLocationMap={onOpenLocationMap}
            onOpenLocationDetails={onOpenLocationDetails}
          />
        </div>
      </div>
    );
  }

  // The client validator runs over the fetched band table at load. Absent: defaults. Present and invalid:
  // refuse with an explicit error; never a best-effort band or silent defaults.
  if (renderBandsSurface.present && !renderBandsSurface.valid) {
    return (
      <div ref={overlayRef} tabIndex={-1} className="map-overlay" role="dialog" aria-modal="true" aria-labelledby="map-view-title" data-surface="location">
        <div className="map-content" onClick={(e) => e.stopPropagation()}>
          <div className="map-header">
            <h2 id="map-view-title">{location?.name?.trim() ?? ''}</h2>
          </div>
          <div className="map-container" role="status">
            <p>{t('view.bandTableInvalid')}</p>
          </div>
        </div>
      </div>
    );
  }

  const {
    vizgridProp, vizgridChipRatio, vizgridServedBand, locationImageryPicker, locationImageryPickerB,
    locationHasPeriod, compareActive, swipeOpen, locationPeriod, locationPeriodB, templateExtras,
    datasetsChipDetail, locationChipDetail, onToggleCompare, onApplyCompare, canApplyCompare,
  } = deriveLocationView({
    t, layer, basemap, imagery, localLossYears, localAlertRange, mapZoom, vizgrid, vizgridOn, vizgridViewWindow,
    configChipDetail,
  });
  const { swipeSeam, setSwipeSeam } = imagery;

  return (
    <div ref={overlayRef} tabIndex={-1} className="map-overlay" role="dialog" aria-modal="true" aria-labelledby="map-view-title" data-surface="location" onClick={onClose}>
      <div className="map-content" onClick={e => e.stopPropagation()}>
        <div className="map-header map-header--title-close">
          <h2 id="map-view-title">
            {location?.name?.trim()
              ? t('view.titleNamed', { name: location?.name })
              : t('view.title')}
            {/* The order number the table shows for this row (load_order + 1), when the list has one. */}
            {location?.load_order != null && (
              <span className="map-view-order" data-testid="map-view-order">
                {t('view.titleOrder', { order: t('table.order', { ns: 'common' }), n: location.load_order + 1 })}
              </span>
            )}
          </h2>
          <div className="map-header-controls">
            <button className="close-button" aria-label={t('overlay.closeMap')} onClick={onClose}>×</button>
          </div>
        </div>
        {/* Reached from the all-locations map: the way back to it, and on to this location's details. */}
        {onBackToAllLocations && (
          <div className="map-jump-bar" data-testid="map-jump-bar">
            <button type="button" className="map-jump-button" data-testid="map-back-to-all" onClick={onBackToAllLocations}>
              <span aria-hidden="true">← </span>{t('view.backToAllLocations')}
            </button>
            {onOpenDetails && (
              <button type="button" className="map-jump-button" data-testid="map-open-details" onClick={onOpenDetails}>
                {t('view.openLocationDetails')}<span aria-hidden="true"> →</span>
              </button>
            )}
          </div>
        )}

        <div
          className="map-container map-container--reserved-bottom-lane"
          ref={(node) => setMapContainerRoot(node)}
          // Display-only observability: the active band id and its agg.
          data-active-band-id={selectedBandId ?? ''}
          data-active-band-agg={selectedBandId != null && selectedBandId < renderBandsSurface.bands.length
            ? renderBandsSurface.bands[selectedBandId].agg
            : ''}
          style={{ ['--luc-analysis-lane' as string]: ANALYSIS_LANE, ['--map-key-bottom-lane' as string]: MAP_KEY_BOTTOM_LANE }}
        >
          {/* The rail replaces the suppressed Leaflet zoom control; its buttons drive the live map. */}
          <MapRail map={leafletMap} fitBounds={bounds} />
          {/* The chip tablist and sheet host: the tabs render inside their own per-zone containers
              (TL/TR/BR/BL), placed by named zone, never pixel offset. */}
          <MapChipBlock
            block={chipBlock}
            zones={CHIP_ZONES}
            // This arm only renders where the grid draws (the overlay surface returns early above), so every
            // member of the order is offered; the overlay surface's own `overlaySheets` never offers
            // `datasets` or `clear`.
            sheets={MAP_CHIP_ORDER}
            chipDetail={locationChipDetail}
            chipMark={datasetsChipDetail != null ? { datasets: datasetsChipDetail } : undefined}
            // The standalone analysis-layers toggle chip renders first (leading) in the BL zone: a sibling of
            // the tabs, never a member of MAP_CHIP_ORDER, toggling the same zarrOn as the drawer and opening no
            // sheet. The cell-detail chip joins it in the one slot.
            // The gate is `showAnalysisChrome`, a chrome flag standing in for a data fact: 'the chip goes where
            // the surface renders the analysis grid'. They coincide today; if the overlay surface ever gains a
            // grid, the data predicate is what decides.
            leading={(
              <>
                <AnalysisLayersToggleChip checked={zarrOn} onChange={setZarrOn} />
                {showAnalysisChrome && (
                  <CellDetailChip
                    mode={cellDetailMode}
                    onChange={setCellDetailMode}
                    // The achieved factor of the tier actually served, withheld while refreshing.
                    ratio={vizgridChipRatio}
                    // The forced state, as the hook stamped it for the cells actually drawn.
                    merged={vizgrid.merged}
                    forcedReason={vizgrid.forcedReason}
                  />
                )}
              </>
            )}
            // The live-zoom disclosure chip and its panel, siblings in the BL zone; off the overlay surface.
            liveZoom={showAnalysisChrome && (
                <ZoomLevelIndicator
                  zoom={mapZoom}
                  servedBand={vizgridServedBand}
                  centerLat={centerLat}
                  projectionMPerPxZ0={renderBandsSurface.projectionMPerPxZ0}
                  open={liveZoomOpen}
                  onOpenChange={handleLiveZoomOpenChange}
                  // The sole control for its own panel: no forceOpen, no external dismiss callback.
                />
            )}
            renderSheet={(activeSheet) => (
              activeSheet === 'layers' ? (
                // The layer rows, Show cell boundaries and the preview footnote.
                <KeySheetPortal geometry={geometry} section="layers" setNode={setKeySheetNode} />
              ) : activeSheet === 'basemap' ? (
                <BasemapSheetBody
                  options={availableBasemapOptions}
                  activeLayer={resolved.id}
                  onSelect={handleSelectLayer}
                  compareActive={!!compareActive}
                  hasPeriod={!!locationHasPeriod}
                  onToggleCompare={onToggleCompare}
                  onApply={onApplyCompare}
                  canApply={canApplyCompare}
                  applied={!!swipeOpen}
                  pickerA={locationImageryPicker}
                  pickerB={locationImageryPickerB}
                />
              ) : activeSheet === 'time' ? (
                // The `beyond` preflight suppression is preserved.
                preflight?.state !== 'beyond' ? (
                  <MapTimeFilterBar
                    lossYears={localLossYears}
                    onLossYearsChange={handleMapLossYearsChange}
                    lossYearsSourceName={configYearsName}
                    onUseListDefaultYears={handleUseListDefaultYears}
                    {...(efLookback ? { efLookback: { years: efRange.years, onChange: efRange.onChange, pool: efLookback.pool } } : {})}
                    alertsWindow={effectiveAlertsWindow ?? null}
                    alertRange={localAlertRange}
                    onAlertRangeChange={handleMapAlertRangeChange}
                    alertRangeSourceName={configRangeName}
                    onUseListDefault={handleUseListDefault}
                  />
                ) : (
                  <p className="sheet-host__note">{t('sheet.notPopulated')}</p>
                )
              ) : activeSheet === 'style' ? (
                // The hue & confidence key section.
                <KeySheetPortal geometry={geometry} section="style" setNode={setKeySheetNode} />
              ) : activeSheet === 'config' ? (
                // The saved-template bar section.
                <KeySheetPortal geometry={geometry} section="config" setNode={setKeySheetNode} />
              ) : activeSheet === 'datasets' ? (
                // The Datasets sheet.
                <KeySheetPortal geometry={geometry} section="datasets" setNode={setKeySheetNode} />
              ) : activeSheet === 'clear' ? (
                // The one component the drawer's Clear chip also renders, over the one flow (`useVizClear`).
                <MapClearPanel clear={vizClear} testId="mapview-vizgrid" />
              ) : (
                <p className="sheet-host__note">{t('sheet.notPopulated')}</p>
              )
            )}
          />
          <ImageryPeriodPrompt
            show={locationHasPeriod && !temporalPeriodPicked && activeSheet !== 'basemap'}
            granularity={activeProvider.temporalGranularity}
            onChooseDate={chooseImageryDate}
          />
          {/* The seam and its grip are map chrome, present only while the divider is open. */}
          {swipeOpen && <SwipeSeam seam={swipeSeam} onSeamChange={setSwipeSeam} labelA={locationPeriod ?? ''} labelB={locationPeriodB ?? ''} />}
          <MapSurfaceShell
            gate="analysis"
            preflight={preflight}
            loading={preflightLoading}
            error={preflightError}
            onRetry={() => setPreflightRetry((n) => n + 1)}
          >
            {!mapSurfaceReady ? (
              <div
                className="map-extent-pending"
                data-testid="map-extent-pending"
                role="status"
                aria-live="polite"
              >
                {t('surface.locating')}
              </div>
            ) : (
              <MapContainer
                key={`mapview-${location?.location_id}`}
                center={extent.center ?? mapCenter}
                zoom={extent.source === 'bounds' ? undefined : 12}
                maxZoom={getMapMaxOverZoom(mapsConfig)}
                zoomControl={false}
                onMapReady={setLeafletMap}
                style={{ height: '100%', width: '100%' }}
              >
                {activeProvider.temporal ? (
                  /* One derivation (`temporalPeriodPicked`) gates every copy of the year/ym/day ternary. */
                  temporalPeriodPicked ? (
                    <TileLayer
                      key={resolved.id}
                      url={resolved.url}
                      attribution={resolved.attribution}
                      maxNativeZoom={resolved.maxNativeZoom}
                      maxZoom={getMapMaxOverZoom(mapsConfig)}
                      eventHandlers={tileEventHandlers}
                    />
                  ) : (
                    null
                  )
                ) : (
                  <TileLayer
                    key={resolved.id}
                    url={resolved.url}
                    attribution={resolved.attribution}
                    maxNativeZoom={resolved.maxNativeZoom}
                    maxZoom={getMapMaxOverZoom(mapsConfig)}
                    eventHandlers={tileEventHandlers}
                  />
                )}
                {/* The B imagery in its own pane above the base tiles, clipped at the seam. */}
                {swipeOpen ? (
                  <Pane name={SWIPE_PANE} style={{ zIndex: 201 }}>
                    <TileLayer
                      key={`${resolvedB.id}-b`}
                      url={resolvedB.url}
                      attribution={resolvedB.attribution}
                      maxNativeZoom={resolvedB.maxNativeZoom}
                      maxZoom={getMapMaxOverZoom(mapsConfig)}
                    />
                    <SwipeClip fraction={swipeSeam / 100} />
                  </Pane>
                ) : null}

                <ZoomTracker onZoom={setMapZoom} onViewport={setViewportBounds} onCenterLat={setCenterLat} />
                {/* Publishes the attribution bar's height so the BL lane stack and BR zone stay clear of the
                    credits; needs the Leaflet context, so it is a MapContainer child. */}
                <AttributionHeightWatcher />
                {extent.source === 'bounds' && bounds && <FitBounds bounds={bounds} />}

                {geometry ? (
                  <MapLayers
                    panelOpen={chipBlock.panelOpen}
                    surface="location"
                    parityState={effectiveParityState}
                    // The overview notice retires into the Cell-detail chip, and gets the condition that gates
                    // that chip (the `leading` slot above), so the two cannot disagree. The list surface mounts
                    // no chip and does not pass it, so its notice stays.
                    coarseNoticeRetired={showAnalysisChrome}
                    geometry={geometry}
                    location={location}
                    selectedLocationId={location?.location_id}
                    vizgrid={vizgridProp}
                    {...(mapGroup ? { mapGroup } : {})}
                    {...(efLookback ? { efShownYears: efRange.years } : {})}
                    initialLayerVisibility={initialLayerVisibility}
                    extras={templateExtras}
                    onTemplateExtras={handleTemplateExtras}
                    keySheet={{
                      section: keySheetSection,
                      node: keySheetNode,
                    }}
                  />
                ) : (
                  hasValidCoords && location != null && 'centroid_lat' in location && 'centroid_lon' in location &&
                  location?.centroid_lat != null && location?.centroid_lon != null && (
                    <CentroidFallback lat={location.centroid_lat} lon={location.centroid_lon} />
                  )
                )}
              </MapContainer>
            )}

            <GridStatusLane
              vizgridOn={vizgridOn}
              preflightLoading={preflightLoading}
              preflight={preflight}
              vizgrid={vizgrid}
              vizgridNotice={vizgridNotice}
              vizgridLoadingText={vizgridLoadingText}
            />

            {currentTileStatus !== 'ok' && currentTileStatus !== 'unknown' && effectiveLayer !== 'osm' && (
              <div className="map-grid-error basemap-tile-error" role="status">
                {currentTileStatus === 'no-coverage' && imageryYearSafe
                  ? t('view.basemapNoCoverage', { year: imageryYearSafe })
                  : (resolved.temporal
                    ? t('view.basemapTilesUnavailablePeriod')
                    : t('view.basemapTilesUnavailable'))}
              </div>
            )}

          </MapSurfaceShell>
        </div>

        {preflight?.state !== 'beyond' && !preflightLoading && !preflightError && !geometry && !hasValidCoords && (
          <div className="no-coords-message">
            {t('view.noCoords')}
          </div>
        )}
      </div>
    </div>
  );
};

export default MapView;
