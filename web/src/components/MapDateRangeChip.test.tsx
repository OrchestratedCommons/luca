// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import MapDateRangeChip from './MapDateRangeChip';
import type { AlertsWindowMeta } from '../types/results';
import { fmtISODate } from '../lib/format';
import { getPostTclRange, getYtdRange } from '../lib/dateRangePresets';
import i18n from '../lib/i18n';

const win: AlertsWindowMeta = {
  start_date: '2020-01-01',
  start_mode: 'post_tcl',
  end_date: '2020-12-31',
  end_mode: 'stamp',
  floor: '2020-01-01',
  stamp: '2020-12-31',
};

describe('MapDateRangeChip', () => {
  it('shows any badge text for null value and formatted text for explicit value', () => {
    const { rerender } = render(
      <MapDateRangeChip window={win} value={null} onChange={() => {}} />,
    );

    expect(screen.getByRole('button', { name: /Map alert date range filter/i }).textContent).toContain('Alert dates: any');

    rerender(
      <MapDateRangeChip
        window={win}
        value={{ start: '2020-01-01', end: '2020-12-31' }}
        onChange={() => {}}
      />,
    );

    expect(screen.getByRole('button', { name: /Map alert date range filter/i }).textContent).toContain(
      `Alert dates: ${fmtISODate('2020-01-01')} → ${fmtISODate('2020-12-31')}`,
    );
  });

  it('renders extracted chip aria-label via i18n', () => {
    render(<MapDateRangeChip window={win} value={null} onChange={() => {}} />);

    expect(screen.getByRole('button', { name: i18n.t('chip.ariaLabel', { ns: 'map' }) })).toBeTruthy();
  });

  it('renders translated alert-date prefixes in es locale', () => {
    const esI18n = i18n.cloneInstance({ lng: 'es' });

    const { rerender } = render(
      <I18nextProvider i18n={esI18n}>
        <MapDateRangeChip window={win} value={null} onChange={() => {}} />
      </I18nextProvider>,
    );

    expect(screen.getByText(i18n.t('chip.alertDatesAny', { ns: 'map', lng: 'es' }))).toBeTruthy();

    rerender(
      <I18nextProvider i18n={esI18n}>
        <MapDateRangeChip
          window={win}
          value={{ start: '2020-01-01', end: '2020-12-31' }}
          onChange={() => {}}
        />
      </I18nextProvider>,
    );

    expect(
      screen.getByText(
        `${i18n.t('chip.alertDates', { ns: 'map', lng: 'es' })} ${fmtISODate('2020-01-01')} → ${fmtISODate('2020-12-31')}`,
      ),
    ).toBeTruthy();
  });

  it('opens popover and applies Post TCL preset', () => {
    const onChange = vi.fn();
    render(<MapDateRangeChip window={win} value={null} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: /Map alert date range filter/i }));
    expect(document.querySelector('.window-picker-popover')).toBeTruthy();
    expect(document.querySelector('.preset-row')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Post TCL' }));
    expect(onChange).toHaveBeenCalledWith(getPostTclRange(win));
  });

  it('applies Year to Date preset using provided now', () => {
    const onChange = vi.fn();
    render(
      <MapDateRangeChip
        window={win}
        value={null}
        onChange={onChange}
        nowProvider={() => new Date('2020-06-15T00:00:00Z')}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Map alert date range filter/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Year to Date' }));
    expect(onChange).toHaveBeenCalledWith(getYtdRange(win, new Date('2020-06-15T00:00:00Z')));
  });

  it('applies custom clamped range in window mode', () => {
    const onChange = vi.fn();
    render(<MapDateRangeChip window={win} value={null} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: /Map alert date range filter/i }));
    fireEvent.change(screen.getByLabelText(/Start Date/i), { target: { value: '2019-01-01' } });
    fireEvent.change(screen.getByLabelText(/End Date/i), { target: { value: '2021-12-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply range' }));

    expect(onChange).toHaveBeenCalledWith({ start: '2020-01-01', end: '2020-12-31' });
  });

  it('reseeds input values when value prop changes', () => {
    const { rerender } = render(
      <MapDateRangeChip window={win} value={{ start: '2020-02-02', end: '2020-03-03' }} onChange={() => {}} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Map alert date range filter/i }));
    expect((screen.getByLabelText(/Start Date/i) as HTMLInputElement).value).toBe('2020-02-02');
    expect((screen.getByLabelText(/End Date/i) as HTMLInputElement).value).toBe('2020-03-03');

    rerender(
      <MapDateRangeChip window={win} value={{ start: '2020-04-04', end: '2020-05-05' }} onChange={() => {}} />,
    );

    expect((screen.getByLabelText(/Start Date/i) as HTMLInputElement).value).toBe('2020-04-04');
    expect((screen.getByLabelText(/End Date/i) as HTMLInputElement).value).toBe('2020-05-05');
  });

  it('reseeds from window change when value is null', () => {
    const { rerender } = render(
      <MapDateRangeChip window={win} value={null} onChange={() => {}} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Map alert date range filter/i }));
    expect((screen.getByLabelText(/Start Date/i) as HTMLInputElement).value).toBe('2020-01-01');
    expect((screen.getByLabelText(/End Date/i) as HTMLInputElement).value).toBe('2020-12-31');

    const nextWindow: AlertsWindowMeta = {
      ...win,
      start_date: '2021-01-10',
      end_date: '2021-09-20',
      floor: '2021-01-10',
      stamp: '2021-09-20',
    };

    rerender(<MapDateRangeChip window={nextWindow} value={null} onChange={() => {}} />);

    expect((screen.getByLabelText(/Start Date/i) as HTMLInputElement).value).toBe('2021-01-10');
    expect((screen.getByLabelText(/End Date/i) as HTMLInputElement).value).toBe('2021-09-20');
  });

  it('keeps do-not-conflate label language', () => {
    render(<MapDateRangeChip window={win} value={null} onChange={() => {}} />);
    const badge = screen.getByRole('button', { name: /Map alert date range filter/i });
    expect(badge.textContent).toContain('Alert dates');
    expect(badge.textContent).not.toContain('Basemap imagery');
  });

  it('sets start/end input min/max to window floor/stamp when window is provided', () => {
    render(<MapDateRangeChip window={win} value={null} onChange={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: /Map alert date range filter/i }));

    const start = screen.getByLabelText(/Start Date/i) as HTMLInputElement;
    const end = screen.getByLabelText(/End Date/i) as HTMLInputElement;

    expect(start.getAttribute('min')).toBe(win.floor);
    expect(start.getAttribute('max')).toBe(win.stamp);
    expect(end.getAttribute('min')).toBe(win.floor);
    expect(end.getAttribute('max')).toBe(win.stamp);
  });

  it('supports degraded mode with no presets and unclamped custom apply', () => {
    const onChange = vi.fn();
    render(<MapDateRangeChip window={null} value={null} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: /Map alert date range filter/i }));
    expect(screen.queryByText('Post TCL')).toBeNull();

    const start = screen.getByLabelText(/Start Date/i) as HTMLInputElement;
    const end = screen.getByLabelText(/End Date/i) as HTMLInputElement;
    expect(start.getAttribute('min')).toBeNull();
    expect(start.getAttribute('max')).toBeNull();
    expect(end.getAttribute('min')).toBeNull();
    expect(end.getAttribute('max')).toBeNull();

    const apply = screen.getByRole('button', { name: 'Apply range' }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);

    fireEvent.change(start, { target: { value: '2021-05-01' } });
    fireEvent.change(end, { target: { value: '2021-01-01' } });
    expect(apply.disabled).toBe(true);

    fireEvent.change(end, { target: { value: '2021-06-01' } });
    expect(apply.disabled).toBe(false);

    fireEvent.click(apply);
    expect(onChange).toHaveBeenCalledWith({ start: '2021-05-01', end: '2021-06-01' });
  });
});

describe('MapDateRangeChip — mobile bottom-sheet', () => {
  const MOBILE_WIDTH = 375;
  const MOBILE_HEIGHT = 667;

  const setMobileViewport = () => {
    Object.defineProperty(window, 'innerWidth', { value: MOBILE_WIDTH, configurable: true, writable: true });
    Object.defineProperty(window, 'innerHeight', { value: MOBILE_HEIGHT, configurable: true, writable: true });
  };

  it('renders the popover fully within the mobile viewport with the End-Date control reachable', () => {
    setMobileViewport();
    render(<MapDateRangeChip window={win} value={null} onChange={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: /Map alert date range filter/i }));

    const popover = document.querySelector('.window-picker-popover') as HTMLElement | null;
    expect(popover).toBeTruthy();

    const sheetHeight = Math.round(MOBILE_HEIGHT * 0.8);
    vi.spyOn(popover!, 'getBoundingClientRect').mockReturnValue({
      top: MOBILE_HEIGHT - sheetHeight,
      left: 0,
      right: MOBILE_WIDTH,
      bottom: MOBILE_HEIGHT,
      width: MOBILE_WIDTH,
      height: sheetHeight,
      x: 0,
      y: MOBILE_HEIGHT - sheetHeight,
      toJSON: () => ({}),
    } as DOMRect);

    const rect = popover!.getBoundingClientRect();
    expect(rect.left).toBeGreaterThanOrEqual(0);
    expect(rect.top).toBeGreaterThanOrEqual(0);
    expect(rect.right).toBeLessThanOrEqual(window.innerWidth);
    expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight);

    const endInput = screen.getByLabelText(/End Date/i) as HTMLInputElement;
    expect(endInput).toBeTruthy();
    expect(popover!.contains(endInput)).toBe(true);

    expect(popover!.querySelector('.form-row')).toBeTruthy();
  });
});
