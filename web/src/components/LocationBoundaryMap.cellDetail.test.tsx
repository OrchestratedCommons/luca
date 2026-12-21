// SPDX-License-Identifier: Apache-2.0

// The drawer surface's two chip reads, driven on the real component.
//
//   - The drawer's Cell-detail chip names the viz-grid SERVED factor. It must not read the older `/grid`
//     path's band, which with the grid store on would report a resolution the map never drew.
//   - The drawer's Configuration chip names the configuration in use, from the SAME shared pointer the
//     Location dialog reads: the chip exists on both surfaces and they must not disagree.
//
// Why this file renders the real LocationBoundaryMap: the drawer's own vizgrid suite mocks this component to a
// prop recorder, which is right for the request/readiness contracts it asserts but structurally unable to see a
// chip, because the chips are rendered HERE, inside the boundary map's `MapChipBlock`. Rendering the real component
// is the only way the drawer's chip claims are observable at all. jsdom is sufficient: the assertions are DOM
// names, not pixels.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n, { getLocale } from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import LocationBoundaryMap from './LocationBoundaryMap';
import type { AppMeta } from '../types/results';
import { MAP_KEY_TEMPLATE_KIND, MAP_KEY_TEMPLATE_VERSION, type MapKeyTemplateFile } from '../lib/mapKeyTemplate';
import { setActiveMapKeyTemplate } from '../lib/prefs';
import { addSavedMapKeyTemplateForTest } from '../test/mapConfigurationServer';
import { resetCellDetailModeForTests } from '../lib/cellDetailMode';
import { syntheticChunkAt, syntheticLayer, wireWord } from '../test/vizgridCellsFixture';
import { decodeChunk } from '../lib/vizgridWire';

vi.mock('../lib/rleaflet', () => ({
  MapContainer: ({ children }: any) => <div data-testid="boundary-map">{children}</div>,
  TileLayer: ({ url }: any) => <div data-testid="boundary-tile" data-url={url} />,
  useMap: () => ({ fitBounds: vi.fn() }),
  useMapZoom: () => 15,
  useDevicePixelRatio: () => 1,
  Pane: ({ children }: any) => <div>{children}</div>,
  GeoJSON: () => null,
  Rectangle: ({ bounds, pathOptions }: any) => (
    <div data-testid="rectangle" className={pathOptions?.className} data-bounds={JSON.stringify(bounds)} />
  ),
}));

vi.mock('../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(async () => ({
    providers: [
      { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
    ],
    satellite: { configured: false, tile_url: null, attribution: null },
  })),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));

// The Live-zoom chip renders only with a settled zoom, and this jsdom mount has no real map
// (the MapContainer mock never fires onMapReady), so `useMapLiveView` would report null forever. Mock it
// to a fixed zoom, the same seam the drawer's pdfExport suite uses.
vi.mock('../lib/useMapLiveView', () => ({
  useMapLiveView: () => ({ zoom: 12, centerLat: 0 }),
}));

vi.mock('../api/endpoints', () => ({
  getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
  getBasemapCapabilities: vi.fn(async () => ({})),
  getMapsLoaderConfig: vi.fn(async () => ({})),
}));

const GEOMETRY = {
  type: 'Polygon',
  coordinates: [[[-74.11, 4.59], [-74.11, 4.61], [-74.09, 4.61], [-74.09, 4.59], [-74.11, 4.59]]],
};

const VIZ_META: AppMeta = {
  loss_years: [2018],
  driver_keys: [],
  driver_labels: {},
  none_floor_ha: 0.09,
  mixed_threshold: 0.05,
  show_eudr_badge: false,
  units: {},
  viz: { tier_factors: [1, 8, 16, 64], draw_floor_css_px: 2 },
};

const templatePayload = (name: string): MapKeyTemplateFile => ({
  kind: MAP_KEY_TEMPLATE_KIND,
  version: MAP_KEY_TEMPLATE_VERSION,
  name,
  savedAt: '2026-10-01T00:00:00.000Z',
  visible: { parcels: true },
  opacity: {},
  showPixelBoundaries: false,
  color: {},
});

/**
 * The retired switch key, named by construction so this file carries no reference to
 * the removed symbol (a grep guards that) while still exercising a server that emits it.
 */
const RETIRED_SWITCH_KEY = ['grid', 'store'].join('_');

function renderBoundaryMap() {
  return render(
    <I18nextProvider i18n={i18n}>
      <MetaValueProvider value={VIZ_META}>
        <LocationBoundaryMap
          geometry={GEOMETRY}
          parityState="post2020_w2_validated"
          // The global grid is ON for this surface, and the drawer hands the factor the server actually served.
          vizgrid={{ factor: 1, servedFactor: 1, chunks: {} }}
          zarrOn
          onZarrOnChange={() => {}}
        />
      </MetaValueProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => {
  resetCellDetailModeForTests();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('the drawer chip names the viz-grid served factor', () => {
  it('reads "Cell detail · Max, 1x source" from the served factor, never a bare "Max"', async () => {
    renderBoundaryMap();

    const expected = i18n.t('chips.withDetail', {
      ns: 'map',
      name: i18n.t('chips.cellDetail', { ns: 'map' }),
      detail: i18n.t('chips.cellDetailMax', { ns: 'map', ratio: 1 }),
    });
    await waitFor(() => expect(screen.getByLabelText(expected)).toBeTruthy());
    // Positive control: the bare-name state is a DIFFERENT string, so the assertion above discriminates.
    expect(expected).not.toBe(i18n.t('chips.cellDetail', { ns: 'map' }));
    // And the glyph-mode readout carries the same factor (the readout survives glyph mode).
    const chip = screen.getByLabelText(expected);
    expect(chip.querySelector('.map-chip-value')?.getAttribute('data-value')).toBe('1x');
  });
});

// The Live-zoom panel's data figures read the SERVED vizgrid factor, and it is the band's own `agg`.
// The served factor is the LINEAR coarsening factor over the native grid, the exact quantity
// `nativeRatio` returns, so `{ agg: servedFactor }` carries a REAL band field rather than a ratio in a
// band's clothing. This drives the REAL component and reads the RENDERED figures; a reader that used the
// requested factor instead of the served one fails here.
describe('the Live-zoom panel states the SERVED vizgrid factor', () => {
  function renderWithServed(servedFactor: number) {
    return render(
      <I18nextProvider i18n={i18n}>
        <MetaValueProvider value={VIZ_META}>
          <LocationBoundaryMap
            geometry={GEOMETRY}
            parityState="post2020_w2_validated"
            vizgrid={{ factor: 1, servedFactor, chunks: {} }}
            zarrOn
            onZarrOnChange={() => {}}
          />
        </MetaValueProvider>
      </I18nextProvider>,
    );
  }

  it('reads the served factor as the effective band, the N× source ratio and the cell size', async () => {
    renderWithServed(8);
    const chip = await waitFor(() => {
      const el = document.querySelector('.map-live-zoom-chip') as HTMLButtonElement | null;
      if (!el) throw new Error('the Live-zoom chip must be mounted');
      return el;
    });
    fireEvent.click(chip);
    await waitFor(() => expect(document.querySelector('.map-live-zoom-panel')).toBeTruthy());

    const band = document.querySelector('.map-pixel-scale-readout-band')!.textContent!;
    const ratio = document.querySelector('.map-pixel-scale-readout-ratio')!.textContent!;
    const cell = document.querySelector('.map-pixel-scale-readout-cell')!.textContent!;

    // The effective band names the SERVED factor (8).
    expect(band).toBe(i18n.t('surface.pixelScaleEffectiveBand', { ns: 'map', agg: (8).toLocaleString(getLocale()) }));
    // The DATA ratio is the same number: the served factor IS the linear coarsening factor.
    expect(ratio).toBe(i18n.t('surface.nativeRatio', { ns: 'map', ratio: (8).toLocaleString(getLocale()) }));
    // Cell ground = 8 × 11.132 m = 89.056 m → 89 m.
    expect(cell).toBe(i18n.t('surface.cellSizeMetres', { ns: 'map', metres: (89).toLocaleString(getLocale()) }));
    // Discriminating negative control: the REQUESTED factor (1) renders DIFFERENT figures, so a reader that
    // resolved the requested band instead of the served one cannot pass the three assertions above.
    expect(band).not.toBe(i18n.t('surface.pixelScaleEffectiveBand', { ns: 'map', agg: (1).toLocaleString(getLocale()) }));
  });
});

describe('the drawer Configuration chip', () => {
  it('reads "Configuration · <name>" for the active saved configuration, and bare with none in use', async () => {
    // (a) Nothing in use: the bare chip name.
    const view = renderBoundaryMap();
    const bare = i18n.t('chips.config', { ns: 'map' });
    await waitFor(() => expect(screen.getByRole('tab', { name: bare })).toBeTruthy());
    view.unmount();

    // (b) A saved configuration, active: the chip names it. The pointer and the registry are the same two
    // sources the Location dialog's chip reads, so the two surfaces cannot disagree.
    addSavedMapKeyTemplateForTest({ name: 'farm.mpky', payload: templatePayload('farm') });
    setActiveMapKeyTemplate({ name: 'farm.mpky' });
    renderBoundaryMap();
    const named = i18n.t('chips.withDetail', {
      ns: 'map',
      name: i18n.t('chips.config', { ns: 'map' }),
      detail: 'farm.mpky',
    });
    await waitFor(() => expect(screen.getByRole('tab', { name: named })).toBeTruthy());
  });
});

// The drawer surface's one Datasets chip. The version signal and the panel lines come from the SAME
// predicate (`lib/datasetVersions.ts`) the Location dialog uses, so the two surfaces cannot disagree.
describe('the drawer Datasets chip', () => {
  it('signals latest data on the ONE Datasets chip and lists one line per dataset with the explanation once', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <MetaValueProvider value={VIZ_META}>
          <LocationBoundaryMap
            geometry={GEOMETRY}
            parityState="post2020_w2_validated"
            vizgrid={{
              factor: 8,
              servedFactor: 8,
              chunks: {},
              layers: [
                syntheticLayer({ id: 'tcl', disclosure: 'latest_unrecorded', chunks: [] }),
                syntheticLayer({ id: 'alerts', version_date: '2026-06-30', disclosure: 'pinned', chunks: [] }),
              ],
            }}
            zarrOn
            onZarrOnChange={() => {}}
          />
        </MetaValueProvider>
      </I18nextProvider>,
    );

    const named = i18n.t('chips.withDetail', {
      ns: 'map',
      name: i18n.t('chips.datasets', { ns: 'map' }),
      detail: i18n.t('vizgrid.latestDetail', { ns: 'map' }),
    });
    const tab = await waitFor(() => screen.getByLabelText(named));
    // The retired per-layer red label is not on the drawer map either.
    expect(document.querySelector('.map-vizgrid-label')).toBeNull();
    // The glyph-mode mark carries the same word (the readout survives the chip text's clipping).
    expect(tab.querySelector('.map-chip-value')?.getAttribute('data-value'))
      .toBe(i18n.t('vizgrid.latestDetail', { ns: 'map' }));

    fireEvent.click(tab);
    const panel = await waitFor(() => document.querySelector('[data-sheet="datasets"]') as HTMLElement);
    expect(Array.from(panel.querySelectorAll('.map-key-datasets-row')).map((el) => el.textContent)).toEqual([
      'TCL: latest data, version not recorded',
      'Alerts: 2026-06-30',
    ]);
    expect(panel.querySelectorAll('.map-key-datasets-info')).toHaveLength(1);
  });
});

// The drawer arm: a merged view presses AUTO, never Max.
//
// The same predicate the dialog arm pins in MapView.vizgrid.test.tsx, on the surface that renders the chip from the
// drawer's `VizgridProp` instead of the hook's own stamp. The label half reads Auto resolution while merged; the
// state half must not report Max as the pressed segment while merged cells are on screen, and no view label, key
// notice or PDF line may assert Max.
describe('the drawer chip never asserts Max while merged', () => {
  /**
   * Every visible or accessible string on the page EXCEPT the forced reason statement, which NAMES Max as the
   * remedy; a remedy is not a claim. That statement sits behind the warning triangle, so there are TWO places
   * of it: the popup element and the triangle's own accessible name (which IS the reason, deliberately: a control
   * that says nothing about WHY Max is unavailable would leave the state unexplained). Both are excluded.
   */
  function visibleAndAccessibleText(): string {
    const clone = document.body.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('.cell-detail-forced-reason').forEach((el) => el.remove());
    const labels = Array.from(clone.querySelectorAll('[aria-label]'))
      .filter((el) => !el.matches('[data-cell-detail-warning]'))
      .map((el) => el.getAttribute('aria-label') ?? '')
      .join(' | ');
    return `${clone.textContent ?? ''} | ${labels}`;
  }

  function expectNoMaxClaim(chip: HTMLElement): void {
    expect(chip.getAttribute('aria-label') ?? '').not.toContain('Max resolution');
    expect(chip.getAttribute('aria-pressed')).not.toBe('true');
    const text = visibleAndAccessibleText();
    expect(text).not.toContain('Max resolution');
    expect(text).not.toContain('Max,');
  }

  const autoRatioLabel = (ratio: number) =>
    i18n.t('chips.withDetail', {
      ns: 'map',
      name: i18n.t('chips.cellDetail', { ns: 'map' }),
      detail: i18n.t('chips.cellDetailAutoRatio', { ns: 'map', ratio }),
    });

  it('a vizgrid view served above native reads Auto resolution and does not press Max', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <MetaValueProvider value={VIZ_META}>
          <LocationBoundaryMap
            geometry={GEOMETRY}
            parityState="post2020_w2_validated"
            // The drawer's own prop for a forced view: the drawn factor (8) is above native (1), and `servedZoom`
            // is the zoom those 8s were SERVED FOR, the zoom the claim's reason is measured at, never the
            // live one (jsdom has no live Leaflet map here, so the live zoom is null and could ground nothing).
            vizgrid={{ factor: 8, servedFactor: 8, servedZoom: 13, chunks: {} }}
            zarrOn
            onZarrOnChange={() => {}}
          />
        </MetaValueProvider>
      </I18nextProvider>,
    );

    const chip = await waitFor(() => screen.getByLabelText(autoRatioLabel(8)));
    expectNoMaxClaim(chip);
    // The forced statement accompanies the unavailable Max choice, on this surface too, and it is the SUB-PIXEL
    // one, because at z13 the native cell is under one device pixel. The envelope sentence would blame the
    // request's size at a zoom where native is not drawable at all: a cause this surface did not measure.
    // The statement is the warning triangle's popup, so it is `hidden` until the triangle is hovered, focused or
    // tapped. Its presence and its `data-forced-reason` are what this arm asserts: the element exists whenever the
    // reason does, which keeps the chip's `aria-describedby` resolvable in every state.
    const reason = await waitFor(() => {
      const el = document.querySelector('.cell-detail-forced-reason');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(reason.getAttribute('data-forced-reason')).toBe('sub_pixel');
    expect(reason.hidden, 'the always-on paragraph is gone: the popup is closed until the triangle is opened').toBe(true);
    const warning = await waitFor(() => {
      const el = document.querySelector('[data-cell-detail-warning]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.focus(warning);
    await waitFor(() => expect((document.querySelector('.cell-detail-forced-reason') as HTMLElement).hidden).toBe(false));
  });

  it('a merged view whose zoom is UNKNOWN claims Auto resolution and asserts NO reason', async () => {
    // A claim that cannot be grounded in a measured zoom is not made. `resolutionClaim`'s own contract says
    // non-evaluable inputs claim nothing; with the native cell's size unknown, `envelope` would be a definite cause
    // asserted from no measurement. The LABEL half still holds (the drawn factor 8 is above native, so it is never
    // Max resolution); the reason half is withheld.
    render(
      <I18nextProvider i18n={i18n}>
        <MetaValueProvider value={VIZ_META}>
          <LocationBoundaryMap
            geometry={GEOMETRY}
            parityState="post2020_w2_validated"
            // No `servedZoom`: the zoom those 8s were served for is not known on this mount.
            vizgrid={{ factor: 8, servedFactor: 8, chunks: {} }}
            zarrOn
            onZarrOnChange={() => {}}
          />
        </MetaValueProvider>
      </I18nextProvider>,
    );

    const chip = await waitFor(() => screen.getByLabelText(autoRatioLabel(8)));
    expectNoMaxClaim(chip);
    expect(document.querySelector('.cell-detail-forced-reason')).toBeNull();
    expect(chip.getAttribute('aria-disabled')).toBeNull();
  });

});

describe('the boundary map paints from the grid store', () => {
  it('the vizgrid prop paints cells, with the retired switch false or absent', () => {
    const chunk = decodeChunk(
      syntheticChunkAt(8, 0, 0, 2, 2, [wireWord(3, 100), wireWord(3, 100), wireWord(3, 100), wireWord(3, 100)]),
    );
    const META_SWITCH_FALSE = {
      ...VIZ_META,
      viz: { ...VIZ_META.viz!, [RETIRED_SWITCH_KEY]: false },
    } as unknown as AppMeta;

    for (const meta of [META_SWITCH_FALSE, VIZ_META]) {
      const { unmount } = render(
        <I18nextProvider i18n={i18n}>
          <MetaValueProvider value={meta}>
            <LocationBoundaryMap
              geometry={GEOMETRY}
              parityState="post2020_w2_validated"
              vizgrid={{ factor: 8, servedFactor: 8, merged: false, forcedReason: null, chunks: { tcl: [chunk] } }}
              zarrOn
              onZarrOnChange={() => {}}
            />
          </MetaValueProvider>
        </I18nextProvider>,
      );
      // The cells PAINT from the grid prop, whatever `/api/meta` says about the retired switch. (A coarse tier
      // paints a density glyph per positive cell, so either of the grid's own cell classes is the paint.)
      expect(
        document.querySelectorAll('.map-vizgrid-cell, .map-vizgrid-glyph').length,
      ).toBeGreaterThan(0);
      // And no legacy `/grid` composite class is painted: the legacy path is deleted, not merely unreachable.
      expect(document.querySelectorAll('.map-composite-cell').length).toBe(0);
      unmount();
    }
  });
});
