// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useRef, useState } from 'react';
import type * as L from 'leaflet';
import { cellAreaHa, cellReadout, cellReadoutLines } from '../lib/vizgridWire';
import i18n from '../lib/i18n';
import { LATTICE_PITCH_DEG } from '../lib/renderBands';
import type { GridLayerId } from '../lib/layerRegistry';
import type { MapTranslate, VizgridProp } from './MapLayers.types';

/**
 * The cell details readout. The hovered cell comes from the map's own `mousemove` (the cells are canvas paths, so
 * there is no DOM cell to hover); the keyboard readout describes the cell at the map centre, refreshed when the
 * map settles. Both read `vizgrid.chunks` only: reading a cell makes no request.
 */
export function useVizgridCellReadout(
  map: unknown,
  vizgrid: VizgridProp | undefined,
  gridVisible: Partial<Record<GridLayerId, boolean>>,
  t: MapTranslate,
  panelOpen = false,
) {
  const [vizgridHover, setVizgridHover] = useState<
    { row: number; col: number; x: number; y: number } | null
  >(null);
  const [vizgridCentre, setVizgridCentre] = useState<{ row: number; col: number } | null>(null);

  const vizgridCellAt = useCallback(
    (lat: number, lng: number, factor: number): { row: number; col: number } => ({
      row: Math.floor(Math.floor((90 - lat) / LATTICE_PITCH_DEG) / factor),
      col: Math.floor(Math.floor((lng + 180) / LATTICE_PITCH_DEG) / factor),
    }),
    [],
  );

  const vizgridFactor = vizgrid?.factor;
  // An open pane/control owns the pointer's attention: the readout yields while one is open, and returns only on the
  // next map mousemove (the old point is not restored).
  const panelOpenRef = useRef(panelOpen);
  panelOpenRef.current = panelOpen;
  useEffect(() => {
    if (panelOpen) setVizgridHover(null);
  }, [panelOpen]);
  useEffect(() => {
    if (!map || vizgridFactor == null) {
      setVizgridHover(null);
      setVizgridCentre(null);
      return;
    }
    const emitter = map as unknown as { on: L.Map['on']; off: L.Map['off']; getCenter?: L.Map['getCenter'] };

    const onMove = (e: L.LeafletMouseEvent) => {
      if (panelOpenRef.current) return;
      const x = e.containerPoint?.x ?? e.originalEvent?.clientX ?? 0;
      const y = e.containerPoint?.y ?? e.originalEvent?.clientY ?? 0;
      setVizgridHover({ ...vizgridCellAt(e.latlng.lat, e.latlng.lng, vizgridFactor), x, y });
    };
    const onOut = () => setVizgridHover(null);
    // The pointer or focus leaving the map element clears the readout (Leaflet's mouseout does not fire for every
    // exit, e.g. onto an overlaid control). A missing getContainer is "no DOM container here", not a crash.
    const container = (map as { getContainer?: () => HTMLElement }).getContainer?.();
    const onFocusIn = (e: FocusEvent) => {
      if (container && !(e.target instanceof Node && container.contains(e.target))) setVizgridHover(null);
    };
    container?.addEventListener('pointerleave', onOut);
    if (container) document.addEventListener('focusin', onFocusIn);
    const onSettle = () => {
      if (typeof emitter.getCenter !== 'function') return;
      const c = emitter.getCenter();
      setVizgridCentre(vizgridCellAt(c.lat, c.lng, vizgridFactor));
    };

    emitter.on('mousemove', onMove);
    emitter.on('mouseout', onOut);
    // The tooltip sits at a viewport point. Once the map is dragged or zoomed the cell under that point is another
    // cell, and after a tap on a phone no mousemove follows to refresh it: close it, the next mousemove reopens it.
    emitter.on('dragstart', onOut);
    emitter.on('zoomstart', onOut);
    emitter.on('moveend', onSettle);
    emitter.on('zoomend', onSettle);
    onSettle();
    return () => {
      container?.removeEventListener('pointerleave', onOut);
      if (container) document.removeEventListener('focusin', onFocusIn);
      emitter.off?.('mousemove', onMove);
      emitter.off?.('mouseout', onOut);
      emitter.off?.('dragstart', onOut);
      emitter.off?.('zoomstart', onOut);
      emitter.off?.('moveend', onSettle);
      emitter.off?.('zoomend', onSettle);
    };
  }, [map, vizgridFactor, vizgridCellAt]);

  // One composer for the tooltip and the readout, so both carry the same content. The readout adds the cell's
  // position: the keyboard user must know WHICH cell is being described (the pointer user can see where the
  // tooltip sits, so theirs omits it).
  const vizgridLinesFor = useCallback(
    (cell: { row: number; col: number } | null): string[] => {
      if (!vizgrid || !cell) return [];
      const r = cellReadout(vizgrid.chunks, vizgrid.factor, cell.row, cell.col, gridVisible);
      return cellReadoutLines(r, vizgrid.factor, t, {
        cellAreaHa: cellAreaHa(cell.row, vizgrid.factor, LATTICE_PITCH_DEG),
        locale: i18n.language,
      });
    },
    [vizgrid, gridVisible, t],
  );

  const vizgridHoverLines = vizgridLinesFor(vizgridHover);
  const vizgridCentreLines = vizgridCentre
    ? [
        t('vizgrid.cell.position', { row: vizgridCentre.row, col: vizgridCentre.col }),
        ...vizgridLinesFor(vizgridCentre),
      ]
    : [];

  return { vizgridHover, vizgridHoverLines, vizgridCentreLines };
}
