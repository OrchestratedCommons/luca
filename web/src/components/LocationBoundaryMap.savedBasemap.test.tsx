// SPDX-License-Identifier: Apache-2.0

// The drawer map's Configuration bar saves the basemap the drawer map SHOWS. Observed on the
// serialized .mpky file contents. Mirrors the save-observation pattern of MapKeyTemplateBar.mpkyFileSave.test.tsx
// / MapKeyTemplateBar.saveGroups.test.tsx (stubObjectUrl + blobToText), on the real LocationBoundaryMap.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import LocationBoundaryMap from './LocationBoundaryMap';
import type { AppMeta } from '../types/results';
import type { MapGroupId } from '../lib/mapGroups';
import { saveNew } from './MapKey.template.testSupport';

vi.mock('../lib/rleaflet', () => ({
  MapContainer: ({ children }: any) => <div data-testid="boundary-map">{children}</div>,
  TileLayer: ({ url }: any) => <div data-testid="boundary-tile" data-url={url} />,
  useMap: () => ({ fitBounds: vi.fn() }),
  useMapZoom: () => 15,
  useDevicePixelRatio: () => 1,
  Pane: ({ children }: any) => <div>{children}</div>,
  GeoJSON: () => null,
  Rectangle: () => null,
}));

vi.mock('../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(async () => ({
    providers: [
      { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
      { id: 'light', label: 'Light', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
    ],
    satellite: { configured: false, tile_url: null, attribution: null },
  })),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));

vi.mock('../lib/useMapLiveView', () => ({ useMapLiveView: () => ({ zoom: 12, centerLat: 0 }) }));

vi.mock('../api/endpoints', () => ({
  getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
  getBasemapCapabilities: vi.fn(async () => ({})),
  getMapsLoaderConfig: vi.fn(async () => ({})),
}));

const GEOMETRY = {
  type: 'Polygon',
  coordinates: [[[-74.11, 4.59], [-74.11, 4.61], [-74.09, 4.61], [-74.09, 4.59], [-74.11, 4.59]]],
};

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

async function savedBasemap(group: MapGroupId): Promise<string | undefined> {
  render(
    <I18nextProvider i18n={i18n}>
      <MetaValueProvider value={META}>
        <LocationBoundaryMap
          geometry={GEOMETRY}
          parityState="post2020_w2_validated"
          vizgrid={{ factor: 1, servedFactor: 1, chunks: {} }}
          zarrOn
          onZarrOnChange={() => {}}
          mapGroup={group}
        />
      </MetaValueProvider>
    </I18nextProvider>,
  );
  await waitFor(() => expect(screen.getByTestId('boundary-tile').getAttribute('data-url')).toBeTruthy());
  fireEvent.click(await screen.findByRole('tab', { name: i18n.t('chips.config', { ns: 'map' }) }));
  await waitFor(() => expect(document.querySelector('[data-sheet="config"]')).toBeTruthy());
  await new Promise((r) => setTimeout(r, 20));
  const { doc } = await saveNew();
  // The EF group's dimensions are under sections.ef; the Post group's at the top level.
  return group === 'ef' ? doc.sections?.ef?.basemap : doc.basemap;
}

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('the drawer map Configuration bar saves the shown basemap', () => {
  it('EF group, nothing stored, light configured: the file says osm (the EF default)', async () => {
    expect(await savedBasemap('ef')).toBe('osm');
  });

  it('Post-group, nothing stored: the file says osm', async () => {
    expect(await savedBasemap('post2020_alerts')).toBe('osm');
  });
});
