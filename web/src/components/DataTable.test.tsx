// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { HA } from '../lib/format';
import DataTable from './DataTable';
import i18n from '../lib/i18n';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Minimal column shape matching real usage pattern (value + actions columns)
const columns = [
  { accessorKey: 'name', header: 'Location Name' },
  { accessorKey: 'total_area_ha', header: 'Size', cell: ({ row }: any) => HA(row.original.total_area_ha) },
  { accessorKey: 'alert_area_ha', header: 'All Alerts', cell: ({ row }: any) => <div>{HA(row.original.alert_area_ha)}</div> },
  { id: 'actions', header: '', cell: () => (<div className="row-actions"><button className="action-button">DETAILS</button><button className="action-button">MAP</button></div>) },
];

const agg = { location_id: -1, name: 'Aggregate', total_area_ha: 300, alert_area_ha: 45 };
const rows = [
  { location_id: 1, name: 'Alpha', total_area_ha: 100, alert_area_ha: 10, status: 'ok' },
  { location_id: 2, name: 'Beta', total_area_ha: 200, alert_area_ha: 35, status: 'ok' },
];

describe('DataTable aggregate row', () => {
  it('value-locks and renders localized Previous/Next pagination labels', () => {
    expect(i18n.t('actions.previous', { ns: 'common' })).toBe('Previous');
    expect(i18n.t('actions.next', { ns: 'common' })).toBe('Next');

    render(<DataTable data={rows} columns={columns} aggregateRow={agg} enablePagination={true} />);

    expect(screen.getByRole('button', { name: i18n.t('actions.previous', { ns: 'common' }) })).toBeTruthy();
    expect(screen.getByRole('button', { name: i18n.t('actions.next', { ns: 'common' }) })).toBeTruthy();
  });

  it('renders localized page-of-pages interpolation output in es locale', () => {
    const esI18n = i18n.cloneInstance({ lng: 'es' });

    render(
      <I18nextProvider i18n={esI18n}>
        <DataTable data={rows} columns={columns} aggregateRow={agg} enablePagination={true} />
      </I18nextProvider>,
    );

    expect(
      screen.getByText(i18n.t('table.pageOfPages', { ns: 'common', lng: 'es', x: 1, y: 1 })),
    ).toBeTruthy();
  });

  it.each(['es', 'pt', 'fr', 'id'])('switches Previous/Next labels when locale changes to %s', async (lng) => {
    const prev = i18n.language;
    const trPrevious = i18n.t('actions.previous', { ns: 'common', lng });
    const trNext = i18n.t('actions.next', { ns: 'common', lng });

    expect(trPrevious).not.toBe('Previous');
    expect(trNext).not.toBe('Next');

    await i18n.changeLanguage('en');
    try {
      render(
        <I18nextProvider i18n={i18n}>
          <DataTable data={rows} columns={columns} aggregateRow={agg} enablePagination={true} />
        </I18nextProvider>,
      );
      expect(screen.getByRole('button', { name: 'Previous' })).toBeTruthy();

      await act(async () => {
        await i18n.changeLanguage(lng);
      });

      expect(screen.getByRole('button', { name: trPrevious })).toBeTruthy();
      expect(screen.getByRole('button', { name: trNext })).toBeTruthy();
    } finally {
      await i18n.changeLanguage(prev || 'en');
    }
  });

  it('aggregate row has ZERO action buttons (RED pre-fix: 2 buttons render)', () => {
    render(<DataTable data={rows} columns={columns} aggregateRow={agg} />);

    // The aggregate row is labelled "All locations" via DataTable's name-branch
    const aggregateRow = screen.getByText('All locations').closest('tr')!;
    // Negative control: aggregate row must NOT render any action buttons
    const buttons = within(aggregateRow).queryAllByRole('button');
    expect(buttons.length).toBe(0);
  });

  it('aggregate <td> count === data-row <td> count (column-set parity)', () => {
    render(<DataTable data={rows} columns={columns} aggregateRow={agg} />);

    const aggregateRow = screen.getByText('All locations').closest('tr')!;
    const aggCells = aggregateRow.querySelectorAll('td').length;

    // Find a data row: rows that contain location names (not "All locations")
    const dataRow = screen.getByText('Alpha').closest('tr')!;
    const dataCells = dataRow.querySelectorAll('td').length;

    expect(aggCells).toBe(dataCells);
  });

  it('non-regression: normal data rows still render action buttons', () => {
    render(<DataTable data={rows} columns={columns} aggregateRow={agg} />);

    // Find a data row by location name
    const dataRow = screen.getByText('Alpha').closest('tr')!;
    const buttons = within(dataRow).queryAllByRole('button');
    expect(buttons.length).toBe(2);
  });

  it('aggregate name cell reads "All locations"', () => {
    render(<DataTable data={rows} columns={columns} aggregateRow={agg} />);
    expect(screen.getByText('All locations')).toBeTruthy();
  });

  it('applies selected class to matching data row and not to non-matching rows', () => {
    render(<DataTable data={rows} columns={columns} aggregateRow={agg} selectedRowId={2} />);
    const betaRow = screen.getByText('Beta').closest('tr')!;
    const alphaRow = screen.getByText('Alpha').closest('tr')!;
    expect(betaRow.classList.contains('selected')).toBe(true);
    expect(alphaRow.classList.contains('selected')).toBe(false);
  });

  it('does not mark aggregate row selected when selectedRowId is -1', () => {
    render(<DataTable data={rows} columns={columns} aggregateRow={agg} selectedRowId={-1} />);
    const aggregateRow = screen.getByText('All locations').closest('tr')!;
    expect(aggregateRow.classList.contains('selected')).toBe(false);
  });

  it('with selectedRowId=null, no data row is selected', () => {
    render(<DataTable data={rows} columns={columns} aggregateRow={agg} selectedRowId={null} />);
    const allDataRows = [screen.getByText('Alpha').closest('tr')!, screen.getByText('Beta').closest('tr')!];
    allDataRows.forEach((r) => expect(r.classList.contains('selected')).toBe(false));
  });

  it('DataTable initial sorting', () => {
    render(
      <DataTable
        data={rows}
        columns={columns}
        aggregateRow={agg}
        initialSorting={[{ id: 'name', desc: true }]}
      />,
    );

    const orderedNames = Array.from(document.querySelectorAll('tbody tr.data-row')).map((tr) =>
      tr.querySelectorAll('td')[0].textContent?.trim(),
    );

    expect(orderedNames).toEqual(['Beta', 'Alpha']);
  });

  it('DataTable initial sorting backward-compat control', () => {
    render(<DataTable data={rows} columns={columns} aggregateRow={agg} />);

    const orderedNames = Array.from(document.querySelectorAll('tbody tr.data-row')).map((tr) =>
      tr.querySelectorAll('td')[0].textContent?.trim(),
    );

    expect(orderedNames).toEqual(['Alpha', 'Beta']);
  });

  it('DataTable.css includes tabular-nums on .cell-numeric (CSS-file-text golden)', () => {
    const css = readFileSync(resolve(__dirname, '../styles/DataTable.css'), 'utf-8');
    expect(css).toMatch(/\.cell-numeric\s*\{[^}]*font-variant-numeric:\s*tabular-nums;?/s);
  });
});
