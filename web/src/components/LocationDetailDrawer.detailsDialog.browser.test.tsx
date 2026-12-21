// SPDX-License-Identifier: Apache-2.0

// The details dialog's right edge at 390 px, decided by measurement.
//
// This mounts the REAL drawer in REAL Chromium at 390 x 844 with a finished-analysis fixture that renders the loss
// table, the alerts bars and the drivers legend, and measures:
//
//   * the dialog content box's right edge is at most the viewport width (390);
//   * the content box does not scroll horizontally (scrollWidth <= clientWidth + 1);
//   * every visible descendant's right edge is at most the content box's right edge + 1 px, EXCEPT descendants of an
//     inner horizontally scrolling container, which are clipped by their OWN overflow and are a PASS (a table that
//     is intentionally wider than 390 inside its own scroller must not force a CSS change that removes the intended
//     scrolling).
//
// It cannot be answered in jsdom: `vitest.config.ts` applies no CSS and lays nothing out, so every rect is 0.

import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { page } from '@vitest/browser/context';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/LocationDetailDrawer.css';
import LocationDetailDrawer from './LocationDetailDrawer';
import { getLocationDetail } from '../api/endpoints';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getLocationDetail: vi.fn(),
    updateLocation: vi.fn(),
    getLocationExportUrl: vi.fn(() => '/api/lists/list-1/locations/10/export'),
    downloadCsv: vi.fn(async () => undefined),
    getExportPermission: vi.fn(async () => ({ permitted: true })),
    downloadPdfReport: vi.fn(),
    getCaptureReadinessConfig: vi.fn(async () => null),
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getBasemapCapabilities: vi.fn(async () => ({ providers: [] })),
  };
});

const TOL = 1;
const VIEWPORT = { width: 390, height: 844 };

/** A FINISHED detail: every analysis measured, so the loss table, the alerts bars and the drivers legend all render. */
function makeFinishedDetail() {
  return {
    location_id: 10,
    name: 'Loc 10',
    total_area_ha: 100,
    centroid_lat: null,
    centroid_lon: null,
    post2020_wire_state: 'Complete',
    alerts_wire_state: 'Complete',
    loss_by_year_sbtn: { 2021: 1.25, 2022: 2.5 },
    loss_by_year_jrc: { 2021: 2.5, 2022: 0.75 },
    // Two driver groups, so BOTH legend groups render (a one-group fixture would not prove the wide case).
    drivers: { logging: 12.5, wildfire: 4.5, perm_agric: 7.25, settle_infra: 2 },
    alert_area_ha: 12,
    sbtn_alert_area_ha: 8,
    jrc_alert_area_ha: 4,
    window_start: '2021-01-01',
    window_end: '2023-12-31',
    dominant_driver: 'logging',
    is_tie: false,
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean, timeout = 15000, interval = 50): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await wait(interval);
  }
  return fn();
}

const mounted: Array<{ host: HTMLElement; root: Root }> = [];

afterEach(() => {
  for (const m of mounted.splice(0)) {
    m.root.unmount();
    m.host.remove();
  }
});

/**
 * TRUE when `el` sits inside an inner horizontal scroller that itself overflows (the PASS case).
 *
 * The dialog body is deliberately excluded. Its VERTICAL scroll is intended; a horizontal overflow there is the
 * defect itself (content running past the dialog's right edge), not an intentional wide-content wrapper. The
 * exemption is scoped to a wrapper INSIDE the body (a dedicated scroller around the loss table, if one is added).
 */
function insideInnerScroller(el: Element, body: HTMLElement): boolean {
  for (let node = el.parentElement; node != null && node !== body; node = node.parentElement) {
    const cs = getComputedStyle(node);
    const scrollsX = cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'hidden';
    if (scrollsX && node.scrollWidth > node.clientWidth + TOL) return true;
  }
  return false;
}

function visible(el: Element): boolean {
  const cs = getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

describe('the Details dialog right edge at 390 px', () => {
  it('the dialog content box and its non-scrolled descendants stay inside 390 px', async () => {
    await page.viewport(VIEWPORT.width, VIEWPORT.height);
    vi.mocked(getLocationDetail).mockResolvedValue(makeFinishedDetail() as never);

    const host = document.createElement('div');
    host.style.cssText = `position:fixed;left:0;top:0;width:${VIEWPORT.width}px;height:${VIEWPORT.height}px;overflow:hidden;background:#fff;`;
    document.body.appendChild(host);
    const root = createRoot(host);
    root.render(
      React.createElement(LocationDetailDrawer, {
        listId: 'list-1',
        locationId: 10,
        isOpen: true,
        onClose: () => {},
        analyses: ['post2020', 'alerts'],
      } as never),
    );
    mounted.push({ host, root });

    const ready = await waitFor(() => !!host.querySelector('.drawer-content'));
    expect(ready, 'the drawer must render its content box').toBe(true);

    // Positive controls: the fixture really renders the three wide blocks, so a green measurement is not green
    // because nothing was on the page.
    expect(await waitFor(() => !!host.querySelector('.loss-grid-table')), 'loss table').toBe(true);
    expect(host.querySelectorAll('.alerts-hbar-row'), 'alerts bars').toHaveLength(3);
    expect(host.querySelector('.drivers-pie-legend'), 'drivers legend').toBeTruthy();
    // The legend is EXPANDED (the drawer's default) and both driver groups rendered.
    expect(host.querySelectorAll('.drivers-pie-legend-group').length, 'both driver groups').toBe(2);

    const content = host.querySelector<HTMLElement>('.drawer-content')!;
    const contentRect = content.getBoundingClientRect();

    // (a) The dialog content box's right edge is at most the viewport width.
    expect(contentRect.right, `content right ${contentRect.right} vs ${VIEWPORT.width}`)
      .toBeLessThanOrEqual(VIEWPORT.width + TOL);
    // (b) The content box does not itself scroll horizontally.
    expect(content.scrollWidth, 'content scrollWidth vs clientWidth')
      .toBeLessThanOrEqual(content.clientWidth + TOL);

    // (c) The dialog BODY must not scroll horizontally at 390 px: its wide content has to fit the box. (This is the
    // arm that catches the nowrap drivers-legend values running ~41 px past the box.)
    const body = content.querySelector<HTMLElement>('.drawer-body')!;
    expect(body.scrollWidth, 'the dialog body must not scroll horizontally at 390 px')
      .toBeLessThanOrEqual(body.clientWidth + TOL);

    // (d) Every visible descendant's right edge is at most the box's right edge + 1 px, unless it lives inside an
    // inner horizontal scroller (an explicit PASS; the dialog body is NOT such a scroller, see the helper). The
    // offenders are collected, not just counted, so a failure names the element.
    const offenders: string[] = [];
    const checked = new Set<Element>();
    for (const el of Array.from(content.querySelectorAll<HTMLElement>('*'))) {
      if (!visible(el)) continue;
      if (insideInnerScroller(el, body)) continue;
      checked.add(el);
      const r = el.getBoundingClientRect();
      if (r.right > contentRect.right + TOL) {
        offenders.push(`${el.tagName}.${el.className} right=${r.right.toFixed(1)}`);
      }
    }
    expect(offenders, 'descendants past the content box').toEqual([]);

    // Denominator: the loop must have measured the blocks this fixture exists to lay out, so a
    // green run is not green because nothing was ever measured.
    expect(checked.size, 'the loop must actually have measured descendants').toBeGreaterThan(10);
    for (const sel of ['.loss-grid-table', '.alerts-hbar-row', '.drivers-pie-legend']) {
      const el = host.querySelector(sel);
      expect(el, `${sel} must render`).toBeTruthy();
      expect(checked.has(el!), `${sel} must be MEASURED, not exempted by an inner scroller`).toBe(true);
    }

    await page.screenshot({
      element: host,
      path: '__screenshots__/LocationDetailDrawer.detailsDialog.browser.test.tsx/AC-12-details-390.png',
    });
  }, 120000);
});
