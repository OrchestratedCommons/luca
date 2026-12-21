// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import EfTab from './EfTab';
import i18n from '../lib/i18n';
import fixture from './fixtures/synthetic5.ef.json';

vi.mock('../api/endpoints', () => ({
  getEf: vi.fn(),
  patchEfYield: vi.fn(),
  getListVizStatus: vi.fn(() => Promise.resolve({ list_id: 'list-1', rows: [] })),
  postVizTag: vi.fn(),
  postVizCancel: vi.fn(),
  postVizRetry: vi.fn(),
  getExportUrl: vi.fn(() => '/export-url'),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn((err: unknown) => (err instanceof Error ? err.message : 'Export failed.')),
}));
vi.mock('./MapView', () => ({ default: vi.fn(() => null) }));
vi.mock('./LocationDetailDrawer', () => ({ default: () => null }));

import { downloadCsv, getEf, getExportUrl, getListVizStatus, patchEfYield } from '../api/endpoints';

const renderTab = (extra: Record<string, unknown> = {}) => render(
  <EfTab
    listId="list-1"
    listName="Sample"
    lossYears={[2021]}
    onLossYearsChange={() => {}}
    alertRange={null}
    onAlertRangeChange={() => {}}
    {...extra}
  />,
);

const rowFor = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;

describe('EfTab', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'list-1', rows: [] } as never);
    vi.mocked(getExportUrl).mockReturnValue('/export-url');
    vi.mocked(downloadCsv).mockResolvedValue(undefined);
    vi.mocked(getEf).mockResolvedValue(fixture.response2025 as never);
  });

  it('shows the total collapsed by default with the helper line and the no-total note', async () => {
    renderTab();
    await screen.findByText('Synthetic Plot 001');
    expect(screen.getAllByText(/Total \(sum of gases\)/).length).toBeGreaterThan(0);
    expect(screen.queryByText('CH4')).toBeNull();
    expect(within(rowFor('Synthetic Plot 001')).getByText('0.3000')).toBeTruthy();
    expect(screen.getByText(
      '20-year discounted emission factors for 2025, using emissions from 2006 to 2025, in MgCO2e per Mg production.',
    )).toBeTruthy();
    expect(screen.getByText(/They are not summed or averaged across locations/)).toBeTruthy();
    expect(getEf).toHaveBeenCalledWith('list-1', undefined);
  });

  it('expands to the three gases and remembers the choice', async () => {
    renderTab();
    await screen.findByText('Synthetic Plot 001');
    fireEvent.click(screen.getByRole('button', { name: 'Show CO2, CH4 and N2O' }));
    const row = rowFor('Synthetic Plot 001');
    expect(within(row).getByText('0.2500')).toBeTruthy();
    expect(within(row).getByText('0.0300')).toBeTruthy();
    expect(within(row).getByText('0.0200')).toBeTruthy();
    expect(localStorage.getItem('lucanalytics.efGasesExpanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Hide CO2, CH4 and N2O' }));
    expect(screen.queryByText('CH4')).toBeNull();
  });

  it('formats area and production at two decimals and yield as supplied', async () => {
    renderTab();
    await screen.findByText('Synthetic Plot 001');
    const row = rowFor('Synthetic Plot 001');
    expect(within(row).getByText('2.00')).toBeTruthy();
    expect(within(row).getByText('1,500')).toBeTruthy();
    expect(within(row).getByText('3.00')).toBeTruthy();
  });

  it('offers the processed years, latest first, and refetches the chosen year', async () => {
    vi.mocked(getEf).mockImplementation(((_id: string, year?: number) => Promise.resolve(
      year === 2024 ? fixture.response2024 : fixture.response2025,
    )) as never);
    renderTab();
    const select = (await screen.findByRole('combobox', { name: /Reporting year/ })) as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(['2025 (latest)', '2024']);
    fireEvent.change(select, { target: { value: '2024' } });
    await waitFor(() => expect(getEf).toHaveBeenLastCalledWith('list-1', 2024));
    await screen.findByText(/using emissions from 2005 to 2024/);
    expect(within(rowFor('Synthetic Plot 001')).getByText('0.2300')).toBeTruthy();
  });

  it('renders the error text, the outside-coverage warning and the real zero', async () => {
    renderTab();
    await screen.findByText('Synthetic Plot 001');
    expect(within(rowFor('Synthetic Plot 004')).getByText('Area too small for analysis')).toBeTruthy();
    const covered = rowFor('Synthetic Plot 005');
    expect(within(covered).getByRole('img', { name: 'Outside tree cover loss coverage; result not reliable' })).toBeTruthy();
    expect(within(covered).getByText('0.1300')).toBeTruthy();
    expect(within(rowFor('Synthetic Plot 002')).getByText('0.0000')).toBeTruthy();
    expect(within(rowFor('Synthetic Plot 002')).getByText('No tree cover loss counted in 2006-2025')).toBeTruthy();
  });

  it('adds a yield to a Yield-needed row and refreshes that row', async () => {
    const updated = {
      ...fixture.response2025.rows[2],
      status: 'ok',
      yield_kg_ha: 800.5,
      production_mg: 1.2008,
      ef: { total: 0.5, co2: 0.5, ch4: 0, n2o: 0 },
    };
    vi.mocked(patchEfYield).mockResolvedValue(updated as never);
    renderTab();
    await screen.findByText('Synthetic Plot 003');
    expect(within(rowFor('Synthetic Plot 003')).getByText('Yield needed')).toBeTruthy();
    fireEvent.click(within(rowFor('Synthetic Plot 003')).getByRole('button', { name: 'Add yield' }));
    fireEvent.change(within(rowFor('Synthetic Plot 003')).getByLabelText('Yield (kg/ha)'), { target: { value: '800.5' } });
    fireEvent.click(within(rowFor('Synthetic Plot 003')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchEfYield).toHaveBeenCalledWith('list-1', 3, { year: 2025, yield_kg_ha: 800.5 }));
    await waitFor(() => expect(within(rowFor('Synthetic Plot 003')).getByText('0.5000')).toBeTruthy());
    expect(within(rowFor('Synthetic Plot 003')).queryByText('Yield needed')).toBeNull();
  });

  it('refuses a yield that is not above zero or has more than four decimals, without a request', async () => {
    renderTab();
    await screen.findByText('Synthetic Plot 003');
    fireEvent.click(within(rowFor('Synthetic Plot 003')).getByRole('button', { name: 'Add yield' }));
    for (const bad of ['0', '-5', '1.23456', 'abc']) {
      fireEvent.change(within(rowFor('Synthetic Plot 003')).getByLabelText('Yield (kg/ha)'), { target: { value: bad } });
      fireEvent.click(within(rowFor('Synthetic Plot 003')).getByRole('button', { name: 'Save' }));
      expect(await within(rowFor('Synthetic Plot 003')).findByRole('alert')).toBeTruthy();
    }
    expect(patchEfYield).not.toHaveBeenCalled();
  });

  it('drops a yield save response that arrives after the year was changed', async () => {
    vi.mocked(getEf).mockImplementation(((_id: string, year?: number) => Promise.resolve(
      year === 2024 ? fixture.response2024 : fixture.response2025,
    )) as never);
    let resolveSave: (row: unknown) => void = () => {};
    vi.mocked(patchEfYield).mockReturnValue(new Promise((resolve) => { resolveSave = resolve; }) as never);
    renderTab();
    await screen.findByText('Synthetic Plot 003');
    fireEvent.click(within(rowFor('Synthetic Plot 003')).getByRole('button', { name: 'Add yield' }));
    fireEvent.change(within(rowFor('Synthetic Plot 003')).getByLabelText('Yield (kg/ha)'), { target: { value: '800.5' } });
    fireEvent.click(within(rowFor('Synthetic Plot 003')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchEfYield).toHaveBeenCalledTimes(1));
    const select = screen.getByRole('combobox', { name: /Reporting year/ }) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: '2024' } });
    await screen.findByText(/using emissions from 2005 to 2024/);
    const before = rowFor('Synthetic Plot 003').textContent;
    resolveSave({ ...fixture.response2025.rows[2], status: 'ok', ef: { total: 9.9, co2: 9.9, ch4: 0, n2o: 0 } });
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.queryByText('9.9000')).toBeNull();
    expect(rowFor('Synthetic Plot 003').textContent).toBe(before);
  });

  it('drops a yield save response that arrives while a newly selected year is still loading', async () => {
    let resolve2024: (r: unknown) => void = () => {};
    vi.mocked(getEf).mockImplementation(((_id: string, year?: number) => (
      year === 2024 ? new Promise((resolve) => { resolve2024 = resolve; }) : Promise.resolve(fixture.response2025)
    )) as never);
    let resolveSave: (row: unknown) => void = () => {};
    vi.mocked(patchEfYield).mockReturnValue(new Promise((resolve) => { resolveSave = resolve; }) as never);
    renderTab();
    await screen.findByText('Synthetic Plot 003');
    fireEvent.click(within(rowFor('Synthetic Plot 003')).getByRole('button', { name: 'Add yield' }));
    fireEvent.change(within(rowFor('Synthetic Plot 003')).getByLabelText('Yield (kg/ha)'), { target: { value: '800.5' } });
    fireEvent.click(within(rowFor('Synthetic Plot 003')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchEfYield).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByRole('combobox', { name: /Reporting year/ }), { target: { value: '2024' } });
    await waitFor(() => expect(getEf).toHaveBeenCalledWith('list-1', 2024));
    resolveSave({ ...fixture.response2025.rows[2], status: 'ok', ef: { total: 9.9, co2: 9.9, ch4: 0, n2o: 0 } });
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.queryByText('9.9000')).toBeNull();
    resolve2024(fixture.response2024);
    await screen.findByText(/using emissions from 2005 to 2024/);
    expect(screen.queryByText('9.9000')).toBeNull();
  });

  it('drops a yield save response that arrives after the list was changed', async () => {
    let resolveSave: (row: unknown) => void = () => {};
    vi.mocked(patchEfYield).mockReturnValue(new Promise((resolve) => { resolveSave = resolve; }) as never);
    const { rerender } = renderTab();
    await screen.findByText('Synthetic Plot 003');
    fireEvent.click(within(rowFor('Synthetic Plot 003')).getByRole('button', { name: 'Add yield' }));
    fireEvent.change(within(rowFor('Synthetic Plot 003')).getByLabelText('Yield (kg/ha)'), { target: { value: '800.5' } });
    fireEvent.click(within(rowFor('Synthetic Plot 003')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchEfYield).toHaveBeenCalledTimes(1));
    vi.mocked(getEf).mockImplementation(() => new Promise(() => {}) as never);
    rerender(
      <EfTab
        listId="list-2"
        listName="Other"
        lossYears={[2021]}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />,
    );
    resolveSave({ ...fixture.response2025.rows[2], status: 'ok', ef: { total: 9.9, co2: 9.9, ch4: 0, n2o: 0 } });
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.queryByText('9.9000')).toBeNull();
  });

  it('hides every number and disables the download while a location is still processing', async () => {
    vi.mocked(getEf).mockResolvedValue(fixture.processing as never);
    renderTab();
    await screen.findByText('Synthetic Plot 001');
    expect(screen.getByText(/No factor is shown until every location has finished/)).toBeTruthy();
    for (const hidden of ['0.3000', '2.00', '1,500', '3.00']) {
      expect(screen.queryByText(hidden)).toBeNull();
    }
    const button = screen.getByRole('button', { name: i18n.t('actions.downloadCsv', { ns: 'common' }) });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(button.getAttribute('title')).toBe(i18n.t('completeness.exportListIncomplete', { ns: 'common' }));
  });

  it('Commodity and Total info icons open the standard InfoChip click pop-up', async () => {
    renderTab();
    await screen.findByText('Synthetic Plot 001');
    const header = screen.getAllByRole('columnheader');
    const common = { ns: 'common' };
    const cases = [
      { title: i18n.t('info.efCommodity.title', common), body: i18n.t('info.efCommodity.body_0', common) },
      { title: i18n.t('ef.col.total', common), body: i18n.t('info.efTotal.body_0', common) },
    ];
    for (const { title, body } of cases) {
      const chip = screen.getByRole('button', { name: title });
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.click(chip);
      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByText(title)).toBeTruthy();
      expect(within(dialog).getByText(body)).toBeTruthy();
      fireEvent.click(chip);
    }
    // No title-only (hover) ⓘ survives in the EF header: every ⓘ is an InfoChip button.
    for (const th of header) {
      for (const el of Array.from(th.querySelectorAll('[title]'))) {
        expect(el.textContent).not.toContain('ⓘ');
      }
      expect(th.querySelector('.ef-info')).toBeNull();
    }
  });

  it('downloads the selected year through the existing export call', async () => {
    renderTab();
    await screen.findByText('Synthetic Plot 001');
    fireEvent.click(screen.getByRole('button', { name: i18n.t('actions.downloadCsv', { ns: 'common' }) }));
    expect(getExportUrl).toHaveBeenCalledWith('list-1', 'ef', undefined, undefined, 2025);
    await waitFor(() => expect(downloadCsv).toHaveBeenCalledWith('/export-url', 'Sample - ef-2025.csv'));
  });

  it('opens and closes the methodology drawer', async () => {
    renderTab();
    await screen.findByText('Synthetic Plot 001');
    fireEvent.click(screen.getByRole('button', { name: /How these factors are calculated/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('20-year discounted emission factors')).toBeTruthy();
    expect(within(dialog).getByText(/Production = area × yield/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: i18n.t('actions.close', { ns: 'common' }) }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('without lookback data offers no row Map control (wide or narrow); the all-locations map button is there', async () => {
    const mapRe = /map/i;
    const original = window.innerWidth;
    try {
      const wide = renderTab();
      await screen.findByText('Synthetic Plot 001');
      expect(screen.getAllByRole('button', { name: i18n.t('actions.details', { ns: 'common' }) }).length).toBeGreaterThan(0);
      expect(screen.queryAllByRole('button', { name: mapRe })).toEqual([]);
      expect(screen.queryByText(i18n.t('actions.map', { ns: 'common' }))).toBeNull();
      expect(screen.getByTestId('all-locations-map-button')).toBeTruthy();
      wide.unmount();

      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 400 });
      renderTab();
      await screen.findByText('Synthetic Plot 001');
      expect(document.querySelector('[data-placement="narrow"]')).not.toBeNull();
      expect(screen.getAllByRole('button', { name: i18n.t('actions.details', { ns: 'common' }) }).length).toBeGreaterThan(0);
      expect(screen.queryAllByRole('button', { name: mapRe })).toEqual([]);
      expect(screen.getByTestId('all-locations-map-button')).toBeTruthy();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: original });
    }
  });
});
