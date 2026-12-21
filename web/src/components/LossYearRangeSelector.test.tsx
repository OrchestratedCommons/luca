// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import i18n from '../lib/i18n';
import LossYearRangeSelector, { isContiguousRange, yearsInRange } from './LossYearRangeSelector';

const pool = [2020, 2021, 2022, 2023, 2024, 2025];

describe('yearsInRange', () => {
  it('returns inclusive ascending years from pool', () => {
    expect(yearsInRange(2021, 2023, pool)).toEqual([2021, 2022, 2023]);
  });

  it('supports single-year ranges', () => {
    expect(yearsInRange(2024, 2024, pool)).toEqual([2024]);
  });

  it('normalizes reversed bounds', () => {
    expect(yearsInRange(2023, 2021, pool)).toEqual([2021, 2022, 2023]);
  });

  it('does not fabricate years missing from pool', () => {
    expect(yearsInRange(2021, 2023, [2020, 2022, 2024])).toEqual([2022]);
  });

  it('returns empty for empty pool', () => {
    expect(yearsInRange(2020, 2020, [])).toEqual([]);
  });
});

describe('isContiguousRange', () => {
  it('treats empty as contiguous', () => {
    expect(isContiguousRange([], pool)).toBe(true);
  });

  it('returns true for contiguous arrays', () => {
    expect(isContiguousRange([2021, 2022, 2023], pool)).toBe(true);
  });

  it('returns false for non-contiguous selections', () => {
    expect(isContiguousRange([2018, 2022], [2018, 2019, 2020, 2021, 2022])).toBe(false);
  });

  it('returns true for single-year selection', () => {
    expect(isContiguousRange([2024], pool)).toBe(true);
  });

  it('is order-independent', () => {
    expect(isContiguousRange([2022, 2021], pool)).toBe(true);
  });
});

describe('LossYearRangeSelector', () => {
  it('loss-year aria-label catalog values are byte-identical (map ns)', () => {
    expect(i18n.t('filters.lossStartYear', { ns: 'map' })).toBe('Loss start year');
    expect(i18n.t('filters.lossEndYear', { ns: 'map' })).toBe('Loss end year');
  });

  it('renders both selects with i18n aria-labels', () => {
    render(
      <LossYearRangeSelector
        value={[2020, 2021, 2022]}
        onChange={() => {}}
        yearsProvider={() => [2020, 2021, 2022, 2023]}
      />,
    );

    expect(screen.getByLabelText(i18n.t('filters.lossStartYear', { ns: 'map' }))).toBeTruthy();
    expect(screen.getByLabelText(i18n.t('filters.lossEndYear', { ns: 'map' }))).toBeTruthy();
  });

  it('renders start/end selects with labels', () => {
    render(
      <LossYearRangeSelector
        value={[2020, 2021, 2022]}
        onChange={() => {}}
        yearsProvider={() => pool}
      />,
    );

    expect(screen.getByLabelText('Loss start year')).toBeTruthy();
    expect(screen.getByLabelText('Loss end year')).toBeTruthy();
  });

  it('filters end options to years >= selected start', () => {
    const Harness = () => {
      const [value, setValue] = React.useState<number[]>([2020, 2021, 2022, 2023, 2024, 2025]);
      return (
        <LossYearRangeSelector
          value={value}
          onChange={setValue}
          yearsProvider={() => pool}
        />
      );
    };

    render(<Harness />);

    fireEvent.change(screen.getByLabelText('Loss start year'), { target: { value: '2023' } });

    const end = screen.getByLabelText('Loss end year') as HTMLSelectElement;
    const endOptions = Array.from(end.options).map((option) => Number(option.value));
    expect(endOptions).toEqual([2023, 2024, 2025]);
  });

  it('emits inclusive range when changing end', () => {
    const onChange = vi.fn();
    render(
      <LossYearRangeSelector
        value={[2020, 2021, 2022, 2023, 2024, 2025]}
        onChange={onChange}
        yearsProvider={() => pool}
      />,
    );

    fireEvent.change(screen.getByLabelText('Loss end year'), { target: { value: '2022' } });
    expect(onChange).toHaveBeenCalledWith([2020, 2021, 2022]);
  });

  it('pulls end up when changing start past current end', () => {
    const onChange = vi.fn();
    render(
      <LossYearRangeSelector
        value={[2020, 2021, 2022]}
        onChange={onChange}
        yearsProvider={() => pool}
      />,
    );

    fireEvent.change(screen.getByLabelText('Loss start year'), { target: { value: '2024' } });
    expect(onChange).toHaveBeenCalledWith([2024]);
  });

  it('supports Full range reset', () => {
    const onChange = vi.fn();
    render(
      <LossYearRangeSelector
        value={[2022, 2023]}
        onChange={onChange}
        yearsProvider={() => pool}
      />,
    );

    fireEvent.click(screen.getByText('Full range'));
    expect(onChange).toHaveBeenCalledWith([2020, 2021, 2022, 2023, 2024, 2025]);
  });

  it('marks Full range active only when full pool is selected', () => {
    const { rerender } = render(
      <LossYearRangeSelector
        value={[2020, 2021, 2022, 2023, 2024, 2025]}
        onChange={() => {}}
        yearsProvider={() => pool}
      />,
    );

    expect(screen.getByText('Full range').className).toContain('active');

    rerender(
      <LossYearRangeSelector
        value={[2022, 2023]}
        onChange={() => {}}
        yearsProvider={() => pool}
      />,
    );

    expect(screen.getByText('Full range').className).not.toContain('active');
  });

  it('renders disabled placeholder for empty pool', () => {
    const onChange = vi.fn();
    const { container } = render(
      <LossYearRangeSelector
        value={[]}
        onChange={onChange}
        yearsProvider={() => []}
      />,
    );

    expect(container.querySelector('.loss-year-range-empty')?.textContent).toBe('—');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows non-contiguous custom state with disabled hidden selects and ONE year-control row (checkboxes, no chips)', () => {
    const onChange = vi.fn();
    const { container } = render(
      <LossYearRangeSelector
        value={[2018, 2022]}
        onChange={onChange}
        yearsProvider={() => [2018, 2019, 2020, 2021, 2022]}
      />,
    );

    // The duplicate chip row is GONE: the arbitrary-set editor's checkboxes are the ONE year-control row.
    // A chip row beside the checkboxes would be a second, hand-synced control for the same value.
    expect(container.querySelectorAll('.loss-year-chip')).toHaveLength(0);
    const editor = container.querySelector('.loss-year-custom-editor')!;
    const boxes = Array.from(editor.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
    expect(boxes).toHaveLength(5);
    expect(boxes.filter((b) => b.checked).map((b) => b.parentElement?.textContent?.trim())).toEqual(['2018', '2022']);
    expect(container.textContent).not.toContain('2018–2022');

    expect(container.querySelector('.loss-year-range-custom')?.textContent).toBe(
      'Showing the exact years selected — this is not a continuous range. Edit in the list view.',
    );

    const disabledSelects = Array.from(container.querySelectorAll('.loss-year-range-selector select[disabled]'));
    expect(disabledSelects).toHaveLength(2);
    disabledSelects.forEach((el) => {
      expect(el.getAttribute('aria-hidden')).toBe('true');
      expect(el.getAttribute('tabindex')).toBe('-1');
    });

    fireEvent.change(disabledSelects[0], { target: { value: '2020' } });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('supports explicit Edit as range custom->contiguous simplification', () => {
    const onChange = vi.fn();
    const { rerender, container } = render(
      <LossYearRangeSelector
        value={[2018, 2022]}
        onChange={onChange}
        yearsProvider={() => [2018, 2019, 2020, 2021, 2022]}
      />,
    );

    fireEvent.click(screen.getByText('Edit as range'));
    expect(onChange).toHaveBeenCalledWith([2018, 2019, 2020, 2021, 2022]);

    rerender(
      <LossYearRangeSelector
        value={[2018, 2019, 2020, 2021, 2022]}
        onChange={onChange}
        yearsProvider={() => [2018, 2019, 2020, 2021, 2022]}
      />,
    );

    expect(screen.queryByText(/Showing the exact years selected/)).toBeNull();
    const selects = container.querySelectorAll('.loss-year-range-selector select');
    selects.forEach((el) => expect((el as HTMLSelectElement).disabled).toBe(false));
    expect(container.querySelectorAll('.loss-year-chip')).toHaveLength(0);
  });

  it('keeps contiguous values in default range UI', () => {
    const { container } = render(
      <LossYearRangeSelector
        value={[2021, 2022, 2023]}
        onChange={() => {}}
        yearsProvider={() => pool}
      />,
    );

    const selects = container.querySelectorAll('.loss-year-range-selector select');
    expect(selects).toHaveLength(2);
    selects.forEach((el) => expect((el as HTMLSelectElement).disabled).toBe(false));
    expect(container.querySelector('.loss-year-range-custom')).toBeNull();
    expect(container.querySelectorAll('.loss-year-chip')).toHaveLength(0);
    expect(screen.queryByText('Edit as range')).toBeNull();
  });
});

// Non-contiguous years by progressive disclosure

describe('mobile-map-edge-zones §4 arbitrary-set editor', () => {
  it('the default (contiguous) view shows the range controls WITHOUT the arbitrary-set editor front-of-panel', () => {
    const { container } = render(
      <LossYearRangeSelector value={[2021, 2022, 2023]} onChange={() => {}} yearsProvider={() => pool} />,
    );
    // Front-of-panel: the two range selects (the common path) …
    const selects = container.querySelectorAll('.loss-year-range-selector select');
    expect(selects).toHaveLength(2);
    // … and the Full range preset, with the arbitrary-set editor HIDDEN behind disclosure.
    expect(screen.getByText('Full range')).toBeTruthy();
    expect(container.querySelector('.loss-year-custom-editor')).toBeNull();
    // The on-demand disclosure affordance exists but the editor itself is absent.
    expect(screen.getByText('Choose specific years…')).toBeTruthy();
  });

  it('one tap on the disclosure opens the arbitrary-set editor', () => {
    const Harness = () => {
      const [value, setValue] = React.useState<number[]>([2021, 2022, 2023]);
      return <LossYearRangeSelector value={value} onChange={setValue} yearsProvider={() => pool} />;
    };
    const { container } = render(<Harness />);
    fireEvent.click(screen.getByText('Choose specific years…'));
    const editor = container.querySelector('.loss-year-custom-editor');
    expect(editor).toBeTruthy();
    const boxes = editor!.querySelectorAll('input[type="checkbox"]');
    expect(boxes).toHaveLength(pool.length);
    // The contiguous value is pre-checked in the editor.
    const checked = Array.from(boxes).filter((b) => (b as HTMLInputElement).checked);
    expect(checked).toHaveLength(3);
  });

  it('the editor draws options from the pool ONLY — a gapped pool offers exactly its years and a set is not widened', () => {
    const gappedPool = [2001, 2002, 2005];
    const Harness = () => {
      const [value, setValue] = React.useState<number[]>([2001]);
      return <LossYearRangeSelector value={value} onChange={setValue} yearsProvider={() => gappedPool} />;
    };
    const { container } = render(<Harness />);
    fireEvent.click(screen.getByText('Choose specific years…'));
    const editor = container.querySelector('.loss-year-custom-editor')!;
    const boxes = Array.from(editor.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
    // The pool has a GAP (2003, 2004 absent) — exactly three options are offered.
    expect(boxes).toHaveLength(3);
    const labels = Array.from(editor.querySelectorAll('.loss-year-custom-option')).map((el) => el.textContent?.trim());
    expect(labels).toEqual(['2001', '2002', '2005']);

    // Selecting 2005 (with 2001 already selected) yields [2001,2005], an ARBITRARY
    // set, never widened to the contiguous hull [2001..2005] that would fabricate the
    // absent 2003-2004. Negative control: a min..max generator would go RED here.
    expect(isContiguousRange([2001, 2005], gappedPool)).toBe(false);
  });

  it('an arbitrary set that ARRIVED from elsewhere is shown as an editable editor (not just rendered chips)', () => {
    const onChange = vi.fn();
    const { container } = render(
      <LossYearRangeSelector value={[2018, 2022]} onChange={onChange} yearsProvider={() => [2018, 2019, 2020, 2021, 2022]} />,
    );
    const editor = container.querySelector('.loss-year-custom-editor');
    expect(editor).toBeTruthy();
    // The editor can produce a set: toggling a year emits a new arbitrary set.
    const boxes = Array.from(editor!.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
    const year2020 = boxes.find((b) => b.parentElement?.textContent?.includes('2020'))!;
    fireEvent.click(year2020);
    expect(onChange).toHaveBeenCalledWith([2018, 2020, 2022]);
  });

  it('after the disclosure closes a still-contiguous selection returns to the range view', () => {
    const Harness = () => {
      const [value, setValue] = React.useState<number[]>([2021, 2022, 2023]);
      return <LossYearRangeSelector value={value} onChange={setValue} yearsProvider={() => pool} />;
    };
    const { container } = render(<Harness />);
    fireEvent.click(screen.getByText('Choose specific years…'));
    expect(container.querySelector('.loss-year-custom-editor')).toBeTruthy();
    // Done collapses back to the range view because the value stayed contiguous.
    fireEvent.click(screen.getByText('Done'));
    expect(container.querySelector('.loss-year-custom-editor')).toBeNull();
    expect(container.querySelectorAll('.loss-year-range-selector select')).toHaveLength(2);
  });
});
