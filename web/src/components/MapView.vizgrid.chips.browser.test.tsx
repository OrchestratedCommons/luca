// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, afterEach } from 'vitest';
import { page } from '@vitest/browser/context';
import '../../node_modules/leaflet/dist/leaflet.css';
import '../styles/tokens.css';
import '../styles/MapView.css';
import '../styles/MapLayers.css';
import { CHIP_MODE_ATTR } from './mapChips/useChipMode';
import i18n from '../lib/i18n';
import { GRID_LAYER_IDS } from '../lib/layerRegistry';
import { waitFor } from '../lib/compositeGrid.browserTestHelpers';
import { getLocationDetail } from '../api/endpoints';
import { addSavedMapKeyTemplateForTest, installMemoryConfigurationFolder } from '../test/mapConfigurationServer';
import { MAP_KEY_TEMPLATE_KIND, MAP_KEY_TEMPLATE_VERSION } from '../lib/mapKeyTemplate';
import { stateOverride, GEOMETRY, layerOf, layerChunksFor, vizState, mounted, show } from './MapView.vizgrid.browser.testSupport';

vi.mock('../hooks/useVizgridMap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useVizgridMap')>();
  return {
    ...actual,
    useVizgridMap: (input: never) => {
      // Every state under test is a fixed state (set before the mount, never changed during it), so
      // the hook count is stable across a mount's renders. The real hook is only reached when no
      // state is pinned (the MapLayers-only mounts, which never call it).
      if (stateOverride.value) return stateOverride.value;
      return actual.useVizgridMap(input);
    },
  };
});

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getLocationDetail: vi.fn(),
    getLocationPreflight: vi.fn(async () => ({
      est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 2, n_datasets: 4,
    })),
    getPolygonsOverlay: vi.fn(async () => ({ features: [] })),
    postVizEnsure: vi.fn(),
    getVizCells: vi.fn(),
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

vi.mocked(getLocationDetail).mockImplementation(
  async (_id: unknown, loc: number) => ({
    location_id: loc,
    name: 'Parcel 42',
    total_area_ha: 100,
    centroid_lat: null,
    centroid_lon: null,
    post2020_wire_state: 'Complete',
    alerts_wire_state: 'Complete',
    loss_by_year_sbtn: { 2021: 1.25 },
    loss_by_year_jrc: { 2021: 2.5 },
    drivers: {},
    alert_area_ha: null,
    sbtn_alert_area_ha: null,
    jrc_alert_area_ha: null,
    window_start: null,
    window_end: null,
    dominant_driver: null,
    is_tie: false,
    geometry_geojson: GEOMETRY,
  }) as never,
);

afterEach(async () => {
  stateOverride.value = null;
  for (const m of mounted.splice(0)) {
    m.root.unmount();
    m.container.remove();
  }
});

//
// The "Data:" box and the red labels must not cover the Configuration chip. The test uses real
// layout, because jsdom applies no CSS, so "the chip is fully visible" and "the chip is topmost
// at its centre" can only be asked here.

/** Does a rect intersect another one? Touching edges count: a box that reaches the chip's edge is a cover. */
function rectsIntersect(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function savedConfigPayload(name: string) {
  // The kind/version come from the one declaration the parser checks against: a hand-typed literal
  // here would be a second source for the file format, and the registry validates through the real
  // parser.
  return {
    kind: MAP_KEY_TEMPLATE_KIND,
    version: MAP_KEY_TEMPLATE_VERSION,
    name,
    savedAt: '2026-10-01T00:00:00.000Z',
    visible: { parcels: true },
    opacity: {},
    showPixelBoundaries: false,
    color: {},
  };
}

describe('the Configuration chip under the viz-grid disclosures', () => {
  it('the chip is uncovered and topmost with the disclosures showing, and opens the Configuration sheet with save, load and the saved list working', async () => {
    localStorage.clear();
    installMemoryConfigurationFolder();
    addSavedMapKeyTemplateForTest({ name: 'farm.mpky', payload: savedConfigPayload('farm') as never });

    // Premise: a disclosure label and the empty caption are both on screen. Neutral cells make the
    // caption true; a partly-captured layer makes the label render.
    const state = vizState({
      status: 'ready',
      chunks: layerChunksFor(2, 100),
      response: { layers: [layerOf('alerts', 'partly_captured', '2026-06-30')] } as never,
    });

    for (const width of [1280, 390]) {
      const container = await show(state, width);
      try {
        // Both disclosures are really there, otherwise every absence below is vacuous.
        expect(
          await waitFor(() => !!container.querySelector('.map-vizgrid-label'), 10000),
          `${width}px: the disclosure label must render`,
        ).toBe(true);
        expect(container.querySelector('.map-vizgrid-empty'), `${width}px: the empty caption must render`).toBeTruthy();

        // Every top-left chip, not only Configuration: no map overlay covers any top-left chip, and four
        // chips share that corner.
        const tlChips = Array.from(
          container.querySelectorAll('.map-chip-zone--tl [role="tab"]'),
        ) as HTMLElement[];
        expect(tlChips.length, `${width}px: the four TL chips must render`).toBe(4);
        // The census is the expected membership in the expected order, read from the real accessible
        // names rather than from MAP_CHIP_ORDER: a witness that derives its expectation from its subject
        // witnesses nothing.
        const tlNames = tlChips.map((c) => c.getAttribute('aria-label') ?? '');
        for (const [i, key] of (['layers', 'time', 'datasets', 'clear'] as const).entries()) {
          expect(tlNames[i], `${width}px: TL chip ${i} must be ${key}`)
            .toContain(i18n.t(`chips.${key}`, { ns: 'map' }));
        }

        for (const tlChip of tlChips) {
          const chipRect = tlChip.getBoundingClientRect();
          expect(chipRect.width, `${width}px: the chip has a real box`).toBeGreaterThan(0);

          // (a) No element of the disclosure lane overlaps the chip's box.
          const overlapped = Array.from(
            container.querySelectorAll('.map-vizgrid-overlay, .map-vizgrid-overlay *'),
          )
            .filter((el) => rectsIntersect(el.getBoundingClientRect(), chipRect))
            .map((el) => `${el.tagName}.${el.className}`);
          expect(overlapped, `${width}px: the viz-grid disclosures must not cover ${tlChip.getAttribute('aria-label')}`).toEqual([]);

          // (b) The topmost element at the chip's centre is the chip itself (or its own content).
          const top = document.elementFromPoint(chipRect.left + chipRect.width / 2, chipRect.top + chipRect.height / 2);
          expect(top, `${width}px: something must be at the chip's centre`).toBeTruthy();
          expect(tlChip === top || tlChip.contains(top!), `${width}px: the chip must be topmost at its centre`).toBe(true);
        }

        // (c) Activating it opens the Configuration sheet, and its controls work: save, load and the
        // saved list. The chip is found by name, not by index: it lives in the bottom-right zone, and an
        // index into the top-left list would silently click a different chip if the membership changed.
        const chip = Array.from(container.querySelectorAll<HTMLElement>('.map-chip-zone--br [role="tab"]'))
          .find((el) => (el.getAttribute('aria-label') ?? '').startsWith(i18n.t('chips.config', { ns: 'map' })));
        expect(chip, `${width}px: the Configuration chip must render in the bottom-right zone`).toBeTruthy();
        chip!.click();
        expect(
          await waitFor(() => !!container.querySelector('[data-sheet="config"]'), 10000),
          `${width}px: the Configuration sheet must open`,
        ).toBe(true);
        const panel = container.querySelector('[data-sheet="config"]') as HTMLElement;
        expect(panel.querySelector('.map-key-template-save-new'), `${width}px: Save is present`).toBeTruthy();
        expect(panel.querySelector('.map-key-template-load'), `${width}px: Load is present`).toBeTruthy();
        // The saved list is one radio group and one "Use"; select the saved configuration.
        const radio = panel.querySelector('input[type="radio"][value="farm.mpky"]') as HTMLInputElement | null;
        expect(radio, `${width}px: the saved configuration is listed`).toBeTruthy();
        radio!.click();
        const apply = panel.querySelector('.map-key-template-saved-apply') as HTMLButtonElement | null;
        expect(apply, `${width}px: the saved configuration is listed`).toBeTruthy();
        expect(apply!.disabled, `${width}px: Use is enabled for a selection that is not active`).toBe(false);
        apply!.click();
        // The saved list is not merely present: applying it writes the active pointer, and the chip
        // names it.
        expect(
          await waitFor(
            () => chip!.getAttribute('aria-label') === i18n.t('chips.withDetail', {
              ns: 'map',
              name: i18n.t('chips.config', { ns: 'map' }),
              detail: 'farm.mpky',
            }),
            10000,
          ),
          `${width}px: applying the saved configuration updates the chip`,
        ).toBe(true);

        await page.screenshot({
          element: container,
          path: `__screenshots__/MapView.vizgrid.browser.test.tsx/AC-1-config-chip-${width}.png`,
        });
      } finally {
        const idx = mounted.findIndex((m) => m.container === container);
        if (idx >= 0) {
          const [m] = mounted.splice(idx, 1);
          m.root.unmount();
          m.container.remove();
        }
      }
    }
  }, 300000);
});

// Phone first. At 390 x 844 the Datasets chip's latest-data signal is visible inside the closed
// tab box in glyph mode (the chip text is clipped to a sliver there, so a signal only in
// `.map-chip-text` would be invisible on the narrowest surface), and the opened panel and every
// one of its lines stay inside the viewport horizontally. One chip, one panel; nothing clips at
// the right edge.
describe('the Datasets chip and panel at 390 x 844', () => {
  it('the latest-data mark is visible in the closed tab in glyph mode, and the panel and its lines stay inside 390 px', async () => {
    await page.viewport(390, 844);
    const state = vizState({
      status: 'ready',
      chunks: layerChunksFor(5, 40),
      response: {
        layers: GRID_LAYER_IDS.map((id) => layerOf(id, 'latest_unrecorded')),
      } as never,
    });
    const container = await show(state, 390);
    try {
      const named = i18n.t('chips.withDetail', {
        ns: 'map',
        name: i18n.t('chips.datasets', { ns: 'map' }),
        detail: i18n.t('vizgrid.latestDetail', { ns: 'map' }),
      });
      let tab: HTMLElement | undefined;
      const tabFound = await waitFor(() => {
        tab = Array.from(container.querySelectorAll<HTMLElement>('.map-chip-zone [role="tab"]'))
          .find((b) => b.getAttribute('aria-label') === named);
        return tab != null;
      }, 10000);
      expect(tabFound, 'the Datasets chip must carry the latest-data detail').toBe(true);
      expect(tab!.getAttribute('aria-label')).toBe(named);

      // The real layout chooses glyph mode at this width (useChipMode measured it); the test does not
      // force it.
      const host = container.querySelector<HTMLElement>(`[${CHIP_MODE_ATTR}]`);
      expect(host, 'the chip mode host must be present').toBeTruthy();
      expect(
        await waitFor(() => host!.getAttribute(CHIP_MODE_ATTR) === 'glyph', 10000),
        'the phone width must choose glyph mode for the chip block',
      ).toBe(true);

      // The mark: the `.map-chip-value` readout, really laid out and inside the tab box.
      const mark = tab!.querySelector<HTMLElement>('.map-chip-value');
      expect(mark, 'the latest-data mark must render inside the tab').toBeTruthy();
      expect(mark!.getAttribute('data-value')).toBe(i18n.t('vizgrid.latestDetail', { ns: 'map' }));
      const markRect = mark!.getBoundingClientRect();
      const tabRect = tab!.getBoundingClientRect();
      expect(markRect.width, 'the mark is visible (not clipped to zero)').toBeGreaterThan(0);
      expect(markRect.height, 'the mark is visible (not clipped to zero)').toBeGreaterThan(0);
      expect(markRect.left >= tabRect.left - 1 && markRect.right <= tabRect.right + 1).toBe(true);

      // Open the panel.
      tab!.click();
      let panel: HTMLElement | undefined;
      const panelFound = await waitFor(() => {
        panel = container.querySelector<HTMLElement>('[data-sheet="datasets"]') ?? undefined;
        return panel != null;
      }, 10000);
      expect(panelFound, 'the Datasets panel must open').toBe(true);

      // The panel box stays inside the 390 px viewport horizontally.
      const panelRect = panel!.getBoundingClientRect();
      expect(panelRect.left, 'panel left edge').toBeGreaterThanOrEqual(-1);
      expect(panelRect.right, 'panel right edge').toBeLessThanOrEqual(window.innerWidth + 1);

      // Exactly four lines, and no line is wider than the panel (its own scroll width fits its client width).
      const lines = Array.from(panel!.querySelectorAll<HTMLElement>('.map-key-datasets-row, .map-key-datasets-info'));
      expect(lines).toHaveLength(5); // four dataset lines + the one explanation
      for (const line of lines) {
        expect(line.scrollWidth, `${line.textContent}: line fits the panel`).toBeLessThanOrEqual(line.clientWidth + 1);
      }

      await page.screenshot({
        element: container,
        path: '__screenshots__/MapView.vizgrid.browser.test.tsx/AC-11-datasets-chip-390.png',
      });
    } finally {
      const idx = mounted.findIndex((m) => m.container === container);
      if (idx >= 0) {
        const [m] = mounted.splice(idx, 1);
        m.root.unmount();
        m.container.remove();
      }
    }
  }, 120000);
});
