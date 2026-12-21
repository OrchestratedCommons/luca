// SPDX-License-Identifier: Apache-2.0
//
// Map UX regressions on an order's location map, asserted on the screen in a real browser.
//
// Five defects on an ORDER's location map, checked in Playwright Chromium against a served/dev build. Map tests assert
// what is on screen.
//
//   node tests/e2e/map-ux.e2e.mjs            # against BASE_URL (default http://127.0.0.1:8000)
//   BASE_URL=http://127.0.0.1:5199 node tests/e2e/map-ux.e2e.mjs
//
// Exit 0 = every step passed; exit 1 = a step FAILED (named); exit 2 = NO VERDICT: setup failed, or a step whose
// precondition the served build does not produce reported itself by name (see `Inconclusive` below).
// The runner (`tests/e2e/run.sh`) records 2 as inconclusive and keeps the deploy; 1 rolls it back.
//
// Steps:
//   A  the Basemap list on the ORDER path shows the configured providers and picking Google Satellite paints
//      real tiles (`naturalWidth > 0`)
//   B  A DEGRADED capabilities answer is not final: with `/api/basemap/capabilities` failing once (the cheap
//      legacy fallback answers), the list is OpenStreetMap only; after the backend is healthy again a REOPEN
//      refetches and shows the providers. If the legacy fallback were memoized forever, the reopen would still show
//      OpenStreetMap only, so this step is the positive control for that defect.
//   C  the Loss years area has exactly ONE year-control row: checkboxes, no `.loss-year-chip` row
//   D  the Alert dates editor (Start Date, End Date, Apply) lies fully inside the viewport AND inside the
//      Date periods panel box, at 1210x915 and 390x844
//   E  every chip's panel opens PINNED TO THAT CHIP'S QUADRANT, at 1210x915 and 390x844. The placement contract,
//      stated once and asserted for all four quadrants (`assertChipPanelsInTheirQuadrant`): the panel is anchored to
//      the same corner as the chip's zone (`data-quadrant`, derived from the zone membership that placed the chip),
//      is anchored in that corner's band against the HORIZONTAL mid-line, lies wholly inside the map, and, at 1210,
//      lies wholly on that corner's side of the map's VERTICAL mid-line. At 390 the mid-line limb is replaced by the
//      CORNER limb (the panel's near edge sits at the chip's own edge inset): below a ~632px map the panel's 300px
//      floor beats the half-width cap, so it crosses the mid-line by design (the alternative is clipping the panel's
//      own controls). E also asserts the contents fit: every interactive control of the open panel lies inside the
//      panel's box horizontally and inside its own container's box vertically (the scrolling body's content box for
//      a body control, the panel box otherwise), and the body has no horizontal overflow, at both widths. The width
//      half of the contract is the CSS rule `MapView.css` `.map-container > .sheet-host[data-quadrant=...]`, one rule
//      for tl/tr/br and bl so the two cannot disagree (the bl half is measured in
//      `web/src/components/mapChips/mapChipQuadrant.layout.browser.test.tsx`).
//   F  no LEGEND row in the Layers panel is a control: the legend subsection holds no checkbox, and no legend
//      mark shares the checkbox's box
//
// Writes nothing to the served settings. Never stops or restarts the served process.

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectFixtureList, gotoListById } from './fixture-list.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '..', '..', 'web', 'package.json'));
const { chromium } = require('playwright');

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
const HEADLESS = process.env.E2E_HEADED !== '1';

let failed = false;
/** A named precondition that the served build does not produce is not a defect. Throwing this records the step as
 *  INCONCLUSIVE and the suite exits 2 (no verdict), the same contract `tests/e2e/run.sh` and a deploy chain read from
 *  `presence-paint` (inconclusive, deploy kept). A step that fails for a real reason still FAILS: a precondition is
 *  never inferred from an absence. */
class Inconclusive extends Error {
  constructor(message) { super(message); this.name = 'Inconclusive'; }
}
let inconclusive = null;
const step = async (name, fn) => {
  try {
    const detail = await fn();
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    if (err instanceof Inconclusive) {
      inconclusive = `${name}: ${err.message}`;
      console.log(`INCONCLUSIVE ${name} — ${err.message}`);
      return;
    }
    failed = true;
    console.log(`FAIL ${name} — ${String(err && err.message ? err.message : err).slice(0, 500)}`);
  }
};
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

let list;
try {
  list = await selectFixtureList(BASE, { minLocationCount: 4, requireStoredLocations: true, order: 'largest-first' });
} catch (err) {
  console.log(`SETUP FAILED: ${err.message} at ${BASE}`);
  process.exit(2);
}
const LOC_ROW = Number(process.env.E2E_LOCATION_ROW || '4') - 1;

/** The ORDER-path location map dialog: a location ROW's own MAP button, never the list's aggregate map.
 *  `navigate:false` reopens it on the SAME loaded page (no reload), so a step that reopens the map keeps the
 *  app's in-memory module state — exactly the state a memoization defect lives in. */
async function openLocationMap(page, { navigate = true } = {}) {
  if (navigate) {
    await gotoListById(page, BASE, list.list_id);
    await page.waitForSelector('tbody tr.data-row', { timeout: 60000 });
  }
  const row = page.locator('tbody tr.data-row').nth(LOC_ROW);
  await row.locator('button', { hasText: /^map$/i }).first().click();
  await page.waitForSelector('.map-overlay[role="dialog"]', { timeout: 60000 });
  await page.waitForSelector('.leaflet-container', { timeout: 60000 });
  await page.waitForTimeout(3500);
}
async function closeLocationMap(page) {
  await page.locator('button[aria-label="Close map"]').first().click();
  await page.waitForSelector('.map-overlay[role="dialog"]', { state: 'detached', timeout: 30000 });
  await page.waitForTimeout(600);
}
async function openBasemapSheet(page) {
  await page.locator('button[aria-label="Basemap & comparison"]').first().click();
  await page.waitForSelector('.basemap-selector-option', { timeout: 30000 });
  await page.waitForTimeout(400);
}
const basemapOptionLabels = (page) =>
  page.locator('.basemap-selector-option').allTextContents().then((ts) => ts.map((t) => t.trim()).filter(Boolean));
async function openDatePeriods(page) {
  await page.locator('button[aria-label="Date periods"]').first().click();
  await page.waitForSelector('.map-time-filter-body', { timeout: 30000 });
  await page.waitForTimeout(600);
}
/** Every chip's panel opens pinned to that chip's zone quadrant, and its contents fit.
 *
 *  The chip's quadrant is read from the zone container it sits in (`map-chip-zone--tl` etc.), not from the chip's own
 *  centre: the TL zone is a flex row that reaches across the map's vertical mid-line (the Clear chip does, at both
 *  sizes), and the rule is about the chip's corner, not the pixel it happens to land on. The panel must
 *  (a) lie wholly inside the map, (b) be anchored in that corner's band against the HORIZONTAL mid-line, and
 *  (c) either lie wholly on that corner's side of the VERTICAL mid-line (a wide map) or be anchored to that corner's
 *  own edge inset (a narrow one, see below). (b) checks the anchor rather than the whole box deliberately: the
 *  alert-dates editor needs more than half the phone map's height (at 390x844 Apply reaches 710px against a 254px
 *  half), so a strict vertical half-plane would break the alert-dates editor.
 *
 *  Why (c) has two forms. The half-width cap that buys the mid-line limb is `calc(50% - 16px)`, and on its own it
 *  clipped the panels' own controls: at 390x844 the map is 351px, so the cap was 159px (135px of content after the
 *  12px padding), and the Layers opacity row's 193px of controls (checkbox 13 + swatch 12 + label + range 72 +
 *  number 52 + the `%` unit) ran past the panel's right edge into `.sheet-host__body`'s `overflow-x: hidden`, where
 *  nothing can reach them; likewise the Configuration panel's filename input ran past the panel edge. The CSS now
 *  carries a base 300px floor (`min-width: min(300px, calc(100% - 16px))`), which beats the cap below a ~632px map,
 *  so below that width the panel is 300px wide and crosses the mid-line, deliberately. Above it the cap still binds
 *  and the mid-line limb holds unchanged. The narrow form of (c) is therefore the corner: a left-zone panel's left
 *  edge at the map's own 8px inset, a right-zone panel's right edge at it. (b) and (c) together are what "pinned to
 *  the quadrant" means at a width where the whole quadrant is narrower than a usable panel.
 *
 *  The contents: every interactive control of the open panel must lie inside the panel's box. Asserted at both
 *  widths, because the narrow one is where it failed. Horizontal containment is against the panel box, since
 *  `.sheet-host__body` hides horizontal overflow and a control past the panel's edge is unreachable. Vertical
 *  containment is stated against the box each control lives in: the body's scrollable content box for a control in the
 *  scrolling body (`body.top .. body.top + body.scrollHeight`; the body scrolls vertically, so a below-the-fold control
 *  is reachable and is not a defect), the panel box for a control outside it (the panel's own absolutely-positioned
 *  close button). When the body does not scroll, its content box and the panel box coincide, so the limb is exact
 *  there. `body.scrollWidth` must not exceed `clientWidth`: the same defect stated at the scroll container itself. */
async function assertChipPanelsInTheirQuadrant(page, size, { narrow }) {
  if (await page.locator('.sheet-host').count()) {
    await page.locator('.sheet-host [data-close]').click();
    await page.waitForSelector('.sheet-host', { state: 'detached', timeout: 30000 });
    await page.waitForTimeout(200);
  }
  const count = await page.locator('.map-chip-zone [role="tab"]').count();
  expect(count >= 4, `expected several chips to open panels at ${size}, found ${count}`);
  const seen = [];
  let checked = 0;
  for (let i = 0; i < count; i += 1) {
    const chip = page.locator('.map-chip-zone [role="tab"]').nth(i);
    const label = await chip.getAttribute('aria-label');
    await chip.click();
    await page.waitForSelector('.sheet-host', { timeout: 30000 });
    await page.waitForTimeout(250);
    const m = await page.evaluate(() => {
      const box = (el) => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, right: b.right, bottom: b.bottom }; };
      const mapEl = document.querySelector('.map-container');
      const panelEl = document.querySelector('.sheet-host');
      const chipEl = document.querySelector('.map-chip-zone [role="tab"][aria-selected="true"]');
      const zoneEl = chipEl && chipEl.closest('.map-chip-zone');
      const bodyEl = panelEl.querySelector('.sheet-host__body');
      const map = box(mapEl);
      const zoneClass = zoneEl ? Array.from(zoneEl.classList).find((k) => k.startsWith('map-chip-zone--')) : null;
      // EVERY interactive control the panel renders, in its own box. A zero-area control (a hidden/disabled select) is
      // not on the screen at all and is dropped: "clipped" and "not rendered" are two different statements.
      const controls = [...panelEl.querySelectorAll('input, button, select, textarea, a[href], [role="slider"]')]
        .map((el) => ({ tag: el.tagName.toLowerCase(), cls: typeof el.className === 'string' ? el.className : '', box: box(el), inBody: !!bodyEl && bodyEl.contains(el) }))
        .filter((c) => c.box.right - c.box.x > 0 && c.box.bottom - c.box.y > 0);
      return {
        map, panel: box(panelEl), chip: box(chipEl),
        cx: map.x + (map.right - map.x) / 2, cy: map.y + (map.bottom - map.y) / 2,
        zone: zoneClass ? zoneClass.replace('map-chip-zone--', '') : null,
        controls,
        body: bodyEl ? { top: box(bodyEl).y, scrollHeight: bodyEl.scrollHeight, clientWidth: bodyEl.clientWidth, scrollWidth: bodyEl.scrollWidth } : null,
      };
    });
    const side = m.zone === 'tl' || m.zone === 'bl' ? 'left' : 'right';
    const band = m.zone === 'tl' || m.zone === 'tr' ? 'top' : 'bottom';
    expect(m.panel.x >= m.map.x - 1 && m.panel.y >= m.map.y - 1 && m.panel.right <= m.map.right + 1 && m.panel.bottom <= m.map.bottom + 1,
      `${size} "${label}": panel ${JSON.stringify(m.panel)} is outside the map ${JSON.stringify(m.map)}`);
    if (band === 'top') expect(m.panel.y < m.cy, `${size} "${label}": panel top ${m.panel.y} is not anchored above the map mid-line ${m.cy}`);
    else expect(m.panel.bottom > m.cy, `${size} "${label}": panel bottom ${m.panel.bottom} is not anchored below the map mid-line ${m.cy}`);
    // (c) — the mid-line limb on a wide map, the CORNER limb on a narrow one (see the contract above).
    if (narrow) {
      if (side === 'left') expect(m.panel.x <= m.map.x + 16, `${size} "${label}": panel left ${m.panel.x} is not anchored at the map's left inset (map.x ${m.map.x})`);
      else expect(m.panel.right >= m.map.right - 16, `${size} "${label}": panel right ${m.panel.right} is not anchored at the map's right inset (map.right ${m.map.right})`);
    } else if (side === 'left') {
      expect(m.panel.right <= m.cx + 1, `${size} "${label}": panel right ${m.panel.right} is not on the chip's (left) side of the map mid-line ${m.cx}`);
    } else {
      expect(m.panel.x >= m.cx - 1, `${size} "${label}": panel left ${m.panel.x} is not on the chip's (right) side of the map mid-line ${m.cx}`);
    }
    // (d) — the CONTENTS fit: no control past the panel's own edge, none outside the scrollable content box, and no
    // horizontal overflow at the scroll container.
    const pastEdge = m.controls.filter((c) => c.box.x < m.panel.x - 1 || c.box.right > m.panel.right + 1);
    expect(pastEdge.length === 0,
      `${size} "${label}": ${pastEdge.length} control(s) outside the panel box ${JSON.stringify(m.panel)}: ${JSON.stringify(pastEdge.map((c) => ({ cls: c.cls, box: c.box })))}`);
    if (m.body) {
      // The vertical limb is stated against the box each control actually lives in: a control in the SCROLLABLE body
      // may sit below the fold (the body scrolls, so it is reachable — not a defect), while a control outside the body
      // (the panel's own absolutely-positioned close button) must be inside the panel box itself.
      const outsideContent = m.controls.filter((c) => (c.inBody
        ? c.box.y < m.body.top - 1 || c.box.bottom > m.body.top + m.body.scrollHeight + 1
        : c.box.y < m.panel.y - 1 || c.box.bottom > m.panel.bottom + 1));
      expect(outsideContent.length === 0,
        `${size} "${label}": ${outsideContent.length} control(s) outside their container's box: ${JSON.stringify(outsideContent.map((c) => ({ cls: c.cls, box: c.box })))}`);
      expect(m.body.scrollWidth <= m.body.clientWidth + 1,
        `${size} "${label}": the panel body overflows horizontally (scrollWidth ${m.body.scrollWidth} > clientWidth ${m.body.clientWidth})`);
    }
    checked += m.controls.length;
    seen.push(`${m.zone}:${label} (${m.controls.length} controls fit)`);
    await page.locator('.sheet-host [data-close]').click();
    await page.waitForSelector('.sheet-host', { state: 'detached', timeout: 30000 });
    await page.waitForTimeout(150);
  }
  // POSITIVE CONTROL — the fit limb is not vacuous: controls were actually measured in the panels above.
  expect(checked > 0, `no interactive control was measured in any panel at ${size} (the contents-fit limb would be vacuous)`);
  return `${seen.join(' | ')} — ${checked} interactive control(s) inside their panels`;
}
/** The legend rows are samples, not controls. The legend marks used to share the layer checkbox's box and column (a
 *  14x14 mark with a `1px solid` outline and `2px` radius next to a 13x13 checkbox at the same x), so the legend read
 *  as a second set of toggles. This step reads the screen: no legend mark may wear the checkbox's box (a rounded,
 *  solid-outlined 12/14px square), no legend row may hold a control, and the rows must live in their own headed
 *  subsection. The layer checkboxes are the positive control: the step proves they are still on the panel, so "no
 *  checkbox in the legend" is not satisfied by having none anywhere. The marks are read from the rows rather than
 *  from the subsection, so a failure names the defect (a checkbox-shaped mark) and not just a missing heading. */
async function assertLegendRowsAreNotControls(page, size) {
  await page.locator('.map-chip-zone [role="tab"]', { hasText: /^Layers$/ }).first().click();
  await page.waitForSelector('.sheet-host', { timeout: 30000 });
  await page.waitForTimeout(500);
  const m = await page.evaluate(() => {
    const box = (el) => { const b = el.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) }; };
    const legend = document.querySelector('.sheet-host .map-key-legend');
    const rows = [...document.querySelectorAll('.sheet-host .map-key-legend-row')];
    const marks = rows.flatMap((r) => [...r.querySelectorAll('.map-key-legend-mark')]);
    return {
      hasLegend: !!legend,
      heading: legend ? (legend.querySelector('.map-key-legend-title') || {}).textContent || null : null,
      rowCount: rows.length,
      rowsWithControls: rows.filter((r) => r.querySelector('input, button, [role="checkbox"], .map-key-toggle')).length,
      marks: marks.map((mk) => {
        const cs = getComputedStyle(mk);
        return {
          cls: mk.className.split(' ').pop(), box: box(mk),
          radius: cs.borderTopLeftRadius, border: cs.borderTopWidth, style: cs.borderTopStyle,
        };
      }),
      checkboxBoxes: [...document.querySelectorAll('.sheet-host .map-key-toggle')].map(box),
    };
  });
  expect(m.rowCount >= 4, `${size}: expected several legend rows, found ${m.rowCount}`);
  expect(m.checkboxBoxes.length > 0, `${size}: the layer checkboxes must still be on the panel (positive control)`);
  expect(m.marks.length >= 3, `${size}: expected the legend marks, found ${m.marks.length}`);
  const markClasses = m.marks.map((x) => x.cls).join(' ');
  for (const required of ['--gray', '--none', '--dashed']) {
    expect(markClasses.includes(required), `${size}: the ${required} legend mark must render (the two the operator read as checkboxes, plus the dashed edge)`);
  }
  for (const mark of m.marks) {
    expect(mark.radius === '0px', `${size}: legend mark ${mark.cls} is rounded (${mark.radius}) like a control`);
    // A checkbox's box is a SOLID outline; nothing in the legend may wear one (the dashed edge-line mark is a
    // dashed rule, which is the map's own edge style and cannot be read as a control box).
    expect(mark.style !== 'solid', `${size}: legend mark ${mark.cls} carries a solid outline like a checkbox`);
    if (/--(gray|none)$/.test(mark.cls)) {
      expect(mark.border === '0px', `${size}: legend mark ${mark.cls} is outlined (${mark.border}) like a checkbox`);
    }
    expect(!m.checkboxBoxes.some((b) => b.w === mark.box.w && b.h === mark.box.h),
      `${size}: legend mark ${mark.cls} ${mark.box.w}x${mark.box.h} shares the checkbox's box ${JSON.stringify(m.checkboxBoxes[0])}`);
  }
  expect(m.rowsWithControls === 0, `${size}: ${m.rowsWithControls} legend row(s) contain a control`);
  expect(m.hasLegend, `${size}: the legend rows must live in their own subsection`);
  expect((m.heading || '').trim().length > 0, `${size}: the Legend subsection must carry a heading`);
  return `${m.rowCount} legend rows under "${m.heading}"; marks ${m.marks.map((x) => `${x.cls} ${x.box.w}x${x.box.h}`).join(', ')}; checkbox ${m.checkboxBoxes[0].w}x${m.checkboxBoxes[0].h}`;
}

const boxOf = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.x), y: Math.round(r.y), right: Math.round(r.right), bottom: Math.round(r.bottom) };
}, sel);
const inside = (inner, outer, tol = 1) => !!inner && !!outer
  && inner.x >= outer.x - tol && inner.y >= outer.y - tol
  && inner.right <= outer.right + tol && inner.bottom <= outer.bottom + tol;
const inViewport = (b, vw, vh, tol = 1) => !!b
  && b.x >= -tol && b.y >= -tol && b.right <= vw + tol && b.bottom <= vh + tol;

const browser = await chromium.launch({ headless: HEADLESS });
try {
  console.log(`BASE ${BASE}; list ${list.list_id} (${list.location_count} locations); location row ${LOC_ROW + 1}`);

  // ── A + C + D at the desktop size ────────────────────────────────────────────────────────────────────────────
  const page = await browser.newPage({ viewport: { width: 1210, height: 915 } });
  await openLocationMap(page);

  await step('A: the ORDER-path Basemap list shows the configured providers', async () => {
    await openBasemapSheet(page);
    const labels = await basemapOptionLabels(page);
    for (const required of ['OpenStreetMap', 'Google', 'Google Satellite', 'Sentinel-2 (Copernicus Data Space)']) {
      expect(labels.some((l) => l.includes(required)), `Basemap list is missing "${required}": ${JSON.stringify(labels)}`);
    }
    expect(labels.some((l) => l.includes('Planet')), `single-location scope must offer Planet: ${JSON.stringify(labels)}`);
    return labels.join(' | ');
  });

  await step('A: picking Google Satellite paints real tiles (naturalWidth > 0)', async () => {
    await page.locator('.basemap-selector-option', { hasText: 'Google Satellite' }).first().click();
    await page.waitForFunction(() => {
      const imgs = Array.from(document.querySelectorAll('.leaflet-tile-pane img'));
      return imgs.some((img) => img.complete && img.naturalWidth > 0);
    }, null, { timeout: 45000 });
    const painted = await page.evaluate(() => {
      const imgs = Array.from(document.querySelectorAll('.leaflet-tile-pane img'));
      return imgs.filter((img) => img.complete && img.naturalWidth > 0).length;
    });
    expect(painted > 0, 'no Google Satellite tile reached naturalWidth > 0');
    return `${painted} tile(s) painted`;
  });

  await step('F@1210x915: no legend row in the Layers panel is a control, and no mark is a checkbox box', async () =>
    assertLegendRowsAreNotControls(page, '1210x915'));

  await step('C: the Loss years area has exactly ONE year-control row (checkboxes, no chip row)', async () => {
    await openDatePeriods(page);
    await page.getByRole('button', { name: /choose specific years/i }).first().click();
    await page.waitForTimeout(400);
    const counts = await page.evaluate(() => ({
      chips: document.querySelectorAll('.loss-year-chip').length,
      checkboxes: document.querySelectorAll('.loss-year-custom-editor input[type="checkbox"]').length,
    }));
    expect(counts.checkboxes > 0, 'the arbitrary-set editor checkboxes are absent');
    expect(counts.chips === 0, `the duplicate year chip row is still rendered (${counts.chips} chips)`);
    return `${counts.checkboxes} checkboxes, ${counts.chips} chips`;
  });

  await step('D@1210x915: the Alert dates editor lies inside the viewport AND inside the Date periods panel', async () => {
    await page.locator('.window-chip-badge').first().click();
    await page.waitForSelector('.window-picker-popover', { timeout: 30000 });
    await page.waitForTimeout(700);
    const m = await page.evaluate(() => {
      const r = (s) => { const el = document.querySelector(s); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), right: Math.round(b.right), bottom: Math.round(b.bottom) }; };
      return {
        panel: r('.sheet-host'),
        popover: r('.window-picker-popover'),
        start: r('.window-picker-form .form-row label:nth-child(1) input'),
        end: r('.window-picker-form .form-row label:nth-child(2) input'),
        apply: r('.window-picker-popover .btn-primary'),
        vw: window.innerWidth, vh: window.innerHeight,
      };
    });
    for (const [name, b] of [['Start Date', m.start], ['End Date', m.end], ['Apply', m.apply]]) {
      expect(inViewport(b, m.vw, m.vh), `${name} is outside the viewport: ${JSON.stringify(b)}`);
      expect(inside(b, m.panel), `${name} is outside the Date periods panel ${JSON.stringify(m.panel)}: ${JSON.stringify(b)}`);
    }
    return `panel ${JSON.stringify(m.panel)} contains start/end/apply`;
  });

  await step('E@1210x915: every chip panel opens pinned to its chip\'s quadrant, and its contents fit', async () =>
    assertChipPanelsInTheirQuadrant(page, '1210x915', { narrow: false }));
  await page.close();

  // ── B: the degraded-answer positive control ──────────────────────────────────────────────────────
  await step('B: a degraded capabilities answer is not final — a reopen refetches the providers', async () => {
    const context = await browser.newContext({ viewport: { width: 1210, height: 915 } });
    let failCaps = true;
    let capsRequests = 0;
    await context.route('**/api/basemap/capabilities', (route) => {
      capsRequests += 1;
      return failCaps ? route.abort('failed') : route.continue();
    });
    const p = await context.newPage();
    try {
      await openLocationMap(p);
      await openBasemapSheet(p);
      const degraded = await basemapOptionLabels(p);
      expect(degraded.length === 1 && degraded[0].includes('OpenStreetMap'),
        `the degraded first open must show OpenStreetMap only, got ${JSON.stringify(degraded)}`);
      await closeLocationMap(p);

      failCaps = false;
      // REOPEN ON THE SAME PAGE — no reload, so the app's in-memory capabilities memo is still the one the
      // degraded first open produced. A full navigation would reset module state and make this step vacuous.
      await openLocationMap(p, { navigate: false });
      await openBasemapSheet(p);
      const healed = await basemapOptionLabels(p);
      expect(healed.some((l) => l.includes('Google Satellite')),
        `a healthy backend must restore the providers on reopen, got ${JSON.stringify(healed)}`);
      return `degraded ${JSON.stringify(degraded)} -> healed ${JSON.stringify(healed)} (${capsRequests} capabilities request(s))`;
    } finally {
      await context.close();
    }
  });

  // ── D at the phone size ─────────────────────────────────────────────────────────────────────────────────────
  await step('D@390x844: the Alert dates editor lies inside the viewport AND inside the Date periods panel', async () => {
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      await openLocationMap(phone);
      await openDatePeriods(phone);
      await phone.locator('.window-chip-badge').first().click();
      await phone.waitForSelector('.window-picker-popover', { timeout: 30000 });
      await phone.waitForTimeout(700);
      const m = await phone.evaluate(() => {
        const r = (s) => { const el = document.querySelector(s); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), right: Math.round(b.right), bottom: Math.round(b.bottom) }; };
        return {
          panel: r('.sheet-host'),
          popover: r('.window-picker-popover'),
          start: r('.window-picker-form .form-row label:nth-child(1) input'),
          end: r('.window-picker-form .form-row label:nth-child(2) input'),
          apply: r('.window-picker-popover .btn-primary'),
          vw: window.innerWidth, vh: window.innerHeight,
        };
      });
      for (const [name, b] of [['Start Date', m.start], ['End Date', m.end], ['Apply', m.apply]]) {
        expect(inViewport(b, m.vw, m.vh), `${name} is outside the viewport: ${JSON.stringify(b)}`);
        expect(inside(b, m.panel), `${name} is outside the Date periods panel ${JSON.stringify(m.panel)}: ${JSON.stringify(b)}`);
      }
      return `panel ${JSON.stringify(m.panel)} contains start/end/apply`;
    } finally {
      await phone.close();
    }
  });

  await step('E@390x844: every chip panel opens pinned to its chip\'s corner, and its contents fit', async () => {
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      await openLocationMap(phone);
      return await assertChipPanelsInTheirQuadrant(phone, '390x844', { narrow: true });
    } finally {
      await phone.close();
    }
  });
} catch (err) {
  failed = true;
  console.log(`ABORT ${String(err).slice(0, 400)}`);
} finally {
  await browser.close();
  // 1 beats 2 beats 0: a real failure is a failure even beside an inconclusive step (run.sh's own rule).
  if (failed) console.log('E2E RESULT: FAIL');
  else if (inconclusive) console.log(`E2E RESULT: INCONCLUSIVE (no verdict) — ${inconclusive}`);
  else console.log('E2E RESULT: PASS');
  process.exit(failed ? 1 : inconclusive ? 2 : 0);
}
