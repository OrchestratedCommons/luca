// SPDX-License-Identifier: Apache-2.0
//
// The Settings memory table in the shipped page (real CSS, real Chromium) at 390 and 1280 px: every header cell of the
// shares table lies inside the table box (no spill past the right edge), the table itself lies inside the memory card,
// and for each numeric column the header's right edge and its cells' right edges coincide (right-aligned together).
// Also the field layout: for the OS reserve and the allocation, the chip's box is LEFT of the parenthetical's box and
// both sit ABOVE the input (rendered geometry, not DOM order alone).
// Regression: numeric headers were left-aligned over right-heavy values (edges differ), and with nowrap cells the
// header row overflowed the card at 390 px.
import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { page } from '@vitest/browser/context';
import '../styles/tokens.css';
import '../styles/base.css';
import Settings from './Settings';
import { MetaValueProvider } from '../lib/meta';
import type { AppMeta, MemorySettingsResponse } from '../types/results';
import { getMemorySettings, getProviderSettings, getSourceSettings } from '../api/endpoints';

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
  };
});

const META: AppMeta = { loss_years: [], driver_keys: [], driver_labels: {}, none_floor_ha: 0, mixed_threshold: 0, show_eudr_badge: false, units: {} };
// a served payload shape (a 14 GB host, 2 GB allocation) — long cell texts, the case that spilled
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
async function waitFor(fn: () => boolean, timeout = 15000, interval = 50): Promise<boolean> {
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
  const ok = await waitFor(() => host.querySelector('[data-testid="memory-shares-table"]') != null);
  if (!ok) throw new Error(`Settings did not render the memory table at ${width}px`);
  await wait(80);
  return host;
}
beforeEach(() => {
  vi.mocked(getMemorySettings).mockResolvedValue(MEMORY as never);
  vi.mocked(getSourceSettings).mockResolvedValue({ sources: [] } as never);
  vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as never);
});
afterEach(() => { for (const m of mounted.splice(0)) { m.root.unmount(); m.host.remove(); } });

for (const width of [390, 1280]) {
  describe(`memory table at ${width} px`, () => {
    it('every header lies inside the table box, the table inside the card, and numeric headers share their cells\' right edge', async () => {
      const host = await mountAt(width);
      const table = host.querySelector('[data-testid="memory-shares-table"]') as HTMLElement;
      const card = host.querySelector('.settings-memory-card') as HTMLElement;
      const tRect = table.getBoundingClientRect();
      const cRect = card.getBoundingClientRect();
      expect(tRect.right, `table right ${tRect.right} within card right ${cRect.right}`).toBeLessThanOrEqual(cRect.right + TOL);
      const ths = Array.from(table.querySelectorAll('thead th')) as HTMLElement[];
      expect(ths.length).toBe(4);
      // ROOT CAUSE witness: the body rows carried the legacy flex class, so header and body cells sat on
      // two different column grids — the header row spread across the table while the cells hugged their content. Every
      // body cell must share its column's header edges.
      const wrap = table.parentElement as HTMLElement;
      expect(wrap.scrollWidth, `the table must not overflow its box (scrollWidth ${wrap.scrollWidth} > clientWidth ${wrap.clientWidth})`).toBeLessThanOrEqual(wrap.clientWidth + TOL);
      for (const tr of Array.from(table.querySelectorAll('tbody tr')) as HTMLElement[]) {
        expect(getComputedStyle(tr).display, 'a table row lays out as a table row, never as a flex box').toBe('table-row');
        const cells = Array.from(tr.children) as HTMLElement[];
        cells.forEach((cell, i) => {
          const c = cell.getBoundingClientRect(); const h = ths[i].getBoundingClientRect();
          expect(Math.abs(c.left - h.left) + Math.abs(c.right - h.right), `column ${i} cell [${c.left},${c.right}] shares the header's edges [${h.left},${h.right}]`).toBeLessThanOrEqual(2 * TOL);
        });
      }
      for (const th of ths) {
        const r = th.getBoundingClientRect();
        expect(r.right, `header "${th.textContent}" right ${r.right} within table ${tRect.right}`).toBeLessThanOrEqual(tRect.right + TOL);
        expect(r.left).toBeGreaterThanOrEqual(tRect.left - TOL);
        // the header's own content (label + chip) also stays inside its cell
        for (const child of Array.from(th.children) as HTMLElement[]) {
          const cr = child.getBoundingClientRect();
          expect(cr.right, `header content "${child.textContent}" spills ${cr.right} > cell ${r.right}`).toBeLessThanOrEqual(r.right + TOL);
        }
      }
      const rows = Array.from(table.querySelectorAll('tbody tr')) as HTMLElement[];
      for (let col = 1; col < 4; col++) {
        const th = ths[col];
        expect(getComputedStyle(th).textAlign).toBe('right');
        const thPadRight = parseFloat(getComputedStyle(th).paddingRight) || 0;
        const thContentRight = th.getBoundingClientRect().right - thPadRight;
        for (const tr of rows) {
          const td = tr.querySelectorAll('td')[col - 1] as HTMLElement;
          expect(getComputedStyle(td).textAlign).toBe('right');
          const tdPadRight = parseFloat(getComputedStyle(td).paddingRight) || 0;
          const tdContentRight = td.getBoundingClientRect().right - tdPadRight;
          expect(Math.abs(tdContentRight - thContentRight), `column ${col}: header content right ${thContentRight} vs cell ${tdContentRight}`).toBeLessThanOrEqual(TOL);
        }
      }
    }, 30000);

    it('OS reserve and allocation: the chip is LEFT of the parenthetical and both sit ABOVE the input (rendered geometry)', async () => {
      const host = await mountAt(width);
      for (const name of ['os-reserve', 'allocation']) {
        const field = host.querySelector(`[data-testid="memory-field-${name}"]`) as HTMLElement;
        const label = field.querySelector('label') as HTMLElement;
        const chip = field.querySelector('.settings-chip') as HTMLElement;
        const paren = field.querySelector('small.settings-memory-parenthetical') as HTMLElement;
        const input = field.querySelector('input') as HTMLElement;
        const l = label.getBoundingClientRect(); const c = chip.getBoundingClientRect(); const p = paren.getBoundingClientRect(); const i = input.getBoundingClientRect();
        expect(c.top, `${name}: chip below the label line`).toBeGreaterThanOrEqual(l.bottom - TOL);
        expect(c.right, `${name}: chip left of the parenthetical`).toBeLessThanOrEqual(p.left + TOL);
        expect(Math.max(c.bottom, p.bottom), `${name}: chip + parenthetical above the input`).toBeLessThanOrEqual(i.top + TOL);
        expect(parseFloat(getComputedStyle(paren).fontSize), `${name}: parenthetical smaller than the label`).toBeLessThan(parseFloat(getComputedStyle(label).fontSize));
        expect(p.right, `${name}: parenthetical inside the card`).toBeLessThanOrEqual((host.querySelector('.settings-memory-card') as HTMLElement).getBoundingClientRect().right + TOL);
      }
      // the read-only minimum sits between the reserve field and the allocation field
      const ro = host.querySelector('[data-testid="memory-app-min-readonly"]') as HTMLElement;
      const reserve = host.querySelector('[data-testid="memory-field-os-reserve"]') as HTMLElement;
      const alloc = host.querySelector('[data-testid="memory-field-allocation"]') as HTMLElement;
      expect(ro.getBoundingClientRect().top).toBeGreaterThanOrEqual(reserve.getBoundingClientRect().bottom - TOL);
      expect(ro.getBoundingClientRect().bottom).toBeLessThanOrEqual(alloc.getBoundingClientRect().top + TOL);
      expect(ro.querySelector('input')).toBeNull();
    }, 30000);
  });
}
