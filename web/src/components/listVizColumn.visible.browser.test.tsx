// SPDX-License-Identifier: Apache-2.0
//
// The storage-full tag outcome is visible. The real List results table (PostTab, mounted
// whole with its network mocked) shows it verbatim at 1280 px and 390 px, with its Tag
// action, both inside the viewport. That is a rendered property, so it runs in real Chromium
// with real CSS rather than jsdom.
//
// The List cell reads 'Not saved · map storage full', with Tag; the row is Idle
// `storage_full` and nothing was evicted. The row arrives through the one client path
// (`useVizStatuses` -> `getListVizStatus`), mocked at the module boundary; the cell is
// rendered by the real vizStatusColumn/VizStatusCell.
//
// Screenshots: 2 files under `src/components/__screenshots__/` (gitignored).
//
// Accessibility: `web/` has no axe-core dependency, so the accessibility invariants the
// sub-text could break are asserted directly below (the badge and its Tag action each expose
// an accessible name, the visible sentence is not aria-hidden, and the cell introduces no id
// and no nested interactive element). The axe engine itself is not run.
import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { page } from '@vitest/browser/context';
import '../styles/tokens.css';
import '../styles/base.css';
import PostTab from './PostTab';
import i18n from '../lib/i18n';
import { getPost2020 } from '../api/endpoints';
import MapView from './MapView';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getPost2020: vi.fn(),
    getExportUrl: vi.fn(() => ''),
    downloadCsv: vi.fn(async () => undefined),
    exportErrorMessage: vi.fn(() => 'Export failed.'),
    // The ONE /viz-status read: location 161 is Idle `storage_full`, 90 has no reason.
    getListVizStatus: vi.fn(async () => ({
      list_id: 'list-1',
      rows: [
        { location_id: 161, viz_status: 'Idle', sort_rank: 2, failure_reason: 'storage_full', updated_at: '2026-01-01T03:30:00Z' },
        { location_id: 90, viz_status: 'Idle', sort_rank: 2 },
      ],
    })),
    postVizTag: vi.fn(async () => ({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
    postVizCancel: vi.fn(async () => ({ ok: true, viz_status: 'Idle', sort_rank: 2 })),
    postVizRetry: vi.fn(async () => ({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
    getMeta: vi.fn(async () => ({
      loss_years: [2021, 2022, 2023, 2024, 2025],
      driver_keys: ['perm_agric', 'hard_commod', 'shift_cult', 'logging', 'wildfire', 'settle_infra', 'other_nat'],
      driver_labels: {
        perm_agric: 'Permanent agriculture', hard_commod: 'Hard commodities', shift_cult: 'Shifting cultivation', logging: 'Logging',
        wildfire: 'Wildfire', settle_infra: 'Settlements & infrastructure', other_nat: 'Other natural disturbances',
      },
      none_floor_ha: 0.01,
      mixed_threshold: 0.5,
    })),
  };
});
vi.mock('../lib/prefs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/prefs')>()),
  getDriversExpanded: vi.fn(() => false),
}));
vi.mock('./MapView', () => ({ default: vi.fn(() => null) }));
vi.mock('./LocationDetailDrawer', () => ({ default: () => null }));

/** The `viz.reason.storageFull` sentence, verbatim. */
const I17 = 'Not saved · map storage full';
const PLAIN_IDLE = 'Not requested';

const ROWS = [
  { location_id: 161, name: '243', load_order: 160, total_area_ha: 187.72, sbtn: 1.58, jrc: 1.88 },
  { location_id: 90, name: '18', load_order: 89, total_area_ha: 38.97, sbtn: 1.29, jrc: 1.29 },
];

const postRow = (r: (typeof ROWS)[number]) => ({
  location_id: r.location_id, name: r.name, load_order: r.load_order, status: 'ok', error: null, wire_state: 'Complete',
  centroid_lat: 0, centroid_lon: 0, total_area_ha: r.total_area_ha, sbtn_area_ha: r.total_area_ha / 2, jrc_area_ha: r.total_area_ha / 2,
  sbtn_loss_ha: r.sbtn, jrc_loss_ha: r.jrc,
  sbtn_loss_by_year: { 2021: r.sbtn, 2022: 0, 2023: 0, 2024: 0, 2025: 0 }, jrc_loss_by_year: { 2021: r.jrc, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  driver_perm_agric_ha: r.sbtn, driver_hard_commod_ha: 0, driver_shift_cult_ha: 0, driver_logging_ha: 0, driver_wildfire_ha: 0,
  driver_settle_infra_ha: 0, driver_other_nat_ha: 0, dominant_driver: 'Permanent agriculture', dominant_share: 0.8, is_mixed: false,
  is_none: false, sbtn_flag: true, jrc_flag: true,
});

const LOSS_YEARS = [2021, 2022, 2023, 2024, 2025];
const WIDTHS = [1280, 390];
const TOL = 1;

function inside(inner: DOMRect, outer: DOMRect): boolean {
  return inner.left >= outer.left - TOL && inner.top >= outer.top - TOL
    && inner.right <= outer.right + TOL && inner.bottom <= outer.bottom + TOL;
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

async function mountAt(width: number): Promise<HTMLElement> {
  await page.viewport(width, 800);
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:760px;overflow:auto;background:#fff;`;
  document.body.appendChild(host);
  const root = createRoot(host);
  root.render(
    React.createElement(PostTab, {
      listId: 'list-1', lossYears: LOSS_YEARS, onLossYearsChange: () => {}, alertRange: null, onAlertRangeChange: () => {},
    } as never),
  );
  mounted.push({ host, root });
  const ok = await waitFor(() => host.querySelectorAll('tr.data-row').length >= ROWS.length);
  if (!ok) throw new Error(`PostTab did not render its ${ROWS.length} rows at ${width}px`);
  // the reason text arrives with the /viz-status read (one more tick after the rows)
  const painted = await waitFor(() => !!vizCell(host, I17));
  if (!painted) throw new Error(`the I-17 cell did not render at ${width}px`);
  await wait(50);
  return host;
}

/** The viz cell whose badge carries `text` (the reason sentence or the plain Idle label). */
function vizCell(host: HTMLElement, text: string): HTMLElement | null {
  return (Array.from(host.querySelectorAll('.viz-cell')) as HTMLElement[])
    .find((el) => el.querySelector('.viz-badge__text')?.textContent === text) ?? null;
}

beforeEach(() => {
  vi.mocked(getPost2020).mockResolvedValue({ list_id: 'list-1', aggregate: null, rows: ROWS.map(postRow) } as never);
  vi.mocked(MapView).mockClear();
});

afterEach(() => {
  for (const m of mounted.splice(0)) {
    m.root.unmount();
    m.host.remove();
  }
});

describe('the storage-full sentence is visible in the List results table', () => {
  it('the storage-full sentence is visible at every width', async () => {
    for (const width of WIDTHS) {
      const host = await mountAt(width);
      const hostRect = host.getBoundingClientRect();

      const cell = vizCell(host, I17)!;
      const badge = cell.querySelector('.viz-badge__text') as HTMLElement;
      const tag = cell.querySelector('button[data-viz-action="tag"]') as HTMLElement;

      // The cell reads the storage-full sentence verbatim and offers Tag (the row is Idle `storage_full`).
      expect(badge.textContent, `${width}px: I-17 sentence`).toBe(I17);
      expect(tag, `${width}px: Tag action present`).toBeTruthy();
      expect(tag.textContent, `${width}px: Tag label`).toBe(i18n.t('viz.actions.tag', { ns: 'common' }));

      // A row WITHOUT a reason is untouched: the plain Idle badge, and no reason sentence.
      const plain = vizCell(host, PLAIN_IDLE)!;
      expect(plain, `${width}px: the no-reason row keeps the plain Idle badge`).toBeTruthy();
      expect(plain.textContent, `${width}px: no reason sentence on the plain row`).not.toContain('map storage full');

      // The results table scrolls horizontally (its pre-existing layout), so the check is
      // that the cell, its message and its Tag are all REACHABLE inside the viewport: bring
      // the cell into view, then measure every box against the 0..width viewport box. At the
      // desktop width the cell is in view with NO scroll at all (the positive control).
      const container = host.querySelector('.data-table-container') as HTMLElement;
      const withoutScroll = inside(cell.getBoundingClientRect(), hostRect);
      if (width === 1280) {
        expect(container.scrollLeft, `${width}px: the desktop table is not scrolled`).toBe(0);
        expect(withoutScroll, `${width}px: the cell is in view without any horizontal scroll`).toBe(true);
      }
      cell.scrollIntoView({ block: 'nearest', inline: 'center' });
      await wait(50);

      const boxes: Array<[string, DOMRect]> = [
        ['the cell', cell.getBoundingClientRect()],
        ['the I-17 message', badge.getBoundingClientRect()],
        ['the Tag button', tag.getBoundingClientRect()],
      ];
      for (const [name, rect] of boxes) {
        expect(rect.width > 0 && rect.height > 0, `${width}px: ${name} is laid out`).toBe(true);
        expect(inside(rect, hostRect), `${width}px: ${name} inside the viewport (${JSON.stringify(rect)} vs ${JSON.stringify(hostRect)})`).toBe(true);
      }
      // and the whole cell — message + action — fits the phone width, so neither is clipped
      expect(cell.getBoundingClientRect().width, `${width}px: the cell fits the viewport width`).toBeLessThanOrEqual(width + TOL);

      // Accessibility invariants of the sub-text (see the file header: no axe-core
      // dependency is available). The message must be the accessible
      // name of its badge and must not be hidden from assistive tech; Tag keeps its name.
      expect(cell.querySelector('.viz-badge')?.getAttribute('aria-label'), `${width}px: badge accessible name`).toBe(I17);
      expect(badge.closest('[aria-hidden="true"]'), `${width}px: the message is not aria-hidden`).toBeNull();
      expect(tag.closest('[aria-hidden="true"]'), `${width}px: Tag is not aria-hidden`).toBeNull();
      expect(tag.querySelectorAll('button').length, `${width}px: no nested interactive element`).toBe(0);
      expect(cell.querySelectorAll('[id]').length, `${width}px: the cell introduces no id`).toBe(0);
      const ids = Array.from(host.querySelectorAll('[id]')).map((el) => el.id);
      expect(new Set(ids).size, `${width}px: no duplicate id in the mounted table`).toBe(ids.length);

      await page.screenshot({
        element: host,
        // relative to this file's directory (vitest browser mode), i.e.
        // `web/src/components/__screenshots__/` (gitignored).
        path: `__screenshots__/listVizColumn.visible.browser.test.tsx/AC-7-I-17-${width}.png`,
      });
    }
  }, 120000);
});
