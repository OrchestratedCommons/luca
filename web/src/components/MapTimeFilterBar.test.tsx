// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import MapTimeFilterBar from './MapTimeFilterBar';
import { setLossYears } from '../lib/lossConfig';
import i18n from '../lib/i18n';

const baseProps = {
  lossYears: [2021, 2022, 2023],
  onLossYearsChange: vi.fn(),
  alertsWindow: null,
  alertRange: { start: '2020-01-01', end: '2020-12-31' },
  onAlertRangeChange: vi.fn(),
};

describe('MapTimeFilterBar', () => {
  it('renders as grouped time filters container', () => {
    render(<MapTimeFilterBar {...baseProps} />);

    const group = screen.getByRole('group', { name: 'Time filters' });
    expect(group.className).toContain('map-time-filter-bar');
  });

  it('renders extracted time-filter strings via i18n', () => {
    render(<MapTimeFilterBar {...baseProps} />);

    expect(screen.getByRole('group', { name: i18n.t('filters.title', { ns: 'map' }) })).toBeTruthy();
    expect(screen.getByText(i18n.t('filters.lossYears', { ns: 'map' }))).toBeTruthy();
  });

  it('uses shared disclosure toggle semantics and glyphs', () => {
    render(<MapTimeFilterBar {...baseProps} />);

    const toggle = screen.getByRole('button', { name: 'Collapse time filters' });
    expect(toggle.textContent).toBe('▾');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(toggle);

    const collapsed = screen.getByRole('button', { name: 'Expand time filters' });
    expect(collapsed.textContent).toBe('›');
    expect(collapsed.getAttribute('aria-expanded')).toBe('false');
  });

  it('shows summary chips when collapsed and body when expanded', () => {
    const { container } = render(<MapTimeFilterBar {...baseProps} />);

    expect(container.querySelector('.map-time-filter-body')).toBeTruthy();
    expect(container.querySelector('.map-time-filter-summary')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Collapse time filters' }));

    expect(container.querySelector('.map-time-filter-summary')?.textContent).toContain('Loss years 2021–2023');
    expect(container.querySelector('.map-time-filter-summary')?.textContent).toContain('Alerts 2020-01-01 → 2020-12-31');
    expect(container.querySelector('.map-time-filter-body')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Expand time filters' }));

    expect(container.querySelector('.map-time-filter-body')).toBeTruthy();
    expect(screen.getByText('Loss years')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Map alert date range filter/i })).toBeTruthy();
  });

  it('shows locked non-contiguous summary chip + custom badge', () => {
    setLossYears([2018, 2019, 2020, 2021, 2022]);

    const { container, rerender } = render(
      <MapTimeFilterBar
        {...baseProps}
        lossYears={[2018, 2022]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Collapse time filters' }));

    const summary = container.querySelector('.map-time-filter-summary');
    expect(summary?.textContent).toContain('Loss years: 2018, 2022');
    expect(summary?.textContent).not.toContain('Loss years 2018–2022');
    expect(container.querySelector('.loss-year-badge')?.textContent).toBe('Custom');

    rerender(
      <MapTimeFilterBar
        {...baseProps}
        lossYears={[2018, 2019, 2020]}
      />,
    );

    expect(container.querySelector('.map-time-filter-summary')?.textContent).toContain('Loss years 2018–2020');
    expect(container.querySelector('.loss-year-badge')).toBeNull();

    rerender(
      <MapTimeFilterBar
        {...baseProps}
        lossYears={[]}
      />,
    );

    expect(container.querySelector('.map-time-filter-summary')?.textContent).toContain('Loss all');
    expect(container.querySelector('.loss-year-badge')).toBeNull();
  });
});
