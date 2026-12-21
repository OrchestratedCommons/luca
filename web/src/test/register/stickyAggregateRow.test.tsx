// SPDX-License-Identifier: Apache-2.0

/**
 * Sticky aggregate-row pin (regression)
 * -------------------------------------
 * The bounded scroll container + sticky header must also keep the aggregate row sticky:
 * `.aggregate-cell` gets position: sticky with top = the header stack height supplied
 * via the inline --agg-top var on the aggregate <tr>.
 *
 * Expected: a 1-row tab emits `--agg-top: 2.7rem`, a 2-row (grouped header) tab emits
 * `--agg-top: 5.4rem`, and the CSS source carries `position: sticky` on `.aggregate-cell`.
 *
 * This drives the real DataTable component (jsdom reads inline style; the CSS source
 * is asserted by reading the committed .css file).
 */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import DataTable from '../../components/DataTable';

const cssSource = readFileSync(
  resolve(__dirname, '..', '..', '..', 'src', 'styles', 'DataTable.css'), 'utf8');

const columnsFlat = [
  { accessorKey: 'name', header: 'Location Name' },
  { accessorKey: 'total_area_ha', header: 'Size', meta: { numeric: true } },
  { id: 'actions', header: '', cell: () => null },
];

const columnsGrouped = [
  { accessorKey: 'name', header: 'Location Name' },
  {
    header: 'Group',
    columns: [
      { accessorKey: 'a', header: 'A', meta: { numeric: true } },
      { accessorKey: 'b', header: 'B', meta: { numeric: true } },
    ],
  },
  { id: 'actions', header: '', cell: () => null },
];

const aggRow: any = { location_id: -1, name: 'All', total_area_ha: 100, a: 1, b: 2 };

describe('.aggregate-cell is sticky (CSS source artifact)', () => {
  it('CSS-rule: .aggregate-cell has position: sticky (RED pre-fix: missing)', () => {
    // Extract just the .aggregate-cell { ... } block so the assertion is robust
    // to unrelated edits elsewhere in the file.
    const block = cssSource.match(/\.aggregate-cell\s*\{[^}]*\}/s)?.[0] ?? '';
    expect(block.length).toBeGreaterThan(0);
    expect(block).toMatch(/position:\s*sticky/);
    expect(block).toMatch(/top:\s*var\(--agg-top/);
  });
});

describe('aggregate <tr> carries the --agg-top offset equal to header stack height', () => {
  it('Post-2020, flat header: --agg-top === 2.7rem (1 header row × 2.7rem)', () => {
    render(<DataTable data={[] as any[]} columns={columnsFlat as any} aggregateRow={aggRow} />);
    const tr = screen.getByText('All locations').closest('tr')!;
    const inlineTop = (tr.style as any).getPropertyValue('--agg-top');
    expect(inlineTop).toBe('2.7rem');
  });

  it('grouped header, Alerts-shape: --agg-top === 5.4rem (2 header rows × 2.7rem)', () => {
    render(<DataTable data={[] as any[]} columns={columnsGrouped as any} aggregateRow={aggRow} />);
    const tr = screen.getByText('All locations').closest('tr')!;
    const inlineTop = (tr.style as any).getPropertyValue('--agg-top');
    expect(inlineTop).toBe('5.4rem');
  });
});

export {};