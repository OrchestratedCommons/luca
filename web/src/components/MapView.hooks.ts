// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { computeBbox } from '../lib/mapBounds';
import { selectBand } from '../lib/renderBands';
import { resetCellDetailModeOnOpen } from '../lib/cellDetailMode';
import { getActiveMapKeyTemplate } from '../lib/prefs';
import { DEFAULT_MAP_GROUP } from '../lib/mapGroups';
import { getWindowRange } from '../lib/dateRangePresets';
import { validateAndClampRange } from '../lib/format';
import type { AlertsWindowMeta } from '../types/results';
import type { useMapChipBlock } from './mapChips';
import type { useRenderBands } from '../lib/meta';
import type { TileViewportBounds } from './MapView.tileStatus';

/**
 * Tiered rendering: band selection via the total `selectBand` algorithm over the live committed zoom. The band id
 * is held here (the only client holder of band-id state) and threaded through the hysteresis hold so a reversal
 * does not oscillate.
 */
export function useBandSelection(
  committedZoom: number,
  renderBandsSurface: ReturnType<typeof useRenderBands>,
) {
  const [selectedBandId, setSelectedBandId] = useState<number | null>(null);
  useEffect(() => {
    setSelectedBandId((prev) =>
      selectBand(
        committedZoom,
        renderBandsSurface.bands,
        prev,
        renderBandsSurface.hysteresisZoom,
      ),
    );
  }, [committedZoom, renderBandsSurface.bands, renderBandsSurface.hysteresisZoom]);
  return selectedBandId;
}

/**
 * Every Location map opens at the default Cell-detail choice, even if Auto was chosen earlier in the session.
 * 'Opens' means a closed-to-open transition, or a Location change while the map is open. A surface that mounts
 * already open is not re-opened, so the choice it mounts with stands.
 */
export function useCellDetailResetOnOpen(isOpen: boolean, locationId: number | undefined) {
  const prevRef = useRef<{ open: boolean; locationId: number | null }>({
    open: isOpen,
    locationId: locationId ?? null,
  });
  useEffect(() => {
    const prev = prevRef.current;
    const locationIdNow = locationId ?? null;
    const opened = isOpen && (!prev.open || prev.locationId !== locationIdNow);
    prevRef.current = { open: isOpen, locationId: locationIdNow };
    if (opened) resetCellDetailModeOnOpen();
  }, [isOpen, locationId]);
}

/**
 * 'Choose date' opens the Basemap & comparison sheet and puts focus on the date entry. Only this path moves
 * focus: a chip opened directly keeps focus on its tab, as the tablist pattern requires.
 */
export function useChooseImageryDate(chipBlock: ReturnType<typeof useMapChipBlock>) {
  const { activeSheet } = chipBlock;
  const [focusImageryEntry, setFocusImageryEntry] = useState(false);
  const chooseImageryDate = useCallback(() => {
    chipBlock.handleSheetChange('basemap');
    setFocusImageryEntry(true);
  }, [chipBlock.handleSheetChange]);
  useEffect(() => {
    if (!focusImageryEntry) return;
    if (activeSheet !== 'basemap') { setFocusImageryEntry(false); return; }
    // The sheet may render into a slot that mounts a frame later (the drawer, the list dialog): look again on the next render until it is there.
    const entry = document.getElementById(chipBlock.panelId)?.querySelector<HTMLElement>('.temporal-basemap-entry, .temporal-picker-day-input');
    if (entry) {
      entry.focus();
      setFocusImageryEntry(false);
    }
  });
  return chooseImageryDate;
}

/**
 * The visible map as [w, s, e, n], keyed on the four numbers so the array identity is stable while the view is
 * (a fresh array on every Leaflet event would re-run the request effect on every move), and the geometry's own
 * bounds, never the 2x pad, which would veil an area the Location does not occupy.
 */
export function useVizgridFrame(viewportBounds: TileViewportBounds | null, geometry: any) {
  const vizgridView = useMemo<[number, number, number, number] | null>(
    () => (viewportBounds
      ? [viewportBounds.west, viewportBounds.south, viewportBounds.east, viewportBounds.north]
      : null),
    [viewportBounds?.west, viewportBounds?.south, viewportBounds?.east, viewportBounds?.north],
  );
  const vizgridBounds = useMemo<[number, number, number, number] | null>(
    () => (geometry ? (computeBbox(geometry) as [number, number, number, number] | null) : null),
    [geometry],
  );
  return { vizgridView, vizgridBounds };
}

/**
 * The alert range a list's map DEFAULTS to when no saved configuration overrides it: the range the owning table
 * supplies (the Recent Disturbance Alerts tab's own default), else the alerts window that tab displays
 * (`start_date`/`end_date`). ONE function: the map's initial state, its seed effect and the "Use list default"
 * control all read this, so the default cannot drift between them.
 */
export function listDefaultAlertRange(
  alertRange: { start: string; end: string } | null | undefined,
  window: AlertsWindowMeta | null | undefined,
): { start: string; end: string } | null {
  return alertRange ?? (window ? getWindowRange(window) : null) ?? null;
}

/**
 * A saved configuration's range, clamped to THIS list's alerts window exactly as the date chip clamps a hand-picked
 * range (`floor`..`stamp`). Returns null when the range lies wholly outside the window — a configuration saved
 * against another list's data must not silently show dates this list does not hold.
 */
export function clampAlertRangeToWindow(
  range: { start: string; end: string } | null | undefined,
  window: AlertsWindowMeta | null | undefined,
): { start: string; end: string } | null {
  if (!range) return null;
  if (!window) return range;
  return validateAndClampRange(range.start, range.end, window.floor, window.stamp);
}

/**
 * A saved configuration's alert range: clamped to THIS list's window, else the list default. ONE function, called by
 * both paths that apply a configuration's range — the template handler (a configuration applied to an open map) and
 * `resolveTemporalSeed` (a configuration found at seed time) — so the two cannot drift.
 *
 * A range that clamps to nothing (the configuration names dates this list does not hold) is NOT applied: the list
 * default stands and no source is claimed. An explicit `alertRange: null` is not that case — it is the configuration
 * saying "no alert range": no range is set, and the configuration IS the source of that absence (`fromConfig`),
 * though there is no range to name.
 */
export function configAlertRangeOrListDefault(
  hasConfigRange: boolean,
  configRange: { start: string; end: string } | null,
  listAlertRange: { start: string; end: string } | null | undefined,
  window: AlertsWindowMeta | null | undefined,
): { range: { start: string; end: string } | null; fromConfig: boolean } {
  if (!hasConfigRange) return { range: listDefaultAlertRange(listAlertRange, window), fromConfig: false };
  if (configRange === null) return { range: null, fromConfig: true };
  const clamped = clampAlertRangeToWindow(configRange, window);
  if (clamped === null) return { range: listDefaultAlertRange(listAlertRange, window), fromConfig: false };
  return { range: clamped, fromConfig: true };
}

/**
 * The temporal seed for the location surface. When the app-global active-template record carries the temporal
 * dimensions, they are the seed, so the active template holds across a Location switch and a List switch;
 * otherwise the parent-derived seed applies. Presence checks, not truthiness: alertRange:null (a deliberate
 * no-range state) is a real answer and seeds no range; lossYears:[] (all years) is kept.
 *
 * `seedRangeFromConfig` names the configuration whose `alertRange` the seed is showing, and is null when the range
 * is the list default — the map's Date periods panel labels the range from it, so a range a configuration decided
 * says so instead of reading as the list's own default. `seedYearsFromConfig` is the same answer for the loss
 * years: the configuration's name when it carries `lossYears`, else null.
 */
export function resolveTemporalSeed(
  lossYears: number[] | undefined,
  alertRange: { start: string; end: string } | null | undefined,
  effectiveAlertsWindow: AlertsWindowMeta | null | undefined,
) {
  const seedYears = lossYears ?? [];
  const activeRecord = getActiveMapKeyTemplate(DEFAULT_MAP_GROUP);
  const recHasYears = activeRecord != null && 'lossYears' in activeRecord;
  const recHasRange = activeRecord != null && 'alertRange' in activeRecord;
  // ONE value carries both the years and their source, so the label cannot claim a configuration whose years were
  // not applied. Presence, not truthiness: `lossYears: []` (all years) is a real answer and IS labelled.
  const configYears = recHasYears ? activeRecord.lossYears : undefined;
  const effectiveSeedYears: number[] = configYears ?? seedYears;
  const seedYearsFromConfig = configYears !== undefined ? activeRecord?.name ?? null : null;
  const configResolution = configAlertRangeOrListDefault(
    recHasRange,
    recHasRange ? (activeRecord.alertRange ?? null) : null,
    alertRange,
    effectiveAlertsWindow,
  );
  const effectiveSeedRange = configResolution.range;
  // A name is claimed only when there IS a range to label: an explicit `alertRange: null` applies no range.
  const seedRangeFromConfig = configResolution.fromConfig && configResolution.range !== null
    ? activeRecord?.name ?? null
    : null;
  return { effectiveSeedYears, effectiveSeedRange, seedRangeFromConfig, seedYearsFromConfig };
}
