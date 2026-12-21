// SPDX-License-Identifier: Apache-2.0

// The identity mount guard, driven at the component level.
//
// The guard's transition (a resolved.id change while a PREVIOUS epoch's handlers are still non-null) is NOT
// reachable through the running app: `layer` is frozen at LocationBoundaryMap.tsx mount and the drawer unmounts
// on close, so no subsequent basemap transition occurs. A check whose precondition cannot be driven is a test
// that always passes, so this file renders LocationBoundaryMap DIRECTLY with a mismatched tileEpochBasemapId
// and asserts the guard on the REAL component.
//
// The proposition under test: the surface mounts its <TileLayer> iff the epoch handlers exist AND THOSE
// HANDLERS BELONG TO THE BASEMAP BEING MOUNTED (identity, not existence). With handlers NON-NULL but
// tileEpochBasemapId !== resolved.id the <TileLayer> must NOT mount and the surface must publish
// TRANSIENT_EPOCH_PENDING; when the id matches, it mounts (and binds on the create path, the invariant at
// rleaflet/context.tsx).
//
// jsdom is sufficient: the guard is pure render logic, observed through the rleaflet stub's TileLayer render
// and the onReadinessSubstrate publishes.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import LocationBoundaryMap from './LocationBoundaryMap';
import type { ReadinessSubstrate } from '../lib/captureWait';
import type { LeafletEventHandlerFnMap } from 'leaflet';

// The rleaflet stub: TileLayer renders a probe div so "did the TileLayer mount" is a DOM question.
vi.mock('../lib/rleaflet', () => ({
  MapContainer: ({ children }: any) => <div data-testid="boundary-map">{children}</div>,
  TileLayer: ({ url }: any) => <div data-testid="boundary-tile" data-url={url} />,
  useMap: () => ({ fitBounds: vi.fn() }),
  useMapZoom: () => 12,
  useDevicePixelRatio: () => 1,
  Pane: ({ children }: any) => <div>{children}</div>,
  GeoJSON: () => null,
  Rectangle: () => null,
}));

// The shared capabilities fetch, mocked so the resolved basemap is deterministic:
// `getMapLayer()` defaults to 'osm' and osm is always available, so resolved.id === 'osm'.
vi.mock('../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));

// getHealth is read on mount for the parity banner; hermetic here.
vi.mock('../api/endpoints', () => ({
  getHealth: vi.fn(),
  getBasemapCapabilities: vi.fn(),
}));

import { fetchMapsLoaderConfig } from '../lib/googleMaps';
import { getHealth } from '../api/endpoints';

const GEOMETRY = {
  type: 'Polygon',
  coordinates: [[[-74.1, 4.6], [-74.1, 4.7], [-74.0, 4.7], [-74.0, 4.6], [-74.1, 4.6]]],
};

const HANDLERS: LeafletEventHandlerFnMap = {
  tileloadstart: vi.fn(),
  tileload: vi.fn(),
  tileerror: vi.fn(),
  load: vi.fn(),
};

let published: ReadinessSubstrate[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  published = [];
  vi.mocked(fetchMapsLoaderConfig).mockResolvedValue({
    providers: [
      { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
    ],
    satellite: { configured: false, tile_url: null, attribution: null },
  } as any);
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'post2020_w2_validated' } as any);
});
afterEach(() => {
  cleanup();
});

const capture = (s: ReadinessSubstrate): void => {
  published.push(s);
};

/**
 * Await the first publish whose basemapId is non-null (config resolved; the surface
 * is past TRANSIENT_CONFIG_LOADING and publishing on the RESOLVED basemap).
 */
async function awaitResolvedPublish(): Promise<void> {
  await waitFor(() => {
    expect(published.some((s) => s.basemapId !== null), `no resolved publish, got ${JSON.stringify(published)}`).toBe(true);
  });
}

describe('the identity mount gate rejects STALE handlers, not merely absent ones', () => {
  it('STALE-HANDLER RED: handlers NON-NULL but tileEpochBasemapId !== resolved.id ⇒ the TileLayer does NOT mount and the surface publishes TRANSIENT_EPOCH_PENDING', async () => {
    render(
      <LocationBoundaryMap
        geometry={GEOMETRY}
        onReadinessSubstrate={capture}
        tileHandlers={HANDLERS}
        tileEpochBasemapId="google"   // a previous epoch's basemap — NOT the resolved 'osm'
      />,
    );
    await awaitResolvedPublish();

    // The guard must refuse to mount the <TileLayer> for handlers that do not belong to
    // the basemap being mounted (an existence check would mount it and bind stale
    // handlers on the create path).
    expect(screen.queryByTestId('boundary-tile'), 'stale handlers must NOT mount the TileLayer').toBeNull();

    // And the honest absence state is published: RESOLVED (the basemap IS resolved), pending
    // handlers, basemapId STILL published (that is what ends the pending state).
    const pending = published.find((s) => s.tileLayerAbsence === 'TRANSIENT_EPOCH_PENDING');
    expect(pending, `expected a TRANSIENT_EPOCH_PENDING publish, got ${JSON.stringify(published)}`).toBeDefined();
    expect(pending!.basemap).toBe('RESOLVED');
    expect(pending!.basemapId).toBe('osm');
  });

  it('STALE-HANDLER RED (absent limb): no handlers at all ⇒ gated the same way — the identity form subsumes the existence check', async () => {
    render(
      <LocationBoundaryMap geometry={GEOMETRY} onReadinessSubstrate={capture} />,
    );
    await awaitResolvedPublish();

    expect(screen.queryByTestId('boundary-tile'), 'absent handlers must not mount the TileLayer').toBeNull();
    const pending = published.find((s) => s.tileLayerAbsence === 'TRANSIENT_EPOCH_PENDING');
    expect(pending, `expected a TRANSIENT_EPOCH_PENDING publish, got ${JSON.stringify(published)}`).toBeDefined();
    expect(pending!.basemapId).toBe('osm');
  });

  it('GREEN: handlers whose tileEpochBasemapId MATCHES resolved.id ⇒ the TileLayer mounts and the surface publishes NONE', async () => {
    render(
      <LocationBoundaryMap
        geometry={GEOMETRY}
        onReadinessSubstrate={capture}
        tileHandlers={HANDLERS}
        tileEpochBasemapId="osm"      // the epoch's own basemap half === the resolved id
      />,
    );
    await awaitResolvedPublish();

    // The guard opens: the TileLayer mounts (and binds on the create path).
    await waitFor(() => expect(screen.getByTestId('boundary-tile')).toBeTruthy());

    // The absence state returns to NONE, the waiting path's normal terminal.
    const none = published.find((s) => s.tileLayerAbsence === 'NONE');
    expect(none, `expected a NONE publish, got ${JSON.stringify(published)}`).toBeDefined();
    expect(none!.basemapId).toBe('osm');
  });

  it('GREEN control: a NON-participating mount (no onReadinessSubstrate) is byte-identical to today — no gate, no publish, TileLayer mounts with no handlers', async () => {
    // The guard is `!!onReadinessSubstrate && (...)`: a surface that nobody asks to
    // participate must not be blanked by it. Same mount, no readiness consumer.
    render(<LocationBoundaryMap geometry={GEOMETRY} tileHandlers={undefined} />);
    await waitFor(() => expect(screen.getByTestId('boundary-tile')).toBeTruthy());
    expect(published, 'a non-participating mount must publish nothing').toEqual([]);
  });
});
