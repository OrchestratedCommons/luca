// SPDX-License-Identifier: Apache-2.0
//
// The PDF settings legend snapshot.
//
// This module is deliberately PURE and i18n-free, exactly as `pdfReportData.ts` is
// (`pdfReportLabels.ts` documents that split). It derives the
// values the legend must report from the map-key LIVE state that MapLayers owns, mirroring
// the on-screen surface exactly:
//   - colour  → `legendSwatchColor`  (kin: `MapKey.selectedColorOf`)
//   - opacity → `legendOpacityPercent` (kin: `MapKey.percentOf`)
//   - ranges  → `formatLossYears` / `formatAlertRange`
//
// It carries NO user-facing literal: layer LABELS are resolved at compose time from the
// `map` catalog (the one authorized post-capture i18n read). The rows here carry the
// registry `labelKey`, not a rendered string.
//
// The `?? 1` opacity fallback deliberately matches the MapLayers seeder (`MapLayers.tsx`
// `?? 1.0`), NOT MapKey's `?? 0.7` — a known divergence, left as is.

import type { MapLayer, MapLayerLabelKey } from './layerRegistry';
import type { DateRange } from './format';
import type { ResolutionReason } from './subPixelPresence';
import { sortLayersForKey } from './templateLayerIds';
import type { MapGroupId } from './mapGroups';
import type { EfPaletteAnchor } from './efPalette';

/** The EF map's year-bar inputs (the same four values `MapKey`'s `efLegend` prop carries). */
export interface PdfEfLegend {
  years: readonly number[];
  anchor: EfPaletteAnchor;
  latestYear?: number;
  windowYears?: number;
}

/**
 * WHAT THE EXPORTED MAP IMAGES ARE, in the structured form the compose step
 * resolves into the legend's one resolution line.
 *
 * It is deliberately NOT a rendered string: this module carries no user-facing literal (see the header), so the
 * line's copy is resolved at compose time from the `map` catalog. `kind` is the LABEL's answer — `'max'` only when
 * the drawn cells ARE native AND the user's choice is Max, `'auto'` for every other view (a user-chosen Auto and
 * the FORCED state alike, since neither may claim Max resolution); `merged` is the CLAIM's answer about the cells
 * themselves (TRUE ⇒ the images are a summary of coarser cells, FALSE ⇒ they ARE native cells); `reason` is the
 * forced state's reason, or `null`.
 *
 * `kind` AND `merged` ARE NOT REDUNDANT, AND THE DISTINCTION IS THE POINT: a USER-CHOSEN
 * Auto at a zoom where the drawn cells are native is `kind: 'auto'` with `merged: false` — it may not say "Max
 * resolution" (the user chose Auto) and it must not say "merged cells" (the cells are native). Collapsing the two
 * fields would make one of those two statements false.
 */
export interface PdfResolutionLine {
  kind: 'max' | 'auto';
  ratio: number;
  /** TRUE iff the drawn cells are coarser than native (the claim's `merged`): the images are a summary. */
  merged: boolean;
  reason: ResolutionReason | null;
}

/** The map-key state MapLayers owns and publishes upward through the snapshot channel. */
export interface MapKeyLiveState {
  /** The filtered registry MapLayers renders (a superset of the pixel-window set; rows filter below). */
  layers: MapLayer[];
  /** Live visibility per layer id (`visible[layer.id]`). */
  visible: Record<string, boolean>;
  /** Live opacity per layer id (`layerOpacity[layer.id]`). */
  opacity: Record<string, number>;
  /** Live colour per layer id (`layerColor[layer.id]`). */
  color: Record<string, string>;
  /** A THUNK, not a value: the SUB-PIXEL PRESENCE condition (exported detail is Max AND the
   *  served cell pitch at the exported zoom is under one device pixel — lib/subPixelPresence.ts)
   *  is computed AT EXPORT TIME, never per render (the on-screen surfacing stays retired; the
   *  EXPORT disclosure is protected: a PDF has no zoom). Called EXACTLY ONCE, by
   *  buildLegendSnapshot, at the capture instant. MAY THROW: a throw REFUSES THE EXPORT
   *  (fail-closed). Never swallow it into a silent `false` — that would emit a PDF missing a
   *  disclosure that was due. */
  readSubPixelPresenceDisclosed: () => boolean;
  /**
   * The RESOLUTION of the exported images AT THE CAPTURE INSTANT, from the SAME
   * one declaration the on-screen chip reads (`resolutionClaim`). A thunk for the same reason the disclosure is one:
   * the answer is a fact about the export instant, and reading it per render would make the legend a live view of
   * a state that has already moved on. Called EXACTLY ONCE, by `buildLegendSnapshot`. `null` ⇒ no line (nothing was
   * served, or a refresh supersedes the response: the claim is WITHHELD, never substituted).
   *
   * OPTIONAL ON THE TYPE, ALWAYS PUBLISHED BY MapLayers: a fixture without this line simply has no resolution
   * to state, and `buildLegendSnapshot` then omits the line rather than inventing one. */
  readResolutionAtCapture?: () => PdfResolutionLine | null;
}

/** One enabled zarr layer's legend row — carries the registry `labelKey`, never a literal. */
export interface PdfLegendRow {
  labelKey: MapLayerLabelKey;
  color: string;
  opacityPct: number;
}

/**
 * The legend snapshot — the map-key state at the instant of capture (this is the
 * join record and must never also mean "current state").
 */
export interface PdfLegendSnapshot {
  /** The analysis group whose map this legend describes (the capture's group, never the current tab). */
  group: MapGroupId;
  /** The EF year bar's inputs; present only for the 'ef' group. */
  ef?: PdfEfLegend;
  /** "2006-2025" (ASCII hyphen: this string is drawn into the PDF); `null` unless the group is 'ef'. */
  efRangeLine: string | null;
  rows: PdfLegendRow[];
  /** `null` ⇒ the loss-years line is omitted, never rendered as an empty value. */
  lossYearsLine: string | null;
  /** `null` ⇒ the alert-range line is omitted, never rendered as an empty value. */
  alertRangeLine: string | null;
  /** The sub-pixel presence disclosure AT THE CAPTURE INSTANT.
   *  A disclosure that does not travel into the export does not exist at the moment it is
   *  needed — the export is exactly where the figure leaves the screen that gave it context. */
  subPixelPresenceDisclosed: boolean;
  /** The resolution of the exported map images, or `null` when there is nothing to state. */
  resolution: PdfResolutionLine | null;
}

/** Colour = `color[layer.id] ?? layer.hue` — mirrors `MapKey.selectedColorOf` (MapKey.tsx). */
export function legendSwatchColor(layer: MapLayer, color: Record<string, string>): string {
  return color[layer.id] ?? layer.hue;
}

/**
 * Opacity percent = round(opacity[layer.id] ?? fillOpacity ?? 1) * 100, clamped 0..100.
 * The `?? 1` matches the MapLayers seeder (`?? 1.0`), deliberately NOT MapKey's `?? 0.7`.
 */
export function legendOpacityPercent(layer: MapLayer, opacity: Record<string, number>): number {
  const raw = (opacity[layer.id] ?? layer.fillOpacity ?? 1) * 100;
  const rounded = Math.round(raw);
  return Math.max(0, Math.min(100, rounded));
}

/**
 * Loss years: sorted ascending; contiguous runs collapse to `first–last`; empty ⇒ `null`.
 * Kin: `MapTimeFilterBar.tsx` already distinguishes contiguous from not.
 */
export function formatLossYears(lossYears: readonly number[] | undefined): string | null {
  if (!lossYears || lossYears.length === 0) return null;
  const sorted = [...lossYears].sort((a, b) => a - b);
  // Collapse a fully-contiguous sorted set into a single `first–last` run.
  let contiguous = true;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] !== sorted[i - 1] + 1) {
      contiguous = false;
      break;
    }
  }
  if (contiguous && sorted.length > 1) {
    return `${sorted[0]}–${sorted[sorted.length - 1]}`;
  }
  return sorted.join(', ');
}

/** Alert range: `null` ⇒ `null`; else `start -> end`.
 *  ASCII `->`, NOT `→`: this string is drawn into the PDF, and pdfReport.ts never calls
 *  setFont/addFont, so jsPDF renders the default Helvetica (WinAnsiEncoding) which has no
 *  U+2192 - the glyph dropped out of the exported file. On-screen surfaces keep the real
 *  arrow; only the PDF-bound producers are ASCII. */
export function formatAlertRange(range: DateRange | null | undefined): string | null {
  if (!range) return null;
  return `${range.start} -> ${range.end}`;
}

/** "first-last" of the EF years drawn (ASCII hyphen); a single year is just the year; none is `null`. */
export function formatEfRange(years: readonly number[]): string | null {
  if (years.length === 0) return null;
  const lo = Math.min(...years);
  const hi = Math.max(...years);
  return lo === hi ? `${lo}` : `${lo}-${hi}`;
}

/**
 * Build the legend snapshot from live map-key state plus the drawer's active ranges.
 * Returns a snapshot regardless of row count (an empty `rows` simply draws no legend block —
 * a disclosure surface, not a gate). Returns `null` only when handed no state at all.
 */
export function buildLegendSnapshot(
  state: MapKeyLiveState | null,
  ranges: {
    lossYears?: readonly number[];
    alertRange?: DateRange | null;
    /** The group the map was captured for; absent = 'post2020_alerts' (today). */
    group?: MapGroupId;
    /** The EF year-bar inputs; read only for the 'ef' group. */
    ef?: PdfEfLegend;
  },
): PdfLegendSnapshot | null {
  if (!state) return null;
  const group: MapGroupId = ranges.group ?? 'post2020_alerts';
  const isEf = group === 'ef';
  const ef = isEf ? ranges.ef : undefined;
  // Rows read top-down like the on-screen map key (top of the key = painted on top).
  const rows: PdfLegendRow[] = sortLayersForKey(state.layers)
    .filter((layer) => layer.type === 'pixel-window' && state.visible[layer.id] === true)
    .map((layer) => ({
      labelKey: layer.labelKey,
      color: legendSwatchColor(layer, state.color),
      opacityPct: legendOpacityPercent(layer, state.opacity),
    }));
  return {
    group,
    ...(ef ? { ef } : {}),
    efRangeLine: ef ? formatEfRange(ef.years) : null,
    rows,
    // The Post lines are the Post group's: the EF map has no loss-year or alert-date filter.
    lossYearsLine: isEf ? null : formatLossYears(ranges.lossYears),
    alertRangeLine: isEf ? null : formatAlertRange(ranges.alertRange),
    subPixelPresenceDisclosed: state.readSubPixelPresenceDisclosed() === true,
    resolution: state.readResolutionAtCapture?.() ?? null,
  };
}
