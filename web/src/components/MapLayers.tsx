// SPDX-License-Identifier: Apache-2.0

import React, { useContext, useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as L from 'leaflet';
import { GeoJSON, Pane, Rectangle, useDevicePixelRatio, useMapZoom } from '../lib/rleaflet';
import type { PolygonsOverlayItem } from '../types/results';
import {
  GRID_PANE_Z,
  GRID_LAYER_IDS,
  gridLayerIdOf,
  LAYER_HUE,
  type GridLayerId,
  type MapLayer,
} from '../lib/layerRegistry';
import {
  coarseCellPaint,
  mappedEdgeRuns,
  MAPPED_EDGE_HEX,
  NOT_CALCULATED_ALPHA,
  NOT_CALCULATED_HEX,
  PIXEL_BOUNDARY_WEIGHT,
  toHex,
  type CoarseCellInput,
} from '../lib/compositeGrid';
import { cellReadout } from '../lib/vizgridWire';
import { vizgridCellCssPx, windowLatLngBounds } from '../lib/renderBands';
import { MapContext } from '../lib/rleaflet/context';
import { getLocale } from '../lib/i18n';
import { useCellDetailMode } from '../lib/useCellDetailMode';
import { createPortal } from 'react-dom';
import MapKey, { type MapKeyVizgrid } from './MapKey';
import FloatingHint from './FloatingHint';
import { boundaryStyle, haloStyle } from '../lib/mapStrokeStyles';
import type { MapLayersProps } from './MapLayers.types';
import { DEFAULT_MAP_GROUP, filterServedLayers, groupHiddenGridVisibility, groupRegistry, groupShareSizing } from '../lib/mapGroups';
import {
  PANE_Z_BASE,
  SELECTION_COLOR_BY_PRESET,
  SELECTION_EMPHASIS_PRESET,
  paneName,
  paneZ,
} from './MapLayers.panes';
import { efYearFromMeta, cellGeoBounds, dashSegments, glyphLeafletBounds, leafletBounds, nativeWindowRgba } from './MapLayers.paint';
import {
  useCoarseBelow,
  useDatasetsRows,
  useVizgridDisclosures,
  useVizgridWholeViewMapped,
} from './MapLayers.disclosures';
import { useLayerState } from './MapLayers.state';
import { useVizgridCellReadout } from './MapLayers.readout';
import { usePdfCaptureReaders } from './MapLayers.capture';
import '../styles/MapLayers.css';

export type { VizgridProp } from './MapLayers.types';

/** The tooltip's pointer position, as a VIEWPORT point (the hint is `position: fixed`).
 *  `vizgridHover.x/y` are Leaflet container points; the map container's rect turns them into
 *  viewport coordinates. With no container (jsdom, or a stub map) the point is used unchanged. */
function vizgridHoverPoint(
  hover: { x: number; y: number },
  map: L.Map | null | undefined,
): { x: number; y: number } {
  const rect = map?.getContainer?.()?.getBoundingClientRect?.();
  return { x: (rect?.left ?? 0) + hover.x + 12, y: (rect?.top ?? 0) + hover.y + 12 };
}

const MapLayers: React.FC<MapLayersProps> = ({
  surface,
  parityState,
  coarseNoticeRetired = false,
  geometry,
  location,
  features = [],
  selectedLocationId,
  activeLocationId,
  vizgrid,
  mapGroup = DEFAULT_MAP_GROUP,
  panelOpen,
  efShownYears,
  initialLayerVisibility,
  extras,
  onTemplateExtras,
  onMapKeyState,
  keySheet,
}) => {
  const { t } = useTranslation('map');
  const registry = useMemo(() => groupRegistry(mapGroup, parityState), [parityState, mapGroup]);
  // A per-mount prefix for the vizgrid label's `aria-describedby` targets: MapView and the
  // drawer mount this component separately, and two identical ids would make one label's
  // description resolve to the other's.
  const vizgridLabelUid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const map = useContext(MapContext);
  void location;
  // The vizgrid prop is itself a pixel payload: even an empty-chunks prop carrying a
  // veil must mount the composite pane.
  const hasPixelPayload = !!vizgrid;

  const filteredRegistry = useMemo(() => {
    return registry.filter((layer) => {
      if (layer.type === 'tile-service') return false;
      if (surface === 'list') return layer.id === 'parcels' || layer.id === 'selection';
      if (layer.type === 'pixel-window' && !hasPixelPayload) return false;
      return true;
    });
  }, [registry, surface, hasPixelPayload]);

  const {
    visible,
    layerOpacity,
    showPixelBoundaries,
    showDensityPref,
    layerColor,
    strokeStyle,
    themePack,
    toggle,
    setOpacity,
    toggleShowPixelBoundaries,
    toggleShowDensity,
    setColor,
    setStroke,
    setTheme,
    applyTemplate,
  } = useLayerState(registry, filteredRegistry, initialLayerVisibility, onTemplateExtras, mapGroup, parityState);
  // The pref-backed "Show density" state lives in the layer state, beside the paint it changes,
  // and the Map key is handed both the value and the toggle: the key cannot drift from what
  // the map draws, and the choice survives a remount through the same prefs as the rest.
  const showDensity = vizgrid?.showDensity ?? showDensityPref;
  // The coarse-zoom "Overview" banner is a dismissible warning. Permanent banner/key
  // co-visibility is not required: dismissing it unblocks the map-key sliders on a small
  // viewport, and a compact restore control keeps the summarization warning available (never
  // destroyed) for the rest of the mount. View state only: it never touches the payload or the
  // coarse renderer.
  const [overviewDismissed, setOverviewDismissed] = useState(false);
  // The live zoom and device pixel ratio feed two consumers only: the coarse-tier banner
  // predicate below and the PDF export's sub-pixel presence disclosure. Neither touches how a
  // cell is painted. `useMapZoom` returns `null` outside a <MapContainer> (jsdom registers
  // MapLayers without a map).
  const zoom = useMapZoom();
  const dpr = useDevicePixelRatio();
  // The shared session cell-detail mode (Max / Auto), read here only for the export
  // disclosure: the disclosure is made iff the exported detail is Max.
  const cellDetailMode = useCellDetailMode();
  const coarseBelow = useCoarseBelow(zoom);

  const polygons = useMemo(
    () => (surface === 'list'
      ? (features as PolygonsOverlayItem[]).filter((f) => f.geometry_geojson)
      : []),
    [features, surface],
  );
  const layersById = useMemo(
    () => Object.fromEntries(filteredRegistry.map((layer) => [layer.id, layer])) as Record<string, MapLayer>, // i18n-ignore
    [filteredRegistry],
  );

  const gridRenderer = useMemo(
    () => (typeof L.canvas === 'function' ? L.canvas({ pane: 'luc-composite-grid' }) : undefined),
    [],
  );

  // The per-layer visibility the global grid composites over.
  const gridVisible = useMemo(() => {
    const out: Partial<Record<GridLayerId, boolean>> = groupHiddenGridVisibility(mapGroup);
    for (const l of filteredRegistry) {
      if (l.type !== 'pixel-window') continue;
      try {
        out[gridLayerIdOf(l.id)] = visible[l.id] ?? true;
      } catch {
        /* not a grid layer id */
      }
    }
    return out;
  }, [filteredRegistry, visible, mapGroup]);

  // The per-layer capture-state disclosures, rendered where layer visibility lives.
  // Both read only the served layers the group can show (an EF map names no JRC/SBTN line or label).
  const groupVizgrid = useMemo(
    () => (vizgrid?.layers ? { ...vizgrid, layers: filterServedLayers(mapGroup, vizgrid.layers) } : vizgrid),
    [vizgrid, mapGroup],
  );
  const vizgridDisclosures = useVizgridDisclosures(groupVizgrid, visible, t);

  // The Datasets sheet's rows.
  const datasetsRows = useDatasetsRows(groupVizgrid, t);

  // "This whole view is inside the mapped area." (the Map key's whole-view row).
  const vizgridWholeViewMapped = useVizgridWholeViewMapped(vizgrid, gridVisible);

  // The cell details readout (hover tooltip and keyboard centre readout).
  const { vizgridHover, vizgridHoverLines, vizgridCentreLines } = useVizgridCellReadout(
    map,
    vizgrid,
    gridVisible,
    t,
    panelOpen,
  );

  // The pure-paint plan. Every decision lives in the lib functions (`cellReadout`,
  // `nativeTexels`, `coarseCellPaint`, `mappedEdgeRuns`, `dashOn`'s intervals); this memo only
  // turns them into Leaflet bounds. Absent the prop it is null and nothing is painted.
  const vizgridPaint = useMemo(() => {
    if (!vizgrid) return null;
    const factor = vizgrid.factor;
    const zoomNow = map ? map.getZoom() : zoom;
    const hues = {} as Record<GridLayerId, string>;
    const opacity = {} as Record<GridLayerId, number>;
    for (const id of GRID_LAYER_IDS) {
      hues[id] = layerColor[`pixel-${id}`] ?? LAYER_HUE[id];
      opacity[id] = layerOpacity[`pixel-${id}`] ?? 1;
    }
    const s = zoomNow != null ? vizgridCellCssPx(factor, zoomNow) : null;

    let row0 = Infinity;
    let col0 = Infinity;
    let row1 = -Infinity;
    let col1 = -Infinity;
    for (const id of GRID_LAYER_IDS) {
      for (const ch of vizgrid.chunks[id] ?? []) {
        row0 = Math.min(row0, ch.row0);
        col0 = Math.min(col0, ch.col0);
        row1 = Math.max(row1, ch.row0 + ch.h);
        col1 = Math.max(col1, ch.col0 + ch.w);
      }
    }
    const hasWindow = Number.isFinite(row0) && row1 > row0 && col1 > col0;
    const h = hasWindow ? row1 - row0 : 0;
    const w = hasWindow ? col1 - col0 : 0;

    // One native compositing path. At factor 1 the whole window's RGBA comes from
    // `nativeTexels` (compositeGrid.ts); the per-cell fill below only READS that texel,
    // so the function under test is the one that renders. Null at coarse tiers.
    const nativeRgba =
      factor === 1 && hasWindow
        ? nativeWindowRgba(vizgrid.chunks, row0, col0, h, w, { hues, opacity, visible: gridVisible })
        : null;

    const cells: Array<{ key: string; bounds: [[number, number], [number, number]]; pathOptions: L.PathOptions }> = [];
    const glyphs: Array<{ key: string; bounds: [[number, number], [number, number]]; hole?: [[number, number], [number, number]]; pathOptions: L.PathOptions }> = [];
    let veilEl: { bounds: [[number, number], [number, number]]; pathOptions: L.PathOptions } | null = null;
    const lineFeatures: Array<{ type: 'Feature'; properties: Record<string, never>; geometry: { type: 'LineString'; coordinates: number[][] } }> = [];

    // The plan is also the only place the drawn view's composite is known cell by cell, so
    // the "nothing positive, all calculated" caption is derived here, from the same
    // `cellReadout` the paint uses. The "whole view" key row narrows this to the view window,
    // rim excluded; the caption is about the drawn plan.
    let covered = 0;
    let determined = 0;
    let positive = 0;

    if (hasWindow) {
      const compArray = new Uint8Array(h * w).fill(255);
      for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) {
          const row = row0 + r;
          const col = col0 + c;
          const readout = cellReadout(vizgrid.chunks, factor, row, col, gridVisible);
          const composite = readout.composite;
          if (composite === null) continue;
          compArray[r * w + c] = composite;
          covered += 1;
          if (composite === 2 || composite === 3) determined += 1;
          if (composite === 3) positive += 1;
          if (composite === 0 || composite === 2) continue; // nothing / neutral: no fill
          const bounds = leafletBounds(cellGeoBounds(factor, row, col));
          const key = `${row}:${col}`;
          const perLayer: CoarseCellInput[] = readout.layers
            .filter((l) => gridVisible[l.layer] ?? true)
            .map((l) => ({ layer: l.layer, state: l.state, drawn: l.drawn, highest: l.highestPresent, yearCode: l.yearCode, share: l.share, yearShares: l.yearShares }));

          let fillColor: string | undefined;
          let fillOpacity: number | undefined;
          let topColor: string | undefined;

          if (factor === 1) {
            // The texel IS the paint: colour and alpha both come from
            // `nativeTexels`; nothing here re-decides the native composite.
            const texel = nativeRgba;
            if (texel) {
              const o = (r * w + c) * 4;
              const texelAlpha = texel[o + 3];
              if (texelAlpha > 0) {
                fillColor = toHex(texel[o], texel[o + 1], texel[o + 2]);
                fillOpacity = texelAlpha / 255;
                topColor = fillColor;
              }
            }
          } else {
            const ops = coarseCellPaint(perLayer, {
              hues,
              opacity,
              factor,
              s: s ?? 0,
              showDensity,
              efYear: efYearFromMeta(),
              shareSizing: groupShareSizing(mapGroup),
            });
            for (const op of ops) {
              if (op.kind === 'veil') {
                fillColor = op.color;
                fillOpacity = op.alpha;
                topColor = op.color;
              } else if (op.kind === 'cell') {
                // With "Show density" OFF the share is not encoded, so the positive layer
                // fills the cell's TRUE Mercator bounds (the same bounds a native cell paints)
                // and adjacent positive cells share their edge: no square, no gap, no
                // per-square seam. One rect per positive layer keeps the layer blend; the
                // boundary stroke below is pushed AFTER these, so it still paints on top.
                cells.push({
                  key: `${key}:c:${op.layer}`,
                  bounds,
                  pathOptions: {
                    fill: true,
                    fillColor: op.color,
                    fillOpacity: op.alpha,
                    stroke: false,
                    smoothFactor: 0,
                    className: 'map-vizgrid-cell',
                  } as L.PathOptions,
                });
                topColor = op.color;
              } else {
                const gb = map ? glyphLeafletBounds(map, factor, row, col, op.sideCssPx) : bounds;
                glyphs.push({
                  // One glyph per op: an EF cell draws one ring per band, all of the same layer.
                  key: `${key}:g:${op.layer}:${glyphs.length}`,
                  bounds: gb,
                  hole: map && op.holeCssPx != null ? glyphLeafletBounds(map, factor, row, col, op.holeCssPx) : undefined,
                  pathOptions: {
                    fill: true,
                    fillColor: op.color,
                    fillOpacity: op.alpha,
                    stroke: false,
                    smoothFactor: 0,
                    className: 'map-vizgrid-glyph',
                  } as L.PathOptions,
                });
                topColor = op.color;
              }
            }
          }

          let strokeColor: string | undefined;
          if (showPixelBoundaries && (composite === 3 || composite === 1)) {
            const strokeAllowed = factor === 1 ? s != null && s >= 4 : true;
            if (strokeAllowed) strokeColor = topColor ?? (composite === 1 ? NOT_CALCULATED_HEX : undefined);
          }

          if (fillColor !== undefined || strokeColor !== undefined) {
            cells.push({
              key,
              bounds,
              pathOptions: {
                fill: fillColor !== undefined,
                fillColor,
                fillOpacity,
                stroke: strokeColor !== undefined,
                color: strokeColor,
                weight: PIXEL_BOUNDARY_WEIGHT,
                opacity: 1,
                smoothFactor: 0,
                className: 'map-vizgrid-cell',
              } as L.PathOptions,
            });
          }
        }
      }

      if (map && zoomNow != null) {
        const runs = mappedEdgeRuns({ row0, col0, h, w }, compArray);
        for (const run of runs) {
          for (const coordinates of dashSegments(map, factor, row0, col0, run, zoomNow)) {
            lineFeatures.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } });
          }
        }
      }
    }

    if (vizgrid.veil) {
      veilEl = {
        bounds: windowLatLngBounds(vizgrid.veil, 1),
        pathOptions: {
          fill: true,
          fillColor: NOT_CALCULATED_HEX,
          fillOpacity: NOT_CALCULATED_ALPHA,
          stroke: false,
          smoothFactor: 0,
          className: 'map-vizgrid-veil',
        } as L.PathOptions,
      };
    }

    return {
      cells,
      glyphs,
      veil: veilEl,
      lineFeatures,
      viewEmpty: hasWindow && covered > 0 && determined === covered && positive === 0,
    };
  }, [vizgrid, map, zoom, gridVisible, layerColor, layerOpacity, showPixelBoundaries, showDensity, gridRenderer, mapGroup]);

  // The composite grid pane mounts once the layer state holds a grid layer of THIS group. Any
  // grid layer serves: a group may omit one (the EF group omits pixel-jrc), so no single layer
  // id can stand for "the layer state is ready". The mapped-area line below paints on this
  // pane's canvas renderer and so waits on the same condition: a renderer whose pane does not
  // exist throws inside Leaflet.
  const gridPaneOn = hasPixelPayload
    && filteredRegistry.some((l) => l.type === 'pixel-window' && visible[l.id] !== undefined);

  // The mapped-area line is a set of Leaflet polylines on the SAME composite canvas
  // renderer as the cells (above the cells, below the outline pane). Added
  // imperatively because the line's phase is realised as segments (the canvas renderer
  // ignores `dashOffset`); no state, no second mechanism.
  useEffect(() => {
    if (!map || !gridPaneOn || !vizgridPaint || vizgridPaint.lineFeatures.length === 0) return;
    const layers = vizgridPaint.lineFeatures.map((f) =>
      L.polyline(f.geometry.coordinates as L.LatLngExpression[], {
        renderer: gridRenderer ?? undefined,
        color: MAPPED_EDGE_HEX,
        weight: 1.5,
        opacity: 1,
        fill: false,
        className: 'map-vizgrid-edge',
        smoothFactor: 0,
      }),
    );
    for (const l of layers) map.addLayer(l);
    return () => {
      for (const l of layers) map.removeLayer(l);
    };
  }, [map, gridRenderer, vizgridPaint, gridPaneOn]);

  // The PDF export's capture-time readers (sub-pixel presence disclosure, legend resolution line).
  const { readSubPixelPresenceDisclosed, readResolutionAtCapture } = usePdfCaptureReaders(
    vizgrid,
    zoom,
    dpr,
    cellDetailMode,
  );

  // The snapshot-channel producer. Publishing only: this effect calls the optional
  // `onMapKeyState` with the live registry/visible/opacity/color every time they change.
  // MapLayers reads nothing new and renders nothing new (the holder is a ref, so a publish never
  // re-renders the drawer on an opacity drag). It publishes THUNKS (`readSubPixelPresenceDisclosed`,
  // `readResolutionAtCapture`), not values: the conditions are computed at export time from the
  // always-current inputs ref, so the publish effect fires only on visible/opacity/color/registry/
  // onMapKeyState changes and never on a zoom/dpr/mode change. The join discipline (pdfLegend.ts)
  // is read-once-at-build.
  useEffect(() => {
    onMapKeyState?.({
      layers: filteredRegistry,
      visible,
      opacity: layerOpacity,
      color: layerColor,
      readSubPixelPresenceDisclosed,
      readResolutionAtCapture,
    });
  }, [visible, layerOpacity, layerColor, filteredRegistry, onMapKeyState, readSubPixelPresenceDisclosed, readResolutionAtCapture]);

  const geometryColor = layerColor.parcels ?? LAYER_HUE.parcels;
  const selectionColor = layerColor.selection ?? SELECTION_COLOR_BY_PRESET[SELECTION_EMPHASIS_PRESET];

  // The boundary and halo are TWO independent style objects, each with its own colour and
  // width (and, for the halo, a configurable opacity), declared ONCE and read by every call
  // site. Boundary opacity is NOT settable: it is a constant 1 in boundaryStyle. Halo width is
  // zoom-relative; boundary width is flat (no zoom arg: BoundaryStyleOptions declares none).
  // The identify-highlight stroke below remains a third object, out of scope here.
  const boundary = boundaryStyle({ color: geometryColor, width: strokeStyle.boundaryWidth });
  const halo = haloStyle({
    color: selectionColor,
    width: strokeStyle.haloWidth,
    opacity: strokeStyle.haloOpacity,
    haloVar: '--luc-halo-color',
    preset: SELECTION_EMPHASIS_PRESET,
    zoom: zoom ?? undefined,
  });

  // The coarse-tier disclosure (the generic "overview" banner) is informational and
  // dismissible, and it RETIRES into the Cell-detail chip where that chip is mounted: a notice
  // and a chip reporting the same fact are two sources for one thing, which is worse than
  // either alone.
  //
  // The `substituted` arm reads the vizgrid prop the surface already holds
  // (`vizgrid.substituted`, threaded from `response.state`), so there is one source for the fact.
  // It is evaluated FIRST and is NOT gated by `coarseNoticeRetired`, so a budget substitution
  // still discloses itself on a surface carrying the Cell-detail chip (whose generic notice it
  // retires). Only the generic branch is dismissible/restorable.
  //
  // The arm is gated on the fact, never on the number: gating it on `servedFactor != null` would
  // drop the statement exactly when a refresh supersedes the response (`servedFactor` is
  // withheld then while the coarsened cells are still drawn; see `VizgridProp.servedFactor`), and
  // the reader would lose the data-integrity fact or fall to the generic branch that
  // `coarseNoticeRetired` can suppress. A missing number withholds the number, never the
  // statement, and `surface.substitutedUnavailable` says so honestly (a claim missing the one
  // number it exists to carry is worse than no claim).
  const substituted = vizgrid?.substituted === true;
  const substitutedRatio = substituted ? vizgrid?.servedFactor ?? null : null;
  const showCoarseDisclosure = substituted || (coarseBelow && !overviewDismissed && !coarseNoticeRetired);
  const showRestore = !substituted && coarseBelow && overviewDismissed && !coarseNoticeRetired;
  const disclosureMessage = substituted
    ? substitutedRatio != null
      ? t('surface.substituted', { ratio: substitutedRatio.toLocaleString(getLocale()) })
      : t('surface.substitutedUnavailable')
    : t('surface.downsampled');

  // ONE prop set for both hosts: a sheet that received a partial set would save templates that
  // quietly lack colours (the template loader omits missing fields silently).
  const efYearPaint = efYearFromMeta();
  const efLegendProps = registry.some((l) => l.id === 'pixel-eftcl') && efShownYears?.length && efYearPaint
    ? { years: efShownYears, ...efYearPaint }
    : undefined;
  const mapKeyProps = {
    layers: filteredRegistry,
    visible,
    opacity: layerOpacity,
    onToggle: toggle,
    onOpacityChange: setOpacity,
    showPixelBoundaries,
    onShowPixelBoundariesChange: toggleShowPixelBoundaries,
    color: layerColor,
    onColorChange: setColor,
    stroke: strokeStyle,
    onStrokeChange: setStroke,
    themePack,
    onThemePackChange: setTheme,
    onTemplateLoad: applyTemplate,
    extras,
    group: mapGroup,
    parityState,
    efLegend: efLegendProps,
    // A not-captured layer's row is disabled and a partly-captured layer's row stays enabled
    // with "partly captured". One source for the row's text, so the label box and the key row
    // cannot disagree.
    layerNotes: vizgridDisclosures.rowNotes,
    // The Datasets sheet's rows. One source: this component owns `vizgrid.layers`, and the key
    // renders whatever it is handed (the same division the row notes and the legend rows follow).
    datasetsRows,
    // The pref-backed "Show density" toggle, owned beside the paint it changes.
    showDensity,
    onShowDensityChange: toggleShowDensity,
    // The tier, the density note and the whole-view row. Absent with the grid switched off,
    // and then the key renders without them.
    vizgridKey: vizgrid
      ? ({
          factor: vizgrid.factor,
          densityNote: vizgridDisclosures.densityNote,
          wholeViewMapped: vizgridWholeViewMapped,
        } satisfies MapKeyVizgrid)
      : undefined,
  };

  return (
    <>
      {keySheet === undefined ? (
        <MapKey {...mapKeyProps} />
      ) : (
        keySheet.section !== null && keySheet.node !== null
        && createPortal(<MapKey {...mapKeyProps} section={keySheet.section} />, keySheet.node)
      )}

      {gridPaneOn && (
        <Pane name="luc-composite-grid" style={{ zIndex: PANE_Z_BASE + GRID_PANE_Z }}>
          {vizgrid && vizgridPaint ? (
            // The global-grid renderer: the decoded cells and the veil paint here, and the
            // mapped-area line is added imperatively on the same canvas renderer.
            <>
              {vizgridPaint.veil && (
                <Rectangle
                  key="vizgrid-veil"
                  renderer={gridRenderer}
                  bounds={vizgridPaint.veil.bounds}
                  pathOptions={vizgridPaint.veil.pathOptions}
                />
              )}
              {vizgridPaint.cells.map((c) => (
                <Rectangle
                  key={`vizgrid-cell-${c.key}`}
                  renderer={gridRenderer}
                  bounds={c.bounds}
                  pathOptions={c.pathOptions}
                />
              ))}
              {vizgridPaint.glyphs.map((g) => (
                <Rectangle
                  key={`vizgrid-glyph-${g.key}`}
                  renderer={gridRenderer}
                  bounds={g.bounds}
                  hole={g.hole}
                  pathOptions={g.pathOptions}
                />
              ))}
            </>
          ) : null}
        </Pane>
      )}

      {showCoarseDisclosure && (
        <div className="map-layers-empty map-composite-downsampled" role="status" data-coarse-tier-disclosure="true">
          <span className="map-composite-downsampled-text">{disclosureMessage}</span>
          {/* The dismissal belongs to the GENERIC branch it dismisses: a substitution is a fact about
              the served data, and a control that can erase it silently is the defect this arm prevents. */}
          {!substituted && (
            <button
              type="button"
              className="map-composite-downsampled-dismiss"
              aria-label={t('surface.downsampledHide')}
              title={t('surface.downsampledHide')}
              onClick={() => setOverviewDismissed(true)}
            >
              {'\u00d7'}
            </button>
          )}
        </div>
      )}

      {showRestore && (
        <button
          type="button"
          className="map-composite-downsampled-restore"
          onClick={() => setOverviewDismissed(false)}
        >
          {t('surface.downsampledShow')}
        </button>
      )}

      {/* The boxed capture-state labels and the "nothing positive" caption. They live here,
          beside the other on-surface disclosures, because the visibility that decides whether a
          layer is named lives here too, and one wrapper keeps them from overlapping each other.
          Dataset versions are not shown here: they ride the Datasets chip and its sheet (one line
          per dataset, date only), which keeps this box out of the top-left chip zone. */}
      {(vizgridDisclosures.labels.length > 0 || vizgridPaint?.viewEmpty) && (
        <div className="map-vizgrid-overlay">
          {vizgridDisclosures.labels.map((item) => (
            <span key={item.key} className="map-vizgrid-label" role="status">
              <span className="map-vizgrid-label-text">{item.label}</span>
              {item.info != null && (
                <>
                  <button
                    type="button"
                    className="map-vizgrid-label-info"
                    aria-label={item.label}
                    aria-describedby={`${vizgridLabelUid}-${item.key}`}
                    title={item.info}
                  >
                    {'\u24d8'}
                  </button>
                  <span
                    id={`${vizgridLabelUid}-${item.key}`}
                    className="map-vizgrid-label-info-text"
                  >
                    {item.info}
                  </span>
                </>
              )}
            </span>
          ))}

          {/* Every drawn cell is calculated and none is positive for this selection. */}
          {vizgridPaint?.viewEmpty && (
            <div className="map-vizgrid-empty" role="status">{t('vizgrid.emptyCalculated')}</div>
          )}
        </div>
      )}

      {/* The cell details. The hover tooltip follows the pointer over a cell; the polite readout
          describes the cell at the map centre for keyboard users (Leaflet's arrow keys pan the
          map, so the centre is what they steer). BOTH read the decoded chunks only: reading a
          cell makes NO request.

          The tooltip FLOATS: it is portalled out of the map's clipping box by the shared
          `FloatingHint` (viewport-placed, readable minimum width, flips to stay on screen). The
          pointer position is a container point, so it is translated into a viewport point here;
          without a container rect (jsdom) the point is used as-is. */}
      {vizgrid && vizgridHover && vizgridHoverLines.length > 0 && (
        <FloatingHint
          anchor={vizgridHoverPoint(vizgridHover, map)}
          className="map-vizgrid-tooltip"
          role="tooltip"
          data-vizgrid-tooltip="true"
        >
          {vizgridHoverLines.map((line, index) => (
            <div key={`${index}-${line}`} className="map-vizgrid-tooltip-line">{line}</div>
          ))}
        </FloatingHint>
      )}

      {vizgrid && vizgridCentreLines.length > 0 && (
        <div
          className="map-vizgrid-readout"
          aria-live="polite"
          aria-atomic="true"
          data-vizgrid-readout="true"
        >
          {vizgridCentreLines.map((line, index) => (
            <div key={`${index}-${line}`} className="map-vizgrid-readout-line">{line}</div>
          ))}
        </div>
      )}

      {visible.parcels && (geometry || polygons.length > 0) && layersById.parcels && (
        <Pane name={paneName('parcels')} style={{ zIndex: paneZ(layersById.parcels) }}>
          <>
            {geometry && (
              <GeoJSON
                key={`aoi-geometry-outline-${JSON.stringify(geometry)}`}
                data={geometry}
                style={boundary}
              />
            )}

            {polygons.map((f) => (
              <GeoJSON
                key={`aoi-${f.location_id}-outline`}
                data={f.geometry_geojson as any}
                style={boundary}
              />
            ))}
          </>
        </Pane>
      )}

      {visible.parcels && visible.selection && selectedLocationId != null && layersById.selection && (() => {
        const selectedGeometry = geometry
          ? geometry
          : polygons.find((f) => f.location_id === selectedLocationId)?.geometry_geojson;
        if (!selectedGeometry) return null;
        return (
          <Pane name={paneName('selection')} style={{ zIndex: paneZ(layersById.selection) }}>
            <GeoJSON
              key={`selection-${selectedLocationId}`}
              data={selectedGeometry as any}
              style={halo as unknown as L.PathOptions & { '--luc-halo-color': string }}
            />
          </Pane>
        );
      })()}

      {/* The active-in-popup boundary: the polygon whose name is CURRENTLY shown in the identify
          card. It follows the cycle in lockstep (the same `activeLocationId` update that advances
          the name), and must be visually distinct from BOTH the normal boundary and the selection
          halo. Palette: solid opaque cyan `#00e5ff`, weight 4, with a cyan glow. Distinct from
          parcels green and the translucent yellow selection halo, so a polygon that is both
          selected-in-list AND active-in-popup reads as both. */}
      {/* CSS-scope caveat: this `surface === 'list'` guard is load-bearing BEYOND render.
          The `.map-identify-*` rule groups in styles/OverlayMapView.css are deliberately
          left UNSCOPED (see the renderer-membership note in styles/MapOverlaySurface.css).
          They are safe ONLY because this guard keeps identify chrome off the location
          surface. WIDENING OR REMOVING THIS GUARD EXPOSES THOSE RULES ON LOCATION
          SILENTLY: nothing renders wrong enough to fail a test. If you need identify chrome
          on another surface, SCOPE THOSE RULES FIRST, then change this. */}
      {surface === 'list' && activeLocationId != null && (
        (() => {
          const activeFeature = (features as PolygonsOverlayItem[]).find(
            (f) => f.location_id === activeLocationId && f.geometry_geojson,
          );
          if (!activeFeature || !activeFeature.geometry_geojson) return null;
          const activeZ = layersById.selection ? paneZ(layersById.selection) + 50 : PANE_Z_BASE + 200;
          return (
            <Pane name="luc-identify-highlight" style={{ zIndex: activeZ }}>
              <GeoJSON
                key={`identify-highlight-${activeLocationId}`}
                data={activeFeature.geometry_geojson as any}
                style={{
                  className: 'map-identify-highlight',
                  color: '#00e5ff',
                  '--luc-halo-color': '#00e5ff',
                  weight: 4,
                  opacity: 1,
                  fill: false,
                } as L.PathOptions & { '--luc-halo-color': string }}
              />
            </Pane>
          );
        })()
      )}
    </>
  );
};

export default MapLayers;
