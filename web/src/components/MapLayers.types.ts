// SPDX-License-Identifier: Apache-2.0

import type { AlertsRow, EfRow, PolygonsOverlayItem, Post2020Row } from '../types/results';
import type { GridLayerId } from '../lib/layerRegistry';
import type { DecodedChunk, VizCellsLayer } from '../lib/vizgridWire';
import type { NativeWindow } from '../lib/renderBands';
import type { ResolutionReason } from '../lib/subPixelPresence';
import type { MapKeySection } from './MapKey';
import type { MapGroupId } from '../lib/mapGroups';
import type { TemplateExtras } from '../lib/mapKeyTemplate';
import type { MapKeyLiveState } from '../lib/pdfLegend';

/** The translate function the map hooks accept (the shape `cellReadoutLines` already takes). */
export type MapTranslate = (key: string, opts?: Record<string, unknown>) => string;

/** The global-grid prop: the decoded cells and the facts about the response they came from. Exported so the
 *  drawer's pass-through chain (`LocationMapSurface` -> `LocationBoundaryMap` -> `MapLayers`) names one shape
 *  instead of carrying three copies of it. */
export interface VizgridProp {
  factor: number;
  /** The factor the SERVER served for the drawn response, or `null` while a refresh supersedes it (or before any
   *  response). It is what the Cell-detail chip names on the drawer, and it is deliberately NOT `factor`: `factor`
   *  falls back to the REQUESTED tier so the paint has a window, and a chip that read it would assert a request as
   *  though it were a result. `null` withholds the claim; it never substitutes one. */
  servedFactor?: number | null;
  /** The zoom the drawn response was served for (the hook's `servedZoom` stamp, beside `servedFactor`).
   *
   *  It travels with the drawn response and `MapLayers` does not read it. The Cell-detail chip's claim does: its
   *  forced reason is the native cell's size at the zoom the cells ON SCREEN were served for, so a surface that
   *  derived it from the LIVE zoom would restate the cause from a zoom those cells were never measured at (a forced
   *  8x drawn at z13, with the user now at z14, would be blamed on the request's size while the native request is
   *  still in flight). Declared here because this type is the drawn response's own facts, and it must permit the
   *  field for the drawer to hand it to `LocationBoundaryMap`. */
  servedZoom?: number | null;
  /** The hook's stamped claim for the cells actually drawn: `merged` is true iff those cells are coarser than
   *  native (so no surface may claim Max resolution), and `forcedReason` is why the forced state happened, or
   *  `null`. Both are stamped by the one client path (`resolutionClaim`) together with
   *  `servedFactor`/`servedZoom`/`servedMode`, so the PDF legend's resolution line reads the claim the screen shows
   *  for the drawn cells, never a second answer recomputed from the live zoom. */
  merged?: boolean;
  forcedReason?: ResolutionReason | null;
  chunks: Partial<Record<GridLayerId, DecodedChunk[]>>;
  /** Omitted: MapLayers paints with its OWN pref-backed "Show density" state, so the Map key's toggle and the
   *  paint cannot disagree (the same one-owner rule the cell boundaries toggle follows). Present: the caller's
   *  value wins. */
  showDensity?: boolean;
  veil?: NativeWindow | null;
  /** The cells response's layers, so the per-layer capture-state labels (not captured / partly captured), the
   *  Datasets sheet's version lines and the Map key rows are rendered by the one component that owns layer
   *  visibility. A label that a hidden layer still produced would be a claim about a layer the reader cannot
   *  see. */
  layers?: VizCellsLayer[];
  /** The view's cells at the DRAWN tier, rim excluded, in tier-cell units. The whole-view key row is derived
   *  from it. */
  view?: NativeWindow | null;
  /** The served response was coarsened to fit the budget (`response.state === 'substituted'`). It is the one
   *  input the substituted disclosure needs, and it travels with the drawn response for the same reason
   *  `servedFactor` does: the disclosure names the factor the SERVER served, so it may not be re-derived from the
   *  requested one. A budget substitution is a data-integrity statement, so the banner it drives is never
   *  suppressed by `coarseNoticeRetired` (see `showCoarseDisclosure` in `MapLayers`).
   *
   *  It is a boolean and not the whole response: the response carries cells, selections and edition metadata this
   *  component must never read (its one grid input is `chunks`/`layers`/`view`), and a narrower field makes the
   *  dependency checkable. */
  substituted?: boolean;
}

export interface MapLayersProps {
  surface: 'location' | 'list';
  parityState: string;
  geometry?: any;
  location?: Post2020Row | AlertsRow | EfRow;
  features?: PolygonsOverlayItem[];
  selectedLocationId?: number | null;
  /** The polygon currently named in the identify card; it gets the active-in-popup highlight. Distinct from the
   *  selection halo. */
  activeLocationId?: number | null;
  /** The global-grid client renderer. It is the only paint path: the decoded cells, the veil and the mapped-area
   *  line. */
  vizgrid?: VizgridProp;
  /** The generic overview notice has retired into the Cell-detail chip on surfaces that mount it.
   *
   *  This retires the generic branch only. The `substituted` disclosure is a data-integrity statement and is never
   *  suppressed by this flag: a served-coarser-than-asked fact the reader cannot see is the exact defect that
   *  branch exists to prevent. The refusal disclosure is likewise untouched.
   *
   *  The host that mounts the chip passes it, from the same condition that gates the chip, so the notice and the
   *  chip cannot disagree about whether the chip is there. A separately derived predicate here would be a second
   *  source for one fact, which is how a surface ends up showing both or neither. */
  coarseNoticeRetired?: boolean;
  /** The analysis group this map belongs to (layer list, defaults, prefs). Absent = the default group. */
  mapGroup?: MapGroupId;
  /** A chip-block panel is open: the cell readout yields until the next map mousemove. Absent = false. */
  panelOpen?: boolean;
  /** The EF look-back range SHOWN on the map (ascending years); the legend bar is trimmed to it. Only with ef_lookback. */
  efShownYears?: readonly number[];
  initialLayerVisibility?: Record<string, boolean>;
  /** The owning mount's current basemap / loss-years / alert-range, passed through to the template bar for save.
   *  Optional. */
  extras?: TemplateExtras;
  /** Called after a template is applied with the extra dimensions a freshly loaded template carried. Forwarded to
   *  the owning mount (MapView), which applies them through its own setters. Mounts that pass no handler (list
   *  overlay, drawer) pick the values up from prefs/record on the next mount, by design. */
  onTemplateExtras?: (extras: TemplateExtras) => void;
  /** The snapshot-channel producer. The live map-key state is published upward (a ref holder) so the PDF legend can
   *  report it at capture time. Optional: a mount that passes nothing behaves identically. */
  onMapKeyState?: (s: MapKeyLiveState) => void;
  /** The key's host. Absent: the floating Map Key renders in place (list dialog, overlay, drawer). Present: the
   *  floating key is retired and the active chip sheet's section is portalled into `node`. State stays here
   *  (visible, opacity, colour, boundaries, template apply, the PDF-legend publish), so moving the controls moves
   *  no state, and no surface that omits this prop is affected. */
  keySheet?: { section: MapKeySection | null; node: Element | null };
}
