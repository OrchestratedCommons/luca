// SPDX-License-Identifier: Apache-2.0

import { RENDER_BAND_DEFAULTS, HYSTERESIS_ZOOM_DEFAULT, LATTICE_PITCH_DEG, VIZGRID_DRAW_FLOOR_CSS_PX, nativeFactorOf, vizgridCellCssPx, vizgridFactorForZoom } from './renderBands';
import { cellDeviceFootprintPx, NOT_CALCULATED_ALPHA } from './compositeGrid';
import { SUB_PIXEL_PITCH_DEVICE_PX, resolutionClaim } from './subPixelPresence';
// The readiness-read identity (fR, zR) is read from the product, never restated.
import { readinessFactor, readinessZoom } from '../hooks/useVizgridMap';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-ignore -- no type declarations for a tests/e2e helper, by design (it is suite-side, not product code).
import { createSurfaceTracker, foldSurfaceHistory, loadVizgridWire, matchRequestSurface, readinessIdentity, tierFactorsFromMeta } from '../../../tests/e2e/vizgridWire.mjs';


// The product's own rule functions, as one object: the seam is set with these before any claim is derived, and the
export // negative controls re-inject a wrong variant over them and restore this exact set afterwards.
const PRODUCT_MODULES = {
  resolutionClaim,
  SUB_PIXEL_PITCH_DEVICE_PX,
  cellDeviceFootprintPx,
  LATTICE_PITCH_DEG,
  vizgridFactorForZoom,
  nativeFactorOf,
  // The fold's readiness identity is read from the product, so the injected set carries
  // the product's own declarations rather than a harness restatement.
  readinessFactor,
  readinessZoom,
  VIZGRID_DRAW_FLOOR_CSS_PX,
  NOT_CALCULATED_ALPHA,
  // The fold's native-drawable question reads the product's own cell-pitch function, never a restatement.
  vizgridCellCssPx,
};

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export const read = (rel: string): string => readFileSync(resolve(REPO_ROOT, rel), 'utf-8');

/** The shipped ladder, but READ THROUGH THE NAMED HELPER (never a literal in the expectations below). */
export const TIER_FACTORS: number[] = tierFactorsFromMeta({ viz: { tier_factors: [1, 8, 16, 64] } });

export const SWITCH_CSS_PX = RENDER_BAND_DEFAULTS[0].cell_px; // the product's own declaration
export const HYSTERESIS = HYSTERESIS_ZOOM_DEFAULT; // the product's own declaration
export const GLOBAL_CELLS_URL = 'http://host/api/lists/1/viz/cells';

export interface FoldPoint { seq: number; req: number; tick: number }
export interface FoldEntryLike {
  seq: number; tick: number; issued: number | null; issueTick: number | null; status: number | null;
  kind: string; url: string; zoom: number | null; factor: number | null; band: number | null; agg: number | null;
  dpr: number | null; bbox: number[] | null; surface: string | null;
  json: { state: string; served_factor: number; layers: unknown[] };
}
export interface FoldRequestLike {
  seq: number; tick: number; url: string; dpr: number; factor: number | null; zoom: number | null;
  bbox: number[] | null; surface: string; matched: boolean;
}
export interface RespondOpts {
  zoom: number | null; factor: number | null; served: number; entryDpr?: number | null; status?: number;
  // The per-request surface tag the real recorder resolves with `matchRequestSurface`.
  surface?: string | null; bbox?: number[] | null;
}

/**
 * A synthetic recorder scene: entries, requests, mount marks, mode marks, surface-count readings and zoom readings on
 * ONE clock, exactly as the real recorder and `createSurfaceTracker` produce them. Every request/entry carries the
 * per-request surface tag and every count reading is scoped to a named surface.
 */
export class FoldScene {
  tick = 0;
  seq = 0;
  req = 0;
  readonly entries: FoldEntryLike[] = [];
  readonly requests: FoldRequestLike[] = [];
  readonly surfaceCounts: Array<{ at: FoldPoint; surface: string; count: number }> = [];
  readonly mountMarks: Array<{ at: FoldPoint; kind: string }> = [];
  readonly modeMarks: Array<{ at: FoldPoint; kind: string; mode: string }> = [];
  readonly zoomReadings: Array<{ at: FoldPoint; zoom: number }> = [];
  windowStart: FoldPoint = { seq: 0, req: 0, tick: 0 };
  windowEnd: FoldPoint = { seq: 0, req: 0, tick: 0 };
  constructor(readonly dpr = 1) {}
  point(): FoldPoint { return { seq: this.seq, req: this.req, tick: this.tick }; }
  /** A grid surface OPENED: the mount mark and the count reading share ONE point, which IS the window's start. */
  surface(kind = 'open', id = 'drawer'): FoldPoint {
    const at = this.point();
    this.mountMarks.push({ at, kind });
    this.surfaceCounts.push({ at, surface: id, count: 1 });
    this.windowStart = at;
    return at;
  }
  /** A grid surface CLOSED, or the list reloaded: a mount mark only. */
  mount(kind = 'close'): void { this.mountMarks.push({ at: this.point(), kind }); }
  /** The surface count at the CURRENT point (a change inside the window, or the step), scoped to a surface. */
  count(n: number, surface = 'drawer'): FoldPoint { const at = this.point(); this.surfaceCounts.push({ at, surface, count: n }); return at; }
  mode(kind: 'before' | 'after', m: 'max' | 'auto'): void { this.modeMarks.push({ at: this.point(), kind, mode: m }); }
  readZoom(z: number): void { this.zoomReadings.push({ at: this.point(), zoom: z }); }
  request(surface = 'drawer'): FoldRequestLike {
    this.tick += 1; this.req += 1;
    const r: FoldRequestLike = { seq: this.req, tick: this.tick, url: GLOBAL_CELLS_URL, dpr: this.dpr, factor: null, zoom: null, bbox: null, surface, matched: false };
    this.requests.push(r);
    return r;
  }
  private push(r: FoldRequestLike, opts: RespondOpts): FoldEntryLike {
    this.tick += 1; this.seq += 1;
    const e: FoldEntryLike = {
      seq: this.seq, tick: this.tick, issued: r.seq, issueTick: r.tick, status: opts.status ?? 200, kind: 'global',
      url: GLOBAL_CELLS_URL, zoom: opts.zoom, factor: opts.factor, band: null, agg: null,
      dpr: opts.entryDpr === undefined ? this.dpr : opts.entryDpr,
      bbox: opts.bbox ?? null,
      // The per-request discriminator: the tag the recorder resolved for THIS request (or null = unattributable).
      surface: opts.surface === undefined ? 'drawer' : opts.surface,
      json: { state: 'served', served_factor: opts.served, layers: [] },
    };
    this.entries.push(e);
    return e;
  }
  /** The page was served a payload: its own request is issued, then its response arrives. */
  respond(opts: RespondOpts): FoldEntryLike {
    const surface = opts.surface === undefined ? 'drawer' : opts.surface;
    const r = this.request(surface ?? 'drawer');
    r.factor = opts.factor;
    r.zoom = opts.zoom;
    r.bbox = opts.bbox ?? null;
    return this.push(r, opts);
  }
  /** A response that arrived AFTER a later request of the same surface was issued: the product MAY have discarded it. */
  respondSuperseded(opts: { zoom: number | null; factor: number | null; served: number; surface?: string }): FoldEntryLike {
    const surface = opts.surface ?? 'drawer';
    const own = this.request(surface);
    this.request(surface); // the later drawn request, issued before this response arrived
    return this.push(own, opts);
  }
  /** Close the window at the step's own payload (the payload is the boundary, not an input to the fold). */
  endAt(e: FoldEntryLike): void { this.windowEnd = { seq: e.seq, req: this.req, tick: e.tick }; }
}

export async function foldOf(scene: FoldScene, zoom: number, extra: { hysteresisZoom?: number; dpr?: number; surface?: string } = {}) {
  return foldSurfaceHistory({
    entries: scene.entries,
    requests: scene.requests,
    stepName: 'the step',
    surface: extra.surface ?? 'drawer',
    windowStart: scene.windowStart,
    windowEnd: scene.windowEnd,
    surfaceCounts: scene.surfaceCounts,
    mountMarks: scene.mountMarks,
    modeMarks: scene.modeMarks,
    zoomReadings: scene.zoomReadings,
    zoom,
    devicePixelRatio: extra.dpr ?? scene.dpr,
    tierFactors: TIER_FACTORS,
    switchCssPx: SWITCH_CSS_PX,
    hysteresisZoom: extra.hysteresisZoom ?? HYSTERESIS,
    readiness: await readinessIdentity({ tierFactors: TIER_FACTORS }),
  });
}

/** A page-wide fold, written inline under another name: fold every global entry on the route, surface-blind. */
export async function routeOnlyFold(scene: FoldScene, zoom: number): Promise<number | null> {
  const { vizgridFactorForZoom } = await loadVizgridWire();
  let history: number | null = null;
  for (const e of scene.entries) {
    if (!(e.tick > scene.windowStart.tick && e.tick < scene.windowEnd.tick)) continue;
    if (e.kind !== 'global') continue;
    history = vizgridFactorForZoom({ zoom: e.zoom as number, factors: TIER_FACTORS, current: history, hysteresisZoom: HYSTERESIS, switchCssPx: SWITCH_CSS_PX });
  }
  return vizgridFactorForZoom({ zoom, factors: TIER_FACTORS, current: history, hysteresisZoom: HYSTERESIS, switchCssPx: SWITCH_CSS_PX });
}

/** The drawer's own entries only: z12 draws Auto's 16 and the z13 step holds it. */
export function drawerHoldsSixteenScene(): FoldScene {
  const s = new FoldScene();
  s.surface();
  s.mode('after', 'max');
  s.readZoom(12);
  s.respond({ zoom: 12, factor: 16, served: 16 });
  s.readZoom(13);
  return s;
}
