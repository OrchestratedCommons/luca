// SPDX-License-Identifier: Apache-2.0

// The analysis-layers toggle as a standalone two-state chip in the bottom-left (BL) chip row
// (one tap, no sheet). Rendered-layout checks in real Chromium (vitest.browser.config.ts,
// css:true), because jsdom applies no CSS and returns zero rects.
//
//   - One click toggles, and no sheet opens: a single real click flips `aria-pressed` and
//     `.sheet-host` does not appear.
//   - It is not in the tablist: the toggle is a sibling, not a `role="tab"`, and is not in the
//     tablist's `aria-owns`.
//   - It is styled as a chip. Measured, not asserted from CSS text: its rect is non-degenerate
//     and its computed background/colour match the chip ON and OFF states across a toggle,
//     compared against a real neighbouring chip tab in the same mount, never against a
//     constant.
//   - It is position-stable: the first child in the BL zone, and still first at a narrow width
//     where the row wraps (a high-frequency control must not move).
//
// There are no CSS-source-text assertions anywhere, only geometry and computed style.
//
// The mount is the real MapView on the location surface (same network seams as the attribution
// lane): the tile/config/data path is not under test, but the surface must settle READY for the
// chips to lay out.

import { describe, it, expect, vi } from 'vitest';
import '../../node_modules/leaflet/dist/leaflet.css';
import '../styles/tokens.css';
import '../styles/MapView.css';
import '../styles/MapLayers.css';
import { stateOverride, waitFor, clickAt, describeHit, assertNonDegenerate, mountMapView, toggleChip, chipTabs } from './AnalysisLayersToggleChip.layout.browser.testSupport';

vi.mock('../hooks/useVizgridMap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useVizgridMap')>();
  return {
    ...actual,
    useVizgridMap: (input: never) => stateOverride.value ?? actual.useVizgridMap(input),
  };
});

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getLocationDetail: vi.fn(),
    getLocationPreflight: vi.fn(),
    getPolygonsOverlay: vi.fn(async () => ({ features: [] })),
    getExportPermission: vi.fn(async () => ({ export_permission: true })),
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

describe('one click toggles, and no sheet opens', () => {
  it('a single real click flips aria-pressed on the standalone chip and .sheet-host does NOT appear', async () => {
    const h = await mountMapView(1200);
    try {
      const chip = toggleChip(h.container);
      // zarrOn starts true ⇒ the standalone chip starts pressed.
      expect(chip.getAttribute('aria-pressed')).toBe('true');
      // Precondition: the sheet is closed.
      expect(h.container.querySelector('.sheet-host')).toBeNull();

      // A real-coordinate click on the toggle's own centre — the toggle must actually
      // be the topmost element there (not occluded), and it must flip.
      const hit = clickAt(chip);
      expect(hit !== null && (hit === chip || chip.contains(hit)),
        `the standalone chip must be the element hit at its own centre; it hit ${describeHit(hit, chip)}`).toBe(true);
      await waitFor(() => chip.getAttribute('aria-pressed') === 'false');
      expect(chip.getAttribute('aria-pressed'), 'one click must flip the chip OFF').toBe('false');

      // The key property: no sheet opens.
      expect(h.container.querySelector('.sheet-host'),
        'clicking the toggle must NOT open a sheet').toBeNull();
      // And it still toggles back ON on a second click (still no sheet).
      clickAt(chip);
      await waitFor(() => chip.getAttribute('aria-pressed') === 'true');
      expect(chip.getAttribute('aria-pressed')).toBe('true');
      expect(h.container.querySelector('.sheet-host')).toBeNull();
    } finally {
      h.cleanup();
    }
  }, 40000);
});

describe('it is not in the tablist', () => {
  it('the toggle is a plain sibling button (no role=tab) and is NOT named in the tablist aria-owns', async () => {
    const h = await mountMapView(1200);
    try {
      const chip = toggleChip(h.container);
      // It is NOT a tab: it carries no role=tab, and it DOES carry aria-pressed
      // (a state that is not valid on role=tab).
      expect(chip.getAttribute('role'), 'the toggle must not be role=tab').not.toBe('tab');
      expect(chip.getAttribute('aria-pressed')).not.toBeNull();

      // The tablist's membership is by aria-owns. None of its owned ids may resolve
      // to the toggle — it is structurally free of the tablist by design.
      const tablist = (h.container.querySelector('.map-chip-zone--bl [role="tablist"]')
        // `MapChipTablistOwner` renders exactly once, so the unscoped query cannot mis-select, but prefer
        // the BL-scoped node so the assertion says what it means if a second tablist is ever
        // introduced.
        ?? h.container.querySelector('[role="tablist"]'));
      expect(tablist, 'the tablist must be present').not.toBeNull();
      const owns = tablist!.getAttribute('aria-owns');
      expect(owns, 'the tablist must declare aria-owns').not.toBeNull();
      // The toggle is a button, not a tab: its nearest tab-role is none. Confirm the
      // toggle is NOT inside any role=tab, and its id (it has none) is not owned.
      expect(chip.closest('[role="tab"]'), 'the toggle must not be a descendant of any tab').toBeNull();
      // The toggle carries no id, so it cannot be referenced by aria-owns at all.
      expect(chip.getAttribute('id')).toBeNull();
      // DOM containment: the tablist owns no children (aria-owns relationship only),
      // so the toggle is a sibling in the same zone container, not a tablist child.
      expect(tablist!.contains(chip), 'the tablist must not be an ancestor of the toggle').toBe(false);
    } finally {
      h.cleanup();
    }
  }, 40000);
});

describe('it is styled as a chip (measured, positive control)', () => {
  it('the toggle rect is non-degenerate and its computed background/colour match the chip ON and OFF states across a toggle', async () => {
    const h = await mountMapView(1200);
    try {
      const chip = toggleChip(h.container);
      assertNonDegenerate(chip.getBoundingClientRect(), 'toggle chip');

      // Positive control: the chip ON/OFF states come from a real neighbouring chip tab in the same
      // mount, never from a constant.
      // (a) The chip OFF state = a non-selected neighbouring tab. The tab is not in BL, so this lookup
      //     is map-wide; the layers tab lives in TL.
      const tabs = chipTabs(h.container);
      expect(tabs.length, 'the map must hold chip tabs for the positive control').toBeGreaterThan(0);
      const offTab = tabs.find((t) => t.getAttribute('aria-selected') === 'false');
      expect(offTab, 'a non-selected chip tab must be present for the OFF positive control').toBeTruthy();
      const chipOffBg = getComputedStyle(offTab!).backgroundColor;
      const chipOffColor = getComputedStyle(offTab!).color;

      // (b) The chip ON state = a selected tab. Open the layers sheet via its TAB (not
      // the toggle) so the layers tab becomes aria-selected=true.
      const layersTab = tabs.find((t) => t.getAttribute('aria-label')?.toLowerCase().startsWith('layers'));
      expect(layersTab, 'a real layers chip tab must be present').toBeTruthy();
      clickAt(layersTab!);
      const opened = await waitFor(() => {
        const lt = chipTabs(h.container).find((t) => t.getAttribute('aria-selected') === 'true');
        return !!lt && !!h.container.querySelector('.sheet-host');
      });
      expect(opened, 'opening the layers sheet via its tab must select it (chip ON state)').toBe(true);
      const onTab = chipTabs(h.container).find((t) => t.getAttribute('aria-selected') === 'true');
      expect(onTab, 'the selected layers tab must carry the chip ON state').toBeTruthy();
      const chipOnBg = getComputedStyle(onTab!).backgroundColor;
      const chipOnColor = getComputedStyle(onTab!).color;
      // Close the sheet again so the rest of A3 starts from the closed layout.
      clickAt(onTab!);
      await waitFor(() => !h.container.querySelector('.sheet-host'));

      // The toggle starts ON (zarrOn=true ⇒ aria-pressed=true): it must match the chip
      // ON state exactly.
      expect(chip.getAttribute('aria-pressed')).toBe('true');
      const onBg = getComputedStyle(chip).backgroundColor;
      const onColor = getComputedStyle(chip).color;
      expect(onBg, 'toggle ON background must equal the chip ON background').toBe(chipOnBg);
      expect(onColor, 'toggle ON colour must equal the chip ON colour').toBe(chipOnColor);

      // Flip the toggle OFF: it must now match the chip OFF state exactly.
      clickAt(chip);
      await waitFor(() => chip.getAttribute('aria-pressed') === 'false');
      const offBg = getComputedStyle(chip).backgroundColor;
      const offColor = getComputedStyle(chip).color;
      expect(offBg, 'toggle OFF background must equal the chip OFF background').toBe(chipOffBg);
      expect(offColor, 'toggle OFF colour must equal the chip OFF colour').toBe(chipOffColor);

      // And the two chip states are genuinely different (the comparison is not vacuous).
      expect(chipOnBg, 'the chip ON and OFF backgrounds must differ for the comparison to be meaningful')
        .not.toBe(chipOffBg);
    } finally {
      h.cleanup();
    }
  }, 40000);
});

// The in-sheet analysis control is removed from MapView: opening the layers sheet must render no
// analysis control inside it. This is the browser-lane twin of the jsdom check. The positive
// control is mandatory: the layers tab must still exist and the sheet must actually open, or this
// test passes merely because nothing rendered.
describe('the layers sheet holds NO analysis control (in-sheet toggle removed)', () => {
  it('opening the S1 layers sheet renders no .zarr-master-toggle and no [aria-pressed] inside .sheet-host, and the chip stays in the BL zone', async () => {
    const h = await mountMapView(1200);
    try {
      const chip = toggleChip(h.container);

      // Positive control: the layers chip tab still exists...
      const layersTab = chipTabs(h.container).find((t) => t.getAttribute('aria-label')?.toLowerCase().startsWith('layers'));
      expect(layersTab, 'the layers chip tab must still exist (MAP_CHIP_ORDER unchanged)').toBeTruthy();

      // ...and the sheet actually opens via its tab (not merely nothing happening).
      clickAt(layersTab!);
      const opened = await waitFor(() => !!h.container.querySelector('.sheet-host'));
      expect(opened, 'the S1 layers sheet must actually open (positive control)').toBe(true);

      // No analysis control inside the sheet: neither the old in-sheet toggle (which rendered
      // `<label className="zarr-master-toggle">`) nor any aria-pressed control.
      expect(h.container.querySelector('.sheet-host .zarr-master-toggle'),
        'the S1 layers sheet must render NO in-sheet AnalysisLayersToggle').toBeNull();
      expect(h.container.querySelector('.sheet-host [aria-pressed]'),
        'the S1 layers sheet must render NO aria-pressed control').toBeNull();

      // The standalone chip is still in the BL zone while the sheet is open: the removal did not
      // disturb the map-surface control's mount.
      expect(chip.closest('.map-chip-zone--bl'),
        'the standalone chip must still be in the BL zone while the sheet is open').not.toBeNull();
    } finally {
      h.cleanup();
    }
  }, 40000);
});

describe('position-stable: first child in the BL zone, leading at a wrapping width', () => {
  it('the toggle is the first child of the BL zone at wide and narrow widths, and leads the row when it wraps', async () => {
    for (const width of [1200, 420]) {
      const h = await mountMapView(width);
      try {
        const zone = h.container.querySelector<HTMLElement>('.map-chip-zone--bl');
        expect(zone, `BL zone must be present at width ${width}`).not.toBeNull();
        const chip = toggleChip(h.container);

        // FIRST child in the BL zone (DOM order = visual leading edge).
        expect(zone!.firstElementChild === chip,
          `width ${width}: the toggle must be the FIRST child of the BL zone`).toBe(true);

        // Leading: the toggle is the LEFTMOST non-degenerate element in the BL zone.
        assertNonDegenerate(chip.getBoundingClientRect(), 'toggle chip');
        const chipLeft = chip.getBoundingClientRect().left;
        // The sweep is map-wide: the lookup uses `chipTabs` rather than a BL-only list because BL holds
        // no sheet chips. The claim measured here is "the BL toggle leads every chip tab on the map".
        for (const tab of chipTabs(h.container)) {
          expect(tab.getBoundingClientRect().left,
            `width ${width}: every chip tab on the map must sit at/right of the BL toggle (toggle is leading)`).toBeGreaterThanOrEqual(chipLeft - 0.5);
        }
      } finally {
        h.cleanup();
      }
    }
  }, 40000);
});
