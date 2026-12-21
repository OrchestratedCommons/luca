// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { MapContainer, TileLayer } from '../lib/rleaflet';
import type * as L from 'leaflet';
import { useTranslation } from 'react-i18next';
import MapSurfaceShell from './MapSurfaceShell';
import MapLayers from './MapLayers';
import ImageryPeriodPrompt from './ImageryPeriodPrompt';
import MapRail from './MapRail';
import AttributionHeightWatcher from './AttributionHeightWatcher';
import BasemapSelector from './BasemapSelector';
import TemporalBasemapPicker from './TemporalBasemapPicker';
import { CHIP_ZONES, MapChipBlock, type SheetId, type useMapChipBlock } from './mapChips';
import type { MapKeySection } from './MapKey';
import { getMapMaxOverZoom, type NormalizedMapsLoaderConfig } from '../lib/basemaps';
import { applyPeriodChange, periodForGranularity } from '../lib/temporalGranularity';
import type { MapLayer } from '../lib/prefs';
import { FitBounds, IdentifyClickSubscriber, RestoreView } from './MapView.helpers';
import type { OverlayJump, AllLocationsView } from '../hooks/useAllLocationsJump';
import type { OverlayData } from './MapView.overlayData';
import type { useBasemapResolution } from './MapView.basemap';

interface OverlayMapBodyProps {
  overlay: OverlayData;
  basemap: ReturnType<typeof useBasemapResolution>;
  /** The shown basemap CHOICE (MapView's derived `layer`), supplied to MapLayers as the save's basemap extras. */
  layer: MapLayer;
  chipBlock: ReturnType<typeof useMapChipBlock>;
  keySheetSection: MapKeySection | null;
  chooseImageryDate: () => void;
  leafletMap: L.Map | null;
  setLeafletMap: React.Dispatch<React.SetStateAction<L.Map | null>>;
  mapsConfig: NormalizedMapsLoaderConfig;
  imageryAsOf: string;
  setImageryYear: React.Dispatch<React.SetStateAction<string | null>>;
  setImageryYm: React.Dispatch<React.SetStateAction<string | null>>;
  setImageryAsOf: React.Dispatch<React.SetStateAction<string>>;
  handleSelectLayer: (next: MapLayer) => void;
  effectiveParityState: string;
  selectedLocationId: number | null | undefined;
  initialView?: AllLocationsView | null;
  onOpenLocationMap?: OverlayJump;
  onOpenLocationDetails?: OverlayJump;
}

/** The list (overlay) surface's map area and identify card. */
export const OverlayMapBody: React.FC<OverlayMapBodyProps> = ({
  overlay,
  basemap,
  layer,
  chipBlock,
  keySheetSection,
  chooseImageryDate,
  leafletMap,
  setLeafletMap,
  mapsConfig,
  imageryAsOf,
  setImageryYear,
  setImageryYm,
  setImageryAsOf,
  handleSelectLayer,
  effectiveParityState,
  selectedLocationId,
  initialView,
  onOpenLocationMap,
  onOpenLocationDetails,
}) => {
  const { t } = useTranslation('map');
  /** The view this map is on now, handed over on a jump so a return opens here again. */
  const currentView = (): AllLocationsView | null => {
    if (!leafletMap) return null;
    const c = leafletMap.getCenter();
    return { center: [c.lat, c.lng], zoom: leafletMap.getZoom() };
  };
  const {
    overlayFeatures, overlayLoading, overlayError, setIdentified, onIdentify, activeLocationId, stepIdentify,
    identifyHits, identifyIndex, identifyCurrent, showIdentify, overlayMappableCount, overlayBounds,
    overlayExtentReady, overlayExtentTerminalInvalid,
  } = overlay;
  const {
    overlayProvider, overlayAvailableBasemapOptions, overlayResolved, overlayImageryYearSafe, overlayTileUrl,
    imageryYmSafe, imageryFloorYm, asOfFloor,
  } = basemap;
  const { activeSheet, keySheetNode, setKeySheetNode } = chipBlock;
  // The chips this surface can fill: a chip with nothing to host is not rendered (no alerts layer here, so no
  // Style; no time filter, so no Date periods). Basemap & comparison is offered when there is a basemap
  // choice or an imagery date to pick. A year provider that declares no years has nothing to pick.
  const overlayHasPeriod = overlayProvider.temporal
    && !(overlayProvider.temporalGranularity === 'year' && !overlayProvider.temporalValues?.length);
  const overlaySheets: readonly SheetId[] = overlayAvailableBasemapOptions.length > 1 || overlayHasPeriod
    ? ['config', 'basemap', 'style', 'layers']
    : ['config', 'style', 'layers'];
  const overlayImageryPicker = (
    <TemporalBasemapPicker
      temporal={overlayProvider.temporal}
      range={overlayProvider.temporalRange}
      value={periodForGranularity(overlayProvider.temporalGranularity, {
        year: overlayImageryYearSafe,
        ym: imageryYmSafe,
        asOf: imageryAsOf,
      })}
      onChange={(next) =>
        applyPeriodChange(overlayProvider.temporalGranularity, next, {
          setYear: setImageryYear,
          setYm: setImageryYm,
          setAsOf: setImageryAsOf,
        })
      }
      granularity={overlayProvider.temporalGranularity}
      temporalValues={overlayProvider.temporalValues}
      floorYm={imageryFloorYm}
      minDate={asOfFloor}
      idPrefix="temporal-overlay"
    />
  );
  return (
    <>
      <div className="map-container">
        <MapSurfaceShell gate="none">
          {overlayLoading && <div className="map-status">{t('overlay.loadingOverlay')}</div>}
          {overlayError && <div className="map-status map-error">{overlayError}</div>}
          {!overlayLoading && !overlayError && overlayMappableCount === 0 && overlayFeatures.length === 0 && (
            <div className="map-status">{t('overlay.noMappable')}</div>
          )}

          {!overlayLoading && !overlayError && overlayFeatures.length > 0 && (
            <>
              <ul className="map-legend">
                {overlayFeatures.map((f) => (
                  <li key={f.location_id} className="map-legend-item">
                    {f.name ?? '(unnamed)'} — {f.status}
                  </li>
                ))}
              </ul>

              {overlayMappableCount === 0 ? (
                <div className="map-status" data-testid="map-terminal-empty">
                  {t('overlay.noMappable')}
                </div>
              ) : overlayExtentReady && overlayBounds ? (
                <div className="map-container map-container--overlay-map">
                  {/* The list dialog gets the same rail and chip block as the Location dialog (one
                      component, mapChips/MapChipBlock.tsx). Leaflet's default +/- control is suppressed
                      for the rail, as on every other surface. */}
                  <MapRail map={leafletMap} fitBounds={overlayBounds} />
                  <MapChipBlock
                    block={chipBlock}
                    zones={CHIP_ZONES}
                    sheets={overlaySheets}
                    renderSheet={(sheet) => {
                      switch (sheet) {
                        case 'layers':
                        case 'style':
                        case 'config':
                          // MapLayers owns the rows, the boundary/halo Style controls and the template bar,
                          // and portals the section here, as on the Location dialog.
                          return <div ref={setKeySheetNode} className="sheet-host__portal" data-sheet-portal={sheet} />;
                        case 'basemap':
                          // The provider list (expanded, when there is a choice) and the imagery date
                          // beside it.
                          return (
                            <div className="basemap-sheet">
                              {overlayAvailableBasemapOptions.length > 1 && (
                                <BasemapSelector
                                  expanded
                                  options={overlayAvailableBasemapOptions}
                                  activeLayer={overlayResolved.id}
                                  onSelect={handleSelectLayer}
                                />
                              )}
                              {overlayImageryPicker}
                            </div>
                          );
                        default:
                          return <p className="sheet-host__note">{t('sheet.notPopulated')}</p>;
                      }
                    }}
                  />
                  <ImageryPeriodPrompt
                    show={overlayHasPeriod && overlayTileUrl === null && activeSheet !== 'basemap'}
                    granularity={overlayProvider.temporalGranularity}
                    onChooseDate={chooseImageryDate}
                  />
                  <MapContainer
                    center={undefined}
                    zoom={undefined}
                    maxZoom={getMapMaxOverZoom(mapsConfig)}
                    zoomControl={false}
                    onMapReady={setLeafletMap}
                    style={{ height: '100%', width: '100%' }}
                  >
                    {overlayResolved.temporal ? (
                      overlayTileUrl ? (
                        <TileLayer
                          key={overlayResolved.id}
                          url={overlayTileUrl}
                          attribution={overlayResolved.attribution}
                          maxNativeZoom={overlayResolved.maxNativeZoom}
                          maxZoom={getMapMaxOverZoom(mapsConfig)}
                        />
                      ) : (
                        null
                      )
                    ) : (
                      <TileLayer
                        key={overlayResolved.id}
                        url={overlayTileUrl ?? ''}
                        attribution={overlayResolved.attribution}
                        maxNativeZoom={overlayResolved.maxNativeZoom}
                        maxZoom={getMapMaxOverZoom(mapsConfig)}
                      />
                    )}
                    {initialView
                      ? <RestoreView center={initialView.center} zoom={initialView.zoom} />
                      : <FitBounds bounds={overlayBounds} />}
                    <AttributionHeightWatcher />
                    <MapLayers
                      panelOpen={chipBlock.panelOpen}
                      surface="list"
                      extras={{ basemap: layer }}
                      parityState={effectiveParityState}
                      features={overlayFeatures}
                      selectedLocationId={selectedLocationId}
                      activeLocationId={activeLocationId}
                      keySheet={{
                        section: keySheetSection,
                        node: keySheetNode,
                      }}
                    />
                    <IdentifyClickSubscriber features={overlayFeatures} onIdentify={onIdentify} />
                  </MapContainer>
                </div>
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
            {onOpenLocationMap && (
              <button
                type="button"
                className="map-identify-open-map"
                data-testid="map-identify-open-map"
                onClick={() => onOpenLocationMap(identifyCurrent.locationId, currentView())}
              >
                {t('overlay.openLocationMap')}
              </button>
            )}
            {onOpenLocationDetails && (
              <button
                type="button"
                className="map-identify-open-details"
                data-testid="map-identify-open-details"
                onClick={() => onOpenLocationDetails(identifyCurrent.locationId, currentView())}
              >
                {t('overlay.openLocationDetails')}
              </button>
            )}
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
    </>
  );
};
