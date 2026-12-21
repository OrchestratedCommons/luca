// SPDX-License-Identifier: Apache-2.0
//
// The Settings "Local data" section in the shipped page (real CSS, real Chromium) at 1280, 1024, 768 and 390 px: the card
// lies inside the viewport, the table never scrolls sideways, every row checkbox target lies inside the table box (and is
// at least 44 x 44 px at 390), each Size cell's right edge coincides with its header's, and at 390 the three action
// buttons are at least 44 px tall. A width claim needs a geometry test, not a screenshot. Dataset sections start
// collapsed, so the test opens every one by clicking its toggle (as a user would) before it measures anything.

import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { page, userEvent } from '@vitest/browser/context';
import '../styles/tokens.css';
import '../styles/base.css';
import Settings from './Settings';
import { MetaValueProvider } from '../lib/meta';
import type { AppMeta, LocalDataEntry, LocalDataResponse, MemorySettingsResponse } from '../types/results';
import { getLocalData, getMemorySettings, getProviderSettings, getSourceSettings } from '../api/endpoints';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getProviderSettings: vi.fn(), getSourceSettings: vi.fn(),
    getCredentialSettings: vi.fn(async () => ({ master_key: { origin: 'none', path: null, beside_data: false }, credentials: [] })),
    deleteStoredCredential: vi.fn(), putProviderCredential: vi.fn(), putSourceSetting: vi.fn(),
    probeSourceSetting: vi.fn(), probeProviderCredential: vi.fn(), getMemorySettings: vi.fn(), putMemorySettings: vi.fn(),
    getFsList: vi.fn(async () => ({ roots: [], dir: null, parent: null, entries: [] })), getDownloadPreflight: vi.fn(),
    getSourceSize: vi.fn(async (cfg_key: string) => ({ cfg_key, method: 'unknown', bytes: null, files: null, billed: false })),
    startSourceDownload: vi.fn(), getSourceDownload: vi.fn(async () => null), sourceDownloadAction: vi.fn(),
    getSourceUpdates: vi.fn(async () => ({ checked_at: null, checked: true, datasets: [] })),
    getLocalData: vi.fn(), deleteLocalData: vi.fn(), putLocalDataMaxSize: vi.fn(),
  };
});

const META: AppMeta = { loss_years: [], driver_keys: [], driver_labels: {}, none_floor_ha: 0, mixed_threshold: 0, show_eudr_badge: false, units: {} };

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const entry = (e: Partial<LocalDataEntry> & Pick<LocalDataEntry, 'id' | 'dataset' | 'kind' | 'size_bytes'>): LocalDataEntry => ({
  version_date: null, date_source: 'unknown', first_cached: null, current: false, in_use: false,
  deletable: true, refusal: null, path: `/data/${e.id}`, ...e,
});

const ROWS: LocalDataEntry[] = [
  entry({ id: 'shared:tcl_year:i1', dataset: 'tcl_year', kind: 'shared', size_bytes: Math.round(12.3 * GIB), version_date: '2025-03-01', date_source: 'registry', current: true, path: '/zstore/tcl_year/i1' }),
  entry({ id: 'shared:int_dist:i1', dataset: 'int_dist', kind: 'shared', size_bytes: Math.round(2.3 * GIB), date_source: 'first_cached', first_cached: '2026-10-02T12:00:00+00:00', in_use: true, deletable: false, refusal: 'in_use', path: '/zstore/int_dist/i1' }),
  entry({ id: 'shared:pixel_area:i1', dataset: 'pixel_area', kind: 'shared', size_bytes: 850 * MIB, path: '/zstore/pixel_area/i1' }),
  entry({ id: 'shared:jrc_area:i1', dataset: 'jrc_area', kind: 'shared', size_bytes: 512 * 1024, version_date: '2024-06-30', date_source: 'registry', path: '/zstore/jrc_area/i1' }),
  entry({ id: 'edition:tcl_drivers:vd', dataset: 'tcl_drivers', kind: 'download', size_bytes: Math.round(96.1 * GIB), version_date: '2025-01-15', date_source: 'registry', current: true, deletable: false, refusal: 'selected_source', path: '/mnt/very-long-download-root-name/another/deeply/nested/folder/for/tree-cover-loss-drivers/edition-2025-01-15' }),
  entry({ id: 'edition:tcl_year:vm', dataset: 'tcl_year', kind: 'manual', size_bytes: 20 * GIB, version_date: '2023-12-01', date_source: 'registry', deletable: false, refusal: 'outside_app_roots', path: 'D:\\a\\very\\long\\windows\\path\\that\\should\\wrap\\inside\\the\\layer\\cell\\tcl_year' }),
  entry({ id: 'edition:sbtn_area:vd', dataset: 'sbtn_area', kind: 'download', size_bytes: 40 * GIB, version_date: '2024-11-20', date_source: 'registry', path: '/data/downloads/sbtn_area_copy' }),
];

// One version per entry, plus an At WRI row on the first version of each dataset, so every
// table carries version headers, copy rows and a WRI row (the widest line) at four widths.
const DATASET_KEYS = ['pixel_area', 'sbtn_area', 'jrc_area', 'int_dist', 'tcl_drivers', 'tcl_year'];
const VERSIONED = ROWS.map((r) => ({ ...r, identity: `content:${r.id}`, version_key: `content:${r.id}`, users: [] }));
const DATASETS = DATASET_KEYS.map((cfg_key) => ({
  cfg_key, map_layer: null, configured: true, current_listed: true, lists_unrecorded: [],
  versions: VERSIONED.filter((e) => e.dataset === cfg_key).map((e, i) => ({
    key: e.version_key, date: e.version_date, date_kind: e.version_date ? 'manifest_updatetime' : null,
    current: e.current, wri: i === 0 ? { latest: true, listed_at: '2026-10-12T00:00:00Z' } : null, lists: [], copies: [e.id],
  })),
}));

const LOCAL = {
  entries: VERSIONED,
  lists_state: 'ok',
  datasets: DATASETS,
  cache_used_bytes: ROWS.filter((r) => r.kind === 'shared').reduce((s, r) => s + (r.size_bytes ?? 0), 0),
  other_bytes: ROWS.filter((r) => r.kind !== 'shared').reduce((s, r) => s + (r.size_bytes ?? 0), 0),
  over_limit: false,
  max_gb: 50,
  max_gb_source: 'default',
} as unknown as LocalDataResponse;

const MEMORY: MemorySettingsResponse = {
  memory_budget_gb: 2, effective_source: 'runtime_overlay',
  host_limit: { state: 'detected', value_gb: 14, probe: 'cgroup_v2', source_path: '/sys/fs/cgroup/memory.max' },
  cap_vs_host: 'within_limit', shares: { analysis_working_set: 0.75, native_render: 0.25, reserve: 0 }, shares_editable: false,
  analysis_budget_bytes: 1610612736, render_budget_bytes: 536870912, affordable: 67108864, render_bound: 2764525, memory_headroom: 2764525,
  max_cells_native: 300000, max_cells_native_min: 40000, effective_ceiling: 300000, max_cells_native_clamped: false, ceiling_term: 'max_cells',
  host_ceiling_gb: 14, host_ceiling_source: 'detected', host_limit_override_gb: null,
  os_reserve_gb: 4, os_reserve_source: 'overlay', os_reserve_default_gb: 3,
  app_min_gb: 2, app_min_source: 'default', app_min_provisional: true,
  allocation_max_gb: 10, allocation_below_min: false, allocation_exceeds_max: false,
};

const TOL = 1;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean, timeout = 20000, interval = 50): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) { if (fn()) return true; await wait(interval); }
  return fn();
}

const mounted: Array<{ host: HTMLElement; root: Root }> = [];
async function mountAt(width: number): Promise<HTMLElement> {
  await page.viewport(width, 900);
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:880px;overflow:auto;background:#fff;`;
  document.body.appendChild(host);
  const root = createRoot(host);
  root.render(React.createElement(MetaValueProvider, { value: { ...META, memory: MEMORY }, children: React.createElement(Settings) }));
  mounted.push({ host, root });
  const ok = await waitFor(() => host.querySelector('[data-testid="local-data-table"]') != null);
  if (!ok) throw new Error(`Settings did not render the Local data table at ${width}px`);
  await wait(120);
  await expandEverySection(host, width);
  return host;
}

// Open every dataset section the way a user would (a real click on its toggle), so no row is measured while hidden.
async function expandEverySection(host: HTMLElement, width: number): Promise<void> {
  const toggles = Array.from(host.querySelectorAll('[data-testid^="local-section-toggle-"]')) as HTMLElement[];
  expect(toggles.length, `dataset section toggles at ${width}px`).toBe(DATASET_KEYS.length);
  for (const toggle of toggles) {
    if (toggle.getAttribute('aria-expanded') !== 'true') await userEvent.click(toggle);
  }
  const open = await waitFor(() => toggles.every((t) => t.getAttribute('aria-expanded') === 'true'));
  if (!open) throw new Error(`not every dataset section opened at ${width}px`);
  for (const body of Array.from(host.querySelectorAll('[data-testid^="local-section-body-"]')) as HTMLElement[]) {
    expect(body.hidden, `${body.dataset.testid} is open`).toBe(false);
  }
  await wait(60);
}

beforeEach(() => {
  vi.mocked(getMemorySettings).mockResolvedValue(MEMORY as never);
  vi.mocked(getLocalData).mockResolvedValue(LOCAL as never);
  vi.mocked(getSourceSettings).mockResolvedValue({ sources: [] } as never);
  vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as never);
});
afterEach(() => { for (const m of mounted.splice(0)) { m.root.unmount(); m.host.remove(); } });

for (const width of [1280, 1024, 768, 390]) {
  describe(`Local data at ${width} px`, () => {
    it('the card fits, the table never scrolls sideways, and every checkbox target is inside the table box', async () => {
      const host = await mountAt(width);
      const section = host.querySelector('.settings-local-data') as HTMLElement;
      const card = section.querySelector('.settings-card') as HTMLElement;
      const table = host.querySelector('[data-testid="local-data-table"]') as HTMLElement;

      const sRect = section.getBoundingClientRect();
      const cRect = card.getBoundingClientRect();
      expect(sRect.left, `section left ${sRect.left}`).toBeGreaterThanOrEqual(-TOL);
      expect(sRect.right, `section right ${sRect.right} within ${width}`).toBeLessThanOrEqual(width + TOL);
      expect(cRect.right, `card right ${cRect.right} within ${width}`).toBeLessThanOrEqual(width + TOL);

      const tables = Array.from(table.querySelectorAll('.settings-version-table')) as HTMLElement[];
      expect(tables.length).toBeGreaterThan(0);
      for (const t of tables) {
        const wrap = t.parentElement as HTMLElement;
        expect(
          wrap.scrollWidth,
          `the table must not overflow its box (scrollWidth ${wrap.scrollWidth} > clientWidth ${wrap.clientWidth})`,
        ).toBeLessThanOrEqual(wrap.clientWidth + TOL);
      }

      const labels = Array.from(table.querySelectorAll('tbody label.settings-source-checkbox')) as HTMLElement[];
      expect(labels.length, 'one checkbox target per copy row').toBe(ROWS.length);
      for (const label of labels) {
        const tRect = (label.closest('table') as HTMLElement).getBoundingClientRect();
        const r = label.getBoundingClientRect();
        expect(r.left, 'checkbox target left inside the table').toBeGreaterThanOrEqual(tRect.left - TOL);
        expect(r.right, 'checkbox target right inside the table').toBeLessThanOrEqual(tRect.right + TOL);
        expect(r.top, 'checkbox target top inside the table').toBeGreaterThanOrEqual(tRect.top - TOL);
        expect(r.bottom, 'checkbox target bottom inside the table').toBeLessThanOrEqual(tRect.bottom + TOL);
        if (width === 390) {
          expect(r.width, 'the 390 px checkbox target is at least 44 px wide').toBeGreaterThanOrEqual(44 - TOL);
          expect(r.height, 'the 390 px checkbox target is at least 44 px tall').toBeGreaterThanOrEqual(44 - TOL);
        }
      }
    }, 40000);

    it('every Size cell shares its header\'s right edge', async () => {
      const host = await mountAt(width);
      const tables = Array.from(host.querySelectorAll('.settings-version-table')) as HTMLElement[];
      expect(tables.length).toBeGreaterThan(0);
      for (const table of tables) {
        const sizeTh = table.querySelector('thead th.is-numeric') as HTMLElement;
        expect(getComputedStyle(sizeTh).textAlign).toBe('right');
        const thPadRight = parseFloat(getComputedStyle(sizeTh).paddingRight) || 0;
        const thContentRight = sizeTh.getBoundingClientRect().right - thPadRight;
        for (const td of Array.from(table.querySelectorAll('tbody tr td.is-numeric')) as HTMLElement[]) {
          expect(getComputedStyle(td).textAlign).toBe('right');
          const tdPadRight = parseFloat(getComputedStyle(td).paddingRight) || 0;
          const tdContentRight = td.getBoundingClientRect().right - tdPadRight;
          expect(
            Math.abs(tdContentRight - thContentRight),
            `Size cell content right ${tdContentRight} vs header ${thContentRight}`,
          ).toBeLessThanOrEqual(TOL);
        }
      }
    }, 40000);

    it('at 390 px the three action buttons are at least 44 px tall', async () => {
      const host = await mountAt(width);
      if (width !== 390) return;
      for (const id of ['local-delete-selected', 'local-refresh', 'local-save-limit']) {
        const r = (host.querySelector(`[data-testid="${id}"]`) as HTMLElement).getBoundingClientRect();
        expect(r.height, `${id} is ${r.height} px tall`).toBeGreaterThanOrEqual(44 - TOL);
      }
    }, 40000);
  });
}
