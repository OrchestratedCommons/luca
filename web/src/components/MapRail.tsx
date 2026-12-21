// SPDX-License-Identifier: Apache-2.0
//
// The RAIL navigation zone: mid-edge navigation chrome that replaces the suppressed Leaflet default
// zoom control: zoom in / zoom out, plus zoom-to-fit. The default control is suppressed in the MAP
// OPTIONS, never by stylesheet, and this component is its app-chrome replacement. It is a pure
// control: it owns NO state and NO map events — the owning mount supplies the Leaflet map instance
// (via MapContainer.onMapReady) and the fit bounds. Placement is by named zone (`rail`), never by a
// pixel offset relative to another component.

import React from 'react';
import { useTranslation } from 'react-i18next';
import type * as L from 'leaflet';
import FloatingHint, { useFloatingHintAnchor } from './FloatingHint';

interface MapRailProps {
  /** The Leaflet map to drive. Supplied by the owning mount via MapContainer.onMapReady. */
  map: L.Map | null;
  /** The bounds to fit (all selected polygons / the AOI), or null to disable. */
  fitBounds?: L.LatLngBoundsExpression | null;
}

const MapRail: React.FC<MapRailProps> = ({ map, fitBounds }) => {
  const { t } = useTranslation('map');
  // The rail's hints used to be native `title` attributes, which the browser draws itself: they
  // cannot be given a readable width and are drawn over/behind the map's edge. They are now the
  // shared floating hint (same trigger — hover and focus — same text, same dismiss on leave/blur).
  const { hint, hintProps } = useFloatingHintAnchor();

  const zoomIn = () => map?.zoomIn();
  const zoomOut = () => map?.zoomOut();
  const fit = () => {
    if (!map || !fitBounds) return;
    // Fit all selected polygons, centred, at the greatest zoom that does not clip: the existing
    // fitBounds idiom (animate:false + padding), a new caller of the capability rather than a new
    // implementation.
    map.fitBounds(fitBounds, { animate: false, padding: [8, 8] });
  };

  return (
    <div className="map-rail" role="group" aria-label={t('rail.title')}>
      <button
        type="button"
        className="map-rail-btn"
        onClick={zoomIn}
        aria-label={t('rail.zoomIn')}
        {...hintProps(t('rail.zoomIn'))}
        disabled={!map}
      >
        +
      </button>
      <button
        type="button"
        className="map-rail-btn"
        onClick={zoomOut}
        aria-label={t('rail.zoomOut')}
        {...hintProps(t('rail.zoomOut'))}
        disabled={!map}
      >
        −
      </button>
      <button
        type="button"
        className="map-rail-btn"
        onClick={fit}
        aria-label={t('rail.zoomToFit')}
        {...hintProps(t('rail.zoomToFit'))}
        disabled={!map || !fitBounds}
      >
        ⤢
      </button>
      <FloatingHint anchor={hint?.el ?? null} className="map-control-hint" role="tooltip">
        {hint?.label}
      </FloatingHint>
    </div>
  );
};

export default MapRail;
