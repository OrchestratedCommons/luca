// SPDX-License-Identifier: Apache-2.0
//
// The fold equals the product. The harness fold (`foldSurfaceHistory`, `tests/e2e/vizgridWire.mjs`) predicts the
// factor the map's NEXT request asks; a second oracle that merely LOOKS right is worse than none, because it never
// visibly disagrees until the product changes. So this arm drives the REAL `useVizgridMap` (with the same server mock
// the hook's own tests use) and the fold over the SAME sequences, and after EVERY step requires the fold's predicted
// next request factor to equal the hook's actual request.
//
// It lives under `web/` so vitest runs it, and it imports the fold from the harness: the one declaration, never a
// copy. The fold is exercised against the product's own functions injected through the harness's test seam
// (`__setVizgridWireForTests`), exactly as `vizgridSuiteHarness.guard.test.ts` does: esbuild refuses to load under
// jsdom, and the injected functions ARE the product's. Because the injection can only prove the fold against the
// names THIS FILE lists, a SECOND arm, in `vizgridSuiteFoldAgreement.realBundle.guard.test.tsx`, loads the REAL
// bundle entry with NO injection (in a child node process) and requires the entry to re-export every name the
// harness destructures.
//
// The sequences cover the write rule's whole surface: chosen Auto, forced Max, a server substitution, a native Max
// draw whose Auto answer is null, a computing re-read, the drawer's readiness read, and the same-zoom Max<->Auto
// switches whose history PERSISTS across the mode change.
//
// A control fold that resets at a mode mark is written inline under another name and is reported wrong on the first
// switch walk: a rule whose only witness is the passing case has never been shown able to fail.

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import { act } from '@testing-library/react';
import { MetaValueProvider } from './meta';
import {
  useVizgridMap,
  readinessFactor,
  readinessZoom,
  type VizgridMapInput,
  type VizgridMapState,
} from '../hooks/useVizgridMap';
import { getVizCells, postVizEnsure } from '../api/endpoints';
import { ApiError } from '../api/client';
import { HYSTERESIS_ZOOM_DEFAULT, LATTICE_PITCH_DEG, RENDER_BAND_DEFAULTS, VIZGRID_DRAW_FLOOR_CSS_PX, nativeFactorOf, vizgridCellCssPx, vizgridFactorForZoom } from './renderBands';
import { SUB_PIXEL_PITCH_DEVICE_PX, resolutionClaim } from './subPixelPresence';
import { cellDeviceFootprintPx, NOT_CALCULATED_ALPHA } from './compositeGrid';
import { syntheticJobId, syntheticResponse } from '../test/vizgridCellsFixture';
import type { AppMeta } from '../types/results';
// The shared loader is a plain .mjs test helper OUTSIDE `src`; it carries no declaration file, and vitest/vite
// resolve it from the workspace root.
// @ts-ignore -- no type declarations for a tests/e2e helper, by design (it is suite-side, not product code).
import { foldSurfaceHistory, readinessIdentity, __setVizgridWireForTests } from '../../../tests/e2e/vizgridWire.mjs';

// The PRODUCT's own rule functions, injected into the harness for this arm (see the header): the modules
// `loadVizgridWire()` bundles for the suites, so the fold is proved against the shipped declarations.
__setVizgridWireForTests({
  resolutionClaim,
  SUB_PIXEL_PITCH_DEVICE_PX,
  cellDeviceFootprintPx,
  LATTICE_PITCH_DEG,
  vizgridFactorForZoom,
  nativeFactorOf,
  readinessFactor,
  readinessZoom,
  VIZGRID_DRAW_FLOOR_CSS_PX,
  NOT_CALCULATED_ALPHA,
  vizgridCellCssPx,
});

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return { ...actual, postVizEnsure: vi.fn(), getVizCells: vi.fn() };
});

const SWITCH_CSS_PX = RENDER_BAND_DEFAULTS[0].cell_px; // the product's own declaration
const HYSTERESIS = HYSTERESIS_ZOOM_DEFAULT; // the product's own declaration

const META: AppMeta = {
  loss_years: [2018],
  driver_keys: [],
  driver_labels: {},
  none_floor_ha: 0.09,
  mixed_threshold: 0.05,
  show_eudr_badge: false,
  units: {},
  viz: { tier_factors: [1, 8, 16, 64], draw_floor_css_px: 2 },
};

/** The [1, 2] ladder of the "Auto's answer is null under a native Max draw" case (DPR 3). */
const META_NARROW: AppMeta = { ...META, viz: { tier_factors: [1, 2], draw_floor_css_px: 2 } };

const VIEW: [number, number, number, number] = [-74.2, 4.5, -74.0, 4.7];
const LOCATION_BOUNDS: [number, number, number, number] = [-74.18, 4.52, -74.02, 4.68];

const latest: { state: VizgridMapState | null } = { state: null };

const Harness: React.FC<{ input: VizgridMapInput }> = ({ input }) => {
  latest.state = useVizgridMap(input);
  return <div data-testid="vizgrid-status">{latest.state.status}</div>;
};

function baseInput(overrides: Partial<VizgridMapInput> = {}): VizgridMapInput {
  return {
    enabled: true,
    listId: 'demo',
    locationId: 7,
    locationBounds: LOCATION_BOUNDS,
    zoom: 12,
    view: VIEW,
    selection: null,
    readiness: false,
    ...overrides,
  };
}

async function tick(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function renderHarness(input: VizgridMapInput, meta: AppMeta) {
  let current = input;
  const view = render(
    <MetaValueProvider value={meta}>
      <Harness input={current} />
    </MetaValueProvider>,
  );
  return {
    async set(patch: Partial<VizgridMapInput>) {
      current = { ...current, ...patch };
      view.rerender(
        <MetaValueProvider value={meta}>
          <Harness input={current} />
        </MetaValueProvider>,
      );
      await tick();
    },
    unmount: view.unmount,
  };
}

// ── the server mock, mirrored into the fold ─────────────────────────────────────────────────────────────────────

interface HookCall { factor: number; zoom: number; dpr: number; served: number; status: number; jobState: string | null }
interface ServeSpec { served: number; jobState?: string; status?: number }

let calls: HookCall[] = [];
let serveFn: (q: { factor: number; zoom: number; dpr: number }) => ServeSpec = (q) => ({ served: q.factor });

// ── the fold's synthetic recorder, fed by the SAME calls the hook made ─────────────────────────────────────────

interface FoldPoint { seq: number; req: number; tick: number }

/**
 * WHICH ZOOM THE PRODUCT'S REQUEST CARRIES. `web/src/hooks/useVizgridMap.ts:842`
 * computes `const zoomRounded = Math.round(zoom)` and the request sends THAT (`:724`, `:850`), while the rule the
 * request's factor comes from is computed from the SETTLED zoom the hook was handed (`autoFactor` at `:599`,
 * `nativeDrawable` at `:620`, the history write at `:771`). On a served run the settled zoom is integral (Leaflet's
 * default snap of 1; no fractional `zoomSnap` is configured), so the carried and the computed zoom are
 * the SAME number. These walks drive the hook DIRECTLY with a fractional settled zoom (12.6 settled to 13) that a
 * real map cannot produce, so every mirrored entry states BOTH: `zoom` = the carried `Math.round(settled)` (what the
 * recorder sees on the wire, and the fold's attribution key) and `computedZoom` = the settled zoom the product
 * computed its rule from (what the fold's WRITE rule must model). `expectAgreement` still requires fold == hook at
 * every step: the fold models the product's own split.
 */
const CARRY_ZOOM = (settled: number): number => Math.round(settled);

/**
 * A recorder stand-in that mirrors the hook's OWN requests into the fold's entries. It is NOT a second product
 * model: every entry's `(zoom, factor, served, status, dpr)` comes from the call the hook actually made and the
 * response the mock actually returned, and the mode/zoom marks are recorded at the same points a suite records them.
 */
class MirrorScene {
  tick = 0;
  seq = 0;
  req = 0;
  readonly entries: Array<Record<string, unknown>> = [];
  readonly requests: Array<{ seq: number; tick: number; url: string; dpr: number; factor: number | null; zoom: number | null; bbox: number[] | null; surface: string; matched: boolean }> = [];
  readonly surfaceCounts: Array<{ at: FoldPoint; surface: string; count: number }> = [];
  readonly mountMarks: Array<{ at: FoldPoint; kind: string }> = [];
  readonly modeMarks: Array<{ at: FoldPoint; kind: string; mode: string }> = [];
  readonly zoomReadings: Array<{ at: FoldPoint; zoom: number }> = [];
  windowStart: FoldPoint = { seq: 0, req: 0, tick: 0 };
  windowEnd: FoldPoint = { seq: 0, req: 0, tick: 0 };
  constructor(readonly dpr: number) {}
  point(): FoldPoint { return { seq: this.seq, req: this.req, tick: this.tick }; }
  /** The step began: one tick of separation, so the window's end is strictly after the previous entry. */
  advance(): void { this.tick += 1; }
  surface(): void {
    const at = this.point();
    this.mountMarks.push({ at, kind: 'open' });
    this.surfaceCounts.push({ at, surface: 'drawer', count: 1 });
    this.windowStart = at;
  }
  mode(m: string): void { this.modeMarks.push({ at: this.point(), kind: 'after', mode: m }); }
  readZoom(z: number): void { this.zoomReadings.push({ at: this.point(), zoom: z }); }
  /** One mirrored response: its own request is issued, then the response arrives. `settledZoom` is the zoom the
   *  PRODUCT COMPUTED ITS RULE AT (the hook's input zoom); the request itself carries `CARRY_ZOOM(settledZoom)`,
   *  the rounded zoom the product SENDS (`useVizgridMap.ts:842`). See CARRY_ZOOM. */
  mirror(c: HookCall, settledZoom: number = c.zoom): void {
    this.tick += 1; this.req += 1;
    // Every mirrored request carries the drawer's per-request surface tag, exactly as the real
    // recorder resolves it, so the fold's attribution path is exercised (not bypassed).
    const r = { seq: this.req, tick: this.tick, url: 'http://host/api/lists/demo/viz/cells', dpr: c.dpr, factor: c.factor, zoom: c.zoom, bbox: null, surface: 'drawer', matched: true };
    this.requests.push(r);
    this.tick += 1; this.seq += 1;
    this.entries.push({
      seq: this.seq, tick: this.tick, issued: r.seq, issueTick: r.tick, status: c.status, kind: 'global',
      url: r.url, zoom: c.zoom, computedZoom: settledZoom, factor: c.factor, band: null, agg: null, dpr: c.dpr, bbox: null, surface: 'drawer',
      json: { state: 'served', served_factor: c.served, layers: [] },
    });
  }
}

interface StepSpec { zoom: number; mode: 'max' | 'auto'; poll?: boolean }

async function foldAt(scene: MirrorScene, zoom: number, mode: 'max' | 'auto', meta: AppMeta, dpr: number) {
  const tierFactors = meta.viz!.tier_factors as number[];
  return foldSurfaceHistory({
    entries: scene.entries,
    requests: scene.requests,
    stepName: 'the step',
    surface: 'drawer',
    windowStart: scene.windowStart,
    windowEnd: scene.windowEnd,
    surfaceCounts: scene.surfaceCounts,
    mountMarks: scene.mountMarks,
    modeMarks: scene.modeMarks,
    zoomReadings: scene.zoomReadings,
    zoom,
    mode,
    devicePixelRatio: dpr,
    tierFactors,
    switchCssPx: SWITCH_CSS_PX,
    hysteresisZoom: HYSTERESIS,
    readiness: await readinessIdentity({ tierFactors }),
  });
}

interface Agreement { step: number; zoom: number; mode: string; hook: number | null; fold: number | null; history: Array<number | null> }

/**
 * Drive the hook through `steps` and the fold over the SAME sequence, requiring the fold's prediction at every step
 * to equal the hook's own next request factor. `serve` decides what the server answers (default: echo the request).
 */
async function driveSequence(
  steps: StepSpec[],
  { meta = META, dpr = 1, serve = ((q: { factor: number }) => ({ served: q.factor })) as (q: { factor: number; zoom: number; dpr: number }) => ServeSpec, readiness = false } = {},
): Promise<Agreement[]> {
  calls = [];
  serveFn = serve;
  const tierFactors = meta.viz!.tier_factors as number[];
  const ready = await readinessIdentity({ tierFactors });
  const scene = new MirrorScene(dpr);
  scene.surface();
  const first = steps[0];
  scene.mode(first.mode);
  scene.readZoom(first.zoom);

  const view = renderHarness(baseInput({ zoom: first.zoom, cellDetailMode: first.mode, devicePixelRatio: dpr, readiness }), meta);
  await tick();

  const out: Agreement[] = [];
  let before = 0;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (i > 0) {
      scene.mode(step.mode);
      scene.readZoom(step.zoom);
      scene.advance();
      await view.set({ zoom: step.zoom, cellDetailMode: step.mode });
    } else {
      scene.advance();
    }
    // A COMPUTING answer makes the product re-read the SAME factor after its poll interval; advance the clock so the
    // re-read really happens (and is mirrored as its own entry, exactly as the product writes it).
    if (step.poll) await tick(3000);
    // THE FOLD'S WINDOW ENDS BEFORE THIS STEP'S OWN RESPONSES: the product computes its request from the history it
    // already holds, so the fold must not be handed the answer it is predicting.
    scene.windowEnd = scene.point();
    const fold = await foldAt(scene, step.zoom, step.mode, meta, dpr);
    // The hook's OWN next request factor: the newest DRAWN call of this step (a readiness read at (fR, zR) is not a
    // drawn request), or `null` when the step issued none (Auto's zoom floor).
    const drawn = calls.slice(before).filter((c) => !(c.factor === ready.fR && c.zoom === ready.zR));
    const hook = drawn.length ? drawn[drawn.length - 1].factor : null;
    out.push({ step: i, zoom: step.zoom, mode: step.mode, hook, fold: fold.answer as number | null, history: fold.histories as Array<number | null> });
    // Mirror this step's responses (readiness reads included) into the fold for the NEXT step's history. STATE THE
    // CARRIED ZOOM: each request the hook made carries `Math.round(settled)` (`useVizgridMap.ts:842`),
    // and the fold is fed that carried zoom as `zoom` plus the settled zoom the product computed its rule at as
    // `computedZoom`. The assertion below holds the carried-zoom claim to the product's own request, so a suite that
    // ever restated it wrongly fails here rather than silently modelling a different zoom.
    const settledFor = (c: HookCall): number => (c.factor === ready.fR && c.zoom === ready.zR ? c.zoom : step.zoom);
    for (const c of calls.slice(before)) {
      expect(c.zoom, 'the request carries the rounded settled zoom (useVizgridMap.ts:842)').toBe(CARRY_ZOOM(settledFor(c)));
      scene.mirror(c, settledFor(c));
    }
    before = calls.length;
  }
  view.unmount();
  return out;
}

beforeEach(() => {
  vi.clearAllMocks();
  latest.state = null;
  vi.useFakeTimers();
  vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('ready'), job_state: 'ready' });
  // THE MOCK IS ALSO THE MIRROR: every call the hook makes is recorded with the factor it asked for, the zoom it
  // sent, its dpr and the factor the server answered — the fold is fed the SAME events, never a restatement.
  calls = [];
  serveFn = (q) => ({ served: q.factor });
  vi.mocked(getVizCells).mockImplementation((async (_l: string, q: { factor: number; zoom: number; dpr?: number }) => {
    const spec = serveFn({ factor: q.factor, zoom: q.zoom, dpr: q.dpr ?? 1 });
    calls.push({ factor: q.factor, zoom: q.zoom, dpr: q.dpr ?? 1, served: spec.served, status: spec.status ?? 200, jobState: spec.jobState ?? null });
    if (spec.status != null && spec.status >= 400) throw new ApiError(spec.status, 'refused by the suite mock');
    return syntheticResponse({
      requested_factor: q.factor,
      served_factor: spec.served,
      job_state: (spec.jobState ?? 'ready') as never,
      layers: [],
    });
  }) as never);
});

afterEach(() => {
  vi.useRealTimers();
});

/** Every step's prediction must equal the hook's request. The positive control is the population itself. */
function expectAgreement(rows: Agreement[]): void {
  expect(rows.length, 'the sequence produced steps').toBeGreaterThan(0);
  for (const r of rows) {
    expect(r.fold, `step ${r.step} (${r.mode} z${r.zoom}, history ${JSON.stringify(r.history)}): the fold must predict the hook's next request`).toBe(r.hook);
  }
  // NON-VACUITY: the sequence really produced requests (a fold compared against a run of `null`s proves nothing).
  expect(rows.filter((r) => r.hook != null).length, 'the sequence produced drawn requests').toBeGreaterThan(0);
}

/** The rule that writes Auto's answer for EVERY entry (never the served factor), written inline under ANOTHER NAME. */
async function autoAnswerFold(scene: MirrorScene, zoom: number, meta: AppMeta): Promise<number | null> {
  const tierFactors = meta.viz!.tier_factors as number[];
  let history: number | null = null;
  for (const e of scene.entries) {
    if (!((e.tick as number) > scene.windowStart.tick && (e.tick as number) < scene.windowEnd.tick)) continue;
    history = vizgridFactorForZoom({ zoom: e.zoom as number, factors: tierFactors, current: history, hysteresisZoom: HYSTERESIS, switchCssPx: SWITCH_CSS_PX });
  }
  return vizgridFactorForZoom({ zoom, factors: tierFactors, current: history, hysteresisZoom: HYSTERESIS, switchCssPx: SWITCH_CSS_PX });
}

/** A fold that RESETS the history at every mode mark, written inline under ANOTHER NAME. */
async function resetAtModeFold(scene: MirrorScene, zoom: number, meta: AppMeta): Promise<number | null> {
  const tierFactors = meta.viz!.tier_factors as number[];
  let history: number | null = null;
  const resets = scene.modeMarks.map((m) => m.at.tick);
  for (const e of scene.entries) {
    if (!((e.tick as number) > scene.windowStart.tick && (e.tick as number) < scene.windowEnd.tick)) continue;
    if (resets.some((t) => t > scene.windowStart.tick && t < (e.tick as number))) history = null;
    history = vizgridFactorForZoom({ zoom: e.zoom as number, factors: tierFactors, current: history, hysteresisZoom: HYSTERESIS, switchCssPx: SWITCH_CSS_PX });
  }
  return vizgridFactorForZoom({ zoom, factors: tierFactors, current: history, hysteresisZoom: HYSTERESIS, switchCssPx: SWITCH_CSS_PX });
}

describe("the fold predicts the hook's next request", () => {
  it('chosen Auto and Max walks at DPR 1 and 3: the fold equals the hook at every step', async () => {
    const auto = await driveSequence(
      [{ zoom: 14, mode: 'auto' }, { zoom: 12.6, mode: 'auto' }, { zoom: 12, mode: 'auto' }, { zoom: 13, mode: 'auto' }],
    );
    expectAgreement(auto);
    // The walk really exercised the hysteresis: z12 writes 16 and z13 holds it.
    expect(auto.map((r) => r.hook), 'chosen Auto 14, 12.6, 12, 13').toEqual([8, 8, 16, 16]);

    const max = await driveSequence(
      [{ zoom: 14, mode: 'max' }, { zoom: 13, mode: 'max' }, { zoom: 12, mode: 'max' }, { zoom: 13, mode: 'max' }, { zoom: 14, mode: 'max' }, { zoom: 13, mode: 'max' }],
    );
    expectAgreement(max);
    // Max draws native where its own cell clears one device pixel (z14 -> 1), and Auto's history-held answer
    // everywhere else.
    expect(max.map((r) => r.hook), 'Max 14, 13, 12, 13, 14, 13').toEqual([1, 8, 16, 16, 1, 8]);

    for (const dpr of [1, 3]) {
      const autoDpr = await driveSequence(
        [{ zoom: 14, mode: 'auto' }, { zoom: 12.6, mode: 'auto' }, { zoom: 12, mode: 'auto' }, { zoom: 13, mode: 'auto' }],
        { dpr },
      );
      expectAgreement(autoDpr);
      const maxDpr = await driveSequence(
        [{ zoom: 14, mode: 'max' }, { zoom: 13, mode: 'max' }, { zoom: 12, mode: 'max' }, { zoom: 13, mode: 'max' }, { zoom: 14, mode: 'max' }, { zoom: 13, mode: 'max' }],
        { dpr },
      );
      expectAgreement(maxDpr);
      // At DPR 3 the 1x cell at z14 is 3.5 device px, so Max still draws native there.
      expect(maxDpr[0].hook, `DPR ${dpr}: Max z14 draws native`).toBe(1);
    }
  }, 60000);

  it('the substituted Auto answer holds the SERVED factor, and the requested-factor fold is REPORTED WRONG', async () => {
    // The server substitutes a coarser factor (an envelope/budget answer): a chosen Auto request of 16 at z12 is
    // SERVED 64, and the rule writes the SERVED factor, so the hold window carries 64 to z12.1. The fold must mirror
    // that, and the variant that writes Auto's answer for every entry predicts 16 there.
    const serve = (): ServeSpec => ({ served: 64 });
    const rows = await driveSequence(
      [{ zoom: 12, mode: 'auto' }, { zoom: 12.3, mode: 'auto' }, { zoom: 12.1, mode: 'auto' }],
      { serve },
    );
    expectAgreement(rows);
    expect(rows.map((r) => r.hook), 'Auto z12 (16 served 64), z12.3, z12.1').toEqual([16, 16, 64]);

    // The DISCRIMINATING step is z12.1 (inside the SERVED 64's hold window); the inline variant answers 16.
    const scene = new MirrorScene(1);
    scene.surface();
    scene.mode('auto');
    scene.readZoom(12);
    scene.mirror({ factor: 16, zoom: 12, dpr: 1, served: 64, status: 200, jobState: 'ready' });
    scene.mirror({ factor: 16, zoom: 12, dpr: 1, served: 64, status: 200, jobState: 'ready' });
    scene.advance();
    scene.windowEnd = scene.point();
    const wrong = await autoAnswerFold(scene, 12.1, META);
    const right = await foldAt(scene, 12.1, 'auto', META, 1);
    expect(right.answer, 'the fold holds the SERVED 64').toBe(64);
    expect(wrong, 'the #252 variant writes Auto’s answer instead and predicts 16').toBe(16);
    expect(wrong, 'and it is WRONG against the product').not.toBe(right.answer);
  }, 60000);

  it('a native Max draw where Auto’s answer is null leaves the history untouched', async () => {
    // Ladder [1, 2] at DPR 3: at z12.8 the 1x cell is 0.51 CSS px (>= one device pixel, 0.33), so Max draws native
    // and asks factor 1; Auto's own answer there is null (the 2x cell is 1.01 CSS px, under the 2 CSS px floor), so
    // the native draw must leave the history unchanged — and the fold must agree at the following Auto steps.
    const rows = await driveSequence(
      [{ zoom: 12.8, mode: 'max' }, { zoom: 12.8, mode: 'auto' }, { zoom: 15.5, mode: 'auto' }],
      { meta: META_NARROW, dpr: 3 },
    );
    expectAgreement(rows);
    expect(rows[0].hook, 'Max z12.8 draws native 1').toBe(1);
    expect(rows[1].hook, 'Auto z12.8 has no answer, so no request').toBeNull();
    expect(rows[2].hook, 'the native draw left the history cold, so Auto z15.5 asks 2').toBe(2);
    expect(rows[2].history, 'the fold carried no history either').toEqual([null]);
  }, 60000);

  it('a computing re-read and the drawer’s readiness read are folded exactly as the product writes them', async () => {
    // A computing re-read: the product writes the history on EVERY committed response (the write precedes the
    // job_state branches), so both the computing and the ready response advance it — and the fold mirrors each.
    let seen = 0;
    const serve = (q: { factor: number }): ServeSpec => {
      seen += 1;
      return { served: q.factor, jobState: seen === 1 ? 'computing' : 'ready' };
    };
    const rows = await driveSequence([{ zoom: 12, mode: 'auto', poll: true }, { zoom: 13, mode: 'auto' }], { serve });
    expectAgreement(rows);
    expect(calls.length, 'the computing response and its re-read are both recorded').toBeGreaterThanOrEqual(3);

    // The drawer's readiness read: a SECOND loop at (fR, zR) that never writes the history. It is folded as a
    // readiness read, so the drawn walk's answer is unchanged.
    const ready = await readinessIdentity({ tierFactors: META.viz!.tier_factors as number[] });
    const readinessServe = (q: { factor: number; zoom: number }): ServeSpec =>
      (q.factor === ready.fR && q.zoom === ready.zR ? { served: ready.fR } : { served: q.factor });
    const withReadiness = await driveSequence(
      [{ zoom: 12, mode: 'auto' }, { zoom: 13, mode: 'auto' }],
      { serve: readinessServe, readiness: true },
    );
    expectAgreement(withReadiness);
    expect(calls.some((c) => c.factor === ready.fR && c.zoom === ready.zR), 'the readiness read really happened').toBe(true);
    expect(withReadiness[1].hook, 'the readiness read did not restart the drawn history').toBe(16);
  }, 60000);

  it('the history PERSISTS across a Max<->Auto switch at one zoom, and a reset-at-mode fold is REPORTED WRONG', async () => {
    // Switch walk 1: Max z12 (forced -> 16), Max z13 (asks 16, held), switch to Auto at z13 (asks 16, held).
    const walk1 = await driveSequence(
      [{ zoom: 12, mode: 'max' }, { zoom: 13, mode: 'max' }, { zoom: 13, mode: 'auto' }],
    );
    expectAgreement(walk1);
    expect(walk1.map((r) => r.hook), 'Max z12, Max z13, Auto z13').toEqual([16, 16, 16]);
    expect(walk1[2].history, 'the history carried through the switch').toEqual([16]);

    // NEGATIVE CONTROL: a fold that RESETS at the mode mark answers the COLD 8 for the Auto z13 step.
    const scene = new MirrorScene(1);
    scene.surface();
    scene.mode('max');
    scene.readZoom(12);
    scene.mirror({ factor: 16, zoom: 12, dpr: 1, served: 16, status: 200, jobState: 'ready' });
    scene.mode('max');
    scene.readZoom(13);
    scene.mirror({ factor: 16, zoom: 13, dpr: 1, served: 16, status: 200, jobState: 'ready' });
    scene.mode('auto');
    scene.advance();
    scene.windowEnd = scene.point();
    const reset = await resetAtModeFold(scene, 13, META);
    const persisted = await foldAt(scene, 13, 'auto', META, 1);
    expect(persisted.answer, 'the product persists the history across the mode change').toBe(16);
    expect(reset, 'the reset-at-mode variant answers the cold 8').toBe(8);
    expect(reset).not.toBe(persisted.answer);

    // Switch walk 2: Auto z14 (asks 8), Auto z13 (asks 8, held), switch to Max at z13 (asks 8).
    const walk2 = await driveSequence(
      [{ zoom: 14, mode: 'auto' }, { zoom: 13, mode: 'auto' }, { zoom: 13, mode: 'max' }],
    );
    expectAgreement(walk2);
    expect(walk2.map((r) => r.hook), 'Auto z14, Auto z13, Max z13').toEqual([8, 8, 8]);

    // Switch walk 3: Auto z12 (16), Max z13 (16, held), Auto z13 (16, held).
    const walk3 = await driveSequence(
      [{ zoom: 12, mode: 'auto' }, { zoom: 13, mode: 'max' }, { zoom: 13, mode: 'auto' }],
    );
    expectAgreement(walk3);
    expect(walk3.map((r) => r.hook), 'Auto z12, Max z13, Auto z13').toEqual([16, 16, 16]);
  }, 60000);
});
