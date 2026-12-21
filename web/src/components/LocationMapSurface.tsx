// SPDX-License-Identifier: Apache-2.0
//
// The single wrapper around the location map. The location-details side panel and the PDF map
// images are one construct; this component is the single entry point both read through. It is a
// zero-DOM-delta forwardRef pass-through over `LocationBoundaryMap`: it contributes no element and
// no attribute, so the PDF capture contract (captureContract.ts) is preserved by construction and
// the wrap is reversible.
//
// The one capture-root channel is `onCaptureRoot(node | null)`. The same node is (a) painted in
// the side panel, (b) veiled by the side panel's master toggle (`setZarrVeil`), and (c) rasterised
// by the PDF path (`PdfReportButton`'s `mapRoot`). LocationDetailDrawer reads all three consumers
// through this single callback, so the identity is asserted rather than held by a local variable.
//
// Wrap, not converge: `LocationBoundaryMap` is NOT merged into the shared map core, because its
// DOM is the PDF capture contract. This wrapper makes the single entry point explicit and
// asserted; it does not restructure the map.
//
// Styling source: this wrapper consumes the shared styling by rendering `LocationBoundaryMap` ->
// shared `MapLayers` (the same component every in-app map renders). It declares no colour literal,
// so it cannot fork or re-declare the polygon boundary colour or the zarr layer palette.
//
// Ownership: the only map component this file renders is `LocationBoundaryMap` (the shared capture
// root), and the boundary and palette styling lives in the shared modules (`MapLayers`,
// `layerRegistry`, `compositeGrid`, `prefs`), not in this file.

import React, { forwardRef } from 'react';
import LocationBoundaryMap from './LocationBoundaryMap';
import type { VizgridProp } from './MapLayers';
import type { MapGroupId } from '../lib/mapGroups';
import type { MapKeyLiveState } from '../lib/pdfLegend';
import type { LeafletEventHandlerFnMap } from 'leaflet';
import type { ReadinessSubstrate } from '../lib/captureWait';
import { ErrorBoundary, MapInlineErrorFallback } from './ErrorBoundary';

export interface LocationMapSurfaceProps {
  /** THE ONE capture-root channel. Receives the `.map-container` node (or null) —
   *  the same node the side panel displays AND the PDF path rasterises. */
  onCaptureRoot: (node: HTMLDivElement | null) => void;
  /** Pass-through props — identical to `LocationBoundaryMap`'s props. */
  geometry?: any;
  parityState?: string;
  style?: React.CSSProperties;
  onMapKeyState?: (s: MapKeyLiveState) => void;
  /** The global-grid prop. Declared here ONLY so the type permits it: this wrapper forwards props
   *  by spread, so the runtime path needs no change and the zero-DOM-delta contract is untouched. */
  vizgrid?: VizgridProp;
  /** The group the map shows, and the EF years its legend reports. Type only: forwarded by spread. */
  mapGroup?: MapGroupId;
  efShownYears?: number[];
  tileHandlers?: LeafletEventHandlerFnMap;
  /** The basemap identity the live epoch was built for, threaded beside the handlers so the mount
   *  gate can demand handler IDENTITY. Declared here ONLY because the type must permit it: this
   *  wrapper forwards props by spread, so the runtime path needs no change and the zero-DOM-delta
   *  contract is untouched. */
  tileEpochBasemapId?: string | null;
  onReadinessSubstrate?: (s: ReadinessSubstrate) => void;
  /** The drawer's Analysis-layers state, drawn as the one-tap chip in the map's chip block. */
  zarrOn?: boolean;
  onZarrOnChange?: (on: boolean) => void;
  /** The slot below the map box the chip sheet renders into. */
  sheetContainer?: Element | null;
  /** The Clear chip's panel, built by the owner of the clear flow (the drawer). Declared here ONLY
   *  because the type must permit it: this wrapper forwards props by spread, so the runtime path
   *  needs no change and the zero-DOM-delta contract is untouched. */
  clearPanel?: React.ReactNode;
  /** The map's settled zoom, reported up to the drawer so its grid request can express the
   *  Cell-detail chip's MAX state (the wire admits a band intent only as a complete (zoom, band, agg) tuple).
   *
   *  Declared here ONLY because the type must permit it: this wrapper forwards props by spread, so the runtime
   *  path needs no change and the zero-DOM-delta contract is untouched. */
  onZoomChange?: (zoom: number | null) => void;
  /** The map's settled visible bbox, reported up to the drawer so the drawn request's `view` and
   *  `zoom` come from the SAME source. Declared here ONLY because the type must permit it: this
   *  wrapper forwards props by spread, so the runtime path needs no change and the zero-DOM-delta
   *  contract is untouched. */
  onViewChange?: (view: [number, number, number, number] | null) => void;
}

/**
 * Zero-DOM-delta pass-through: renders `LocationBoundaryMap` DIRECTLY with no extra
 * element. The forwarded ref and `onCaptureRoot` both receive the `.map-container`
 * node (or null) — the wrapper adds no DOM of its own (the error boundary adds none either;
 * after a render error in the map it shows the map's error message in the map's place).
 */
const LocationMapSurface = forwardRef<HTMLDivElement, LocationMapSurfaceProps>(
  ({ onCaptureRoot, ...rest }, ref) => (
    <ErrorBoundary fallback={(reset) => <MapInlineErrorFallback onRetry={reset} />}>
      <LocationBoundaryMap
        {...rest}
        ref={(node) => {
          if (typeof ref === 'function') ref(node);
          else if (ref) ref.current = node;
          onCaptureRoot(node);
        }}
      />
    </ErrorBoundary>
  ),
);

LocationMapSurface.displayName = 'LocationMapSurface';

export default LocationMapSurface;
