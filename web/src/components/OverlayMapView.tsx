// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useState, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../lib/i18n';
import { MapContainer, TileLayer, useMap } from '../lib/rleaflet';
import type * as L from 'leaflet';
import type { IdentifyHit } from '../lib/identifyPolygon';
// The map-level click seam is shared with the overlay surface of MapView.
import { IdentifyClickSubscriber } from './MapView.helpers';
import type {
  PolygonsOverlayItem,
} from '../types/results';
import { getHealth, getPolygonsOverlay } from '../api/endpoints';
import MapSurfaceShell from './MapSurfaceShell';
import MapLayers from './MapLayers';
import MapRail from './MapRail';
import { compute2xBboxBounds, type LatLngBounds } from '../lib/mapBounds';
import { resolveExtent } from '../lib/extentReady';
import { fetchMapsLoaderConfig } from '../lib/googleMaps';
import {
  clampYmToRange,
  clampYearToBounds,
  getAvailableBasemapOptions,
  getMapMaxOverZoom,
  normalizeMapsLoaderConfig,
  normalizeTemporalBounds,
  resolveEffectiveBasemap,
  defaultDatesWindow,
  providerMinDate,
  resolveRenderBasemap,
  type BasemapId,
  type NormalizedMapsLoaderConfig,
} from '../lib/basemaps';
import { getMapLayer, setMapLayer, type MapLayer } from '../lib/prefs';
import TemporalBasemapPicker from './TemporalBasemapPicker';
import {
  applyPeriodChange,
  asOfInRange,
  effectiveAsOf,
  periodForGranularity,
  todayIso,
} from '../lib/temporalGranularity';
import BasemapSelector from './BasemapSelector';
import { useModalFocus } from '../hooks/useModalFocus';
import '../styles/MapView.css';
import '../styles/OverlayMapView.css';
import '../styles/MapOverlaySurface.css';

interface OverlayMapViewProps {
  listId: string;
  kind: 'polygons';
  isOpen: boolean;
  onClose: () => void;
  parityState?: string;
  /** Table-selected record → the `map-selection-halo`. Optional; defaults to
   *  null so the halo never renders when the caller does not pass it. */
  selectedLocationId?: number | null;
}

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
        map.fitBounds(bounds, { animate: false });
        fired.current = true;
      } catch {
        // degenerate bounds guard
      }
    }
  }, [map, bounds, boundsStr]);
  return null;
};

function unionBounds(boundsList: Array<LatLngBounds | null>): LatLngBounds | null {
  const valid = boundsList.filter((b): b is LatLngBounds => b !== null);
  if (valid.length === 0) return null;
  let minLat = Infinity;
  let minLon = Infinity;
  let maxLat = -Infinity;
  let maxLon = -Infinity;
  for (const [[s, w], [n, e]] of valid) {
    if (s < minLat) minLat = s;
    if (w < minLon) minLon = w;
    if (n > maxLat) maxLat = n;
    if (e > maxLon) maxLon = e;
  }
  return [[minLat, minLon], [maxLat, maxLon]];
}

function padBoundsIfDegenerate(bounds: LatLngBounds | null): LatLngBounds | null {
  if (!bounds) return null;
  let [[s, w], [n, e]] = bounds;
  if (s === n) {
    s -= 0.01;
    n += 0.01;
  }
  if (w === e) {
    w -= 0.01;
    e += 0.01;
  }
  return [[s, w], [n, e]];
}

interface LeafletOverlayPaneProps {
  features: PolygonsOverlayItem[];
  bounds: LatLngBounds;
  parityState: string;
  /** The effective basemap id — becomes the TileLayer identity so a
   *  basemap switch always remakes the tile request (never an in-place setUrl). */
  basemapId: BasemapId;
  tileUrl: string | null;
  attribution: string;
  temporalActive: boolean;
  maxNativeZoom: number;
  mapMaxZoom: number;
  selectedLocationId?: number | null;
  /** The polygon currently named in the identify card → `map-identify-highlight`. */
  activeLocationId?: number | null;
  onIdentify: (hits: IdentifyHit[]) => void;
}

const LeafletOverlayPane: React.FC<LeafletOverlayPaneProps> = ({
  features,
  bounds,
  parityState,
  basemapId,
  tileUrl,
  attribution,
  temporalActive,
  maxNativeZoom,
  mapMaxZoom,
  selectedLocationId,
  activeLocationId,
  onIdentify,
}) => {
  // The live Leaflet map, surfaced up via THIS mount's own MapContainer.onMapReady (as MapView
  // does). The rail is a sibling of MapContainer so it cannot useMap() and must be handed the
  // instance. `fitBounds` is NOT supplied here — it comes from this surface's own bounds prop, the
  // same value passed to <FitBounds>. The pane renders only under `overlayExtentReady && bounds`,
  // so bounds is non-null by construction.
  const [leafletMap, setLeafletMap] = useState<L.Map | null>(null);
  return (
    <div className="map-container" style={{ height: '100%', width: '100%' }}>
      <MapContainer
        center={undefined}
        zoom={undefined}
        maxZoom={mapMaxZoom}
        zoomControl={false}
        onMapReady={setLeafletMap}
        style={{ height: '100%', width: '100%' }}
      >
        {temporalActive ? (
          tileUrl ? (
            <TileLayer
              key={basemapId}
              url={tileUrl}
              attribution={attribution}
              maxNativeZoom={maxNativeZoom}
              maxZoom={mapMaxZoom}
            />
          ) : (
            null
          )
        ) : (
          <TileLayer
            key={basemapId}
            url={tileUrl ?? ''}
            attribution={attribution}
            maxNativeZoom={maxNativeZoom}
            maxZoom={mapMaxZoom}
          />
        )}
        <FitBounds bounds={bounds} />
        <MapLayers
          surface="list"
          parityState={parityState}
          features={features}
          selectedLocationId={selectedLocationId}
          activeLocationId={activeLocationId}
        />
        <IdentifyClickSubscriber features={features} onIdentify={onIdentify} />
      </MapContainer>
      {/* The rail, a sibling of <MapContainer> inside this .map-container (the same shape as in
          MapView). fitBounds = this surface's own bounds prop. */}
      <MapRail map={leafletMap} fitBounds={bounds} />
    </div>
  );
};

const OverlayMapView: React.FC<OverlayMapViewProps> = ({
  listId,
  kind,
  isOpen,
  onClose,
  parityState,
  selectedLocationId = null,
}) => {
  const { t } = useTranslation('map');
  const [mapsConfig, setMapsConfig] = useState<NormalizedMapsLoaderConfig>(() =>
    normalizeMapsLoaderConfig({ providers: [], satellite: { configured: false, tile_url: null, attribution: null } }),
  );
  const [configResolved, setConfigResolved] = useState(false);
  const [layer, setLayer] = useState<MapLayer>(() => getMapLayer());
  const [parityFromHealth, setParityFromHealth] = useState<string>('post2020_w2_validated');
  const [features, setFeatures] = useState<PolygonsOverlayItem[]>([]);
  const [featuresSettledListId, setFeaturesSettledListId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imageryYm, setImageryYm] = useState<string | null>(null);
  // Identify state holds the FULL containing set + a cursor, not a single winner.
  // Invariant: never non-null with an empty hits array — `[]` maps to null.
  const [identified, setIdentified] = useState<{ hits: IdentifyHit[]; index: number } | null>(null);

  const onIdentify = (hits: IdentifyHit[]) => {
    setIdentified(hits.length ? { hits, index: 0 } : null);
  };
  const activeLocationId = identified ? identified.hits[identified.index].locationId : null;
  const stepIdentify = () => {
    if (!identified || identified.hits.length <= 1) return;
    setIdentified({
      hits: identified.hits,
      index: (identified.index + 1) % identified.hits.length,
    });
  };
  // Imagery-year selector state, independent of the year-month state; both are kept.
  const [imageryYear, setImageryYear] = useState<string | null>(null);
  // This component mounts the SAME picker, and the picker renders a real date input for day
  // granularity, so this component must hold a date: if the value derivation mapped every
  // non-year granularity to `imageryYmSafe` and the change handler called `setImageryYm`, the
  // control would render and accept input but do nothing (a `YYYY-MM` value in a `type=date`
  // input, and edits routed to a setter the render never reads). Every consumer of the picker
  // must derive the value and route the change the same way.
  const [imageryAsOf, setImageryAsOf] = useState<string>(() => todayIso());

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    fetchMapsLoaderConfig()
      .then(cfg => {
        if (active) {
          setMapsConfig(normalizeMapsLoaderConfig(cfg));
          setConfigResolved(true);
        }
      })
      .catch(() => {
        if (active) {
          setMapsConfig(normalizeMapsLoaderConfig({ providers: [], satellite: { configured: false, tile_url: null, attribution: null } }));
          setConfigResolved(true);
        }
      });
    return () => {
      active = false;
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setFeatures([]);
    setFeaturesSettledListId(null);
    setError(null);
    setLoading(false);
    // New list / reopen / refetch clears any identify card: a stale card
    // names a location the user is no longer pointing at.
    setIdentified(null);

    const run = async () => {
      getHealth()
        .then((h) => {
          if (active && h?.parity_state) setParityFromHealth(h.parity_state);
        })
        .catch(() => {});
      try {
        setLoading(true);
        const resp = await getPolygonsOverlay(listId);
        if (!active) return;
        setFeatures(resp.features);
        setFeaturesSettledListId(listId);
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : i18n.t('overlay.loadFailed', { ns: 'map' }));
      } finally {
        if (active) setLoading(false);
      }
    };

    run();
    return () => {
      active = false;
    };
  }, [isOpen, listId, kind]);

  const mappableCount = useMemo(
    () => features.filter((f) => f.geometry_geojson != null).length,
    [features],
  );

  const bounds = useMemo(() => {
    if (mappableCount === 0) return null;
    const boundsList = features
      .filter((f) => f.geometry_geojson != null)
      .map((f) => compute2xBboxBounds(f.geometry_geojson));
    return padBoundsIfDegenerate(unionBounds(boundsList));
  }, [features, mappableCount]);
  const extentBelongsToCurrentList = featuresSettledListId === listId;
  const overlayExtent = useMemo(
    () => resolveExtent({ bounds, centroid: null, settled: !loading && !error && extentBelongsToCurrentList }),
    [bounds, loading, error, extentBelongsToCurrentList],
  );
  const overlayExtentReady = overlayExtent.ready && overlayExtent.source === 'bounds';
  const overlayExtentTerminalInvalid =
    !loading &&
    !error &&
    features.length > 0 &&
    mappableCount > 0 &&
    overlayExtent.ready &&
    overlayExtent.source !== 'bounds';

  useEffect(() => {
    const resolved = resolveEffectiveBasemap(layer, mapsConfig, false, 'all');
    if (configResolved && resolved !== layer) {
      setLayer('osm');
      setMapLayer('osm');
    }
  }, [configResolved, layer, mapsConfig]);

  const effectiveParityState = parityState ?? parityFromHealth;
  const imageryFloorYm = mapsConfig.basemapImageryFloorYm ?? '2016-01';
  const effectiveRange = normalizeTemporalBounds(null, imageryFloorYm, new Date());
  const imageryYmSafe = clampYmToRange(imageryYm, effectiveRange);
  // ONE resolution feeds the selector's active id AND the TileLayer url. resolved.id is the
  // effective (post-substitution) id; the temporal URL and picker metadata all derive from that
  // single resolution — never a second lookup.
  // The clamp stays off the keystroke path. `imageryAsOf` holds RAW typed input so the date control
  // stays usable; the REQUEST is composed from the last value the server would accept. In a real
  // browser, retyping a year fires a complete change event per keystroke — ["2026-02-11", "",
  // "2026-02-02", "0006-02-02"] — and clamping each of those would rewrite the controlled input
  // under the cursor. Last-good rather than clamped, so the map keeps showing what it was showing
  // instead of flashing 2015 imagery on the way to 2026.
  const lastGoodAsOf = useRef(todayIso());
  const asOfFloor = providerMinDate(layer, mapsConfig);
  if (asOfInRange(imageryAsOf, asOfFloor)) lastGoodAsOf.current = imageryAsOf;
  const asOfForRequest = effectiveAsOf(imageryAsOf, lastGoodAsOf.current, asOfFloor);
  const imageryDates = defaultDatesWindow(
    new Date(`${asOfForRequest}T00:00:00Z`),
    undefined,
    asOfFloor,
  );
  const resolved = resolveRenderBasemap(layer, mapsConfig, 'all', imageryYmSafe ?? undefined, imageryYear ?? undefined, imageryDates);
  const effectiveLayer: MapLayer = resolved.id;
  const availableBasemapOptions = getAvailableBasemapOptions(mapsConfig, 'all');
  const imageryYearSafe = clampYearToBounds(imageryYear, resolved.temporalValues);
  const pickerValue = periodForGranularity(resolved.temporalGranularity, {
    year: imageryYearSafe,
    ym: imageryYmSafe,
    asOf: imageryAsOf,
  });
  // single expression for the TileLayer url, derived from the single resolution
  const leafletTileUrl = !resolved.temporal
    ? resolved.url
    : (resolved.temporalGranularity === 'year'
        ? (imageryYearSafe ? resolved.url : null)
        // The gate asks the same three-value question, so it asks it the same way.
        : (periodForGranularity(resolved.temporalGranularity, {
            year: imageryYearSafe,
            ym: imageryYmSafe,
            asOf: imageryAsOf,
          })
            ? resolved.url
            : null));

  const handleSelectLayer = (next: MapLayer) => {
    setLayer(next);
    setMapLayer(next);
  };

  const overlayRef = useModalFocus<HTMLDivElement>(onClose, isOpen);

  if (!isOpen) return null;

  // Derived identify-card values (a single read of state keeps the render free
  // of null-narrowing ambiguity; invariant: hits is never empty when non-null).
  const identifyHits = identified ? identified.hits : [];
  const identifyIndex = identified ? identified.index : 0;
  const identifyCurrent =
    identifyHits.length > 0 ? identifyHits[identifyIndex] : null;
  const showIdentify = identified !== null && identifyHits.length > 0;

  return (
    <div ref={overlayRef} tabIndex={-1} className="map-overlay" role="dialog" aria-modal="true" data-surface="overlay" onClick={onClose}>
      <div className="map-content" onClick={e => e.stopPropagation()}>
        <div className="map-header">
          <h3>{t('overlay.polygonsTitle')}</h3>
          <div className="map-header-controls">
            {availableBasemapOptions.length > 1 && (
              <BasemapSelector
                options={availableBasemapOptions}
                activeLayer={effectiveLayer}
                onSelect={handleSelectLayer}
              />
            )}
            <TemporalBasemapPicker
              temporal={resolved.temporal}
              range={resolved.temporalRange}
              value={pickerValue}
              onChange={(next) =>
                applyPeriodChange(resolved.temporalGranularity, next, {
                  setYear: setImageryYear,
                  setYm: setImageryYm,
                  setAsOf: setImageryAsOf,
                })
              }
              granularity={resolved.temporalGranularity}
              temporalValues={resolved.temporalValues}
              floorYm={imageryFloorYm}
              minDate={asOfFloor}
              idPrefix="temporal-overlay"
            />
            <button className="close-button" aria-label={t('overlay.closeMap')} onClick={onClose}>
              ×
            </button>
          </div>
        </div>

        <div className="map-container">
          <MapSurfaceShell gate="none">
            {loading && <div className="map-status">{t('overlay.loadingOverlay')}</div>}
            {error && <div className="map-status map-error">{error}</div>}
            {!loading && !error && mappableCount === 0 && features.length === 0 && (
              <div className="map-status">{t('overlay.noMappable')}</div>
            )}

            {!loading && !error && features.length > 0 && (
              <>
                <ul className="map-legend">
                  {features.map(f => (
                    <li key={f.location_id} className="map-legend-item">
                      {f.name ?? '(unnamed)'} — {f.status}
                    </li>
                  ))}
                </ul>

                {mappableCount === 0 ? (
                  <div className="map-status" data-testid="map-terminal-empty">
                    {t('overlay.noMappable')}
                  </div>
                ) : overlayExtentReady && bounds ? (
                  <LeafletOverlayPane
                    features={features}
                    bounds={bounds}
                    parityState={effectiveParityState}
                    basemapId={resolved.id}
                    tileUrl={leafletTileUrl}
                    attribution={resolved.attribution}
                    temporalActive={resolved.temporal}
                    maxNativeZoom={resolved.maxNativeZoom}
                    mapMaxZoom={getMapMaxOverZoom(mapsConfig)}
                    selectedLocationId={selectedLocationId}
                    activeLocationId={activeLocationId}
                    onIdentify={onIdentify}
                  />
                ) : overlayExtentTerminalInvalid ? (
                  <div className="map-status" data-testid="map-terminal-invalid-bounds">
                    {t('overlay.invalidBounds')}
                  </div>
                ) : (
                  <div
                    className="map-extent-pending"
                    data-testid="map-extent-pending"
                    role="status"
                    aria-live="polite"
                  >
                    {t('surface.locating')}
                  </div>
                )}
              </>
            )}
          </MapSurfaceShell>
        </div>

        {showIdentify && identifyCurrent && (
          <div
            className="map-identify-card"
            data-testid="map-identify-card"
            role="status"
            aria-live="polite"
          >
            <div className="map-identify-card-header">
              <span className="map-identify-title">{t('overlay.identifyTitle')}</span>
              {identifyHits.length > 1 && (
                <span
                  className="map-identify-position"
                  data-testid="map-identify-position"
                >
                  {t('overlay.identifyPosition', {
                    i: identifyIndex + 1,
                    n: identifyHits.length,
                  })}
                </span>
              )}
            </div>
            <div className="map-identify-name" data-testid="map-identify-name">
              {identifyCurrent.name && identifyCurrent.name.trim().length > 0
                ? identifyCurrent.name
                : t('overlay.unnamedLocation')}
            </div>
            <div className="map-identify-card-actions">
              {identifyHits.length > 1 && (
                <button
                  type="button"
                  className="map-identify-next"
                  data-testid="map-identify-next"
                  aria-label={t('overlay.identifyNext')}
                  onClick={stepIdentify}
                >
                  {t('overlay.identifyNext')}
                </button>
              )}
              <button
                type="button"
                className="map-identify-dismiss"
                aria-label={t('overlay.closeIdentify')}
                onClick={() => setIdentified(null)}
              >
                {t('overlay.closeIdentify')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default OverlayMapView;
