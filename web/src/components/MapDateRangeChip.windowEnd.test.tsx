// SPDX-License-Identifier: Apache-2.0
//
// The Location Map's date period seeds and caps at the WINDOW'S END the alerts tab shows.
//
// Operator report (LUC Analytics, 2026-10-28): the alerts tab read "1/1/2026 -> 10/4/2026" while the Location
// Map's date period read "1/1/2026 -> 6/30/2026" and its calendar greyed every day after 6/30. The map seeded
// from `floor`/`stamp` and capped at `stamp`; the tab shows `start_date`/`end_date`. One resolution, one answer.

import { describe, it, expect, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '../lib/i18n';
import MapDateRangeChip from './MapDateRangeChip';
import { resolveTemporalSeed } from './MapView.hooks';
import { getPostTclRange, getWindowRange } from '../lib/dateRangePresets';
import { fmtISODate } from '../lib/format';
import type { AlertsWindowMeta } from '../types/results';

const WINDOW_1004: AlertsWindowMeta = {
  start_date: '2026-01-01',
  start_mode: 'auto',
  end_date: '2026-10-04',
  end_mode: 'auto',
  floor: '2026-01-01',
  stamp: '2026-10-04',
  stamp_source: 'declared',
};

// A resolved window narrower than the stored bounds: the operator's configured end/start sits on top.
const WINDOW_NARROWED: AlertsWindowMeta = {
  start_date: '2026-02-01',
  start_mode: 'custom',
  end_date: '2026-03-31',
  end_mode: 'custom',
  floor: '2026-01-01',
  stamp: '2026-10-04',
  stamp_source: 'custom',
};

const STORED_0630: AlertsWindowMeta = {
  start_date: '2026-01-01',
  start_mode: 'auto',
  end_date: '2026-06-30',
  end_mode: 'auto',
  floor: '2026-01-01',
  stamp: '2026-06-30',
  stamp_source: 'config',
};

const badge = () => screen.getByRole('button', { name: /Map alert date range filter/i });
const endInput = () => screen.getByLabelText(/End Date/i) as HTMLInputElement;

describe('the map date period uses the window end the alerts tab shows', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('seeds and caps at 10/04/2026 for a list whose window ends 2026-10-04', () => {
    const seed = resolveTemporalSeed([], null, WINDOW_1004);
    expect(seed.effectiveSeedRange).toEqual({ start: '2026-01-01', end: '2026-10-04' });

    render(<MapDateRangeChip window={WINDOW_1004} value={seed.effectiveSeedRange} onChange={() => {}} />);
    expect(badge().textContent).toContain(
      `Alert dates: ${fmtISODate('2026-01-01')} → ${fmtISODate('2026-10-04')}`,
    );

    fireEvent.click(badge());
    expect(endInput().value).toBe('2026-10-04');
    // The calendar greys a day after the window's end, not after the stored stamp.
    expect(endInput().max).toBe('2026-10-04');
  });

  it('uses the RESOLVED start/end, not the stored floor/stamp (the seed matches the tab badge)', () => {
    // The tab's chip shows start_date -> end_date; the map must seed the same pair.
    expect(getWindowRange(WINDOW_NARROWED)).toEqual({ start: '2026-02-01', end: '2026-03-31' });
    // "Post TCL" keeps its own meaning: the whole window the data holds.
    expect(getPostTclRange(WINDOW_NARROWED)).toEqual({ start: '2026-01-01', end: '2026-10-04' });

    const seed = resolveTemporalSeed([], null, WINDOW_NARROWED);
    expect(seed.effectiveSeedRange).toEqual({ start: '2026-02-01', end: '2026-03-31' });

    render(<MapDateRangeChip window={WINDOW_NARROWED} value={seed.effectiveSeedRange} onChange={() => {}} />);
    fireEvent.click(badge());
    expect(endInput().value).toBe('2026-03-31');
    expect(endInput().max).toBe('2026-03-31');
  });

  it('says an unconfirmed end could not be confirmed (never "latest available data")', () => {
    render(<MapDateRangeChip window={STORED_0630} value={getWindowRange(STORED_0630)} onChange={() => {}} />);
    fireEvent.click(badge());
    const caption = document.querySelector('.window-picker-popover .info-bubble')?.textContent ?? '';
    expect(caption).toContain(fmtISODate('2026-01-01'));
    expect(caption).toContain(fmtISODate('2026-06-30'));
    expect(caption).toMatch(/could not be confirmed/i);
    expect(caption).not.toContain(', the latest date in the alerts data.');
    // A list run before the fix keeps its stored end.
    expect(endInput().value).toBe('2026-06-30');
    expect(endInput().max).toBe('2026-06-30');
  });

  it('says a declared end is the latest date in the alerts data', () => {
    render(<MapDateRangeChip window={WINDOW_1004} value={getWindowRange(WINDOW_1004)} onChange={() => {}} />);
    fireEvent.click(badge());
    const caption = document.querySelector('.window-picker-popover .info-bubble')?.textContent ?? '';
    expect(caption).toContain(fmtISODate('2026-01-01'));
    expect(caption).toContain(fmtISODate('2026-10-04'));
    expect(caption).toMatch(/latest date in the alerts data/i);
    expect(caption).not.toMatch(/could not be confirmed/i);
  });

  it('says a custom end is the end date set for this analysis', () => {
    render(<MapDateRangeChip window={WINDOW_NARROWED} value={getWindowRange(WINDOW_NARROWED)} onChange={() => {}} />);
    fireEvent.click(badge());
    const caption = document.querySelector('.window-picker-popover .info-bubble')?.textContent ?? '';
    // The caption names the narrowed range that was counted, not the stored floor/stamp bounds.
    expect(caption).toContain(fmtISODate('2026-02-01'));
    expect(caption).toContain(fmtISODate('2026-03-31'));
    expect(caption).not.toContain(fmtISODate('2026-01-01'));
    expect(caption).not.toContain(fmtISODate('2026-10-04'));
    expect(caption).toMatch(/end date set for this analysis/i);
    expect(caption).not.toMatch(/latest date in the alerts data|could not be confirmed/i);
  });

  it('shows no caption when the end source is unknown', () => {
    const unknown: AlertsWindowMeta = { ...WINDOW_1004, stamp_source: null };
    render(<MapDateRangeChip window={unknown} value={getWindowRange(unknown)} onChange={() => {}} />);
    fireEvent.click(badge());
    expect(document.querySelector('.window-picker-popover .info-bubble')).toBeNull();
    expect(screen.queryByText(/latest date in the alerts data/i)).toBeNull();
    expect(screen.queryByText(/could not be confirmed/i)).toBeNull();
    expect(screen.queryByText(/end date set for this analysis/i)).toBeNull();
  });
});
