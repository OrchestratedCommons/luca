// SPDX-License-Identifier: Apache-2.0

// The drawer's two download buttons in REAL layout (real Chromium, real CSS).
// With the drawer mounted at 390 px and 1280 px, both buttons lie entirely INSIDE the
// `.drawer-header` box and inside the viewport, never overlap each other or the close button,
// and at 1280 px they share one row, in the measured AND the unmeasured (disabled) state.
//
// The harness is the mapSlot/table-actions idiom: `page.viewport(width, 800)` makes the WINDOW
// the width under test (`.drawer-overlay` is position:fixed, so the viewport is what sizes the
// drawer), and every box is MEASURED with getBoundingClientRect, never mocked.

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { page } from '@vitest/browser/context';
import '../styles/tokens.css';
import '../styles/base.css';
import LocationDetailDrawer from './LocationDetailDrawer';
import i18n from '../lib/i18n';
import { getLocationDetail } from '../api/endpoints';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getLocationDetail: vi.fn(),
    updateLocation: vi.fn(),
    getLocationExportUrl: vi.fn(() => '/api/lists/list-1/locations/10/export'),
    downloadCsv: vi.fn(async () => undefined),
    // No boundary geometry in this seam, so the map never mounts: the header is the subject.
    getExportPermission: vi.fn(async () => ({ permitted: true })),
    downloadPdfReport: vi.fn(),
    getCaptureReadinessConfig: vi.fn(async () => null),
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getBasemapCapabilities: vi.fn(async () => ({ providers: [] })),
  };
});

const CSV = i18n.t('actions.downloadCsv', { ns: 'common' });
const PDF = i18n.t('actions.downloadPdfReport', { ns: 'map' });
const TOL = 1;
const WIDTHS = [390, 1280];

const makeDetail = (post2020: string | null) => ({
  location_id: 10,
  name: 'Loc 10',
  total_area_ha: 100,
  centroid_lat: null,
  centroid_lon: null,
  post2020_wire_state: post2020,
  alerts_wire_state: 'Complete',
  loss_by_year_sbtn: { 2021: 1.25 },
  loss_by_year_jrc: { 2021: 2.5 },
  drivers: {},
  alert_area_ha: 12,
  sbtn_alert_area_ha: 8,
  jrc_alert_area_ha: 4,
  window_start: null,
  window_end: null,
  dominant_driver: null,
  is_tie: false,
});

function inside(inner: DOMRect, outer: DOMRect): boolean {
  return (
    inner.left >= outer.left - TOL &&
    inner.top >= outer.top - TOL &&
    inner.right <= outer.right + TOL &&
    inner.bottom <= outer.bottom + TOL
  );
}

function overlaps(a: DOMRect, b: DOMRect): boolean {
  return (
    a.left < b.right - TOL && a.right > b.left + TOL && a.top < b.bottom - TOL && a.bottom > b.top + TOL
  );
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

async function mountAt(width: number, state: string | null): Promise<HTMLElement> {
  await page.viewport(width, 800);
  vi.mocked(getLocationDetail).mockResolvedValue(makeDetail(state) as never);
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:760px;overflow:hidden;background:#fff;`;
  document.body.appendChild(host);
  const root = createRoot(host);
  root.render(
    React.createElement(LocationDetailDrawer, {
      listId: 'list-1',
      locationId: 10,
      isOpen: true,
      onClose: () => {},
    } as never),
  );
  mounted.push({ host, root });
  const ok = await waitFor(
    () => host.querySelectorAll('.drawer-header button.download-button').length === 2,
  );
  if (!ok) {
    throw new Error(`drawer did not render its two download buttons at ${width}px (state ${String(state)})`);
  }
  await wait(50);
  return host;
}

beforeEach(() => {
});

afterEach(() => {
  for (const m of mounted.splice(0)) {
    m.root.unmount();
    m.host.remove();
  }
});

describe('the two download buttons stay inside the drawer header', () => {
  it('download buttons stay inside the header at 390 and 1280 px', async () => {
    for (const width of WIDTHS) {
      for (const state of ['Complete', 'Processing'] as const) {
        const host = await mountAt(width, state);
        const headerEl = host.querySelector('.drawer-header') as HTMLElement;
        const headerRect = headerEl.getBoundingClientRect();
        const closeRect = (headerEl.querySelector('.close-button') as HTMLElement).getBoundingClientRect();
        const buttons = Array.from(headerEl.querySelectorAll<HTMLButtonElement>('button.download-button'));

        // Exactly the two download actions, labelled by format, in order
        expect(buttons.map((b) => b.textContent), `${width}px/${state}: format labels`).toEqual([CSV, PDF]);

        for (const b of buttons) {
          const r = b.getBoundingClientRect();
          expect(r.width, `${b.textContent} is laid out`).toBeGreaterThan(0);
          expect(r.height, `${b.textContent} is laid out`).toBeGreaterThan(0);
          expect(
            inside(r, headerRect),
            `${b.textContent} inside .drawer-header (btn ${JSON.stringify(r)} header ${JSON.stringify(headerRect)})`,
          ).toBe(true);
          expect(
            r.left >= -TOL && r.top >= -TOL && r.right <= window.innerWidth + TOL && r.bottom <= window.innerHeight + TOL,
            `${b.textContent} inside the ${window.innerWidth}x${window.innerHeight} viewport`,
          ).toBe(true);
          expect(overlaps(r, closeRect), `${b.textContent} does not overlap the close button`).toBe(false);
        }
        expect(
          overlaps(buttons[0].getBoundingClientRect(), buttons[1].getBoundingClientRect()),
          'the two download buttons do not overlap each other',
        ).toBe(false);

        // The disabled state is the one required, at BOTH widths
        const disabled = state !== 'Complete';
        expect(buttons[0].disabled, `${width}px/${state}: CSV disabled`).toBe(disabled);
        expect(buttons[1].disabled, `${width}px/${state}: PDF disabled`).toBe(disabled);

        if (width === 1280) {
          const c0 = buttons[0].getBoundingClientRect();
          const c1 = buttons[1].getBoundingClientRect();
          const dy = Math.abs(c0.top + c0.height / 2 - (c1.top + c1.height / 2));
          expect(dy, `at 1280 px both buttons share one row (centre dy ${dy})`).toBeLessThanOrEqual(4);
        }
      }
    }
  }, 60000);
});
