// SPDX-License-Identifier: Apache-2.0
// A list committed part-way through the EF pass: finished plots show their factor, the rest say
// "not complete" and carry no number; the whole-list CSV stays refused.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import EfTab from './EfTab';
import i18n from '../lib/i18n';
import fixture from './fixtures/synthetic5.ef.json';

vi.mock('../api/endpoints', () => ({
  getEf: vi.fn(),
  patchEfYield: vi.fn(),
  getListVizStatus: vi.fn(() => Promise.resolve({ list_id: 'list-1', rows: [] })),
  postVizTag: vi.fn(), postVizCancel: vi.fn(), postVizRetry: vi.fn(),
  getExportUrl: vi.fn(() => '/export-url'),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn(() => 'Export failed.'),
}));
vi.mock('./MapView', () => ({ default: vi.fn(() => null) }));
vi.mock('./LocationDetailDrawer', () => ({ default: () => null }));

import { getEf, getListVizStatus } from '../api/endpoints';

const PENDING = { status: 'pending', wire_state: 'Idle', total_area_ha: null, yield_kg_ha: null, production_mg: null, ef: null };
const halted = () => {
  const rows = fixture.response2025.rows.map((r, i) => (i === 0 ? r : { ...r, ...PENDING }));
  return { ...fixture.response2025, rows, pending: rows.length - 1, locations_ok: 1, locations_error: 0 };
};
const rowFor = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;
const renderTab = (extra: Record<string, unknown> = {}) => render(
  <EfTab listId="list-1" listName="Sample" lossYears={[2021]} onLossYearsChange={() => {}} alertRange={null}
    onAlertRangeChange={() => {}} {...extra} />,
);

describe('EfTab on a list halted in the EF pass', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    localStorage.clear();
    await i18n.changeLanguage('en');
    vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'list-1', rows: [] } as never);
    vi.mocked(getEf).mockResolvedValue(halted() as never);
  });

  it('shows a number only for the finished plot and "Not complete" for the others', async () => {
    renderTab({ listIncomplete: true, halted: true });
    await screen.findByText('Synthetic Plot 001');
    expect(within(rowFor('Synthetic Plot 001')).getByText('0.3000')).toBeTruthy();
    const other = rowFor('Synthetic Plot 002');
    expect(within(other).getByText('Not complete')).toBeTruthy();
    expect(other.textContent).not.toMatch(/\d\.\d{4}/);
    expect(screen.queryByText(/Computing emissions factors/)).toBeNull();
  });

  it('keeps the whole-list CSV refused', async () => {
    renderTab({ listIncomplete: true, halted: true });
    await screen.findByText('Synthetic Plot 001');
    expect((screen.getByRole('button', { name: '⬇ Download CSV' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a list still computing keeps the processing wording', async () => {
    renderTab({ listIncomplete: true, halted: false });
    await screen.findByText('Synthetic Plot 001');
    expect(screen.getByText(/Computing emissions factors/)).toBeTruthy();
    expect(within(rowFor('Synthetic Plot 002')).getByText('Processing…')).toBeTruthy();
  });
});
