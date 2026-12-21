// SPDX-License-Identifier: Apache-2.0
//
// The quadrant placement contract, measured in real Chromium for all four zones and both map widths.
//
// The jsdom half of this claim is `mapChipQuadrant.test.tsx`: the panel carries the zone's `data-quadrant`. That half
// cannot see geometry (jsdom applies no CSS and returns zero rects). The geometry half is the contract itself, that
// the panel opens pinned to the quadrant of the chip that opened it, and it lives in CSS:
// `web/src/styles/MapView.css` `.map-container > .sheet-host[data-quadrant=...]`. This file measures it. The e2e
// (`tests/e2e/map-ux.e2e.mjs` step E) requires every panel to lie wholly on its chip's side of the map's vertical
// mid-line, so the width rule has to cover every quadrant: a `bl` panel that kept the base
// `width: max-content; min-width: min(300px, 100% - 16px)` would be 300px wide against a ~175px half at phone width.
//
// The width rule must not go too far the other way either: `min-width: 0` would make the half-width cap the only
// constraint, so at the phone map width every panel would be 159px wide and the panel's own controls would be
// clipped (the Layers opacity row's 193px of controls would run past the panel's right edge into
// `.sheet-host__body`'s `overflow-x: hidden`). The CSS therefore keeps the base 300px floor
// (`min-width: min(300px, calc(100% - 16px))`), which beats the cap below a ~632px map.
//
// The contract, the same limbs the e2e asserts, measured at two widths:
//   A. the panel lies wholly inside the map box (both widths);
//   B. it is anchored in its chip's band against the horizontal mid-line (tl/tr: top < cy; bl/br: bottom > cy)
//      (both widths);
//   C. it is anchored to its chip's corner side (both widths). On a wide map that is the strong form: wholly on that
//      side of the vertical mid-line (tl/bl: right <= cx; tr/br: left >= cx). On a narrow map (below the crossover
//      the floor wins) it is the corner form: the panel's near edge sits at the map's own 8px inset, and the panel
//      may cross the mid-line;
//   D. its contents fit (both widths): no interactive control past the panel's own edge, and no horizontal overflow
//      in `.sheet-host__body` (which hides it, so a control past the edge is unreachable). This is the limb that goes
//      red when the floor is removed.
//
// Limb C's wide form is why a `bl` case is here: no production zone carries a sheet chip in `bl` today
// (`mapChipZones.ts`: `bl: []`, the BL members are the leading/live-zoom slots), so the e2e can never reach a bl panel
// and this is the only lane that can. `bl` is `SheetHost`'s declared default and a quadrant a later placement change
// can use.
//
// Positive control: the map box is asserted to be the exact width under test, every rect is required to be
// non-degenerate, and the fit limb counts the controls it measured. At the narrow width the base rule's 300px floor
// is asserted to be wider than the half-width cap, so limb D is exercised at a width where the cap alone cannot
// satisfy it.
//
// Negative control: with the floor removed from the quadrant rule (`min-width: 0` restored) the narrow-width cases
// fail on limb D (the Layers opacity number input's right edge is past the panel's right edge) and the wide-width
// cases stay green.

import { describe, it, expect } from 'vitest';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import '../../styles/MapView.css';
import '../../styles/MapLayers.css';
import MapChipBlock, { type ChipZone } from './MapChipBlock';
import { useMapChipBlock } from './useMapChipBlock';
import type { SheetId } from './types';

/** The phone map box measured on the order path at a 390x844 viewport (e2e step E@390x844: `.map-content` capped at
 *  90vw = 351px, `.map-container` = its width). Fixed here so the geometry does not depend on the browser lane's own
 *  viewport: `max-width: 90vw` on `.map-content` does not bind a 350px box in a desktop-width window. */
const PHONE_MAP_WIDTH = 350;
/** The desktop map box measured on the order path at a 1210x915 viewport (e2e step E@1210x915: `.map-content` is its
 *  declared 800px, under the 90vw cap). Above the crossover, so the cap binds and the mid-line limb is asserted. */
const DESKTOP_MAP_WIDTH = 800;
const MAP_HEIGHT = 600;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean, timeout = 5000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await wait(50);
  }
  return fn();
}

/** The widest real row the panels render, with the real classes and the real control widths: the Layers panel's opacity
 *  row (`.map-key-row`: checkbox 13 + swatch 12 + label + range 72 + number 52 + the `%` unit = 193px of controls,
 *  measured at 390x844 as `x: 41..234`), the row a 159px cap would clip. Limb D is measured on these controls,
 *  not on a stand-in box. */
function LayersBody() {
  return (
    <div className="map-key-row">
      <input className="map-key-toggle" type="checkbox" aria-label="layer" />
      <span className="map-key-swatch" aria-hidden="true" />
      <span className="map-key-label">Above and below ground biomass loss</span>
      <span className="map-key-opacity-row">
        <input className="map-key-opacity" type="range" min={0} max={100} step={1} defaultValue={70} aria-label="intensity" />
        <input className="map-key-opacity-value" type="number" min={0} max={100} step={1} defaultValue={70} aria-label="intensity value" />
        <span className="map-key-opacity-unit" aria-hidden="true">%</span>
      </span>
    </div>
  );
}

function Surface({ zone, sheet, width }: { zone: ChipZone; sheet: SheetId; width: number }) {
  const block = useMapChipBlock();
  const zones: Record<ChipZone, readonly SheetId[]> = { tl: [], tr: [], br: [], bl: [] };
  (zones as Record<ChipZone, SheetId[]>)[zone] = [sheet];
  return (
    // `maxWidth: 'none'`: the dialog's 90vw viewport cap is not part of the quadrant contract, and this lane's own
    // window (~414px wide) would otherwise cap the desktop box at ~373px, below the ~632px crossover the desktop
    // describe block is about. The box under test is the width passed in; the CSS under test is the quadrant rule.
    <div className="map-content" style={{ width: `${width}px`, height: `${MAP_HEIGHT}px`, maxWidth: 'none' }}>
      <div className="map-container">
        <MapChipBlock
          block={block}
          zones={zones}
          sheets={[sheet]}
          renderSheet={() => <LayersBody />}
        />
      </div>
    </div>
  );
}

function mount(zone: ChipZone, sheet: SheetId, width: number): { host: HTMLElement; root: Root; cleanup: () => void } {
  const host = document.createElement('div');
  host.style.position = 'fixed';
  host.style.left = '0';
  host.style.top = '0';
  document.body.appendChild(host);
  const root = createRoot(host);
  flushSync(() => root.render(<Surface zone={zone} sheet={sheet} width={width} />));
  return { host, root, cleanup: () => { root.unmount(); host.remove(); } };
}

const rectOf = (el: Element) => {
  const b = el.getBoundingClientRect();
  return { x: b.x, y: b.y, right: b.right, bottom: b.bottom, width: b.width, height: b.height };
};

const CASES: ReadonlyArray<{ zone: ChipZone; sheet: SheetId }> = [
  { zone: 'tl', sheet: 'layers' },
  { zone: 'tr', sheet: 'basemap' },
  { zone: 'br', sheet: 'style' },
  { zone: 'bl', sheet: 'clear' },
];

/** The limbs every case shares: A (inside the map), B (the band anchor) and D (the contents fit). Returns the control
 *  count so the caller can assert the fit limb was not vacuous. */
function assertCommonLimbs(host: HTMLElement, zone: ChipZone, width: number): number {
  const map = rectOf(host.querySelector('.map-container')!);
  const panel = rectOf(host.querySelector('.sheet-host')!);
  const body = host.querySelector<HTMLElement>('.sheet-host__body')!;

  // Positive control: the rects are real and the map is the box this case is about.
  expect(Math.round(map.width), 'the map box must be the width under test').toBe(width);
  expect(panel.width, 'the panel must have a non-degenerate width').toBeGreaterThan(0);
  expect(panel.height, 'the panel must have a non-degenerate height').toBeGreaterThan(0);

  // A. wholly inside the map.
  expect(panel.x, `panel ${JSON.stringify(panel)} is outside the map ${JSON.stringify(map)}`).toBeGreaterThanOrEqual(map.x - 1);
  expect(panel.y, `panel ${JSON.stringify(panel)} is outside the map ${JSON.stringify(map)}`).toBeGreaterThanOrEqual(map.y - 1);
  expect(panel.right, `panel ${JSON.stringify(panel)} is outside the map ${JSON.stringify(map)}`).toBeLessThanOrEqual(map.right + 1);
  expect(panel.bottom, `panel ${JSON.stringify(panel)} is outside the map ${JSON.stringify(map)}`).toBeLessThanOrEqual(map.bottom + 1);

  // B. anchored in the chip's band against the horizontal mid-line.
  const cy = map.y + map.height / 2;
  if (zone === 'tl' || zone === 'tr') {
    expect(panel.y, `the ${zone} panel must be anchored above the mid-line ${cy}`).toBeLessThan(cy);
  } else {
    expect(panel.bottom, `the ${zone} panel must be anchored below the mid-line ${cy}`).toBeGreaterThan(cy);
  }

  // D. the contents fit: no interactive control past the panel's own edge, and no horizontal overflow in the body
  // (which hides it: `.sheet-host__body { overflow-x: hidden }`, so a control past the edge cannot be reached).
  const controls = [...host.querySelectorAll('.sheet-host input, .sheet-host button, .sheet-host select, .sheet-host [role="slider"]')]
    .map((el) => ({ cls: typeof (el as HTMLElement).className === 'string' ? (el as HTMLElement).className : el.tagName, box: rectOf(el) }))
    .filter((c) => c.box.width > 0 && c.box.height > 0);
  expect(controls.length, 'the panel must render interactive controls for the fit limb to measure').toBeGreaterThan(0);
  const pastEdge = controls.filter((c) => c.box.x < panel.x - 1 || c.box.right > panel.right + 1);
  expect(pastEdge.length, `control(s) outside the panel box ${JSON.stringify(panel)}: ${JSON.stringify(pastEdge.map((c) => ({ cls: c.cls, box: c.box })))}`).toBe(0);
  expect(body.scrollWidth, 'the panel body must not overflow horizontally (it is hidden, so a control past it is unreachable)')
    .toBeLessThanOrEqual(body.clientWidth + 1);
  return controls.length;
}

describe('the quadrant contract at the phone map width (the floor beats the cap)', () => {
  for (const { zone, sheet } of CASES) {
    it(`${zone}: the ${sheet} chip's panel is anchored to its corner and its contents fit`, async () => {
      const h = mount(zone, sheet, PHONE_MAP_WIDTH);
      try {
        const chip = h.host.querySelector<HTMLElement>(`.map-chip-zone--${zone} [role="tab"]`);
        expect(chip, `the ${sheet} chip must render in the ${zone} zone`).not.toBeNull();
        chip!.click();
        expect(await waitFor(() => !!h.host.querySelector('.sheet-host')), 'clicking the chip must open its panel').toBe(true);
        await wait(120);

        const map = rectOf(h.host.querySelector('.map-container')!);
        const panel = rectOf(h.host.querySelector('.sheet-host')!);
        // Positive control for this describe block: at this width the base floor is wider than the half-width cap, so
        // the cap alone could not have produced a panel whose controls fit. Limb D is the discriminating limb here.
        expect(map.width / 2 - 16, 'the half-width must be narrower than the base 300px floor, or this case proves nothing').toBeLessThan(300);

        const measured = assertCommonLimbs(h.host, zone, PHONE_MAP_WIDTH);
        expect(measured, 'the fit limb must have measured the opacity row controls').toBeGreaterThanOrEqual(2);

        // C (narrow form): anchored to the chip's own corner, the near edge at the map's 8px inset. It may cross the
        // mid-line, and at this width it does (the floor is 300px against a ~175px half): that is the deliberate
        // trade, so the assertion is the corner, not the half-plane.
        if (zone === 'tl' || zone === 'bl') {
          expect(panel.x, `the ${zone} panel's left edge ${panel.x} must sit at the map's left inset (map.x ${map.x})`).toBeLessThanOrEqual(map.x + 16);
        } else {
          expect(panel.right, `the ${zone} panel's right edge ${panel.right} must sit at the map's right inset (map.right ${map.right})`).toBeGreaterThanOrEqual(map.right - 16);
        }
      } finally {
        h.cleanup();
      }
    });
  }
});

describe('the quadrant contract at the desktop map width (the cap binds, the mid-line holds)', () => {
  for (const { zone, sheet } of CASES) {
    it(`${zone}: the ${sheet} chip's panel lies wholly on its chip's side of the mid-line and its contents fit`, async () => {
      const h = mount(zone, sheet, DESKTOP_MAP_WIDTH);
      try {
        const chip = h.host.querySelector<HTMLElement>(`.map-chip-zone--${zone} [role="tab"]`);
        expect(chip, `the ${sheet} chip must render in the ${zone} zone`).not.toBeNull();
        chip!.click();
        expect(await waitFor(() => !!h.host.querySelector('.sheet-host')), 'clicking the chip must open its panel').toBe(true);
        await wait(120);

        const map = rectOf(h.host.querySelector('.map-container')!);
        const panel = rectOf(h.host.querySelector('.sheet-host')!);
        // Positive control for this describe block: at this width the cap is wider than the base floor, so the cap,
        // not the floor, is what keeps the panel on its chip's side of the mid-line.
        expect(map.width / 2 - 16, 'the half-width must be wider than the base 300px floor, or the mid-line limb proves nothing').toBeGreaterThan(300);

        assertCommonLimbs(h.host, zone, DESKTOP_MAP_WIDTH);

        // C (wide form): wholly on the chip's side of the vertical mid-line.
        const cx = map.x + map.width / 2;
        if (zone === 'tl' || zone === 'bl') {
          expect(panel.right, `the ${zone} panel's right edge ${panel.right} must not cross the mid-line ${cx}`).toBeLessThanOrEqual(cx + 1);
        } else {
          expect(panel.x, `the ${zone} panel's left edge ${panel.x} must not cross the mid-line ${cx}`).toBeGreaterThanOrEqual(cx - 1);
        }
      } finally {
        h.cleanup();
      }
    });
  }
});
