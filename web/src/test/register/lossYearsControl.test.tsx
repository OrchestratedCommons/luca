// SPDX-License-Identifier: Apache-2.0

/**
 * Loss-years "All" toggle + info bubble + empty-selection dash semantics
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../../api/endpoints', () => ({ getPost2020: vi.fn(), getExportUrl: vi.fn(() => '') }));
vi.mock('../../components/MapView', () => ({ default: () => null }));
vi.mock('../../components/LocationDetailDrawer', () => ({ default: () => null }));

import { getPost2020 } from '../../api/endpoints';
import { getLossYears } from '../../lib/lossConfig';
import LossYearsSelector from '../../components/LossYearsSelector';
import PostTab from '../../components/PostTab';
import type { Post2020Response, Post2020Row } from '../../types/results';

const mkPostRow = (overrides: Partial<Post2020Row> = {}): Post2020Row => ({
  location_id: 1,
  name: 'Alpha',
  load_order: 1,
  status: 'ok',
  error: null,
  wire_state: 'Complete',
  centroid_lat: 0,
  centroid_lon: 0,
  total_area_ha: 100,
  sbtn_area_ha: 50,
  jrc_area_ha: 50,
  sbtn_loss_ha: 15,
  jrc_loss_ha: 10,
  sbtn_loss_by_year: { 2021: 3, 2022: 3, 2023: 3, 2024: 3, 2025: 3 },
  jrc_loss_by_year: { 2021: 2, 2022: 2, 2023: 2, 2024: 2, 2025: 2 },
  driver_perm_agric_ha: 1,
  driver_hard_commod_ha: 0,
  driver_shift_cult_ha: 0,
  driver_logging_ha: 0,
  driver_wildfire_ha: 0,
  driver_settle_infra_ha: 0,
  driver_other_nat_ha: 0,
  dominant_driver: 'Permanent agriculture · 100%',
  dominant_share: 1,
  is_mixed: false,
  is_none: false,
  sbtn_flag: true,
  jrc_flag: true,
  ...overrides,
});

const mkResp = (): Post2020Response => ({
  list_id: 'test-list',
  rows: [mkPostRow({ location_id: 1, name: 'Alpha' })],
  aggregate: mkPostRow({ location_id: -1, name: 'All locations' }),
});

const SelectorHarness = ({ initial }: { initial: number[] }) => {
  const [selected, setSelected] = React.useState<number[]>(initial);
  return (
    <>
      <LossYearsSelector selected={selected} onChange={setSelected} />
      <div data-testid="selected-state">{selected.join(',')}</div>
    </>
  );
};

describe('loss years control', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('clicking All when full clears to empty (RED former-state: All button disabled at full selection)', () => {
    render(<SelectorHarness initial={[...getLossYears()]} />);

    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getByTestId('selected-state').textContent).toBe('');
  });

  it('clicking All when empty selects all years', () => {
    render(<SelectorHarness initial={[]} />);

    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getByTestId('selected-state').textContent).toBe('2021,2022,2023,2024,2025');
  });

  it('All chip has active class only when all years are selected', () => {
    const { rerender } = render(<LossYearsSelector selected={[...getLossYears()]} onChange={() => {}} />);
    expect(screen.getByRole('button', { name: 'All' }).className).toContain('active');

    rerender(<LossYearsSelector selected={[2021, 2022]} onChange={() => {}} />);
    expect(screen.getByRole('button', { name: 'All' }).className).not.toContain('active');
  });

  it('control has an info bubble with popover (RED former-state: no loss-years info chip)', () => {
    render(<LossYearsSelector selected={[...getLossYears()]} onChange={() => {}} />);

    const badge = document.querySelector('.info-chip-badge');
    expect(badge).toBeTruthy();

    fireEvent.click(badge as Element);
    expect(document.querySelector('.info-chip-popover')).toBeTruthy();
  });

  it('PostTab loss columns show — when All toggles off (RED former-state: empty years showed numeric zeros)', async () => {
    vi.mocked(getPost2020).mockResolvedValue(mkResp());

    const PostTabHarness = () => {
      const [lossYears, setLossYears] = React.useState<number[]>([2021, 2022, 2023, 2024, 2025]);
      return (
        <PostTab
          listId="test-list"
          analyses={[]}
          lossYears={lossYears}
          onLossYearsChange={setLossYears}
          alertRange={null}
          onAlertRangeChange={() => {}}
        />
      );
    };

    render(<PostTabHarness />);
    await screen.findByText('Alpha');

    fireEvent.click(screen.getByRole('button', { name: 'All' }));

    const row = screen.getByText('Alpha').closest('tr');
    const cells = row?.querySelectorAll('td') ?? [];
    // Column order includes leftmost Order: [0]=order, [1]=name, [2]=size, [3]=SBTN, [4]=JRC
    expect(cells[3].textContent?.trim()).toBe('—');
    expect(cells[4].textContent?.trim()).toBe('—');
  });
});

export {};
