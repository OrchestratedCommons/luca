// SPDX-License-Identifier: Apache-2.0
//
// The suite payload recorder's own contract, proved without a served build.
//
// The recorder (`tests/e2e/vizgridWire.mjs`) decides which payload a suite step derives its
// expectation from, and its failure mode is silent: an entry recorded by a previous step (the MAX
// z13 payload, when the AUTO z13 step asks) would be read as "the payload the page used", and the
// step would then check the product against the wrong mode. A served build is not needed to prove
// the recorder's own rule, so this test drives it with fake Playwright request/response objects: a
// payload recorded before the step's watermark is not returned, a same-zoom payload of a different
// mode is not returned, and a global-route request with no `zoom` refuses by name instead of
// silently never matching.

import { describe, expect, it } from 'vitest';
// The shared loader is a plain .mjs test helper OUTSIDE `src`, loaded as source by both suites; it carries no
// declaration file, and vitest/vite resolve it from the workspace root.
// @ts-ignore -- no type declarations for a tests/e2e helper, by design (it is suite-side, not product code).
import { createPayloadRecorder, InconclusiveStep } from '../../../tests/e2e/vizgridWire.mjs';

const GLOBAL = (zoom: number, factor: number): string =>
  `http://host/api/lists/1/viz/cells?factor=${factor}&zoom=${zoom}&bbox=0,0,1,1`;
const GLOBAL_NO_ZOOM = 'http://host/api/lists/1/viz/cells?factor=1&bbox=0,0,1,1';

/** The recorder's public shape, as the suites use it (the .mjs helper carries no declaration file). */
interface RecordedEntry {
  seq: number;
  kind: string;
  zoom: number | null;
  factor: number | null;
  band: number | null;
  agg: number | null;
  url: string;
}
interface Filter {
  zoom?: number | null;
  factor?: number | null;
  band?: number | null;
  agg?: number | null;
}
interface Recorder {
  entries: RecordedEntry[];
  mark: () => number;
  clear: () => void;
  newest: (filter?: Filter, opts?: { after?: number }) => Promise<RecordedEntry | null>;
  waitFor: (filter?: Filter, opts?: { after?: number; timeout?: number }) => Promise<RecordedEntry | null>;
}

interface FakeResponse {
  url: () => string;
  json: () => Promise<unknown>;
}

/** A minimal stand-in for Playwright's `page`: responses are pushed by the test, never waited for. */
function fakePage() {
  const listeners: Array<(r: FakeResponse) => void> = [];
  return {
    on(event: string, cb: (r: FakeResponse) => void): void {
      if (event === 'response') listeners.push(cb);
    },
    emit(url: string, json: unknown): void {
      for (const cb of listeners) cb({ url: () => url, json: async () => json });
    },
    waitForResponse: (): Promise<void> => Promise.resolve(),
  };
}

const globalBody = (servedFactor: number) => ({ state: 'served', served_factor: servedFactor, layers: [] });
const recorder = (page: ReturnType<typeof fakePage>): Recorder => createPayloadRecorder(page) as Recorder;

describe('the payload recorder ties a payload to the step that asked for it', () => {
  it('a payload recorded before the watermark is not returned; a different mode at the same zoom is not returned', async () => {
    const page = fakePage();
    const rec = recorder(page);
    // The recorder's own API contract, asserted first: without `mark()` the step has no watermark, and the old
    // signature (`waitFor(zoom, timeout)`) would spin on a non-numeric deadline rather than fail. Failing here is
    // the honest red on a tree that lacks the capability.
    expect(typeof rec.mark, 'the recorder exposes mark()').toBe('function');
    // the MAX z13 step: the page was served factor 8.
    page.emit(GLOBAL(13, 8), globalBody(8));
    // the AUTO z13 step takes its watermark before its own mode change...
    const after = rec.mark();
    // ... and until that step's own request lands, the MAX payload is the newest thing recorded. It must not be
    // returned as "the payload the page used": the query cannot tell the two apart (both ask factor 8 at z13 at
    // DPR 1), so the watermark is the only discriminator.
    expect(await rec.waitFor({ zoom: 13 }, { after, timeout: 20 })).toBeNull();
    // the AUTO step's own request lands; now it is the payload the page used for that step.
    page.emit(GLOBAL(13, 8), globalBody(8));
    const own = await rec.waitFor({ zoom: 13 }, { after, timeout: 20 });
    expect(own, 'the payload recorded after the watermark is the step’s own').not.toBeNull();
    expect(own?.seq).toBe(rec.entries[1].seq);

    // (c) a same-zoom payload of a different mode (the global wire's requested `factor`) is not returned.
    const modes = fakePage();
    const modeRec = recorder(modes);
    modes.emit(GLOBAL(13, 8), globalBody(8));
    const afterMode = modeRec.mark();
    modes.emit(GLOBAL(13, 1), globalBody(1));
    expect(await modeRec.waitFor({ zoom: 13, factor: 8 }, { after: afterMode, timeout: 20 })).toBeNull();
    const native = await modeRec.waitFor({ zoom: 13, factor: 1 }, { after: afterMode, timeout: 20 });
    expect(native?.factor, 'the matching-mode payload is returned').toBe(1);
  }, 15000);

  it('a viz/cells request with no zoom REFUSES by name instead of never matching', async () => {
    const page = fakePage();
    const rec = recorder(page);
    expect(typeof rec.mark, 'the recorder exposes mark()').toBe('function');
    page.emit(GLOBAL_NO_ZOOM, globalBody(1));
    const refusal: unknown = await rec.waitFor({ zoom: 13 }, { timeout: 20 }).then(
      () => null,
      (err: unknown) => err,
    );
    expect(refusal, 'the recorder must refuse a zoom-less global request').toBeInstanceOf(InconclusiveStep);
    expect(String((refusal as Error).message)).toContain('without `zoom` cannot be tied to the step');
    // and the refusal is the same no-verdict class the suites catch, so the step prints INCONCLUSIVE (exit 2).
    expect(String((refusal as Error).message)).toContain('viz/cells');
  }, 15000);

  it('the watermark advances: after reading a payload, the next step excludes it', async () => {
    const page = fakePage();
    const rec = recorder(page);
    expect(typeof rec.mark, 'the recorder exposes mark()').toBe('function');
    page.emit(GLOBAL(13, 8), globalBody(8)); // step 1
    const step1 = await rec.waitFor({ zoom: 13 }, { timeout: 20 });
    expect(step1).not.toBeNull();
    // step 2 takes its watermark past step 1's payload; step 1's payload can never answer it again.
    const after = rec.mark();
    expect(await rec.waitFor({ zoom: 13 }, { after, timeout: 20 })).toBeNull();
    page.emit(GLOBAL(13, 8), globalBody(8)); // step 2's own request lands
    const step2 = await rec.waitFor({ zoom: 13 }, { after, timeout: 20 });
    expect(step2?.seq).toBeGreaterThan(step1?.seq ?? 0);
  }, 15000);
});
