// SPDX-License-Identifier: Apache-2.0

// Real-Leaflet substrate probe and first-batch control.
// These tests run in the browser lane (real Chromium, real Leaflet) because their
// propositions are about Leaflet itself: that a real `TileLayer` fires the `load`
// event when its visible tiles finish, and that handlers bound before the layer
// is added catch the first tile batch. jsdom cannot load tiles, so this file is
// a `*.browser.test.tsx` (vitest.browser.config.ts), like the pdfCapture render lane.
//
// The substrate is a locally served deterministic fixture. A tiny vite
// middleware (test/epochTileFixtures.ts) answers every `/epoch-fixture/{z}/{x}/{y}.png`
// request with a fixed 256x256 PNG. No live provider, no network egress from CI, a
// fixed viewport and a fixed zoom, so the tile count is deterministic rather than
// incidental, and the synchronisation point is the `load` event itself, never a timer.

import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import '../../../node_modules/leaflet/dist/leaflet.css';
import { MapContainer, TileLayer } from './index';
import { createTileEpoch, type TileEpochHandlers } from '../tileEpoch';
import { tilesSettledState, composeCaptureReadiness } from '../captureReady';

// ───────────────── network/config seams for the real boundary-map mount ─────────────────
// The green arm drives LocationBoundaryMap directly (the drawer's readiness source through
// the real mount): the surface resolves 'osm' (getMapLayer() default, always available),
// and the fixture plugin serves the real OSM tile path so the TileLayer loads real images.
vi.mock('../googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));
vi.mock('../../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
  };
});
import LocationBoundaryMap from '../../components/LocationBoundaryMap';
import { fetchMapsLoaderConfig } from '../googleMaps';
import type { ReadinessSubstrate } from '../captureWait';

const FIXTURE_URL = '/epoch-fixture/{z}/{x}/{y}.png';
const NOW = 1_000;
const DEADLINE = 9_999;
const EXPIRED_NOW = 10_000;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn: () => boolean, timeout = 15000, interval = 50): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await wait(interval);
  }
  return fn();
}

interface MountHandle {
  reactRoot: Root;
  cleanup: () => void;
}

/**
 * Mount a real `TileLayer` (through the repo's own `rleaflet` binding) into a fixed
 * 300x300 viewport at a fixed zoom, pointed at the local deterministic fixture.
 * `eventHandlers` is optional so the negative control can omit the `load` binding.
 */
async function mountTileLayer(handlers: TileEpochHandlers | undefined): Promise<MountHandle> {
  const container = document.createElement('div');
  container.style.width = '300px';
  container.style.height = '300px';
  container.style.position = 'fixed';
  container.style.left = '0';
  container.style.top = '0';
  document.body.appendChild(container);

  const reactRoot = createRoot(container);
  reactRoot.render(
    React.createElement(
      MapContainer,
      {
        center: [0, 0],
        zoom: 2,
        maxZoom: 18,
        style: { height: '100%', width: '100%' },
      },
      React.createElement(TileLayer, {
        url: FIXTURE_URL,
        eventHandlers: handlers as never,
      }),
    ),
  );

  const ok = await waitFor(
    () => !!container.querySelector('.leaflet-map-pane'),
  );
  if (!ok) {
    reactRoot.unmount();
    container.remove();
    throw new Error('map did not settle (no .leaflet-map-pane)');
  }

  return {
    reactRoot,
    cleanup: () => {
      reactRoot.unmount();
      container.remove();
    },
  };
}

describe('the SEAL trigger is proven against real Leaflet', () => {
  it('a real TileLayer fires `load`; the epoch becomes sealed and the tiles state composes SETTLED', async () => {
    const epoch = createTileEpoch();
    const h = await mountTileLayer(epoch.handlers);
    try {
      // The epoch must first observe real tile starts (bound before add).
      const started = await waitFor(() => epoch.snapshot().started > 0);
      expect(started, 'AC-A7/AC-A1: the first tile batch must be counted (started > 0)').toBe(true);

      // Synchronisation point is Leaflet's own `load` event, observed through the
      // epoch's sealed flag, not a fixed delay.
      const sealed = await waitFor(() => epoch.snapshot().sealed === true);
      expect(sealed, 'AC-A1: Leaflet must fire `load` and the epoch must seal on it').toBe(true);

      const snap = epoch.snapshot();
      // Expected tile count, stated explicitly: the fixed 300x300 viewport at
      // zoom 2 spans a small, deterministic number of world tiles and the fixture
      // serves every one, so the epoch counts at least one and drains all of them.
      expect(snap.started, `AC-A4-prevention: expected ≥1 tile, got ${snap.started}`).toBeGreaterThanOrEqual(1);
      // Every started tile completed, so the assumptions under test are clean.
      expect(snap.pending, 'all started tiles must drain (bound-before-add ⇒ no missed start)').toBe(0);
      expect(snap.errors, 'the local fixture must not error').toBe(0);

      // The consumer-visible consequence: sealed + tiles complete => SETTLED.
      const settled = tilesSettledState({
        started: snap.started, pending: snap.pending, errors: snap.errors,
        sealed: snap.sealed, latch: snap.latch, now: NOW, deadlineAt: DEADLINE,
      });
      expect(settled).toBe('SETTLED');
    } finally {
      h.cleanup();
    }
  }, 30000);

  it('NEGATIVE CONTROL: omitting the `load` binding leaves the epoch UNsealed (LOADING → TIMED_OUT) — RED for any build that seals on something other than load', async () => {
    // Only the three tile handlers are bound; `load` is deliberately omitted. If a (mutant)
    // build sealed on tile completion alone, this assertion would fail, proving the seal in the
    // green test above is genuinely driven by Leaflet's `load`, not by tileload.
    const epoch = createTileEpoch();
    // Rebuild handlers without the `load` member.
    const noLoad: TileEpochHandlers = {
      tileloadstart: epoch.handlers.tileloadstart,
      tileload: epoch.handlers.tileload,
      tileerror: epoch.handlers.tileerror,
      tileabort: epoch.handlers.tileabort,
      tileunload: epoch.handlers.tileunload,
      load: () => {},
    };
    const h = await mountTileLayer(noLoad);
    try {
      const started = await waitFor(() => epoch.snapshot().started > 0);
      expect(started, 'the control must actually drive tile loading').toBe(true);
      // Give Leaflet ample time to (wrongly) settle if it were going to, but the
      // epoch must not seal without the load binding.
      await wait(500);
      const snap = epoch.snapshot();
      expect(snap.sealed, 'AC-A1 negative control: sealed must stay false without the load binding').toBe(false);
      // With no seal and work pending/complete it stays LOADING, and after expiry TIMED_OUT.
      expect(tilesSettledState({
        started: snap.started, pending: snap.pending, errors: snap.errors,
        sealed: snap.sealed, latch: snap.latch, now: NOW, deadlineAt: DEADLINE,
      })).toBe('LOADING');
      expect(tilesSettledState({
        started: snap.started, pending: snap.pending, errors: snap.errors,
        sealed: snap.sealed, latch: snap.latch, now: EXPIRED_NOW, deadlineAt: DEADLINE,
      })).toBe('TIMED_OUT');
    } finally {
      h.cleanup();
    }
  }, 30000);
});

describe('handlers are bound BEFORE the layer is added', () => {
  it('the first tile batch is counted (started > 0) on a mount whose tiles load immediately', async () => {
    const epoch = createTileEpoch();
    const h = await mountTileLayer(epoch.handlers);
    try {
      const firstBatch = await waitFor(() => epoch.snapshot().started > 0);
      expect(firstBatch, 'AC-A7: with P-1 (bind before addLayer) the first batch must be counted').toBe(true);
    } finally {
      h.cleanup();
    }
  }, 30000);
});

// The binding-order witness through the real mount. If the drawer's basemapId were published
// from an effect that runs after the commit in which <TileLayer> mounts, the first batch would
// fire into no listener: started===0, sealed===false, tiles NOT_STARTED, no PDF. The identity
// gate (LocationBoundaryMap epochPending) withholds the mount until handlers that belong to the
// resolved basemap arrive, moving the bind onto the create path, so the first batch is counted
// and `load` seals it with no pan and no zoom.
describe('GREEN — the identity gate restores bind-before-add through the real boundary-map mount', () => {
  it('GREEN: a participating surface counts the first batch and seals WITHOUT any pan (started>0, pending=0, sealed, SETTLED, READY)', async () => {
    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue({
      providers: [],
      satellite: { configured: false, tile_url: null, attribution: null },
    } as never);

    const publishes: ReadinessSubstrate[] = [];
    const onReadinessSubstrate = (s: ReadinessSubstrate): void => { publishes.push(s); };

    const GEOMETRY = {
      type: 'Polygon',
      coordinates: [[[-74.11, 4.59], [-74.09, 4.59], [-74.09, 4.61], [-74.11, 4.61], [-74.11, 4.59]]],
    };

    // 1. Mount the surface with no handlers, as in the drawer's one-commit lag: the surface
    //    resolves its basemap and publishes it from an effect, one commit later than the
    //    mount the tile would otherwise be added on.
    const container = document.createElement('div');
    container.style.width = '400px';
    container.style.height = '400px';
    container.style.position = 'fixed';
    container.style.left = '0';
    container.style.top = '0';
    document.body.appendChild(container);
    const reactRoot = createRoot(container);
    reactRoot.render(
      React.createElement(LocationBoundaryMap, { geometry: GEOMETRY, onReadinessSubstrate }),
    );

    // 2. Await the honest transient: the basemap is resolved but the epoch handlers for it
    //    have not arrived yet. The gate withholds the TileLayer; it does not publish NONE.
    //    (The local waitFor returns a boolean, so capture the found publish explicitly so the
    //    basemap identity the surface published is what the epoch is keyed on.)
    let pending: ReadinessSubstrate | undefined;
    const pendingOk = await waitFor(() => {
      pending = publishes.find((s) => s.tileLayerAbsence === 'TRANSIENT_EPOCH_PENDING');
      return !!pending;
    });
    if (!pendingOk || !pending) {
      reactRoot.unmount();
      container.remove();
      throw new Error(`no TRANSIENT_EPOCH_PENDING publish; got ${JSON.stringify(publishes)}`);
    }
    const basemapId = pending.basemapId as string;

    // 3. The drawer builds the epoch on that basemapId and threads handlers + identity.
    const epoch = createTileEpoch();
    reactRoot.render(
      React.createElement(LocationBoundaryMap, {
        geometry: GEOMETRY,
        onReadinessSubstrate,
        tileHandlers: epoch.handlers as never,
        tileEpochBasemapId: basemapId,
      }),
    );

    // 4. GREEN: the tile state is asserted through the real mount.
    const started = await waitFor(() => epoch.snapshot().started > 0);
    expect(started, 'GREEN: the first batch must be counted through the real mount (started > 0)').toBe(true);
    const sealed = await waitFor(() => epoch.snapshot().sealed === true);
    expect(sealed, 'GREEN: Leaflet must fire `load` and the epoch must seal').toBe(true);

    const snap = epoch.snapshot();
    expect(snap.pending, 'GREEN: every started tile must drain (pending === 0)').toBe(0);
    expect(snap.errors, 'GREEN: the local fixture must not error').toBe(0);
    expect(tilesSettledState({
      started: snap.started, pending: snap.pending, errors: snap.errors,
      sealed: snap.sealed, latch: snap.latch, now: NOW, deadlineAt: DEADLINE,
    }), 'GREEN: sealed + drained ⇒ SETTLED').toBe('SETTLED');

    // 5. The state returned to NONE once handlers arrived; the pending state is over.
    expect(
      publishes.some((s) => s.tileLayerAbsence === 'NONE' && s.basemapId === basemapId),
      `GREEN: a NONE publish must follow the pending state; got ${JSON.stringify(publishes)}`,
    ).toBe(true);

    // 6. capture READY: SETTLED tiles + resolved basemap + analysis READY compose READY.
    expect(
      composeCaptureReadiness({ basemapResolved: true, tiles: 'SETTLED', analysis: 'READY' }).state,
      'GREEN: the readiness gate must compose READY',
    ).toBe('READY');

    reactRoot.unmount();
    container.remove();
  }, 60000);
});
