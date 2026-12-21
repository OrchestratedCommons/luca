// SPDX-License-Identifier: Apache-2.0
//
// The table's pagination bar is a sibling BELOW the table's scroll container, not a child scrolled inside it: it is not
// a descendant of .data-table-container, it is fully visible after the page scroller (.main-content, which the harness
// mimics with AppShell.css's overflow-y:auto) is scrolled to the bottom while the table's own scrollTop stays 0, and at
// 390 px it wraps instead of overflowing sideways. Rendered properties, so real Chromium and real CSS.
import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { page } from '@vitest/browser/context';
import type { ColumnDef } from '@tanstack/react-table';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/AlertsTab.css'; // the shared .pagination-controls base rule lives here, as in the shipped app
import '../styles/AppShell.css';
import DataTable from './DataTable';

type Row = { id: number; name: string; area: number };
const DATA: Row[] = Array.from({ length: 120 }, (_, i) => ({ id: i, name: `plot-${i}`, area: i * 3 }));
const COLS: ColumnDef<Row>[] = [
  { accessorKey: 'name', header: 'Name' },
  { accessorKey: 'area', header: 'Area' },
];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mounted: Array<{ host: HTMLElement; root: Root }> = [];

async function mountAt(width: number): Promise<HTMLElement> {
  await page.viewport(width, 800);
  const host = document.createElement('div');
  host.className = 'main-content';
  host.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:800px;box-sizing:border-box;background:#fff;`;
  document.body.appendChild(host);
  const root = createRoot(host);
  root.render(
    React.createElement(DataTable<Row>, {
      data: DATA, columns: COLS, enablePagination: true, pageSize: 100, pageSizeOptions: [50, 100],
      rangeLabel: (a: number, b: number, n: number) => `Showing ${a}–${b} of ${n} locations`,
    }),
  );
  mounted.push({ host, root });
  for (let i = 0; i < 200 && !host.querySelector('.pagination-controls'); i++) await wait(50);
  await wait(50);
  return host;
}
afterEach(() => {
  for (const m of mounted.splice(0)) { m.root.unmount(); m.host.remove(); }
});

describe('DataTable pager sits below the scroll container', () => {
  it('is not a descendant of .data-table-container', async () => {
    const host = await mountAt(1200);
    const pager = host.querySelector('.pagination-controls') as HTMLElement;
    const container = host.querySelector('.data-table-container') as HTMLElement;
    expect(pager).toBeTruthy();
    expect(container.contains(pager)).toBe(false);
  });

  it('is fully inside the viewport after the page scroller reaches the bottom, table scrollTop untouched', async () => {
    const host = await mountAt(1200);
    const container = host.querySelector('.data-table-container') as HTMLElement;
    const pager = host.querySelector('.pagination-controls') as HTMLElement;
    expect(container.scrollHeight, 'more rows than fit').toBeGreaterThan(container.clientHeight + 50);
    host.scrollTop = host.scrollHeight;
    await wait(50);
    expect(container.scrollTop).toBe(0);
    const r = pager.getBoundingClientRect();
    expect(r.height).toBeGreaterThan(0);
    expect(r.top).toBeGreaterThanOrEqual(0);
    expect(r.bottom).toBeLessThanOrEqual(window.innerHeight);
    expect(r.left).toBeGreaterThanOrEqual(0);
    expect(r.right).toBeLessThanOrEqual(window.innerWidth);
  });

  it('at 390 px wraps with no horizontal overflow and is not clipped by the table\'s horizontal scroll', async () => {
    const host = await mountAt(390);
    const pager = host.querySelector('.pagination-controls') as HTMLElement;
    expect(pager.scrollWidth).toBeLessThanOrEqual(pager.clientWidth + 1);
    const r = pager.getBoundingClientRect();
    expect(r.left).toBeGreaterThanOrEqual(0);
    expect(r.right).toBeLessThanOrEqual(390 + 1);
  });
});
