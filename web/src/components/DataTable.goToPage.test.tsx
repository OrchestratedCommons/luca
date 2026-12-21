// SPDX-License-Identifier: Apache-2.0
/**
 * The shared pager gains a "Go to page" box, so a reader of a long list reaches page 4 directly
 * instead of pressing Next three times. The box lives in the ONE shared pager (DataTable.tsx), so it appears for
 * every table that pages: the Post-2020 and Recent Disturbance Alerts tables and the new-list review.
 *
 * The fixture is generated here (never real `data/` content): 260 rows at 50 per page gives 6 pages, and each row's
 * name carries its 1-based position so a page's slice is unambiguous.
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DataTable from './DataTable';
import i18n from '../lib/i18n';

const columns = [
  { accessorKey: 'name', header: 'Location Name' },
  { accessorKey: 'position', header: 'Position' },
];

const rowsFor = (n: number) =>
  Array.from({ length: n }, (_, idx) => ({
    location_id: idx + 1,
    name: `Row ${idx + 1}`,
    position: idx + 1,
  }));

const tr = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'common', ...opts });

const dataRows = () => Array.from(document.querySelectorAll('tbody tr.data-row'));
const pageInfo = () => document.querySelector('.pagination-info')?.textContent ?? '';
const goToInput = () => screen.getByLabelText(tr('table.goToPage')) as HTMLInputElement;
const goButton = () => screen.getByRole('button', { name: tr('table.go') });

const renderTable = (n: number) =>
  render(
    <DataTable
      data={rowsFor(n)}
      columns={columns}
      enablePagination={true}
      pageSizeOptions={[50]}
    />,
  );

/** Type a value into the box and submit the way a reader does: Enter in the input, or the Go button. */
const submit = (value: string, how: 'enter' | 'click' = 'enter') => {
  const input = goToInput();
  fireEvent.change(input, { target: { value } });
  if (how === 'enter') fireEvent.submit(input.closest('form') as HTMLFormElement);
  else fireEvent.click(goButton());
};

describe('DataTable "Go to page"', () => {
  it('jumps to the typed page on Enter: page 4 of 6 shows rows 151-200', () => {
    renderTable(260);
    expect(dataRows()).toHaveLength(50);
    expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 1, y: 6 }));

    submit('4');

    expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 4, y: 6 }));
    const shown = dataRows().map((r) => r.textContent ?? '');
    expect(shown).toHaveLength(50);
    expect(shown[0]).toContain('Row 151');
    expect(shown[49]).toContain('Row 200');
    // The box clears itself after a successful jump.
    expect(goToInput().value).toBe('');
  });

  it('clamps a too-large page to the last page and a too-small one to the first', () => {
    renderTable(260);

    submit('99', 'click');
    expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 6, y: 6 }));
    // The last page holds the remainder: rows 251-260.
    expect(dataRows()).toHaveLength(10);
    expect(dataRows()[0].textContent).toContain('Row 251');
    expect(dataRows()[9].textContent).toContain('Row 260');

    submit('0');
    expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 1, y: 6 }));
    expect(dataRows()[0].textContent).toContain('Row 1');
  });

  it('does nothing for an empty value', async () => {
    renderTable(260);
    submit('4');
    expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 4, y: 6 }));

    submit('');
    submit('', 'click');

    await waitFor(() => expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 4, y: 6 })));
    expect(dataRows()[0].textContent).toContain('Row 151');
  });

  it('renders no Go-to-page form when the table has a single page', () => {
    renderTable(40);

    expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 1, y: 1 }));
    expect(screen.queryByLabelText(tr('table.goToPage'))).toBeNull();
    expect(screen.queryByRole('button', { name: tr('table.go') })).toBeNull();
    // The rest of the pager is unchanged: Previous/Next are still there, disabled at the ends.
    expect(screen.getByRole('button', { name: tr('actions.previous') })).toBeTruthy();
    expect(screen.getByRole('button', { name: tr('actions.next') })).toBeTruthy();
  });

  it('keeps the page reset to 1 when the rows-per-page choice changes', () => {
    render(
      <DataTable
        data={rowsFor(260)}
        columns={columns}
        enablePagination={true}
        pageSizeOptions={[25, 50]}
      />,
    );
    submit('4');
    expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 4, y: 6 }));

    fireEvent.change(screen.getByLabelText(tr('table.rowsPerPage')), { target: { value: '25' } });

    expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 1, y: 11 }));
  });
});
