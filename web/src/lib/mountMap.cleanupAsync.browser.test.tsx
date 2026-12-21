// SPDX-License-Identifier: Apache-2.0
//
// `cleanup()` is asynchronous: teardown is deferred past a bare call, and awaiting the call
// completes it. The test observes BEHAVIOUR, so it fails on the class of defect rather than on
// a type annotation:
//
//   * PHASE 1(a) — a BARE un-awaited cleanup() leaves the container mounted at call-return
//     (teardown is deferred past the test body). This goes RED if cleanup is made synchronous
//     (a sync teardown detaches immediately) or eagerly-completing.
//   * PHASE 1(b) — cleanup() returns a Promise. A synchronous `() => void` returns
//     undefined and goes RED here.
//   * PHASE 2 — AWAITING the same call completes teardown. Removing the `await` at the call
//     site (reverting to the bare pattern) goes RED here.
//
// Which single edit turns this test red:
//   (1) delete the `await` at the cleanup call site (revert to bare `h.cleanup()`) → PHASE 2
//       fails — the un-awaited-call-site class.
//   (2) revert `cleanup` to a synchronous `() => void` → PHASE 1(a) AND 1(b) fail — the
//       async-contract class.
//
// Boundary: a single runtime test cannot observe the call sites in OTHER test files. Those are
// enforced by the shared `MapHandle.cleanup: () => Promise<void>` type (a bare call is a
// floating promise — a compile-time class violation). This test proves the class is
// behaviourally observable and defines the contract the shared type names.
//
// The mount's `opts.opacity` writes through setLayerOpacity to localStorage. cleanup() reverts
// exactly the opacity ids IT wrote, so a later test that does not clear the pref cannot
// inherit the previous mount's value (order-dependent outcomes). The second `it` block below
// is the regression guard for that reversion.
import { describe, it, expect } from 'vitest';
import React from 'react';
import '../../node_modules/leaflet/dist/leaflet.css';
import * as L from 'leaflet';
import MapLayers from '../components/MapLayers';
import { MetaValueProvider } from '../lib/meta';
import type { AppMeta } from '../types/results';
import { mountMap, MapProbe } from './compositeGrid.browserTestHelpers';
import { getLayerOpacities } from './prefs';
import './i18n';

const DW = 0.0001;
const LAT0 = 4.6;
const LON0 = -74.1;
const COLS = 16;
const ROWS = 8;
const CENTER: [number, number] = [LAT0 + (ROWS * DW) / 2, LON0 + (COLS * DW) / 2];
const META: AppMeta = {
  loss_years: [], driver_keys: [], driver_labels: {}, none_floor_ha: 0,
  mixed_threshold: 0, show_eudr_badge: false, units: {},
};

function render(onMap: (m: L.Map) => void) {
  return React.createElement(MetaValueProvider, { value: META, children: React.createElement(React.Fragment, null,
    React.createElement(MapProbe, { onMap }),
    React.createElement(MapLayers, { surface: 'location', parityState: 'post2020_w2_validated', initialLayerVisibility: { 'pixel-jrc': true } }),
  ) });
}

describe('the committed RED witness: bare un-awaited cleanup defers teardown, awaited cleanup completes it', () => {
  it('the un-awaited cleanup problem is observable: a bare un-awaited cleanup() leaves the container mounted; the awaited pattern completes teardown', async () => {
    localStorage.clear();
    const h = await mountMap(CENTER, 13, render);

    // The defect class, reproduced at THIS call site: a bare, un-awaited cleanup().
    // Real call sites await it; this test keeps the class observable in-suite.
    const cleanupPromise = h.cleanup();

    // PHASE 1(a) — at call-return, the moment a bare un-awaited caller proceeds to
    // its next test, the container/Leaflet map/React root are STILL ALIVE. The consequence is
    // cross-test interference and unhandled rejections blamed on later tests. A synchronous or
    // eagerly-completing teardown goes RED here.
    expect(
      h.container.parentNode,
      'CM-1: a bare un-awaited cleanup() must leave the container mounted at call-return (teardown is deferred — the defect class)',
    ).not.toBeNull();
    // PHASE 1(b) — cleanup must be a genuine Promise; a sync `() => void` returns
    // undefined (and would have detached the container already, failing 1(a)).
    expect(
      cleanupPromise,
      'CM-1: cleanup() must return a Promise — the async teardown contract',
    ).toBeInstanceOf(Promise);

    // PHASE 2 — the fixed pattern: AWAITING the same call completes teardown, so
    // the next test cannot mount while this map/container/root is still alive.
    // Deleting this `await` (reverting to the bare pattern) turns the test RED.
    await cleanupPromise;
    expect(
      h.container.parentNode,
      'CM-1: awaiting cleanup() completes teardown — the container is detached before the caller proceeds',
    ).toBeNull();
  }, 60000);
});

describe('mountMap.cleanup() reverts the opacity pref it wrote (order-independence)', () => {
  it('after an awaited cleanup, the mount does not leak its opts.opacity pref to a later test', async () => {
    localStorage.clear();
    const h = await mountMap(CENTER, 13, render, { opacity: { 'pixel-jrc': 0.05 } });

    // While the mount is up, the pref is live (MapLayers read it at init) — prove
    // this test is actually exercising the written pref, not asserting a no-op.
    expect(getLayerOpacities()['pixel-jrc'], 'CM-2: the mount must have written its opacity pref').toBe(0.05);

    await h.cleanup();

    // The fix: cleanup() reverts exactly the ids the mount wrote, so a later test
    // that does not clear the pref cannot inherit this value. Order-independent.
    expect(
      getLayerOpacities()['pixel-jrc'],
      'CM-2: cleanup() must revert the opacity pref this mount wrote — no inheritance across tests',
    ).toBeUndefined();
  }, 60000);
});
