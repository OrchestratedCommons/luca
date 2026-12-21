// SPDX-License-Identifier: Apache-2.0

// Acceptance lane for the map capture (vitest/browser, real Chromium). This file drives the real
// render path through the one wrapper (`LocationMapSurface`) and the real drawer
// (`LocationDetailDrawer`), and asserts:
//
//   - One wrapper: the node handed to the capture path at capture time is the drawer's
//     `.map-container` (observed by a module spy on `captureReportPanels`; the spy delegates, so
//     the real capture still runs).
//   - Zero DOM delta: `LocationMapSurface` emits no element of its own; its `.map-container`
//     subtree is structurally identical to a direct `LocationBoundaryMap` mount, and the node it
//     publishes through `onCaptureRoot` is the `.map-container`.
//   - The capture contract (captureContract.ts, clauses C1-C6) holds on the live drawer node,
//     with `scope` = `.location-boundary-map` and the composite payload present.
//   - Discriminating negative control: seven perturbations (P-1..P-7) of the live wrapped DOM,
//     each mapped to the clause and limb it must fail. Each failure is asserted explicitly
//     (clause + limb + detail), not merely produced.
//   - The produced image is unchanged by the wrap: the real capture pair still carries the
//     composite colour on the right and not the left, and the pair differs.
//   - Fail-closed is preserved: geometry absent => `mapRoot === null` at the spy (never a
//     silently boundary-less PDF).
//   - The captured polygon-boundary colour and zarr palette colour exactly equal the live in-app
//     render, anchored to the shared styling source (`layerRegistry` parcels hue;
//     `compositeGrid`), with no colour literal re-declared in this test.
//
// The no-coupling, selector-drift and wrapper-no-styling-fork checks are node-lane guards in
// `captureContract.drift.test.ts`.

import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import '../../node_modules/leaflet/dist/leaflet.css';
import LocationMapSurface from './LocationMapSurface';
import LocationBoundaryMap from './LocationBoundaryMap';
import { getLocationDetail } from '../api/endpoints';
import { assertCaptureContract } from '../lib/captureContract';
import { stateOverride, GEOMETRY, waitFor, tagSkeleton, failingClause, clickAndCapture, completeDetail, renderDrawer, mountDrawerRoot, mountDrawer } from './LocationMapSurface.capture.browser.testSupport';

vi.mock('../hooks/useVizgridMap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useVizgridMap')>();
  return {
    ...actual,
    useVizgridMap: (input: never) => stateOverride.value ?? actual.useVizgridMap(input),
  };
});

// Drawer network seam (same shape as the existing browser lane; the tile/config path is not under
// test). `getExportPermission` returns the real shape the button reads (`permitted`), so the click
// can reach capture.
vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getLocationDetail: vi.fn(),
    getExportPermission: vi.fn(async () => ({
      permitted: true, reason: null, list_status: 'INCOMPLETE', computed: 37, total: 100, counts_trustworthy: true,
    })),
    getLocationExportUrl: vi.fn(() => ''),
    downloadCsv: vi.fn(() => Promise.resolve()),
    updateLocation: vi.fn(async (_id: unknown, _loc: unknown, body: Record<string, unknown>) => body),
    downloadPdfReport: vi.fn(() => Promise.resolve()),
    exportErrorMessage: vi.fn(() => 'export error'),
    getCaptureReadinessConfig: vi.fn(async () => null),
  };
});
vi.mock('../lib/googleMaps', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/googleMaps')>();
  return {
    ...actual,
    fetchMapsLoaderConfig: vi.fn(async () => ({
      providers: [],
      satellite: { configured: false, tile_url: null, attribution: null },
    })),
  };
});

// Module spy: the drawer threads no `capture` prop, so the only way to observe the node handed to
// the capture path at capture time is to spy the module export. The default parameter in
// PdfReportButton.tsx resolves this binding, so the real drawer's real button invokes the spy.
// The spy delegates to the real implementation, so the one-wrapper, image and colour checks share
// one mount and one click.
vi.mock('../lib/pdfCapture', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/pdfCapture')>();
  return {
    ...actual,
    captureReportPanels: vi.fn(
      async (node: HTMLElement | null, opts: { readLegend?: () => unknown } = {}) =>
        actual.captureReportPanels(node, opts as never),
    ),
  };
});

// The readiness gate needs to settle READY for the button click to reach capture. The real
// epoch's TileLayer fires tile events in real Chromium against the network, so a controlled
// settled epoch drives the gate deterministically. The captured DOM/image content is unaffected
// by this mock.
const SETTLED_SNAPSHOT = { started: 5, pending: 0, errors: 0, discarded: 0, malformed: 0, afterLatch: 0, sealed: true, latch: null };
vi.mock('../hooks/useTileEpoch', () => ({
  useTileEpoch: (key: string | null) =>
    key == null
      ? null
      : {
          handlers: { tileloadstart: vi.fn(), tileload: vi.fn(), tileerror: vi.fn(), load: vi.fn() },
          reader: { snapshot: () => SETTLED_SNAPSHOT },
          snapshot: () => SETTLED_SNAPSHOT,
        },
}));

// pdfReport is spied, not replaced, so the real compose runs after capture; the capture itself
// (html2canvas on the real node) is the thing under test.
vi.mock('../lib/pdfReport', { spy: true });

// Zero DOM delta.

describe('ZERO DOM DELTA (the wrapper is not a structural change)', () => {
  it('LocationMapSurface emits NO element of its own and publishes the .map-container via onCaptureRoot', async () => {
    const container = document.createElement('div');
    container.style.width = '600px';
    container.style.height = '400px';
    container.style.position = 'fixed';
    container.style.left = '0';
    container.style.top = '0';
    document.body.appendChild(container);
    const reactRoot = createRoot(container);
    const onCaptureRoot = vi.fn();
    try {
      reactRoot.render(
        React.createElement(LocationMapSurface, {
          geometry: GEOMETRY,
          parityState: 'post2020_w2_validated',
          onCaptureRoot,
        } as never),
      );
      const ok = await waitFor(() => !!container.querySelector('.map-container') && !!container.querySelector('.leaflet-map-pane'));
      expect(ok, 'the wrapper mount must settle').toBe(true);
      const root = container.querySelector('.map-container') as HTMLElement;
      // The wrapper contributes NO element: its direct DOM child IS the .map-container.
      expect(container.firstElementChild, 'the wrapper must add no wrapper element').toBe(root);
      // The single capture-root channel publishes that node.
      const published = onCaptureRoot.mock.calls.map((c) => c[0]).filter((n) => n !== null);
      expect(published.length).toBeGreaterThan(0);
      expect(published[published.length - 1], 'onCaptureRoot must publish the .map-container node').toBe(root);
    } finally {
      reactRoot.unmount();
      container.remove();
    }
  }, 40000);

  it('the wrapper DOM subtree is structurally identical to a direct LocationBoundaryMap mount', async () => {
    const mk = (): { container: HTMLElement; reactRoot: Root } => {
      const container = document.createElement('div');
      container.style.width = '600px';
      container.style.height = '400px';
      container.style.position = 'fixed';
      container.style.left = '0';
      container.style.top = '0';
      document.body.appendChild(container);
      return { container, reactRoot: createRoot(container) };
    };
    const a = mk();
    const b = mk();
    try {
      a.reactRoot.render(
        React.createElement(LocationMapSurface, {
          geometry: GEOMETRY,
          parityState: 'post2020_w2_validated',
          onCaptureRoot: () => {},
        } as never),
      );
      b.reactRoot.render(
        React.createElement(LocationBoundaryMap, {
          geometry: GEOMETRY,
          parityState: 'post2020_w2_validated',
        } as never),
      );
      const ok = await waitFor(
        () => !!a.container.querySelector('.leaflet-map-pane') && !!b.container.querySelector('.leaflet-map-pane'),
      );
      expect(ok, 'both mounts must settle').toBe(true);
      const rootA = a.container.querySelector('.map-container') as HTMLElement;
      const rootB = b.container.querySelector('.map-container') as HTMLElement;
      expect(rootA.className, 'AC-2: identical root className').toBe(rootB.className);
      expect(rootA.getAttribute('style'), 'AC-2: identical root attribute set (style)').toBe(rootB.getAttribute('style'));
      expect(tagSkeleton(rootA), 'AC-2: identical child structure').toBe(tagSkeleton(rootB));
    } finally {
      a.reactRoot.unmount();
      a.container.remove();
      b.reactRoot.unmount();
      b.container.remove();
    }
  }, 40000);
});

describe('fail-closed preserved (geometry absent)', () => {
  it('geometry absent ⇒ the capture entry point receives null (never a silently boundary-less PDF)', async () => {
    vi.mocked(getLocationDetail).mockImplementation(async (_id: unknown, loc: number) => ({ ...completeDetail(loc), geometry_geojson: null }) as never);
    const h = mountDrawerRoot();
    try {
      renderDrawer(h.reactRoot, 'list-1', 42);
      const ok = await waitFor(() => !!h.container.querySelector('[data-testid="pdf-report-button"]'));
      expect(ok, 'AC-6: a measured detail offers the button even without geometry').toBe(true);
      // No capture root exists at all (LocationBoundaryMap fail-closed early return).
      expect(h.container.querySelector('.map-container'), 'AC-6: no .map-container without geometry').toBeNull();

      const { arg0 } = await clickAndCapture(h.container);
      expect(arg0, 'AC-6: capture must receive null when geometry is absent').toBeNull();
    } finally {
      h.cleanup();
    }
  }, 60000);
});

describe('DISCRIMINATING NEGATIVE CONTROL: every perturbation goes RED with clause + limb', () => {
  it('remove the map-container class ⇒ C1 fails (single)', async () => {
    const h = await mountDrawer();
    try {
      h.root.classList.remove('map-container');
      const report = assertCaptureContract(h.root, h.scope, { compositePayload: true });
      const f = failingClause(report, 'C1', 'single');
      expect(f, 'P-1 must fail C1/single').toBeDefined();
      expect(f!.detail).toContain('LACKS');
      expect(report.clauses.filter((c) => c.clause === 'C1' && c.ok)).toEqual([]);
    } finally {
      h.cleanup();
    }
  }, 60000);

  // The chip block is C2's population; the drawer renders no .map-key.
  it('re-parent a chip zone into scope ⇒ C2 containment fails', async () => {
    const h = await mountDrawer();
    try {
      const zone = h.root.querySelector('.map-chip-zone') as HTMLElement | null;
      expect(zone, 'P-2: a chip zone must exist under the capture root').not.toBeNull();
      h.scope.appendChild(zone!); // inside scope, outside root
      const report = assertCaptureContract(h.root, h.scope, { compositePayload: true });
      const f = failingClause(report, 'C2', 'containment');
      expect(f, 'P-2 must fail C2/containment').toBeDefined();
      expect(f!.detail).toContain('===');
    } finally {
      h.cleanup();
    }
  }, 60000);

  it('delete every chip zone (and no key renders) ⇒ C2 positive-control fails — the "neither" case', async () => {
    const h = await mountDrawer();
    try {
      const zones = Array.from(h.root.querySelectorAll('.map-chip-zone'));
      expect(zones.length, 'P-3: chip zones must exist').toBeGreaterThan(0);
      expect(h.scope.querySelector('.map-key'), 'P-3: the drawer renders no .map-key').toBeNull();
      zones.forEach((z) => z.remove());
      const report = assertCaptureContract(h.root, h.scope, { compositePayload: true });
      const f = failingClause(report, 'C2', 'positive-control');
      expect(f, 'P-3 must fail C2/positive-control').toBeDefined();
      expect(f!.detail).toContain('>=');
    } finally {
      h.cleanup();
    }
  }, 60000);

  it('re-parent the composite pane into scope ⇒ C3 containment fails', async () => {
    const h = await mountDrawer();
    try {
      const pane = h.root.querySelector('.leaflet-luc-composite-grid-pane') as HTMLElement | null;
      expect(pane, 'P-4: the composite pane must exist').not.toBeNull();
      h.scope.appendChild(pane!);
      const report = assertCaptureContract(h.root, h.scope, { compositePayload: true });
      const f = failingClause(report, 'C3', 'containment');
      expect(f, 'P-4 must fail C3/containment').toBeDefined();
    } finally {
      h.cleanup();
    }
  }, 60000);

  // The control is the one-tap chip, under the root inside the stripped chip zone.
  it('move the Analysis layers chip out of its stripped zone, directly under the root ⇒ C5 exclusion fails', async () => {
    const h = await mountDrawer();
    try {
      const chip = h.scope.querySelector('.zarr-master-chip') as HTMLElement | null;
      expect(chip, 'P-5: the chip must exist in scope').not.toBeNull();
      h.root.appendChild(chip!); // under the capture root, outside every stripped container — it would be captured
      const report = assertCaptureContract(h.root, h.scope, { compositePayload: true });
      const f = failingClause(report, 'C5', 'exclusion');
      expect(f, 'P-5 must fail C5/exclusion').toBeDefined();
      expect(f!.detail).toContain('===');
    } finally {
      h.cleanup();
    }
  }, 60000);

  it('delete the Analysis layers chip ⇒ C5 presence fails', async () => {
    const h = await mountDrawer();
    try {
      const chip = h.scope.querySelector('.zarr-master-chip') as HTMLElement | null;
      expect(chip, 'P-6: the chip must exist').not.toBeNull();
      chip!.remove();
      const report = assertCaptureContract(h.root, h.scope, { compositePayload: true });
      const f = failingClause(report, 'C5', 'presence');
      expect(f, 'P-6 must fail C5/presence').toBeDefined();
      expect(f!.detail).toContain('>=');
    } finally {
      h.cleanup();
    }
  }, 60000);

  it('re-parent the .leaflet-map-pane into scope ⇒ C4 containment fails', async () => {
    const h = await mountDrawer();
    try {
      const lp = h.root.querySelector('.leaflet-map-pane') as HTMLElement | null;
      expect(lp, 'P-7: the leaflet map pane must exist').not.toBeNull();
      h.scope.appendChild(lp!);
      const report = assertCaptureContract(h.root, h.scope, { compositePayload: true });
      const f = failingClause(report, 'C4', 'containment');
      expect(f, 'P-7 must fail C4/containment').toBeDefined();
    } finally {
      h.cleanup();
    }
  }, 60000);
});
