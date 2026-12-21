// SPDX-License-Identifier: Apache-2.0

/**
 * Location-scoped PDF capture root for the Location Details drawer.
 *
 * The drawer map consumes the active map-key template (basemap) from the same shared store as the
 * standard Location Map view and the list overlay:
 *   - the basemap is `groupBasemap(mapGroup, getStoredMapLayer(mapGroup), mapsConfig)`,
 *   - the provider capabilities come from `fetchMapsLoaderConfig()`,
 *   - the rendered tile derives from `resolveRenderBasemap(..., 'single-location')`.
 * The tile layer is keyed on `resolved.id`, and an unavailable provider is substituted visibly, never silently.
 *
 * Fail-closed by construction: absent or unparseable `geometry_geojson` yields no capture root. The component
 * returns `null`, so the forwarded ref is `null`, the drawer's `mapRoot` is `null`, and `captureReportPanels(null)`
 * returns `null`, which refuses the export (the button shows `report.exportRefused`) instead of producing a PDF
 * without its boundary. A pending config fetch never gates that return: the mount renders immediately and the
 * tile resolves when the config lands.
 *
 * The drawer map is a chip surface. It renders the same chip block as the Location and list dialogs
 * (MapChipBlock + useMapChipBlock): the Configuration, Style and Layers sheets hosted by MapLayers' portal, the
 * one-tap Analysis layers chip, and the Live zoom chip. Basemap and Date periods are not offered here. The chips
 * sit under this capture root and the capture strips them (pdfCapture DEFAULT_STRIP_SET). The drawer passes
 * `sheetContainer`, so its sheet opens below the 320px box, outside the root, and never covers the map.
 */

import React, { forwardRef, useMemo, useRef, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MapContainer, TileLayer, useMap, useDevicePixelRatio } from '../lib/rleaflet';
import MapLayers, { type VizgridProp } from './MapLayers';
import MapRail from './MapRail';
import AnalysisLayersToggleChip from './AnalysisLayersToggleChip';
import ZoomLevelIndicator from './ZoomLevelIndicator';
import CellDetailChip from './CellDetailChip';
import { useCellDetailMode } from '../lib/useCellDetailMode';
import { setCellDetailMode } from '../lib/cellDetailMode';
import { enabledAggs, vizgridCellCssPx, type AggOnlyBand } from '../lib/renderBands';
import { resolutionClaim } from '../lib/subPixelPresence';
import AttributionHeightWatcher from './AttributionHeightWatcher';
import { CHIP_ZONES, MapChipBlock, useMapChipBlock, type SheetId } from './mapChips';
import { useRenderBands } from '../lib/meta';
import { useConfigChipDetail } from '../lib/useActiveMapKeyTemplate';
import { hasLatestUnrecorded } from '../lib/datasetVersions';
import { useMapLiveView } from '../lib/useMapLiveView';
import '../styles/MapView.css';
import type { MapKeyLiveState } from '../lib/pdfLegend';
import { compute2xBboxBounds, computeBbox, type LatLngBounds } from '../lib/mapBounds';
import type { LeafletEventHandlerFnMap } from 'leaflet';
import type * as L from 'leaflet';
import type { ReadinessSubstrate } from '../lib/captureWait';
import {
  getMapMaxOverZoom,
  normalizeMapsLoaderConfig,
  resolveEffectiveBasemap,
  resolveRenderBasemap,
  type NormalizedMapsLoaderConfig,
} from '../lib/basemaps';
import { getStoredMapLayer } from '../lib/prefs';
import { DEFAULT_MAP_GROUP, groupBasemap, type MapGroupId } from '../lib/mapGroups';
import { fetchMapsLoaderConfig } from '../lib/googleMaps';
import { getHealth } from '../api/endpoints';

interface LocationBoundaryMapProps {
  /** The group the map shows: its registry, served layers, config and basemap default. Absent = the default group. */
  mapGroup?: MapGroupId;
  /** The EF look-back years the legend reports (EF group only). */
  efShownYears?: number[];
  /** The location's GeoJSON geometry (from `detail.geometry_geojson`). Absent ⇒ no boundary rendered. */
  geometry?: any;
  /** Layer-validation parity state. Defaults to the post-2020 validated state. */
  parityState?: string;
  /** Optional CSS height for the capture root; defaults to filling its parent. */
  style?: React.CSSProperties;
  /** Forwards the map-key snapshot channel to MapLayers. */
  onMapKeyState?: (s: MapKeyLiveState) => void;
  /** The global-grid prop, passed through to `MapLayers`. Absent (no cells yet), the map draws no composite pane. */
  vizgrid?: VizgridProp;
  /** The tile-epoch handlers, passed through whole (the map is four events and `load` is the seal trigger, so
   *  thread the object, never field by field). The drawer holds the epoch; this host is a passive binder.
   *  rleaflet compares this by reference, so it must be identity-stable for the epoch's life. */
  tileHandlers?: LeafletEventHandlerFnMap;
  /** The basemap identity the live epoch was actually built for, threaded beside the handlers so the mount gate
   *  can demand handler identity, not handler existence. `null` iff the epoch is absent (a null epoch cannot
   *  match any resolved.id, so an absence-only gate is subsumed by the identity form).
   *
   *  Dependency to know about: the drawer passes `epoch ? basemapId : null`, the current value of `basemapId`.
   *  That equals the epoch's own basemap half only while `useTileEpoch` swaps the epoch synchronously during
   *  render, so the epoch is a pure function of `basemapId`. If it becomes deferred or async this prop stops
   *  telling the truth and the identity gate silently admits everything, with no failing test and no error.
   *  Whoever changes `useTileEpoch` must read this. */
  tileEpochBasemapId?: string | null;
  /** Publishes the three-state substrate. Called from an effect keyed on
   *  [loadingConfig, resolved?.id, resolved?.temporal]. */
  onReadinessSubstrate?: (s: ReadinessSubstrate) => void;
  /** The Analysis-layers state the one-tap chip shows and flips. No handler, no chip. */
  zarrOn?: boolean;
  onZarrOnChange?: (on: boolean) => void;
  /** The slot the chip sheet renders into, below this map box and outside the capture root. Omitted: the sheet
   *  renders over the map. */
  sheetContainer?: Element | null;
  /** The Clear chip's panel, built by the owner of the clear flow (the drawer, whose `useVizClear` instance the
   *  surface must not duplicate). `null`/absent: the Clear chip is not offered.
   *
   *  It is a node and not a handler set because the panel renders two actions, three explanation paragraphs, the
   *  outcome line and the consent dialog, and it is the same component the Location dialog renders. A callback bag
   *  would be a second rendering of one panel. The panel is built in the drawer's own tree, so the flow's state
   *  stays owned where it already lives. */
  clearPanel?: React.ReactNode;
  /** Reports this map's settled zoom to the owner of the grid request.
   *
   *  The zoom lives here and the fetch lives in the drawer, so the Cell-detail chip's MAX state cannot build a
   *  legal request without this channel: the wire admits a band intent only as a complete (zoom, band, agg) tuple.
   *
   *  The drawer must not start sending a zoom in `auto`. Its request carries no zoom, so the server applies its
   *  own default band selection; feeding it a real zoom would change what the drawer renders for users who never
   *  touch the chip. This channel exists so MAX can be expressed, not so AUTO can be altered: the drawer sends the
   *  tuple only in MAX.
   *
   *  `useMapLiveView` publishes on zoomend/moveend, so the value reported here is already settled per gesture.
   *  `null` before the map instance exists. */
  onZoomChange?: (zoom: number | null) => void;
  /** Reports this map's settled visible bbox [west, south, east, north] to the owner of the global-grid request
   *  (the request's `bbox` is the visible map's cells plus one rim). The drawer's fetch lives there and the map
   *  lives in this mount, so without this channel the request would have to fix `view` to the geometry while
   *  `zoom` stayed live, and the two would disagree. Reported on the same `zoomend moveend` settled events the
   *  live view uses; `null` before the map instance exists. */
  onViewChange?: (view: [number, number, number, number] | null) => void;
}

/** Post-2020 validated parity, mirroring MapView's fallback default. Last resort only: the resolved parity is the
 *  prop, else `getHealth().parity_state`, else this. */
const DEFAULT_PARITY_STATE = 'post2020_w2_validated';

/** The chips this surface can fill: the ones whose content MapLayers hosts. `datasets` names the served
 *  response's dataset versions, and the grid store is the only map path, so that chip is not conditional on a
 *  switch. `clear` acts on the grid store and its panel is the `clearPanel` node this surface is handed. */
const DRAWER_SHEETS: readonly SheetId[] = ['config', 'style', 'layers'];
const DRAWER_SHEETS_WITH_DATASETS: readonly SheetId[] = [...DRAWER_SHEETS, 'datasets', 'clear'];

/**
 * Fit the map to the location's bounds exactly once per bounds change, with a guard for degenerate bounds.
 */
const FitBounds: React.FC<{ bounds: LatLngBounds }> = ({ bounds }) => {
  const map = useMap();
  const boundsStr = `${bounds[0][0]},${bounds[0][1]},${bounds[1][0]},${bounds[1][1]}`;
  const fired = useRef(false);

  useEffect(() => {
    fired.current = false;
  }, [boundsStr]);

  useEffect(() => {
    if (!fired.current) {
      try {
        // Small padding keeps the boundary stroke off the frame edge; the tight bbox (computed by the
        // parent) is what centres and fills.
        map.fitBounds(bounds, { animate: false, padding: [8, 8] });
        fired.current = true;
      } catch {
        // degenerate-bounds guard
      }
    }
  }, [map, bounds, boundsStr]);
  return null;
};

/**
 * A single-location `.map-container` capture root. The forwarded ref is the
 * `.map-container` div — the node `PdfReportButton` threads to `mapRoot`.
 */
const LocationBoundaryMap = forwardRef<HTMLDivElement, LocationBoundaryMapProps>(
  ({ mapGroup = DEFAULT_MAP_GROUP, efShownYears, geometry, parityState, style, onMapKeyState, vizgrid, tileHandlers, tileEpochBasemapId, onReadinessSubstrate, zarrOn, onZarrOnChange, sheetContainer, clearPanel, onZoomChange, onViewChange }, ref) => {
    // Tight bounds from computeBbox so the polygon fills the capture frame. Degenerate (zero-area / point)
    // geometries fall back to compute2xBboxBounds, which already applies DEG_EPSILON and clamping.
    const bounds = useMemo(() => {
      if (!geometry) return null;
      const tight = computeBbox(geometry);
      if (!tight) return compute2xBboxBounds(geometry);
      const [minLon, minLat, maxLon, maxLat] = tight;
      // either span is zero ⇒ point or zero-area ⇒ 2x-expanded fallback
      if (maxLon - minLon === 0 || maxLat - minLat === 0) {
        return compute2xBboxBounds(geometry);
      }
      return [
        [minLat, minLon], // south-west [lat, lon]
        [maxLat, maxLon], // north-east [lat, lon]
      ] as LatLngBounds;
    }, [geometry]);

    const [mapsConfig, setMapsConfig] = useState<NormalizedMapsLoaderConfig>(() =>
      normalizeMapsLoaderConfig({ providers: [], satellite: { configured: false, tile_url: null, attribution: null } }),
    );
    const [loadingConfig, setLoadingConfig] = useState(true);
    // The group's basemap: the stored choice, else the group's own default once the config is known. Recomputed on the
    // config and on the shown group; never written.
    const layer = useMemo(
      () => groupBasemap(mapGroup, getStoredMapLayer(mapGroup), mapsConfig),
      [mapGroup, mapsConfig],
    );
    const [parityFromHealth, setParityFromHealth] = useState<string>(DEFAULT_PARITY_STATE);
    // The live Leaflet map, surfaced via this mount's own MapContainer.onMapReady. The rail is a sibling of
    // MapContainer so it cannot useMap() and must be handed the instance. `fitBounds` comes from the surface's
    // own bounds memo.
    const [leafletMap, setLeafletMap] = useState<L.Map | null>(null);

    // The chip block's state (the sheet pointer, the one bottom-left panel slot, Escape, the measured stack and the
    // sheet portal node), and the live view the Live zoom chip reads. The zoom is read from this mount's map
    // instance (the rail's), so a surface without a live map shows no zoom chip rather than a guessed one.
    const chipBlock = useMapChipBlock();
    const renderBandsSurface = useRenderBands();
    // The grid store is the only map path, so no switch is read here.
    const configChipDetail = useConfigChipDetail(mapGroup);
    // The Datasets chip's signal, from the one predicate the Location dialog and `MapLayers` read
    // (`hasLatestUnrecorded`). Detail is the accessible name and sheet title; mark is the same word visible in
    // glyph mode.
    const { t } = useTranslation('map');
    const datasetsLatest = hasLatestUnrecorded(vizgrid?.layers);
    const datasetsChipDetail = datasetsLatest ? t('vizgrid.latestDetail') : undefined;
    // The live view lives in useMapLiveView, whose cleanup also removes whenReady's one-shot 'load' listener.
    const { zoom: liveZoom, centerLat } = useMapLiveView(leafletMap);

    // The shared cell-detail mode. Read from the store, never held here: the location dialog mounts the same
    // chip and the mode is shared per session.
    const cellDetailMode = useCellDetailMode();
    // The display's pixel ratio, read for the chip's claim (`chipClaim` below): the native cell's CSS px against
    // one screen pixel separates the forced state's two reasons.
    const devicePixelRatio = useDevicePixelRatio();

    // Report the settled zoom upward, because the fetch is not here. The drawer owns the grid request and has no
    // zoom of its own; this mount has the map. The wire admits a band intent only as a complete (zoom, band, agg)
    // tuple, so without this channel MAX cannot produce a legal request on this surface.
    //
    // `useMapLiveView` publishes on zoomend/moveend, so this fires on settled views rather than continuously, and
    // the effect is keyed on the value, so a pan that does not change zoom re-runs nothing.
    useEffect(() => {
      onZoomChange?.(liveZoom);
    }, [liveZoom, onZoomChange]);

    // Report the settled view upward. The drawer owns the global-grid request; this mount owns the map. A pan
    // does not change `liveZoom`, so the live view's effect cannot carry the bbox: this reads `map.getBounds()` on
    // the same `zoomend moveend` settled events `useMapLiveView` wires. The bbox is a primitive tuple, so a pan
    // that does not change the numbers re-runs nothing above.
    useEffect(() => {
      if (!leafletMap || typeof leafletMap.on !== 'function') return;
      const read = () => {
        const b = leafletMap.getBounds?.();
        if (!b) return;
        onViewChange?.([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
      };
      leafletMap.whenReady(read);
      leafletMap.on('zoomend moveend', read);
      return () => {
        leafletMap.off('zoomend moveend', read);
        leafletMap.off('load', read);
      };
    }, [leafletMap, onViewChange]);

    useEffect(() => {
      let active = true;
      fetchMapsLoaderConfig().then((cfg) => {
        if (active) {
          setMapsConfig(normalizeMapsLoaderConfig(cfg));
          setLoadingConfig(false);
        }
      });
      getHealth()
        .then((h) => {
          if (active && h?.parity_state) setParityFromHealth(h.parity_state);
        })
        .catch(() => {});
      return () => {
        active = false;
      };
    }, []);

    // Bind to the shared store: the active id from prefs, capabilities from the loader-config endpoint, and the
    // rendered tile from the same single resolution the standard view uses. An unavailable provider substitutes to
    // 'osm' exactly as the standard view does, so the two mounts never silently diverge. Resolved before the
    // geometry early return so the substrate publish effect below is unconditional (hooks must never sit past an
    // early return).
    const effectiveLayer = resolveEffectiveBasemap(layer, mapsConfig, false, 'single-location');
    // The drawer has no resolvable imagery month ({ym} is mount-local state), so a temporal provider renders no
    // tile layer rather than a {ym}-unsubstituted URL. Boundary and analysis layers still render.
    // resolveRenderBasemap returns a non-nullable object, so `resolved === null` iff `loadingConfig`: the
    // substrate mapping is total and UNRESOLVED is unreachable here.
    const resolved = loadingConfig
      ? null
      : resolveRenderBasemap(effectiveLayer, mapsConfig, 'single-location', undefined);

    // The identity mount gate. The surface participates iff a consumer supplies onReadinessSubstrate; a
    // non-participating mount renders the TileLayer as before (epochPending === false).
    //
    // The predicate is handler identity, not handler existence: are these handlers for the layer about to be
    // mounted? An existence check would mount a new <TileLayer> (its `key` changes, so it remounts) while a
    // previous epoch's handlers were still non-null, binding stale handlers on the create path. The identity form
    // subsumes the existence check: null handlers imply a null id, which cannot match. (That transition is
    // currently unreachable in this drawer, since `layer` is frozen at mount and the drawer unmounts on close, but
    // the existence check is only accidentally sufficient, and the first change that makes the drawer react to a
    // basemap change would silently re-open the defect.)
    const epochPending =
      !!onReadinessSubstrate && (!tileHandlers || tileEpochBasemapId !== resolved?.id);

    // The substrate publish, keyed on the same identities the render resolves. TRANSIENT_CONFIG_LOADING and
    // STRUCTURAL_TEMPORAL are not collapsed: the capture wait exits STRUCTURAL_TEMPORAL immediately, ungated,
    // while TRANSIENT_CONFIG_LOADING waits, so collapsing them hangs every temporal-provider drawer.
    // TRANSIENT_EPOCH_PENDING is a fourth state: resolved and non-temporal, but the epoch handlers for this
    // basemap have not arrived. It falls through to the waiting path (only the STRUCTURAL_TEMPORAL branch is
    // tested) and resolves in one commit. `epochPending` is a dependency so the effect re-runs the instant
    // handlers arrive; re-publishing NONE ends the pending state.
    useEffect(() => {
      // `resolved` is null iff loadingConfig (measured); not re-derived here.
      if (!resolved) {
        onReadinessSubstrate?.({ basemap: 'PENDING', tileLayerAbsence: 'TRANSIENT_CONFIG_LOADING', basemapId: null });
      } else if (resolved.temporal) {
        onReadinessSubstrate?.({ basemap: 'RESOLVED', tileLayerAbsence: 'STRUCTURAL_TEMPORAL', basemapId: resolved.id });
      } else if (epochPending) {
        // basemapId is still published here: publishing it ends the pending state (the drawer builds the epoch on
        // it), and withholding it would deadlock the surface. The drawer's wiring-error diagnostic tests
        // `tileLayerAbsence === 'NONE'` explicitly, so this member cannot trigger it spuriously.
        onReadinessSubstrate?.({ basemap: 'RESOLVED', tileLayerAbsence: 'TRANSIENT_EPOCH_PENDING', basemapId: resolved.id });
      } else {
        onReadinessSubstrate?.({ basemap: 'RESOLVED', tileLayerAbsence: 'NONE', basemapId: resolved.id });
      }
    }, [loadingConfig, resolved?.id, resolved?.temporal, onReadinessSubstrate, epochPending]);

    // Fail-closed precondition: no geometry means no capture root at all. The ref gets `null`, mapRoot becomes
    // null, and capture refuses loudly rather than emitting a silent empty-basemap figure. This return is not
    // gated on config/basemap state: a pending config fetch must not turn a geometry-present drawer into a null
    // capture root.
    if (!geometry) return null;

    const effectiveParityState = parityState ?? parityFromHealth;
    const maxZoom = getMapMaxOverZoom(mapsConfig);
    // The chip's claim on this surface, from the one declaration (`resolutionClaim`), which the dialog's hook
    // also stamps and the export reads. This surface never claims Max while merged.
    //
    // It is derived here and not read off the prop: the drawer's `VizgridProp` withholds `servedFactor` while a
    // refresh supersedes it (the chip's `ratio` below reads exactly that). The claim is about the cells actually
    // drawn, the previous response's, still on screen while the refresh runs, so it reads the drawn factor
    // (`factor`, which falls back to the request only while the veil is up: a Location whose own response has not
    // been drawn yet claims nothing).
    //
    // The zoom is the one the drawn cells were served for, never the live one. `vizgrid.servedZoom` is stamped
    // with the drawn response; `liveZoom` moves the instant the user zooms while the cells on screen are still
    // the previous response's. With the zoom unknown, `resolutionClaim` withholds the reason rather than
    // asserting an unfounded one.
    const nativeAgg = (() => {
      const enabled = enabledAggs(renderBandsSurface.bands);
      return enabled.length > 0 ? enabled[0] : null;
    })();
    const claimZoom = vizgrid ? (vizgrid.servedZoom ?? null) : null;
    const chipClaim = resolutionClaim({
      mode: cellDetailMode,
      servedRatio: vizgrid && vizgrid.veil == null ? vizgrid.factor : null,
      nativeRatio: nativeAgg,
      nativeCellCssPx:
        nativeAgg == null || claimZoom == null || !Number.isFinite(claimZoom)
          ? null
          : vizgridCellCssPx(nativeAgg, claimZoom),
      devicePixelRatio,
    });
    const { activeSheet } = chipBlock;

    // The served vizgrid factor is the band's `agg`.
    //
    // `agg` is a linear coarsening factor over the native grid, not a ratio to convert:
    // `nativeRatio({ agg: f }) === f` by definition (`cellGroundMeters(f) / NATIVE_RESOLUTION_M`), and
    // `vizgrid.servedFactor` is exactly that factor for this tier. So the panel's data figures (cell size,
    // "N× source", effective band) are the same numbers whether the input is a declared `RenderBand` or this
    // one-field band.
    //
    // It is deliberately not resolved against `renderBandsSurface.bands`: that table is the declared
    // `ui.render_bands` ladder (aggs [1, 8, 16, 125, 960, 7500, 60000]), while the vizgrid tier set is
    // `viz.tier_factors` (e.g. 64 is a legal served factor no render band carries). A table lookup would fail
    // closed on legal served factors and blank the data figures.
    //
    // The type is the contract: `ZoomLevelIndicator`/`PixelScaleReadout` take `AggOnlyBand`, so the object below
    // carries no invented `zoom_min`/`zoom_max` and the build fails if they start reading one.
    const vizgridServedBand: AggOnlyBand | null =
      vizgrid && vizgrid.servedFactor != null ? { agg: vizgrid.servedFactor } : null;

    return (
      <div ref={ref} className="map-container" style={{ height: '100%', width: '100%', ...style }}>
        <MapContainer
          center={undefined}
          zoom={undefined}
          maxZoom={maxZoom}
          // This is the PDF capture root (the drawer's boundary map). Unadorned vector layers (the AOI boundary
          // GeoJSON) go through Leaflet's canvas renderer so they rasterise under the same transform encoding as
          // the zarr composite grid; otherwise the two layers disagree by a uniform up-left offset in the PDF. The
          // explicit grid renderer (MapLayers gridRenderer) always wins. `preferCanvas` is optional and off by
          // default, so every other mount is unchanged.
          preferCanvas
          zoomControl={false}
          onMapReady={setLeafletMap}
          style={{ height: '100%', width: '100%' }}
        >
          {resolved && !resolved.temporal && !epochPending && (
            <TileLayer
              key={resolved.id}
              url={resolved.url}
              attribution={resolved.attribution}
              maxNativeZoom={resolved.maxNativeZoom}
              maxZoom={maxZoom}
              eventHandlers={tileHandlers}
            />
          )}
          {bounds && <FitBounds bounds={bounds} />}
          <MapLayers
            panelOpen={chipBlock.panelOpen}
            surface="location"
            parityState={effectiveParityState}
            // This surface mounts the Cell-detail chip unconditionally (the chip reads the shared store and needs
            // no handler, unlike the analysis toggle), so the generic notice is unconditionally retired here. The
            // literal `true` is the chip's own condition.
            coarseNoticeRetired
            geometry={geometry}
            onMapKeyState={onMapKeyState}
            vizgrid={vizgrid}
            mapGroup={mapGroup}
            // The saved .mpky records the basemap this map SHOWS (`layer`), as MapView does; not the bar's re-derivation.
            extras={{ basemap: layer }}
            {...(efShownYears ? { efShownYears } : {})}
            keySheet={{
              // `datasets` hosts its rows from the same portal as the other sections.
              section: activeSheet === 'layers' || activeSheet === 'style' || activeSheet === 'config' || activeSheet === 'datasets'
                ? activeSheet
                : null,
              node: chipBlock.keySheetNode,
            }}
          />
          <AttributionHeightWatcher />
        </MapContainer>
        {/* The rail is a sibling of <MapContainer> inside this capture root; fitBounds is this surface's own bounds memo. */}
        <MapRail map={leafletMap} fitBounds={bounds ?? null} />
        <MapChipBlock
          block={chipBlock}
          zones={CHIP_ZONES}
          // `clear` is offered only when this surface was handed a panel: a chip with nothing to host is not
          // rendered (no empty sheet), and the panel check keeps that true for any caller that offers the clear
          // flow without one.
          sheets={clearPanel != null ? DRAWER_SHEETS_WITH_DATASETS : DRAWER_SHEETS_WITH_DATASETS.filter((s) => s !== 'clear')}
          sheetContainer={sheetContainer}
          chipDetail={{
            ...(configChipDetail != null ? { config: configChipDetail } : {}),
            ...(datasetsChipDetail != null ? { datasets: datasetsChipDetail } : {}),
          }}
          chipMark={datasetsChipDetail != null ? { datasets: datasetsChipDetail } : undefined}
          // Two leading chips composed in one node, so callers compose order inside a slot rather than growing
          // another per-zone prop.
          //
          // The two conditions are deliberately not shared. The analysis toggle renders only when a handler is
          // supplied ("no handler, no chip"). The cell-detail chip takes its state from the shared store and needs
          // no handler, so folding it under the same condition would silently drop it on any mount that does not
          // pass a zarr handler. Same slot, independent predicates.
          //
          // This surface renders the analysis grid (the `vizgrid` prop is threaded to MapLayers), so it qualifies
          // for the data-driven chips.
          leading={(
            <>
              {onZarrOnChange ? <AnalysisLayersToggleChip checked={zarrOn ?? true} onChange={onZarrOnChange} /> : null}
              <CellDetailChip
                mode={cellDetailMode}
                onChange={setCellDetailMode}
                // The grid's served factor. `servedFactor` is `null` while a refresh supersedes it, which
                // withholds the claim rather than asserting a superseded one.
                ratio={vizgrid ? (vizgrid.servedFactor ?? null) : null}
                // Never Max while merged: the one declaration's answer.
                merged={chipClaim.merged}
                forcedReason={chipClaim.reason}
              />
            </>
          )}
          liveZoom={
            <ZoomLevelIndicator
              zoom={liveZoom}
              // The data figures read the tier the store actually served (see `vizgridServedBand`).
              servedBand={vizgridServedBand}
              centerLat={centerLat}
              projectionMPerPxZ0={renderBandsSurface.projectionMPerPxZ0}
              open={chipBlock.liveZoomOpen}
              onOpenChange={chipBlock.handleLiveZoomOpenChange}
              panelContainer={sheetContainer}
            />
          }
          // MapLayers owns the rows, the Style controls and the template bar, and PORTALS the open section here.
          renderSheet={(sheet) => (
            sheet === 'clear'
              // The Clear chip's panel is the drawer's own node, so the flow (and its single `useVizClear` instance)
              // stays owned by the drawer. It renders in the sheet slot this surface was handed, below the 320px box
              // and outside the capture root, like every other sheet.
              ? clearPanel
              : <div ref={chipBlock.setKeySheetNode} className="sheet-host__portal" data-sheet-portal={sheet} />
          )}
        />
      </div>
    );
  },
);

LocationBoundaryMap.displayName = 'LocationBoundaryMap';

export default LocationBoundaryMap;
