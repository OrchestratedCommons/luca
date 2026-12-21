// SPDX-License-Identifier: Apache-2.0
//
// Boundary and halo as TWO independent style objects. Each object owns its own colour,
// width and opacity; neither is derived from the other, and the boundary's opacity is NOT
// settable: the boundary states where the polygon is, so it is always fully opaque (a
// translucent boundary softens the one thing it exists to assert). The identify-highlight
// stroke (MapLayers.tsx) is a THIRD object and is out of scope here.
//
// The halo width is zoom-relative: the stroke grows at coarse zoom so the halo stays
// perceptually comparable rather than becoming a hairline. The boundary weight is FLAT
// `options.width` (see boundaryStyle below).

import type { PathOptions } from 'leaflet';

export interface BoundaryStyleOptions {
  color: string;
  /** Flat boundary stroke weight (Leaflet CSS px). The boundary is NOT zoom-relative (see
   *  boundaryStyle below). The caller passes 2, a literal measured to survive the export.
   *  NO zoom field: the type must say FLAT, since a zoom/referenceZoom field the function
   *  never reads would be a lying declaration. */
  width: number;
}

export interface HaloStyleOptions {
  color: string;
  /** Zoom-relative base width (weight in Leaflet pixels at the reference zoom). */
  width: number;
  /** Configurable opacity (0..1) — the HALO is allowed translucency. */
  opacity: number;
  /** CSS var injected for the glow filter, e.g. '--luc-halo-color'. */
  haloVar?: string;
  /** The emphasis preset (blur-radius selector), appended as a modifier class. */
  preset?: string;
  referenceZoom?: number;
  zoom?: number;
}

const REFERENCE_ZOOM = 12;

/**
 * Zoom-relative stroke weight. `baseWeight` is the weight at the reference
 * zoom; at higher (zoomed-in) zoom the stroke thins, at lower (zoomed-out) zoom it
 * thickens, so a polygon boundary is perceptually comparable across an order of
 * magnitude of zoom rather than becoming a smear or a hairline. The scale is clamped
 * so it can never collapse to an invisible 0px or explode beyond a legible cap.
 */
export function zoomRelativeWeight(baseWeight: number, zoom: number, referenceZoom = REFERENCE_ZOOM): number {
  // NaN-proof BOTH inputs. A NaN `baseWeight` (a future user-facing width control could
  // produce one) would propagate through Math.max/min/round as NaN — an invisible or
  // Leaflet-erroring stroke instead of a clamped fallback. Fall back to the clamp floor (1)
  // so the result is always a finite legible weight within the [1,24] band.
  const safeBase = Number.isFinite(baseWeight) ? baseWeight : 1;
  const scale = Math.pow(2, (referenceZoom - (Number.isFinite(zoom) ? zoom : referenceZoom)) / 2);
  return Math.round(Math.max(1, Math.min(24, safeBase * scale)) * 10) / 10;
}

/**
 * The boundary style object. Own colour, own width, opacity FIXED at 100% (the boundary
 * opacity is absent from the surface — it is a constant here, never a settable control).
 *
 * The boundary weight is FLAT `options.width` (the caller passes 2, measured to survive the
 * export), NOT zoom-relative. WHY: the export is a pixel-copy of the live raster (html2canvas
 * `createCanvasClone` copies the parcels-pane canvas; no Leaflet renderer runs in the
 * clone), so the only weight that survives is what the boundary was DRAWN at live. A
 * zoom-relative boundary falls to weight 1 at the capture zoom and vanishes in the export;
 * a flat weight-2 boundary is present in the live raster and therefore survives. The HALO
 * keeps its zoom-relative width. BoundaryStyleOptions declares NO zoom/referenceZoom — the
 * interface must say FLAT, or callers are invited to pass an argument the function
 * silently drops.
 */
export function boundaryStyle(options: BoundaryStyleOptions): PathOptions {
  return {
    className: 'map-aoi-boundary-outline',
    color: options.color,
    weight: options.width,
    opacity: 1, // not settable, by construction.
    fill: false,
  };
}

/**
 * The halo style object. Own colour, own width, CONFIGURABLE opacity. Independent of the
 * boundary object; changing one never changes the other.
 */
export function haloStyle(options: HaloStyleOptions): PathOptions & Record<string, unknown> {
  const opacity = Number.isFinite(options.opacity) ? Math.max(0, Math.min(1, options.opacity)) : 0.5;
  const out: PathOptions & Record<string, unknown> = {
    className: options.preset ? `map-selection-halo map-selection-halo--${options.preset}` : 'map-selection-halo',
    color: options.color,
    weight: zoomRelativeWeight(options.width, options.zoom ?? options.referenceZoom ?? REFERENCE_ZOOM, options.referenceZoom),
    opacity,
    fill: false,
  };
  if (options.haloVar !== undefined) {
    out[options.haloVar] = options.color;
  }
  return out;
}

/** The Style sheet's stroke choices. */
export const BOUNDARY_WIDTHS: readonly number[] = [1, 2, 3];
export const HALO_WIDTHS: readonly number[] = [3, 6, 10];
export const HALO_OPACITIES: readonly number[] = [0.25, 0.4, 0.6];

/** The user's stroke choices: boundary width (FLAT), halo width (the zoom-relative base) and halo opacity. */
export interface StrokeStyle {
  boundaryWidth: number;
  haloWidth: number;
  haloOpacity: number;
}

/** Boundary 2 is a literal measured to survive the export (see boundaryStyle). Halo 6 / 40% are the
 *  defaults; the halo width is adjustable because the default halo can be too faint. */
export const DEFAULT_STROKE_STYLE: StrokeStyle = { boundaryWidth: 2, haloWidth: 6, haloOpacity: 0.4 };

/** True only for choices on the menus above (a saved template or stored pref cannot smuggle in an off-menu width). */
export function isStrokeStyle(value: unknown): value is StrokeStyle {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    BOUNDARY_WIDTHS.includes(v.boundaryWidth as number)
    && HALO_WIDTHS.includes(v.haloWidth as number)
    && HALO_OPACITIES.includes(v.haloOpacity as number)
  );
}
