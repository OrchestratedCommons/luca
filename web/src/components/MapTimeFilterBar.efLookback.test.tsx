// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, beforeEach } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import MapTimeFilterBar from './MapTimeFilterBar';
import { setLossYears } from '../lib/lossConfig';

const POOL = Array.from({ length: 25 }, (_, i) => 2001 + i);
const base = {
  lossYears: [2021, 2022],
  onLossYearsChange: () => {},
  alertsWindow: null,
  alertRange: null,
  onAlertRangeChange: () => {},
};
// useId differs per render; ids derived from it are normalised so two renders compare.
const html = (el: HTMLElement) => el.innerHTML.replace(/id="[^"]*"/g, 'id="X"').replace(/(aria-controls|for)="[^"]*"/g, '$1="X"');

describe('MapTimeFilterBar efLookback', () => {
  beforeEach(() => setLossYears([2021, 2022, 2023, 2024, 2025]));

  it('absent prop: no second range, and the DOM equals the same render without the key', () => {
    const a = render(<MapTimeFilterBar {...base} />);
    const b = render(<MapTimeFilterBar {...base} efLookback={undefined} />);
    expect(a.container.querySelector('#map-ef-loss-yr-start, #map-ef-loss-yr-end')).toBeNull();
    expect(a.container.querySelectorAll('.loss-year-range-selector')).toHaveLength(1);
    expect(html(b.container)).toBe(html(a.container));
  });

  it('present: a second labelled range over the pool, which reports its own changes', () => {
    const seen: number[][] = [];
    const { container } = render(
      <MapTimeFilterBar {...base} efLookback={{ years: POOL.slice(5), pool: POOL, onChange: (y) => seen.push(y) }} />,
    );
    expect(container.querySelectorAll('.loss-year-range-selector')).toHaveLength(2);
    const start = container.querySelector('#map-ef-loss-yr-start') as HTMLSelectElement;
    expect(start).toBeTruthy();
    expect(Array.from(start.options).map((o) => Number(o.value))).toEqual(POOL);
    expect(start.value).toBe('2006');
    fireEvent.change(start, { target: { value: '2010' } });
    expect(seen.at(-1)![0]).toBe(2010);
    expect(seen.at(-1)!.at(-1)).toBe(2025);
    // the post-2020 control is untouched and still reads the loss-year pool
    const lossStart = container.querySelector('#map-loss-yr-start') as HTMLSelectElement;
    expect(Array.from(lossStart.options).map((o) => Number(o.value))).toEqual([2021, 2022, 2023, 2024, 2025]);
  });
});
