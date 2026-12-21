// SPDX-License-Identifier: Apache-2.0
//
// The Analysis-layers toggle resolves the Map Key caret contention and is added
// to the general Location Map view. The rendered-layout checks live in the real-Chromium lane,
// AnalysisLayersToggle.layout.browser.test.tsx.
//
// The analysis-layers control is a standalone chip in the bottom-left zone
// (AnalysisLayersToggleChip), not part of the in-sheet toggle. Both the Location Map view
// and the drawer mount the chip; the shared AnalysisLayersToggle component is deleted.
//
// - The general Location Map view carries the control as a standalone chip, and it
//   works: present, accessible-named, defaults CHECKED, flipping adds/removes the veil
//   class on its own .map-container (no sheet opened). The non-divergence / single-
//   emitter claim holds.
// - The view-veil no-persistence contract holds for the MapView chip (a flip writes
//   nothing); the drawer contract is asserted by its own register tests.
// - The lane is configuration (a var with a 0px fallback), declared once per mounting
//   surface, not a per-rule literal; .map-key's right/z-index are preserved.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../lib/i18n';
import MapView from '../../components/MapView';
import { fetchMapsLoaderConfig } from '../../lib/googleMaps';
import type { Post2020Row } from '../../types/results';

const WEB_ROOT = process.cwd();

// --- rleaflet stub (mirrors MapView.test.tsx: no real leaflet in jsdom) ------------
vi.mock('../../lib/rleaflet', () => {
  const mapApi = {
    fitBounds: vi.fn(),
    getZoom: () => 12,
    getBounds: () => ({
      getSouth: () => 4.6, getWest: () => -74.1, getNorth: () => 4.7, getEast: () => -74.0,
    }),
    whenReady: (cb: () => void) => cb(),
  };
  return {
    MapContainer: ({ children }: any) => <div>{children}</div>,
    TileLayer: () => null,
    Marker: () => <div data-testid="marker" />,
    Circle: () => null,
    GeoJSON: () => null,
    Pane: ({ children }: any) => <div>{children}</div>,
    Rectangle: () => null,
    useMap: () => mapApi,
    useMapZoom: () => 12,
    useDevicePixelRatio: () => 1,
    useMapEvents: () => mapApi,
  };
});

vi.mock('leaflet', () => ({
  icon: vi.fn(() => ({})),
  canvas: vi.fn(() => ({})),
  DomEvent: { on: vi.fn(), off: vi.fn(), stopPropagation: vi.fn() },
}));

vi.mock('../../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(async () => ({ configured: false, key: null, message: null })),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));

vi.mock('../../lib/basemapProbe', () => ({
  probeTileFailure: vi.fn(async () => 'error'),
  tileUrlForCoords: vi.fn((template: string, coords: { z: number; x: number; y: number }) =>
    template.replace('{z}', String(coords.z)).replace('{x}', String(coords.x)).replace('{y}', String(coords.y))),
}));

vi.mock('../../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getLocationDetail: vi.fn(async () => null),
    getLocationPreflight: vi.fn(async () => null),
  };
});

const postLoc: Post2020Row = {
  location_id: 7,
  name: 'Loc',
  load_order: 1,
  status: 'ok',
  error: null,
  centroid_lat: 4.6,
  centroid_lon: -74.1,
  total_area_ha: 10,
  sbtn_area_ha: 5,
  jrc_area_ha: 5,
  sbtn_loss_ha: 1,
  jrc_loss_ha: 0,
  sbtn_loss_by_year: {},
  jrc_loss_by_year: {},
  driver_perm_agric_ha: 0,
} as Post2020Row;

function renderMapView() {
  vi.mocked(fetchMapsLoaderConfig).mockResolvedValue({ configured: false, key: null, message: null } as any);
  render(
    <I18nextProvider i18n={i18n}>
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />
    </I18nextProvider>,
  );
}

// The map-view control is the standalone chip in the BL
// zone (.map-chip-zone--bl .zarr-master-chip). No sheet needs to be opened to reach it.
function mapViewChip(): HTMLButtonElement {
  const el = document.querySelector('.map-chip-zone--bl .zarr-master-chip');
  if (!el) throw new Error('standalone toggle chip (.zarr-master-chip) not present in the BL zone');
  return el as HTMLButtonElement;
}

function mapViewContainer(): HTMLElement | null {
  return document.querySelector('.map-overlay .map-container');
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe('the general Location Map view carries the Analysis-layers toggle as a standalone chip', () => {
  it('the chip is present, accessible-named, defaults CHECKED, and flips the veil on ITS OWN .map-container (no sheet opened)', () => {
    renderMapView();
    // The control is a standalone chip on the map; reaching it must not
    // require opening any sheet.
    expect(document.querySelector('.sheet-host'), 'the chip must be reachable with no sheet opened').toBeNull();

    const chip = mapViewChip();
    const container = mapViewContainer();
    expect(container, 'MapView must render .map-container').not.toBeNull();

    // Present in the BL chip zone, on the map surface (NOT inside any sheet).
    expect(chip.closest('.map-chip-zone--bl'), 'the chip must live in the BL chip zone').not.toBeNull();
    expect(chip.closest('.sheet-host'), 'the chip must not be inside the sheet host').toBeNull();

    // Inside the surface, over its own map container.
    expect(chip.closest('.map-container')).not.toBeNull();

    // Present + accessible name from key.zarrMaster.label (the chip reuses the label
    // key as its aria-label; the visible label and the accessible name agree).
    expect(chip.getAttribute('aria-label')).toBe(i18n.t('key.zarrMaster.label', { ns: 'map' }));

    // Defaults CHECKED (aria-pressed=true; analysis layers shown ⇒ unveiled).
    expect(chip.getAttribute('aria-pressed')).toBe('true');
    expect(container!.classList.contains('luc-zarr-veiled')).toBe(false);

    // Flipping OFF adds the veil class on the surface's OWN .map-container.
    fireEvent.click(chip);
    expect(chip.getAttribute('aria-pressed')).toBe('false');
    expect(container!.classList.contains('luc-zarr-veiled'), 'flip OFF must veil this surface\'s .map-container').toBe(true);

    // Flipping back ON removes it.
    fireEvent.click(chip);
    expect(chip.getAttribute('aria-pressed')).toBe('true');
    expect(container!.classList.contains('luc-zarr-veiled')).toBe(false);
  });

  it('one state, one emitter — the drawer AND the map chip bind the SAME zarrOn setter (non-divergence)', () => {
    const drawerSrc = readFileSync(join(WEB_ROOT, 'src/components/LocationDetailDrawer.tsx'), 'utf-8');
    const mapViewSrc = readFileSync(join(WEB_ROOT, 'src/components/MapView.tsx'), 'utf-8');
    const boundarySrc = readFileSync(join(WEB_ROOT, 'src/components/LocationBoundaryMap.tsx'), 'utf-8');

    // A shared-component consistency clause is not needed: the property it would protect is
    // non-divergence (the two surfaces cannot disagree about whether analysis layers are on), and that
    // holds by one state per surface and one emitter. Both surfaces mount the
    // same chip component, each bound to its own zarrOn setter.
    expect(existsSync(join(WEB_ROOT, 'src/components/AnalysisLayersToggle.tsx')), 'the retired checkbox component is deleted').toBe(false);
    expect(drawerSrc).not.toMatch(/import\s+AnalysisLayersToggle\s+from/);
    expect(mapViewSrc).not.toMatch(/import\s+AnalysisLayersToggle\s+from/);
    // MapView binds the chip to its zarrOn setter directly…
    expect(mapViewSrc).toMatch(/AnalysisLayersToggleChip\s+checked=\{zarrOn\}\s+onChange=\{setZarrOn\}/);
    // …the drawer threads its setter to the map, and the drawer map binds the chip to it.
    expect(drawerSrc).toMatch(/onZarrOnChange=\{setZarrOn\}/);
    expect(boundarySrc).toMatch(/<AnalysisLayersToggleChip\s+checked=\{zarrOn \?\? true\}\s+onChange=\{onZarrOnChange\}/);

    // The retired checkbox markup is emitted nowhere.
    for (const [name, body] of [['LocationDetailDrawer.tsx', drawerSrc], ['MapView.tsx', mapViewSrc], ['LocationBoundaryMap.tsx', boundarySrc]] as const) {
      expect(body, `${name} must not emit .zarr-master-toggle markup`).not.toContain('zarr-master-toggle');
    }
  });
});

describe('the new MapView chip is a VIEW VEIL, never persisted', () => {
  it('a MapView chip flip writes nothing to localStorage (byte-identical)', () => {
    renderMapView();
    // This property is behavioural: drive the flip through the
    // chip's own onChange (the path a user actually takes), not by poking state.
    const chip = mapViewChip();
    const storeBefore = JSON.stringify({ ...window.localStorage });

    fireEvent.click(chip); // OFF
    fireEvent.click(chip); // ON

    expect(JSON.stringify({ ...window.localStorage })).toBe(storeBefore);
  });
});

describe('the lane is configuration, not a literal', () => {
  it('.map-key top uses var(--luc-analysis-lane, 0px); right/z-index 900 preserved verbatim', () => {
    const layersCss = readFileSync(join(WEB_ROOT, 'src/styles/MapLayers.css'), 'utf-8');
    const mapKey = layersCss.match(/\.map-key\s*\{([^}]+)\}/);
    expect(mapKey, '.map-key rule must exist').toBeTruthy();
    const body = mapKey![1];
    // top is a calc over the inherited lane with its 0px fallback (never a bare numeric literal).
    expect(body).toMatch(/top\s*:\s*calc\(8px\s*\+\s*var\(--luc-analysis-lane,\s*0px\)\)/);
    expect(body).not.toMatch(/top\s*:\s*8px\s*;/);
    // The preserved-width/gutter contract: right and z-index:900 verbatim (CSS-source readers).
    expect(body).toMatch(/right\s*:\s*8px;/);
    expect(body).toMatch(/z-index\s*:\s*900;/);
  });

  it('the lane value is declared exactly once per mounting surface, no other hardcoded .map-key top', () => {
    const drawerCss = readFileSync(join(WEB_ROOT, 'src/styles/LocationDetailDrawer.css'), 'utf-8');
    const mapViewSrc = readFileSync(join(WEB_ROOT, 'src/components/MapView.tsx'), 'utf-8');
    const layersCss = readFileSync(join(WEB_ROOT, 'src/styles/MapLayers.css'), 'utf-8');

    // The drawer surface no longer mounts a key or a top-right toggle, so it declares no lane.
    const lbm = drawerCss.replace(/\/\*[\s\S]*?\*\//g, '').match(/\.location-boundary-map\s*\{([^}]+)\}/);
    expect(lbm, '.location-boundary-map rule must exist').toBeTruthy();
    const lbmLane = (lbm![1].match(/--luc-analysis-lane\s*:\s*[^;}]+/g) ?? []).length;
    expect(lbmLane, 'the drawer surface declares no analysis lane (its key and checkbox are retired)').toBe(0);

    // MapView surface: its .map-container declares it once (inline style in the source).
    const mapViewLane = (mapViewSrc.match(/['"]--luc-analysis-lane['"]/g) ?? []).length;
    expect(mapViewLane, 'the lane must be declared exactly once on MapView\'s .map-container').toBe(1);

    // .map-key has no other top offset; MapView's value is the ANALYSIS_LANE constant fed into its inline style.
    const mapViewVal = mapViewSrc.match(/ANALYSIS_LANE\s*=\s*['"]([^'"]+)['"]/)?.[1]?.trim();
    expect(mapViewVal, 'MapView must declare ANALYSIS_LANE as a px literal').toMatch(/^\d+px$/);
    expect(layersCss.match(/top\s*:\s*calc\(8px\s*\+\s*var\(--luc-analysis-lane,\s*0px\)\)/g)?.length ?? 0).toBe(1);
  });
});
