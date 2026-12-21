// SPDX-License-Identifier: Apache-2.0
//
// The shared suite harness's own contract, proved without a served build.
//
// The product's own rule functions are injected (see `__setVizgridWireForTests` in the harness). The harness loads
// them through esbuild in the suites; under vitest, esbuild refuses to load in jsdom and its absolute-file-URL
// import does not resolve through the module runner. That is environment plumbing, not a behaviour seam: the
// injected functions are the product's (`renderBands`, `compositeGrid`, `subPixelPresence`), so the derivation is
// proved against the one declaration the product ships.
//
// Two end-to-end suites once each grew their own copy of three helpers and then disagreed:
//   * one suite selected a step's payload with a filter that named the factor the rule expected, so a product
//     that asked a different factor produced a timeout and a silent INCONCLUSIVE instead of the named failure;
//   * the expected reason was hard-coded `subPixelReason`, so a correct envelope reason failed;
//   * the cell-detail mode was read from `aria-pressed` alone, so a forced chip (Max chosen, screen forces
//     Auto) read as 'auto' and the chooser clicked a control the product makes a no-op.
//
// All three now live in `tests/e2e/vizgridWire.mjs` so the suites cannot diverge again. This file proves
// each rule with a positive control and a negative control that fails against a deliberately wrong variant: a rule
// whose only witness is the passing case has never been shown to be able to fail.

import { listRepoFiles } from '../test/repoFiles';
import { describe, expect, it } from 'vitest';
// The product's own rule functions, injected into the harness (see the header). These are the modules
// `loadVizgridWire()` bundles for the suites, so the derivation is proved against the shipped declaration.
import { RENDER_BAND_DEFAULTS, vizgridCellCssPx } from './renderBands';
import { SUB_PIXEL_PITCH_DEVICE_PX } from './subPixelPresence';
// The shared loader is a plain .mjs test helper outside `src`, loaded as source by both suites; it carries no
// declaration file, and vitest/vite resolve it from the workspace root. One line, so the `@ts-ignore` above it
// suppresses the whole statement (the repo's `*.mjs` wildcard declaration only names the i18n scripts).
// @ts-ignore -- no type declarations for a tests/e2e helper, by design (it is suite-side, not product code).
import { InconclusiveStep, SURFACE_CONTAINERS, chooseCellDetail, claimForPayload, createPayloadRecorder, createSurfaceTracker, expectedResolution, expectedStepOutcome, foldSurfaceHistory, loadVizgridWire, matchRequestSurface, preconditionNotProducedMessage, readinessIdentity, readCellDetailChoice, requireStepPayload, tierFactorsFromMeta, __setCellDetailChoiceReaderForTests, __setVizgridWireForTests } from '../../../tests/e2e/vizgridWire.mjs';
import { PRODUCT_MODULES, REPO_ROOT, read, TIER_FACTORS } from './vizgridSuiteHarness.testSupport';

__setVizgridWireForTests(PRODUCT_MODULES);

// A per-file `node` environment is NOT used: the shared `src/test/setup.ts` needs `window`, and the product's rule
// functions above are pure and run under jsdom unchanged. The bundler is simply not exercised here.

const LOADER = 'tests/e2e/vizgridWire.mjs';

function e2eFiles(): string[] {
  return listRepoFiles(REPO_ROOT, 'tests/e2e').filter((f) => f.endsWith('.mjs'));
}

const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');

// ── the fake Playwright page (the recorder only ever calls `on`/`waitForResponse`) ──────────────────────────────

interface FakeResponse {
  url: () => string;
  json: () => Promise<unknown>;
}
interface FakePage {
  on: (event: string, cb: (r: FakeResponse) => void) => void;
  emit: (url: string, json: unknown) => void;
  waitForResponse: () => Promise<void>;
}

function fakePage(): FakePage {
  const listeners: Array<(r: FakeResponse) => void> = [];
  return {
    on(event, cb) {
      if (event === 'response') listeners.push(cb);
    },
    emit(url, json) {
      for (const cb of listeners) cb({ url: () => url, json: async () => json });
    },
    waitForResponse: () => Promise.resolve(),
  };
}

const GLOBAL = (zoom: number, factor: number): string =>
  `http://host/api/lists/1/viz/cells?factor=${factor}&zoom=${zoom}&bbox=0,0,1,1`;
const globalBody = (servedFactor: number) => ({ state: 'served', served_factor: servedFactor, layers: [] });

// ── payload factories for the claim arm ────────────────────────────────────────────────────────────────────────

const globalPayload = (servedFactor: number) => ({
  kind: 'global',
  zoom: 14,
  factor: 8,
  band: null,
  agg: null,
  url: 'http://host/api/lists/1/viz/cells?factor=8&zoom=14',
  json: { state: 'served', served_factor: servedFactor, layers: [] },
});

// ── the fake cell-detail chip ──────────────────────────────────────────────────────────────────────────

interface ChipState {
  mode: 'auto' | 'max';
  zoom: number;
  forcedReason: 'sub_pixel' | 'envelope' | null;
  drawableAtZoom: number;
}

/** A minimal stand-in for the product's chip: `aria-pressed` is FALSE while forced (the product un-presses it),
 *  `aria-disabled` + `data-forced-reason` are set while forced, and a click while forced is the product's NO-OP. */
function fakeChipPage(init: Partial<ChipState> = {}) {
  const state: ChipState = { mode: 'max', zoom: 13, forcedReason: 'sub_pixel', drawableAtZoom: 14, ...init };
  const clicks: Array<{ disabled: boolean }> = [];
  const forcedNow = (): boolean =>
    state.mode === 'max' && state.forcedReason != null && state.zoom < state.drawableAtZoom;
  const chip = {
    count: async () => 1,
    getAttribute: async (name: string): Promise<string | null> => {
      if (name === 'aria-pressed') return String(state.mode === 'max' && !forcedNow());
      if (name === 'aria-disabled') return forcedNow() ? 'true' : null;
      if (name === 'data-forced-reason') return forcedNow() ? state.forcedReason : null;
      if (name === 'aria-label') return 'Cell detail · Auto resolution, 8x';
      return null;
    },
    click: async () => {
      clicks.push({ disabled: forcedNow() });
      if (forcedNow()) return; // CellDetailChip.tsx: `if (maxUnavailable) return;`
      state.mode = state.mode === 'max' ? 'auto' : 'max';
      state.forcedReason = null;
    },
  };
  const page = { locator: (_sel: string) => ({ last: () => chip }), waitForTimeout: async () => {} };
  return { page, state, clicks, chip };
}

// ── the served ladders ────────────────────────────────────────────────────────────────────────────────────────

describe('the shared harness is the ONE definition of the step helpers', () => {
  const HARNESS_HELPERS = [
    'requireStepPayload',
    'claimForPayload',
    'expectedStepOutcome',
    'createPayloadRecorder',
    'readCellDetailChoice',
    'chooseCellDetail',
  ];

  /** The helper names DEFINED in a file (a call site is not a definition, so importing and calling them is clean). */
  function definitionsIn(src: string, file: string): string[] {
    const stripped = stripComments(src);
    const out: string[] = [];
    for (const name of HARNESS_HELPERS) {
      const re = new RegExp(`\\b(?:async\\s+)?function\\s+${name}\\b|\\b(?:const|let|var)\\s+${name}\\s*=`);
      if (re.test(stripped)) out.push(`${file}: ${name}`);
    }
    return out;
  }

  it('no e2e file keeps its own copy of a harness helper', () => {
    const offenders: string[] = [];
    for (const file of e2eFiles()) {
      if (file === LOADER) continue;
      offenders.push(...definitionsIn(read(file), file));
    }
    expect(offenders, `these helpers must be defined ONLY in ${LOADER} (4b/4c import them)`).toEqual([]);

    // POSITIVE CONTROL: the loader DOES define every one of them, so the sweep is not a sweep over nothing.
    const loaderDefs = definitionsIn(read(LOADER), LOADER);
    for (const name of HARNESS_HELPERS) {
      expect(loaderDefs, `${LOADER} defines ${name}`).toContain(`${LOADER}: ${name}`);
    }

    // SYNTHETIC OFFENDER: a suite keeping its own copy is REPORTED by the same rule.
    expect(
      definitionsIn('async function requireStepPayload() {}\nconst createPayloadRecorder = () => {};', 'tests/e2e/presence-paint.e2e.mjs'),
    ).toEqual(['tests/e2e/presence-paint.e2e.mjs: requireStepPayload', 'tests/e2e/presence-paint.e2e.mjs: createPayloadRecorder']);

    // NEGATIVE CONTROL: a file that only CALLS a helper is clean.
    expect(
      definitionsIn('await requireStepPayload(payloads, name, after, { zoom });', 'tests/e2e/pdf-report-layout.e2e.mjs'),
    ).toEqual([]);
  });
});

describe('the step selector picks by watermark + zoom, never by the expected answer', () => {
  it('the selector returns a payload whose factor is NOT the factor the rule expects', async () => {
    const page = fakePage();
    const rec = createPayloadRecorder(page);
    const after = rec.mark();
    // A REGRESSED product asks factor 16 at z13; the rule at z13/DPR 1 expects 8. The selector must still return
    // the payload (the caller asserts the factor afterwards), so the regression reaches a named FAILURE rather
    // than a timeout and a silent INCONCLUSIVE.
    page.emit(GLOBAL(13, 16), globalBody(16));
    const payload = await requireStepPayload(rec, 'the regressed step', after, { zoom: 13, timeout: 20 });
    expect(payload, 'the payload the page was served IS selected').not.toBeNull();
    expect(payload.factor, 'selection ignores the expected factor; the caller asserts it afterwards').toBe(16);
    // The query values are COERCED to numbers by the recorder, so `payload.factor ===
    // rule.factor` is a numeric comparison and cannot fail on a string-vs-number mismatch.
    expect(typeof payload.zoom, 'query values are coerced to numbers').toBe('number');
    expect(typeof payload.factor).toBe('number');
    // NEGATIVE CONTROL: a selector that filtered on the rule's own factor 8 would find NOTHING here: that is the
    // defect, and it is shown to produce the wrong answer.
    const wrongSelector = await rec.waitFor({ kind: 'global', zoom: 13, factor: 8 }, { after, timeout: 20 });
    expect(wrongSelector, 'filtering on the expected factor loses the regressed payload').toBeNull();
  }, 15000);





});

describe('the expected reason is DERIVED from the rule', () => {
  it('the rule derives sub_pixel at z13 and envelope at a native z14', async () => {
    // z13 / DPR 1: native (1) is under one device pixel, so the rule serves 8 and the FORCED reason is sub_pixel.
    const subPixel = await expectedStepOutcome({
      payload: globalPayload(8),
      zoom: 13,
      mode: 'max',
      devicePixelRatio: 1,
      tierFactors: TIER_FACTORS,
    });
    expect(subPixel.state).toBe('verdict');
    expect(subPixel.served).toBe(8);
    expect(subPixel.native).toBe(1);
    expect(subPixel.merged).toBe(true);
    expect(subPixel.label).toBe('auto');
    expect(subPixel.reason, 'derived from the rule, never hard-coded').toBe('sub_pixel');
    expect(subPixel.requestFactor, 'the rule at z13 / DPR 1 asks 8').toBe(8);

    // z14 / DPR 1: native IS drawable, so a served factor of 8 is an ENVELOPE outcome — a native step whose
    // precondition was not produced, never a PASS.
    const envelope = await expectedStepOutcome({
      payload: globalPayload(8),
      zoom: 14,
      mode: 'max',
      devicePixelRatio: 1,
      tierFactors: TIER_FACTORS,
    });
    expect(envelope.state).toBe('precondition-not-produced');
    expect(envelope.served).toBe(8);
    expect(envelope.native).toBe(1);
    expect(envelope.merged).toBe(true);
    expect(envelope.reason).toBe('envelope');
    expect(envelope.counts).toEqual({ chunks: 0, cells: 0 });
    expect(preconditionNotProducedMessage('the step', envelope)).toBe(
      'PRECONDITION-NOT-PRODUCED the step - served factor 8, chunks 0, cells 0',
    );

    // NEGATIVE CONTROL: the earlier branch hard-coded `subPixelReason`. Run THAT WRONG VARIANT through the
    // SAME harness function by injecting a `resolutionClaim` that always answers `sub_pixel`, and show the derived
    // reason CHANGES - so the `envelope` assertion above is a real check, not a tautology.
    __setVizgridWireForTests({ ...PRODUCT_MODULES, resolutionClaim: () => ({ merged: true, reason: 'sub_pixel' }) });
    try {
      const hardCoded = await expectedStepOutcome({
        payload: globalPayload(8),
        zoom: 14,
        mode: 'max',
        devicePixelRatio: 1,
        tierFactors: TIER_FACTORS,
      });
      expect(hardCoded.reason, 'the wrong variant’s answer').toBe('sub_pixel');
      await expect(async () => {
        expect(hardCoded.reason).toBe('envelope');
      }).rejects.toThrow();
    } finally {
      __setVizgridWireForTests(PRODUCT_MODULES);
    }
  }, 30000);


  it('a user-chosen Auto is merged but states NO reason', async () => {
    const chosenAuto = await expectedStepOutcome({
      payload: globalPayload(8),
      zoom: 13,
      mode: 'auto',
      devicePixelRatio: 1,
      tierFactors: TIER_FACTORS,
    });
    expect(chosenAuto.merged).toBe(true);
    expect(chosenAuto.label).toBe('auto');
    expect(chosenAuto.reason, 'nothing was forced on the user').toBeNull();
    expect(chosenAuto.state).toBe('verdict');
  }, 30000);

  it('a zoom-floor rule yields a NAMED outcome, never a claim on an undefined measurement', async () => {
    // z6 / DPR 1: even the coarsest enabled factor (64) is under the 2 CSS px draw floor, so Auto's own tier rule
    // answers null - the product draws NO cells there. The outcome is named `zoom_floor`; no
    // claim is built from the absent `nativeCellCssPx`.
    const rule = await expectedResolution({ zoom: 6, devicePixelRatio: 1, tierFactors: TIER_FACTORS });
    expect(rule.resolution).toBe('zoom_floor');
    expect(rule.nativeCellCssPx, 'no measurement is invented at the zoom floor').toBeNull();

    const outcome = await expectedStepOutcome({
      payload: globalPayload(64),
      zoom: 6,
      mode: 'max',
      devicePixelRatio: 1,
      tierFactors: TIER_FACTORS,
    });
    expect(outcome.state).toBe('zoom_floor');
    expect(outcome.reason).toBe('zoom_floor');
    expect(outcome.merged, 'no claim was made, so `merged` is not a claim').toBeNull();

    // `claimForPayload` REFUSES the same rule by name rather than building a claim on undefined input.
    await expect(
      claimForPayload({ payload: globalPayload(64), zoom: 6, mode: 'max', rule, devicePixelRatio: 1 }),
    ).rejects.toThrow(/zoom_floor/);
  }, 30000);


  it('a served /api/meta without viz.tier_factors FAILS by name, never a fallback', () => {
    expect(() => tierFactorsFromMeta({ viz: {} })).toThrow(/viz\.tier_factors/);
    expect(() => tierFactorsFromMeta({})).toThrow(/viz\.tier_factors/);
    expect(tierFactorsFromMeta({ viz: { tier_factors: [1, 8, 16, 64] } })).toEqual([1, 8, 16, 64]);
  });
});

describe('the forced chip reads as the Max CHOICE, and Auto is never chosen by a disabled click', () => {
  it('a forced chip reads as the Max choice, not as the un-pressed Auto', async () => {
    const { page, chip } = fakeChipPage({ mode: 'max', zoom: 13, forcedReason: 'sub_pixel', drawableAtZoom: 14 });
    expect(await chip.getAttribute('aria-pressed'), 'the product un-presses the forced chip').toBe('false');
    expect(await chip.getAttribute('aria-disabled')).toBe('true');
    expect(await chip.getAttribute('data-forced-reason')).toBe('sub_pixel');
    expect(await readCellDetailChoice(page)).toBe('max');

    // NEGATIVE CONTROL: the earlier reading (`aria-pressed` alone) is INJECTED through the harness's own
    // test seam and run through the SAME `readCellDetailChoice`; the harness result CHANGES to 'auto', so the
    // assertion above is a real check that would fail if the reading regressed.
    __setCellDetailChoiceReaderForTests(
      async () => ((await chip.getAttribute('aria-pressed')) === 'true' ? 'max' : 'auto'),
    );
    try {
      expect(await readCellDetailChoice(page), 'the wrong variant’s answer').toBe('auto');
      await expect(async () => {
        expect(await readCellDetailChoice(page)).toBe('max');
      }).rejects.toThrow();
    } finally {
      __setCellDetailChoiceReaderForTests(null);
    }
  });

  it('choosing Auto from a forced view zooms in until the chip is enabled, then clicks ONCE', async () => {
    const { page, state, clicks } = fakeChipPage({ mode: 'max', zoom: 13, forcedReason: 'envelope', drawableAtZoom: 14 });
    const zoomIn = async () => {
      state.zoom += 1;
      return state.zoom;
    };
    expect(await readCellDetailChoice(page)).toBe('max');
    const result = await chooseCellDetail(page, 'auto', zoomIn);
    expect(state.zoom, 'Max becomes drawable by zooming in (ruling (i))').toBe(14);
    expect(result, 'the resulting zoom is RETURNED so the caller takes a new watermark/payload for it (F8)').toEqual({
      mode: 'auto',
      zoomed: true,
      zoom: 14,
    });
    expect(clicks, 'exactly one click, and never on the disabled chip').toEqual([{ disabled: false }]);
    expect(state.mode).toBe('auto');

    // NEGATIVE CONTROL: a fake page whose chip IGNORES the click (the wrong product variant) is run through the
    // SAME `chooseCellDetail`; the harness RE-READS the choice and REFUSES by name instead of reporting success.
    const ignoring = fakeChipPage({ mode: 'max', zoom: 14, forcedReason: null, drawableAtZoom: 14 });
    ignoring.chip.click = async () => {
      ignoring.clicks.push({ disabled: false }); // the click is accepted and then ignored: the mode is unchanged
    };
    await expect(chooseCellDetail(ignoring.page, 'auto')).rejects.toThrow(/still reads 'max'/);
  });

  it('choosing Max while the forced chip is already the Max choice is a no-op', async () => {
    const { page, clicks } = fakeChipPage({ mode: 'max', zoom: 13, forcedReason: 'sub_pixel', drawableAtZoom: 14 });
    const result = await chooseCellDetail(page, 'max');
    expect(result, 'no click and no zoom were needed').toEqual({ mode: 'max', zoomed: false, zoom: null });
    expect(clicks).toEqual([]);
  });

  it('choosing Auto from a forced view with no zoomIn refuses by name, never a disabled click', async () => {
    const { page, clicks } = fakeChipPage({ mode: 'max', zoom: 13, forcedReason: 'sub_pixel', drawableAtZoom: 14 });
    await expect(chooseCellDetail(page, 'auto')).rejects.toThrow(/no zoomIn/);
    expect(clicks).toEqual([]);
  });

  it('an enabled Max chip is clicked directly when Auto is chosen', async () => {
    const { page, state, clicks } = fakeChipPage({ mode: 'max', zoom: 14, forcedReason: null, drawableAtZoom: 14 });
    await chooseCellDetail(page, 'auto');
    expect(clicks).toEqual([{ disabled: false }]);
    expect(state.mode).toBe('auto');
    expect(await readCellDetailChoice(page)).toBe('auto');
  });
});

// ══════════════════════════════════════════════════════════════════════════════════════════════════════════════
// One Auto size: the harness derives the forced factor from Auto's own tier rule (the
// served switch, cold), never from a second, stateless "finest factor clearing one device pixel" walk.
// ══════════════════════════════════════════════════════════════════════════════════════════════════════════════

/** The deleted size rule, written inline under another name so a repo-wide search for its name does not match
 *  this file: the finest enabled factor whose cell clears ONE DEVICE PIXEL at a given DPR, stateless. */
function statelessOneDevicePixelWalk({
  zoom,
  factors,
  devicePixelRatio,
}: {
  zoom: number;
  factors: readonly number[];
  devicePixelRatio: number;
}): number | null {
  const floorCssPx = SUB_PIXEL_PITCH_DEVICE_PX / devicePixelRatio;
  for (const f of [...factors].sort((a, b) => a - b)) {
    if (vizgridCellCssPx(f, zoom) >= floorCssPx) return f;
  }
  return null;
}

/** The loader's OWN exported names, read from its source (a declaration census, not a call site). */
function exportedNames(src: string): string[] {
  const stripped = stripComments(src);
  const names: string[] = [];
  for (const m of stripped.matchAll(/^export\s+(?:async\s+)?(?:function|class)\s+(\w+)/gm)) names.push(m[1]);
  for (const m of stripped.matchAll(/^export\s+(?:const|let|var)\s+(\w+)/gm)) names.push(m[1]);
  return names.sort();
}

describe('the harness derives the forced factor from Auto’s own tier rule', () => {
  it('z13 DPR 1 is 8 sub_pixel, z14 DPR 1 is native 1, z12 DPR 3 is 16 sub_pixel, z8 and z6 are zoom_floor', async () => {
    // The switch is the product's own declaration: a literal here would keep passing on a stale value.
    const SWITCH = RENDER_BAND_DEFAULTS[0].cell_px;

    const z13 = await expectedResolution({ zoom: 13, devicePixelRatio: 1, tierFactors: TIER_FACTORS, switchCssPx: SWITCH });
    expect(z13.resolution).toBe('merged');
    expect(z13.factor).toBe(8);
    expect(z13.reason).toBe('sub_pixel');

    const z14 = await expectedResolution({ zoom: 14, devicePixelRatio: 1, tierFactors: TIER_FACTORS, switchCssPx: SWITCH });
    expect(z14.resolution).toBe('native');
    expect(z14.factor).toBe(1);

    // At DPR 3 the 1x cell at z12 is 0.29 CSS px < 0.33 (one device pixel), so native is NOT drawable and Auto's
    // cold answer (16) is what Max draws there.
    const z12dpr3 = await expectedResolution({ zoom: 12, devicePixelRatio: 3, tierFactors: TIER_FACTORS, switchCssPx: SWITCH });
    expect(z12dpr3.resolution).toBe('merged');
    expect(z12dpr3.factor).toBe(16);
    expect(z12dpr3.reason).toBe('sub_pixel');

    for (const zoom of [8, 6]) {
      const floor = await expectedResolution({ zoom, devicePixelRatio: 1, tierFactors: TIER_FACTORS, switchCssPx: SWITCH });
      expect(floor.resolution, `z${zoom}`).toBe('zoom_floor');
      expect(floor.factor, `z${zoom}`).toBeNull();
    }
  }, 30000);

  it('the deleted stateless one-device-pixel walk is REPORTED WRONG where it disagrees', async () => {
    const SWITCH = RENDER_BAND_DEFAULTS[0].cell_px;
    const correct12 = await expectedResolution({ zoom: 12, devicePixelRatio: 3, tierFactors: TIER_FACTORS, switchCssPx: SWITCH });
    const correct8 = await expectedResolution({ zoom: 8, devicePixelRatio: 1, tierFactors: TIER_FACTORS, switchCssPx: SWITCH });
    expect(correct12.factor, 'the rule at z12 / DPR 3').toBe(16);
    expect(correct8.resolution, 'the rule at z8 / DPR 1').toBe('zoom_floor');

    // The wrong variant is INJECTED through the harness's own seam, bound to each step's DPR (the walk's only
    // input the product's tier rule does not take), and run through the SAME `expectedResolution`.
    for (const [zoom, dpr, wrongAnswer] of [[12, 3, 8], [8, 1, 64]] as Array<[number, number, number]>) {
      __setVizgridWireForTests({
        ...PRODUCT_MODULES,
        vizgridFactorForZoom: ({ zoom: z, factors }: { zoom: number; factors: readonly number[] }) =>
          statelessOneDevicePixelWalk({ zoom: z, factors, devicePixelRatio: dpr }),
      });
      try {
        const wrong = await expectedResolution({ zoom, devicePixelRatio: dpr, tierFactors: TIER_FACTORS, switchCssPx: SWITCH });
        expect(wrong.factor, `the injected walk's answer at z${zoom} / DPR ${dpr}`).toBe(wrongAnswer);
        expect(wrong.factor, `the injected walk must DISAGREE with the rule at z${zoom} / DPR ${dpr}`).not.toBe(
          zoom === 12 ? correct12.factor : correct8.factor,
        );
      } finally {
        __setVizgridWireForTests(PRODUCT_MODULES);
      }
    }
  }, 30000);

  it('the loader exports exactly the reviewed set of names', () => {
    // The title and the message name the REVIEWED SET, not "no new function" /
    // "same set as on main": the loader adds three functions on purpose (`createSurfaceTracker`,
    // `foldSurfaceHistory`, `readinessIdentity`) plus `SURFACE_CONTAINERS` and
    // `matchRequestSurface`, and the message must say so rather than claim nothing changed.
    // `legacyClaimFor` is not in the set: it belonged to the retired `/grid` route.
    const BASELINE = [
      'CELL_DETAIL_CHIP_SELECTOR', 'GRID_PAYLOAD_RE', 'InconclusiveStep', 'SURFACE_CONTAINERS',
      '__setCellDetailChoiceReaderForTests', '__setVizgridWireForTests', 'cellDetailChip', 'chooseCellDetail',
      'claimForPayload', 'createPayloadRecorder', 'createSurfaceTracker', 'expectedResolution', 'expectedStepOutcome',
      'foldSurfaceHistory', 'isCellDetailForced', 'loadVizgridWire', 'matchRequestSurface',
      'payloadCounts', 'positiveCellBounds', 'preconditionNotProducedMessage', 'readCellDetailChoice',
      'readinessIdentity', 'requireStepPayload', 'resolutionCopy', 'servedCellWidthDeg', 'servedFactor',
      'servedFactorLabel', 'servedPitchDevicePx', 'tierFactorsFromMeta',
    ].sort();
    expect(exportedNames(read(LOADER)), 'the loader exports the reviewed set of names (carrier S + revision 1)').toEqual(BASELINE);
  });
});
