// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi } from 'vitest';
import '../../node_modules/leaflet/dist/leaflet.css';
import '../styles/tokens.css';
import '../styles/MapView.css';
import '../styles/MapLayers.css';
import i18n from '../lib/i18n';
import { stateOverride, waitFor, clickAt, assertNonDegenerate, mountMapView, toggleChip, chipTabs, zoomChip, declaredLaneBottom } from './AnalysisLayersToggleChip.layout.browser.testSupport';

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

// Panel composition (the live-zoom disclosure chip).
// The real MapView mount above is reused: the chip is the `.map-live-zoom-chip` button, the
// panel is `.map-live-zoom-panel` containing `.map-pixel-scale-readout`. These checks are
// geometry (computed rects/styles), so they belong in the browser lane.

describe('the chip is in the BL chip row and the zoom lane is gone', () => {
  it('the live-zoom chip rect lies inside the BL zone; no retired 296px lane; the analysis toggle stays first child', async () => {
    const h = await mountMapView(1200);
    try {
      const zone = h.container.querySelector<HTMLElement>('.map-chip-zone--bl');
      expect(zone).not.toBeNull();
      const chip = zoomChip(h.container);
      assertNonDegenerate(chip.getBoundingClientRect(), 'live-zoom chip');

      // The chip's rect lies INSIDE the BL zone's rect.
      const chipRect = chip.getBoundingClientRect();
      const zoneRect = zone!.getBoundingClientRect();
      expect(chipRect.left, 'chip left must be >= zone left').toBeGreaterThanOrEqual(zoneRect.left - 0.5);
      expect(chipRect.right, 'chip right must be <= zone right').toBeLessThanOrEqual(zoneRect.right + 0.5);
      expect(chipRect.top, 'chip top must be >= zone top').toBeGreaterThanOrEqual(zoneRect.top - 0.5);
      expect(chipRect.bottom, 'chip bottom must be <= zone bottom').toBeLessThanOrEqual(zoneRect.bottom + 0.5);

      // The retired 296px zoom-indicator lane is gone: the chip's computed `bottom` must not resolve to
      // the retired lane, and the retired token must not exist on the zone.
      expect(getComputedStyle(chip).bottom, 'chip must not be positioned by the retired 296px lane')
        .not.toMatch(/296/);
      expect(zone!.style.getPropertyValue('--luc-zone-bl-zoom-indicator'), 'retired lane must not be set')
        .toBe('');

      // Positive control: the BL zone holds >= 2 non-degenerate chips (analysis toggle + the live-zoom
      // chip + the tabs), otherwise containment passes on an empty row.
      const zoneChips = Array.from(zone!.querySelectorAll('button')).filter(
        (b) => b.getBoundingClientRect().width > 0 && b.getBoundingClientRect().height > 0);
      expect(zoneChips.length, 'BL zone must hold >= 2 non-degenerate chips').toBeGreaterThanOrEqual(2);

      // The analysis toggle is still the first child (the chip is not first).
      expect(zone!.firstElementChild !== chip, 'the live-zoom chip must NOT be the first child')
        .toBe(true);
    } finally {
      h.cleanup();
    }
  }, 40000);
});

describe('the chip reveals its panel (closed by default, no sheet)', () => {
  it('one real click flips aria-expanded and mounts .map-live-zoom-panel; a second closes; .sheet-host never appears', async () => {
    const h = await mountMapView(1200);
    try {
      const chip = zoomChip(h.container);
      // Closed by default.
      expect(chip.getAttribute('aria-expanded')).toBe('false');
      expect(h.container.querySelector('.map-live-zoom-panel')).toBeNull();

      // One real-coordinate click opens the panel.
      const hit = clickAt(chip);
      expect(hit !== null && (hit === chip || chip.contains(hit)),
        'the live-zoom chip must be the element hit at its own centre').toBe(true);
      const opened = await waitFor(() => !!h.container.querySelector('.map-live-zoom-panel'));
      expect(opened, 'one click must mount the panel').toBe(true);
      expect(chip.getAttribute('aria-expanded')).toBe('true');
      // No sheet opens.
      expect(h.container.querySelector('.sheet-host'), 'opening the panel must NOT open a sheet').toBeNull();

      // With the panel open, the open state and the displacement must actually apply to .map-content.
      // The state is published by ZoomLevelIndicator.tsx onto the .map-content ancestor (captured at
      // open time), and MapView.css computes the lane shift under [data-bl-panel-open].
      const mapContent = h.container.querySelector<HTMLElement>('.map-content');
      expect(mapContent, 'the .map-content ancestor must be present to carry the open state').not.toBeNull();
      expect(mapContent!.hasAttribute('data-bl-panel-open'),
        'AC-B3: .map-content must carry data-bl-panel-open while the panel is open').toBe(true);

      // The chip row is an invariant, not a displaced lane (--luc-zone-bl-chip carries no
      // --luc-zone-bl-panel-shift term). It must read the same rect open and closed; if it ever
      // shifts, the shift got attached to the wrong lane.
      const zone = h.container.querySelector<HTMLElement>('.map-chip-zone--bl');
      const zoneOpenTop = zone!.getBoundingClientRect().top;

      // A declared (displaced) lane slot must read shifted while the panel is open. Use the downsampled
      // lane: it is declared on .map-content and carries the shift term, so a real probe forces
      // resolution.
      const shiftedBottom = declaredLaneBottom(mapContent!, '--luc-zone-bl-downsampled');

      // A second click closes it.
      clickAt(chip);
      const closed = await waitFor(() => !h.container.querySelector('.map-live-zoom-panel'));
      expect(closed, 'a second click must close the panel').toBe(true);
      expect(chip.getAttribute('aria-expanded')).toBe('false');
      expect(h.container.querySelector('.sheet-host')).toBeNull();

      // The leak, witnessed after close: assert the cause (attribute + height property gone) and the
      // symptom (the displaced lane slot releases back to its unshifted value). Without the cleanup,
      // the attribute and height would persist and the downsampled slot would stay shifted.
      expect(mapContent!.hasAttribute('data-bl-panel-open'),
        'AC-B3: .map-content must NOT carry data-bl-panel-open after the panel closes (the leak)').toBe(false);
      expect(mapContent!.style.getPropertyValue('--luc-zone-bl-panel-height'),
        'AC-B3: --luc-zone-bl-panel-height must be removed from .map-content after the panel closes (the leak)').toBe('');

      // The displacement releases: the declared downsampled slot reads un-shifted now.
      const unshiftedBottom = declaredLaneBottom(mapContent!, '--luc-zone-bl-downsampled');
      expect(unshiftedBottom, 'AC-B3: the downsampled lane slot must release (unshifted) after the panel closes').toBeLessThan(shiftedBottom);

      // The chip row is an invariant: it reads the same rect open and closed.
      const zoneClosedTop = h.container.querySelector<HTMLElement>('.map-chip-zone--bl')!.getBoundingClientRect().top;
      expect(Math.abs(zoneClosedTop - zoneOpenTop),
        'AC-B3: the chip row must NOT move when the panel opens/closes (invariant, no shift on --luc-zone-bl-chip)')
        .toBeLessThan(0.5);
    } finally {
      h.cleanup();
    }
  }, 40000);
});

describe('the disclosure chip is actually styled (filled state)', () => {
  it('the chip chrome matches a real neighbouring chip; the OPEN state matches a selected tab; the > guard holds', async () => {
    const h = await mountMapView(1200);
    try {
      const chip = zoomChip(h.container);
      const neighbour = toggleChip(h.container); // .zarr-master-chip: the real neighbour
      assertNonDegenerate(chip.getBoundingClientRect(), 'live-zoom chip');

      // Limb 1: the state-independent chrome equals the real neighbour (never a constant).
      // background/color/border-color are state-dependent (the neighbour starts pressed/filled while
      // the chip starts closed/unfilled), so they are not compared here; they are covered by the
      // open/closed state comparisons below.
      for (const prop of ['borderRadius', 'padding', 'fontSize', 'boxShadow', 'borderTopWidth'] as const) {
        const chipVal = getComputedStyle(chip)[prop];
        const nbrVal = getComputedStyle(neighbour)[prop];
        expect(chipVal, `chip ${prop} must equal the neighbouring chip's (X1)`).toBe(nbrVal);
      }
      // Limb 2, non-vacuity: the neighbour's values are the rule's, not UA defaults.
      expect(getComputedStyle(neighbour).borderRadius, 'chip chrome must be the 999px pill').toBe('999px');
      expect(getComputedStyle(neighbour).boxShadow, 'chip chrome must carry the shadow (not UA none)').not.toBe('none');

      // Closed state: the chip background must equal a non-selected chip tab (the OFF vocabulary of the
      // row), and differ from the filled treatment.
      const offTab = chipTabs(h.container).find((t) => t.getAttribute('aria-selected') === 'false');
      expect(offTab, 'a non-selected chip tab must exist for the OFF comparison').toBeTruthy();
      const closedBg = getComputedStyle(chip).backgroundColor;
      expect(closedBg, 'closed chip background must equal a non-selected tab (OFF state)').toBe(getComputedStyle(offTab!).backgroundColor);

      // Limb 3: with the panel open, the chip takes the filled treatment, equal to a selected chip tab
      // and different from its own closed background. (Open the layers sheet via its tab to get a
      // selected tab.)
      const layersTab = chipTabs(h.container).find((t) => t.getAttribute('aria-label')?.toLowerCase().startsWith('layers'));
      expect(layersTab, 'a layers chip tab must exist for the D-C positive control').toBeTruthy();
      clickAt(layersTab!);
      const openedTab = await waitFor(() => {
        const sel = chipTabs(h.container).find((t) => t.getAttribute('aria-selected') === 'true');
        return !!sel && !!h.container.querySelector('.sheet-host');
      });
      expect(openedTab, 'the layers sheet must open so its tab is selected').toBe(true);
      const selectedTabBg = getComputedStyle(chipTabs(h.container).find((t) => t.getAttribute('aria-selected') === 'true')!).backgroundColor;

      // Open the live-zoom panel and compare the chip's OPEN background.
      clickAt(zoomChip(h.container));
      await waitFor(() => !!h.container.querySelector('.map-live-zoom-panel'));
      const openBg = getComputedStyle(zoomChip(h.container)).backgroundColor;
      expect(openBg, 'D-C: the open chip background must equal a selected tab (filled treatment)').toBe(selectedTabBg);
      expect(openBg, 'D-C: the open chip must differ from its own closed background').not.toBe(closedBg);

      // Limb 4, negative control (the `>` guard): an [aria-expanded] element mounted one level deeper
      // than a direct child receives none of the chrome.
      const zone = h.container.querySelector<HTMLElement>('.map-chip-zone--bl')!;
      const nested = document.createElement('div');
      nested.className = 'nested-aria-expanded-probe';
      const nestedBtn = document.createElement('button');
      nestedBtn.setAttribute('type', 'button');
      nestedBtn.setAttribute('aria-expanded', 'false');
      nestedBtn.textContent = 'nested probe';
      nested.appendChild(nestedBtn);
      zone.appendChild(nested);
      const nestedStyle = getComputedStyle(nestedBtn);
      expect(nestedStyle.borderRadius, 'a nested [aria-expanded] must NOT get the chip chrome (> guard)').not.toBe('999px');
      nested.remove();
    } finally {
      h.cleanup();
    }
  }, 40000);
});

// There is no sheet for the View chip: it is gone, and the Live-zoom chip opens the bottom-left
// panel one pitch above the chip row. The test asserts where the panel sits, not only whether it
// exists: a sheet host lives at the top of the modal, so a readout placed there would render over
// the Location Map title bar and the Basemap chip, far from the chip that opened it.
describe('the View chip is GONE; the Live-zoom chip alone opens the panel, in place', () => {
  // The absence is asserted through the i18n key the chip label comes from. A type check cannot
  // reach a chip through a string key (t('chips.status')), so this test is what catches a leftover
  // reference to the removed chip.
  it('no View/Status tab exists, and the Live-zoom chip opens exactly one panel ABOVE the chip block', async () => {
    const h = await mountMapView(1200);
    try {
      // The absence, asserted through the same i18n key the old chip used, so if the label is ever
      // re-introduced under that key this goes red rather than passing on a lookup miss.
      const statusTabLabel = i18n.getFixedT(i18n.language, 'map')('chips.status');
      const statusTab = chipTabs(h.container).find((t) => t.getAttribute('aria-label') === statusTabLabel);
      expect(statusTab, 'the View chip must NOT exist — increment 6 removed it as duplicative').toBeFalsy();

      // Positive control: the lookup mechanism still works, so the absence above is a real absence and
      // not a broken query. `chips.layers` resolves to a tab that is there.
      const layersLabel = i18n.getFixedT(i18n.language, 'map')('chips.layers');
      expect(chipTabs(h.container).find((t) => t.getAttribute('aria-label') === layersLabel),
        'positive control: the same lookup finds a chip that DOES exist').toBeTruthy();

      const chip = h.container.querySelector<HTMLElement>('.map-live-zoom-chip');
      expect(chip, 'the Live-zoom chip is now the sole control').toBeTruthy();
      expect(h.container.querySelector('.map-live-zoom-panel'), 'closed to begin with').toBeNull();

      clickAt(chip!);
      const panelUp = await waitFor(() => !!h.container.querySelector('.map-live-zoom-panel'));
      expect(panelUp, 'the chip must open the live-zoom panel').toBe(true);

      expect(h.container.querySelector('.sheet-host'),
        'AC-B3: no sheet host may appear — the chip opens the BL panel, not a sheet').toBeNull();
      expect(h.container.querySelectorAll('.map-live-zoom-panel').length,
        'exactly one panel, always').toBe(1);
      expect(h.container.querySelector('.map-live-zoom-panel .map-pixel-scale-readout'),
        'the panel must carry the readout itself').not.toBeNull();

      // Position, measured as rectangles rather than asserted as an intention.
      const panel = h.container.querySelector<HTMLElement>('.map-live-zoom-panel')!.getBoundingClientRect();
      const row = h.container.querySelector<HTMLElement>('.map-chip-zone--bl')!.getBoundingClientRect();
      // eslint-disable-next-line no-console
      console.log(`[AC-B6 position] panel bottom ${panel.bottom.toFixed(1)} vs chip-block top ${row.top.toFixed(1)}`);
      expect(panel.bottom, 'the panel must sit ABOVE the chip block, not over the modal header')
        .toBeLessThanOrEqual(row.top + 1);
    } finally {
      h.cleanup();
    }
  }, 40000);
});

describe('the panel is composed as specified', () => {
  it('the panel is a DIRECT CHILD of the BL zone, position:absolute, above the chip row, NOT a flex item; readout stays static', async () => {
    const h = await mountMapView(1200);
    try {
      const zone = h.container.querySelector<HTMLElement>('.map-chip-zone--bl');
      expect(zone).not.toBeNull();
      const chip = zoomChip(h.container);
      clickAt(chip);
      const opened = await waitFor(() => !!h.container.querySelector('.map-live-zoom-panel'));
      expect(opened, 'the panel must open to assert composition').toBe(true);

      const panel = h.container.querySelector<HTMLElement>('.map-live-zoom-panel')!;
      const readout = h.container.querySelector<HTMLElement>('.map-live-zoom-panel .map-pixel-scale-readout');

      // 1: direct child of .map-chip-zone--bl, and position:absolute.
      expect(panel.parentElement, 'panel must be a DIRECT child of the BL zone').toBe(zone);
      expect(getComputedStyle(panel).position, 'panel must be position:absolute (NOT a flex item)').toBe('absolute');

      // Positive control: the row holds >= 2 chips and the panel rect is non-degenerate.
      const chips = Array.from(zone!.querySelectorAll('button')).filter(
        (b) => b.getBoundingClientRect().width > 0 && b.getBoundingClientRect().height > 0);
      expect(chips.length, 'BL zone must hold >= 2 non-degenerate chips').toBeGreaterThanOrEqual(2);
      assertNonDegenerate(panel.getBoundingClientRect(), 'panel');

      // 2: not a chip-row flex item: the panel's bottom edge is above the chip row's top edge (it is
      // not on the row baseline).
      const panelRect = panel.getBoundingClientRect();
      const zoneRect = zone!.getBoundingClientRect();
      expect(panelRect.bottom, 'AC-B13: panel bottom must sit above the chip row top (not on the row)').toBeLessThan(zoneRect.top);

      // 3: the readout is inside the panel and its own position is static.
      expect(readout, 'the readout must be inside the panel').not.toBeNull();
      expect(panel.contains(readout!), 'the readout must be a descendant of the panel').toBe(true);
      expect(getComputedStyle(readout!).position, 'the readout must stay static (no positioning of its own)').toBe('static');

      // 4: the disclosure button is still a direct child and still carries the chip chrome.
      expect(chip.parentElement, 'the disclosure button must remain a direct child of the zone').toBe(zone);
      expect(getComputedStyle(chip).borderRadius, 'the disclosure button must still carry the chip chrome').toBe('999px');
    } finally {
      h.cleanup();
    }
  }, 40000);
});
