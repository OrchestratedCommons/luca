// SPDX-License-Identifier: Apache-2.0
//
// useVizgridMap: the drawn claim keeps the zoom it was served for, the forced (Max) view
// follows Auto's own history, and an empty ladder makes no request.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import { getVizCells, postVizEnsure } from '../api/endpoints';
import { ApiError } from '../api/client';
import { HYSTERESIS_ZOOM_DEFAULT, RENDER_BAND_DEFAULTS, nativeFactorOf, vizgridCellCssPx, vizgridFactorForZoom } from '../lib/renderBands';
import type { AppMeta } from '../types/results';
import {
  syntheticJobId,
  syntheticLayer,
  syntheticResponse,
} from '../test/vizgridCellsFixture';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return { ...actual, postVizEnsure: vi.fn(), getVizCells: vi.fn() };
});
import { META, latest, Harness, baseInput, tick, renderHarness, nativeResponse } from './useVizgridMap.testSupport';

beforeEach(() => {
  vi.clearAllMocks();
  latest.state = null;
  vi.useFakeTimers();
  vi.mocked(postVizEnsure).mockResolvedValue({
    job_id: syntheticJobId('ready'),
    job_state: 'ready',
  });
  vi.mocked(getVizCells).mockResolvedValue(nativeResponse());
});

afterEach(() => {
  vi.useRealTimers();
});

// The claim is stamped with the zoom (and mode) the drawn response was served for, never the
// render closure's current one.
//
// The cells on screen belong to the PREVIOUS response, which was requested at the zoom the map
// had THEN. A refresh commit, and equally the readiness loop's own commit, therefore evaluates
// the claim at the STAMPED zoom. Reading the closure's current zoom instead would restate the
// cause of a merge from a zoom the drawn cells were never measured at: Max at z13 draws a
// forced 8 (native 0.58 device px => sub_pixel), the user zooms to z14 where native IS
// drawable, and the chip would blame the request's SIZE (the envelope sentence) while the
// native request is still in flight, a cause that was not measured.
describe('the drawn claim keeps the zoom it was served for', () => {
  it('a zoom-in with native pending keeps the sub-pixel claim, and a readiness re-run cannot rewrite it', async () => {
    const nativeGate: { release: (() => void) | null } = { release: null };
    vi.mocked(getVizCells).mockImplementation(async (_l, q) => {
      // The native (factor 1) request is held in flight; every other factor — the forced 8 at z13, the readiness
      // fR=64 — answers ready at whatever was requested.
      if (q.factor === 1) {
        await new Promise<void>((resolve) => {
          nativeGate.release = resolve;
        });
      }
      return syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: [syntheticLayer({ id: 'tcl', chunks: [] })],
      });
    });

    const view = renderHarness(baseInput({ readiness: true, zoom: 13, cellDetailMode: 'max' }));
    await tick();
    // z13, DPR 1: the native cell is 0.58 device px, so MAX draws the forced 8 and the claim is the sub-pixel one.
    expect(latest.state?.servedFactor).toBe(8);
    expect(latest.state?.forcedReason).toBe('sub_pixel');

    // The user zooms to z14, where native IS drawable, with the native response still pending: the drawn cells are
    // STILL the z13 8s, so the claim stays the one those cells were measured for.
    await view.set({ zoom: 14 });
    expect(latest.state?.servedFactor).toBe(8);
    expect(latest.state?.merged).toBe(true);
    expect(latest.state?.forcedReason).toBe('sub_pixel');

    // The readiness loop's commit (here re-run by the clear signal) runs from ITS OWN render closure,
    // which now says zoom 14. The claim reads the STAMP, so the readiness poll cannot rewrite it.
    await view.set({ reloadKey: 1 });
    expect(latest.state?.forcedReason).toBe('sub_pixel');
    expect(latest.state?.servedZoom).toBe(13);

    // Native commits: the view IS native, so the claim is unmerged with no reason, stamped at the new zoom.
    nativeGate.release?.();
    await tick();
    await tick();
    expect(latest.state?.servedFactor).toBe(1);
    expect(latest.state?.servedZoom).toBe(14);
    expect(latest.state?.merged).toBe(false);
    expect(latest.state?.forcedReason).toBeNull();
  });
});

// One Auto size: the forced view follows Auto's own history, and can never draw a factor
// under one device pixel.

/** A server that serves exactly what was asked, so the recorded factor IS the request. */
function echoRequested() {
  return vi.fn(async (_l: string, q: { factor: number }) =>
    syntheticResponse({
      requested_factor: q.factor,
      served_factor: q.factor,
      job_state: 'ready',
      layers: [syntheticLayer({ id: 'tcl', chunks: [] })],
    }) as never,
  );
}

/** The factor of the newest cells request (the mount's when none was made after it). */
function lastCellsFactor(): number | null {
  const calls = vi.mocked(getVizCells).mock.calls;
  return calls.length ? calls[calls.length - 1][1].factor : null;
}

/** The factor of the newest cells request made AFTER `before`, or `null` when the zoom asked for none. */
function cellsFactorAfter(before: number): number | null {
  const calls = vi.mocked(getVizCells).mock.calls;
  return calls.length > before ? calls[calls.length - 1][1].factor : null;
}

describe('the forced view follows Auto’s history', () => {
  it('a COLD OPEN at z13/z12/z10 asks Auto’s 8/16/64, and DPR 3 z12 asks 16', async () => {
    vi.mocked(getVizCells).mockImplementation(echoRequested());
    // A cold open is the hook's initial settled zoom, so Auto's history starts empty at each of these.
    for (const [zoom, factor] of [[13, 8], [12, 16], [10, 64]] as Array<[number, number]>) {
      const view = renderHarness(baseInput({ zoom, cellDetailMode: 'max' }));
      await tick();
      expect(lastCellsFactor(), `cold open z${zoom}`).toBe(factor);
      view.unmount();
    }
    // At DPR 3 one device pixel is 0.33 CSS px and the 1x cell at z12 is 0.29 CSS px, so native cannot be drawn and
    // Max asks Auto's own 16.
    const dpr3 = renderHarness(baseInput({ zoom: 12, cellDetailMode: 'max', devicePixelRatio: 3 }));
    await tick();
    expect(lastCellsFactor(), 'DPR 3 z12').toBe(16);
    dpr3.unmount();
  }, 30000);

  it('forced follows Auto’s history', async () => {
    vi.mocked(getVizCells).mockImplementation(echoRequested());
    const ZOOMS = [14, 12.6, 13, 12, 13, 14, 13.7, 12.6];
    // The table these sequences come from, stated so they are derivable: the served ladder is
    // `META.viz.tier_factors` = [1, 8, 16, 64] (NO 2 and NO 4), the tier SWITCH is
    // `RENDER_BAND_DEFAULTS[0].cell_px` (4 CSS px) and the hysteresis hold is `HYSTERESIS_ZOOM_DEFAULT` (0.5). One
    // device pixel is 1 CSS px at DPR 1, and the mount's first zoom is the sequence's first entry.
    expect(META.viz!.tier_factors).toEqual([1, 8, 16, 64]);

    const drive = async (mode: 'max' | 'auto'): Promise<Array<number | null>> => {
      const view = renderHarness(baseInput({ zoom: ZOOMS[0], cellDetailMode: mode }));
      await tick();
      const asked: Array<number | null> = [lastCellsFactor()];
      for (const z of ZOOMS.slice(1)) {
        const before = vi.mocked(getVizCells).mock.calls.length;
        await view.set({ zoom: z });
        asked.push(cellsFactorAfter(before));
      }
      view.unmount();
      return asked;
    };

    const maxAsked = await drive('max');
    const autoAsked = await drive('auto');

    // Max draws native where its own cell clears one device pixel (z14), and Auto's answer everywhere else.
    expect(maxAsked).toEqual([1, 8, 8, 16, 16, 1, 8, 8]);
    // Chosen Auto never draws native here (z14's 1x cell is 1.17 CSS px, under the 4 CSS px switch): it holds 8.
    expect(autoAsked).toEqual([8, 8, 8, 16, 16, 8, 8, 8]);
    // The two agree at EVERY forced step; the only divergence is the native z14, which Max draws.
    for (let i = 0; i < ZOOMS.length; i++) {
      if (maxAsked[i] === 1) {
        expect(ZOOMS[i], 'Max draws native only where native is drawable').toBe(14);
      } else {
        expect(maxAsked[i], `step ${i} (z${ZOOMS[i]}): forced Max must equal chosen Auto`).toBe(autoAsked[i]);
      }
    }
  }, 30000);

  it('no Max request is ever under one device pixel, and forced Max equals chosen Auto', async () => {
    vi.mocked(getVizCells).mockImplementation(echoRequested());
    const zooms: number[] = [];
    for (let z = 16; z >= 7 - 1e-9; z -= 0.1) zooms.push(Math.round(z * 10) / 10);
    for (let z = 7 + 0.1; z <= 16 + 1e-9; z += 0.1) zooms.push(Math.round(z * 10) / 10);
    const NATIVE = nativeFactorOf(META.viz!.tier_factors)!;

    for (const dpr of [0.5, 1, 2, 3]) {
      const drive = async (mode: 'max' | 'auto'): Promise<Array<number | null>> => {
        const view = renderHarness(baseInput({ zoom: zooms[0], cellDetailMode: mode, devicePixelRatio: dpr }));
        await tick();
        const asked: Array<number | null> = [lastCellsFactor()];
        for (const z of zooms.slice(1)) {
          const before = vi.mocked(getVizCells).mock.calls.length;
          await view.set({ zoom: z });
          asked.push(cellsFactorAfter(before));
        }
        view.unmount();
        return asked;
      };
      const maxAsked = await drive('max');
      const autoAsked = await drive('auto');
      let requested = 0;
      let forcedCompared = 0;
      for (let i = 0; i < zooms.length; i++) {
        const z = zooms[i];
        const maxF = maxAsked[i];
        if (maxF != null) {
          requested += 1;
          // A request under one device pixel is a smear, not data: the forced view must never ask for one.
          expect(vizgridCellCssPx(maxF, z) * dpr, `DPR ${dpr} z${z}: Max asked factor ${maxF}`)
            .toBeGreaterThanOrEqual(1 - 1e-9);
        }
        const nativeDrawable = vizgridCellCssPx(NATIVE, z) * dpr >= 1 - 1e-9;
        if (!nativeDrawable) {
          forcedCompared += 1;
          expect(maxF, `DPR ${dpr} z${z}: forced Max must draw exactly what chosen Auto draws`).toBe(autoAsked[i]);
        }
      }
      // NON-VACUITY: the sweep produced real Max requests and really compared forced steps.
      expect(requested, `DPR ${dpr}: the sweep must produce Max requests`).toBeGreaterThan(0);
      expect(forcedCompared, `DPR ${dpr}: the sweep must compare forced steps`).toBeGreaterThan(0);
    }
  }, 180000);

  it('a 400 on a forced request shows the same failed state chosen Auto shows (no retry)', async () => {
    // The forced view asks ONE candidate, exactly as chosen Auto does. A 400 there is the SAME failed state chosen
    // Auto shows — it is never walked coarser (that ladder is native-Max's, for a native request too large).
    const asked: number[] = [];
    vi.mocked(getVizCells).mockImplementation((async (_l: string, q: { factor: number }) => {
      asked.push(q.factor);
      throw new ApiError(400, 'the bbox meets more than 16 store chunks');
    }) as never);
    const view = renderHarness(baseInput({ zoom: 12, cellDetailMode: 'max' }));
    await tick();
    // At z12 the forced view asks Auto's own 16; the refusal ends there, with no coarser candidate.
    expect(asked).toEqual([16]);
    expect(latest.state?.status).toBe('failed');
    expect(latest.state?.error).toBe(true);

    // NEGATIVE CONTROL: chosen AUTO at the same zoom behaves identically (one candidate, the same failed state).
    const askedAuto: number[] = [];
    vi.mocked(getVizCells).mockImplementation((async (_l: string, q: { factor: number }) => {
      askedAuto.push(q.factor);
      throw new ApiError(400, 'the bbox meets more than 16 store chunks');
    }) as never);
    const autoView = renderHarness(baseInput({ zoom: 12, cellDetailMode: 'auto' }));
    await tick();
    expect(askedAuto).toEqual(asked);
    expect(latest.state?.status).toBe('failed');
    expect(latest.state?.error).toBe(true);
    autoView.unmount();
    view.unmount();
  }, 30000);

  it('switching Auto to Max at forced z12 issues no request at another factor', async () => {
    vi.mocked(getVizCells).mockImplementation(echoRequested());
    const view = renderHarness(baseInput({ zoom: 12, cellDetailMode: 'auto' }));
    await tick();
    const autoAt12 = lastCellsFactor();
    expect(autoAt12).toBe(16); // z12 is under the switch for 8, so Auto asks 16

    const before = vi.mocked(getVizCells).mock.calls.length;
    await view.set({ cellDetailMode: 'max' });
    // The mode change re-runs the request (it is a request input), but at a forced zoom it asks the SAME factor.
    expect(cellsFactorAfter(before), 'a mode switch at a forced zoom changes nothing drawn').toBe(autoAt12);
  }, 30000);

  it('chosen Auto HOLDS the SERVED factor across the hysteresis window (main’s rule)', async () => {
    // A request that asked Auto's answer (chosen Auto, or forced Max) advances Auto's history with the SERVED
    // factor, not the requested one, so chosen Auto's behaviour under a server substitution is unchanged.
    vi.mocked(getVizCells).mockImplementation((async (_l: string, q: { factor: number }) =>
      syntheticResponse({
        requested_factor: q.factor,
        served_factor: 64,
        job_state: 'ready',
        layers: [syntheticLayer({ id: 'tcl', chunks: [] })],
      }) as never));
    const view = renderHarness(baseInput({ zoom: 12.6, cellDetailMode: 'auto' }));
    await tick();
    expect(lastCellsFactor(), 'the chosen Auto request at z12.6').toBe(16);

    // The NEXT zoom is INSIDE the SERVED 64's hold window, and 16 is the STATELESS answer there: only a history
    // holding the SERVED 64 answers 64. A requested-factor history (16) would answer 16 and fail this assertion.
    const statelessNext = vizgridFactorForZoom({
      zoom: 12.1,
      factors: META.viz!.tier_factors,
      current: null,
      hysteresisZoom: HYSTERESIS_ZOOM_DEFAULT,
      switchCssPx: RENDER_BAND_DEFAULTS[0].cell_px,
    });
    expect(statelessNext, 'the discriminator: the stateless answer at z12.1 is 16').toBe(16);

    const before = vi.mocked(getVizCells).mock.calls.length;
    await view.set({ zoom: 12.1 });
    expect(
      cellsFactorAfter(before),
      'the next Auto request holds the SERVED 64 across the hold window',
    ).toBe(64);
    view.unmount();
  }, 30000);

  it('a native Max draw where Auto’s answer is null leaves Auto’s history untouched', async () => {
    // When Auto's answer is null the history is left unchanged, exactly as chosen Auto leaves it (it issues no
    // request there). Ladder [1, 2] at DPR 3: at z12.8 the 1x cell is 0.51 CSS px (>= one device pixel, 0.33), so Max
    // draws native, while Auto's own answer is null (the 2x cell is 1.01 CSS px, under the 2 CSS px draw floor).
    const meta12: AppMeta = {
      ...META,
      viz: { tier_factors: [1, 2], draw_floor_css_px: 2 },
    };
    vi.mocked(getVizCells).mockImplementation(echoRequested());
    const view = renderHarness(baseInput({ zoom: 12.8, cellDetailMode: 'max', devicePixelRatio: 3 }), meta12);
    await tick();
    expect(lastCellsFactor(), 'Max at z12.8 draws native').toBe(1);

    // Switch to Auto at the same zoom: Auto's answer is null, so NO request is issued and the history is untouched.
    const before = vi.mocked(getVizCells).mock.calls.length;
    await view.set({ cellDetailMode: 'auto' });
    expect(cellsFactorAfter(before), 'Auto at z12.8 answers null (no request)').toBeNull();

    // The next Auto request is what a COLD Auto answers there: had the native draw written native (1) into the
    // history, the hysteresis window at z15.5 would hold 1 where the cold answer is 2.
    await view.set({ zoom: 15.5 });
    expect(cellsFactorAfter(before), 'the native draw left Auto’s history cold').toBe(2);
    view.unmount();
  }, 30000);
});

// An absent meta issues no request. The hook is always on (`enabled` is the caller's own
// condition), but a mount without a `MetaValueProvider` does not reach the network:
// `useMeta()` is null there, the ladder is EMPTY, and `vizgridFactorForZoom` answers null for
// an empty ladder, so the hook commits the zoom-floor state and makes NO ensure and NO cells
// request. That property keeps suites that mount without a provider hermetic.
describe('an empty ladder makes no request', () => {
  it('a null meta (no provider) settles zoom_floor with ZERO ensure and ZERO cells calls', async () => {
    // Deliberately render with NO provider at all: the real boot-window state.
    render(
      <Harness input={baseInput()} />,
    );
    await tick();
    expect(vi.mocked(postVizEnsure), 'no ensure for an empty ladder').not.toHaveBeenCalled();
    expect(vi.mocked(getVizCells), 'no cells read for an empty ladder').not.toHaveBeenCalled();
    expect(latest.state?.status).toBe('zoom_floor');
  });

  it('a meta whose ladder is empty behaves the same (an EMPTY ladder is not a crash, it is no answer)', async () => {
    const emptyMeta: AppMeta = { ...META, viz: { tier_factors: [], draw_floor_css_px: 2 } };
    renderHarness(baseInput(), emptyMeta);
    await tick();
    expect(vi.mocked(postVizEnsure)).not.toHaveBeenCalled();
    expect(vi.mocked(getVizCells)).not.toHaveBeenCalled();
    expect(latest.state?.status).toBe('zoom_floor');
  });
});

