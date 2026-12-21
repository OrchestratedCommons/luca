// SPDX-License-Identifier: Apache-2.0

// The shared dataset status grid layout: colgroup, symbol key, local/billed chips, gas sub-header and row note.
// Pure component tests; callers supply the rows and labels.

import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';

import i18n from '../lib/i18n';
import DatasetStatusGrid, {
  EMISSION_GAS_KEYS,
  type DatasetStatusGridLabels,
  type DatasetStatusGridRow,
} from './DatasetStatusGrid';

const tc = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'common', ...(opts ?? {}) });
const labels: DatasetStatusGridLabels = { dataset: 'Dataset', now: 'Now', next: 'Next', from: 'Read from' };
const row = (over: Partial<DatasetStatusGridRow> = {}): DatasetStatusGridRow => ({
  key: 'pixel_area',
  dataset: tc('settings.datasetName.pixel_area'),
  now: '2026-01-01',
  next: '2026-07-08',
  from: tc('settings.profiles.fromLocal'),
  local: true,
  ...over,
});

beforeEach(async () => {
  await i18n.changeLanguage('en');
});

describe('DatasetStatusGrid layout', () => {
  it('A-T1 has a four-column colgroup, a described table and the key outside the panel', () => {
    const { container } = render(<DatasetStatusGrid labels={labels} rows={[row({ key: 'a', nextSymbol: 'same' })]} />);
    const grid = screen.getByTestId('dataset-status-grid');
    const cols = Array.from(grid.querySelectorAll('colgroup col')).map((c) => (c as HTMLElement).className);
    expect(cols).toEqual(['', 'c-date', 'c-date', 'c-from']);

    const describedBy = grid.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    const title = document.getElementById(describedBy!);
    expect(title?.textContent).toBe('Symbols in the table');
    expect(title?.classList.contains('dataset-status-key-title')).toBe(true);

    const key = screen.getByTestId('dataset-status-key');
    expect(key.tagName).toBe('UL');
    const panel = container.querySelector('.dataset-status-panel');
    expect(panel).toBeTruthy();
    expect(panel?.contains(key)).toBe(false);
  });

  it('A-T2 lists key entries in same, newer, local, billed order, and applies sameLabel/keyNote', () => {
    const first = render(
      <DatasetStatusGrid
        labels={labels}
        rows={[
          row({ key: 'a', nextSymbol: 'same', local: true }),
          row({ key: 'b', nextSymbol: 'newer', local: false, billed: true, from: tc('settings.profiles.fromS3') }),
        ]}
      />,
    );
    const key = screen.getByTestId('dataset-status-key');
    expect(within(key).getAllByRole('listitem').map((li) => li.getAttribute('data-testid'))).toEqual([
      'dataset-status-key-same',
      'dataset-status-key-newer',
      'dataset-status-key-local',
      'dataset-status-key-billed',
    ]);
    first.unmount();

    const noLocal = render(
      <DatasetStatusGrid
        labels={labels}
        rows={[row({ key: 'a', nextSymbol: 'same', local: false, billed: false, from: 'Folder' })]}
      />,
    );
    expect(screen.queryByTestId('dataset-status-key-local')).toBeNull();
    noLocal.unmount();

    render(
      <DatasetStatusGrid
        labels={labels}
        rows={[row({ key: 'a', nextSymbol: 'same', local: false })]}
        sameLabel="same edition as the last run"
        keyNote="Note after the list"
      />,
    );
    const sameKey = screen.getByTestId('dataset-status-key-same');
    expect(sameKey.textContent).toContain('same edition as the last run');
    expect(sameKey.textContent).not.toContain(tc('settings.profiles.symSame'));
    const nextCell = screen.getByTestId('dataset-status-next-a');
    const chip = nextCell.querySelector('.dataset-status-symbol-same');
    expect(chip?.getAttribute('aria-label')).toBe('same edition as the last run');
    expect(chip?.getAttribute('title')).toBe('same edition as the last run');

    const note = screen.getByTestId('dataset-status-wrap').querySelector('.dataset-status-key-note');
    expect(note?.textContent).toBe('Note after the list');
    expect(note?.previousElementSibling).toBe(screen.getByTestId('dataset-status-key'));
  });

  it('A-T3 renders the local monitor chip with no added text and exact From text', () => {
    const { unmount } = render(
      <DatasetStatusGrid
        labels={labels}
        rows={[row({
          key: 'local-row',
          local: true,
          billed: false,
          from: tc('settings.profiles.fromLocal'),
        })]}
      />,
    );
    const localFrom = screen.getByTestId('dataset-status-from-local-row');
    const localChip = localFrom.querySelector('.dataset-status-symbol-local');
    expect(localChip?.querySelector('svg')).toBeTruthy();
    expect(localChip?.getAttribute('aria-label')).toBe(tc('settings.profiles.symLocal'));
    expect(localChip?.getAttribute('title')).toBe(tc('settings.profiles.symLocal'));
    expect(localChip?.textContent).toBe('');
    expect(localFrom.textContent).toBe(tc('settings.profiles.fromLocal'));
    unmount();

    render(
      <DatasetStatusGrid
        labels={labels}
        rows={[row({
          key: 'billed-row',
          local: false,
          billed: true,
          from: tc('settings.profiles.fromS3'),
        })]}
      />,
    );
    const billedFrom = screen.getByTestId('dataset-status-from-billed-row');
    expect(billedFrom.querySelector('.dataset-status-symbol-billed')).toBeTruthy();
    expect(billedFrom.textContent).toBe(tc('settings.profiles.fromS3'));
  });

  it('A-T4 renders the gas sub-header above the first gas row, short visible names and hidden full names', () => {
    const gasRows = [
      'filtered_tcl_year',
      ...EMISSION_GAS_KEYS,
    ].map((key) => row({
      key,
      dataset: tc(`settings.datasetName.${key}`),
      group: 'emissions',
      local: false,
    }));
    const { unmount } = render(
      <DatasetStatusGrid labels={labels} rows={gasRows} groupLabel="Emissions factor datasets" />,
    );
    const grid = screen.getByTestId('dataset-status-grid');
    const bodyRows = Array.from(grid.querySelectorAll('tbody tr')).map((r) => r.getAttribute('data-testid'));
    expect(bodyRows).toEqual([
      'dataset-status-group-emissions',
      'dataset-status-row-filtered_tcl_year',
      'dataset-status-subgroup-gas',
      'dataset-status-row-emis_co2',
      'dataset-status-row-emis_ch4',
      'dataset-status-row-emis_n2o',
    ]);
    for (const key of EMISSION_GAS_KEYS) {
      const gasRow = screen.getByTestId(`dataset-status-row-${key}`);
      expect(gasRow.className).toContain('is-sub');
      const cell = screen.getByTestId(`dataset-status-dataset-${key}`);
      expect(cell.querySelector('span[aria-hidden="true"]')?.textContent)
        .toBe(tc(`settings.datasetShortName.${key}`));
      expect(cell.querySelector('.visually-hidden')?.textContent)
        .toBe(tc(`settings.datasetName.${key}`));
    }
    unmount();

    render(
      <DatasetStatusGrid
        labels={labels}
        rows={[row({ key: 'filtered_tcl_year', group: 'emissions', local: false })]}
        groupLabel="Emissions factor datasets"
      />,
    );
    expect(screen.queryByTestId('dataset-status-subgroup-gas')).toBeNull();
  });

  it('A-T5 renders a row note inside the dataset cell under the name', () => {
    render(
      <DatasetStatusGrid
        labels={labels}
        rows={[row({ key: 'a', dataset: 'Pixel area', note: 'Your copy is an older edition.' })]}
      />,
    );
    const cell = screen.getByTestId('dataset-status-dataset-a');
    expect(cell.className).toContain('dataset-status-name');
    expect(cell.firstChild?.textContent).toBe('Pixel area');
    const note = cell.querySelector('.dataset-status-row-note');
    expect(note?.textContent).toBe('Your copy is an older edition.');
    expect(cell.textContent).toBe('Pixel areaYour copy is an older edition.');
  });
});
