// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TileLayer } from '../lib/rleaflet';
import TemporalBasemapPicker, { type TemporalBasemapPickerProps } from './TemporalBasemapPicker';
import {
  appendYm,
  clampYmToRange,
  normalizeTemporalBounds,
  type TemporalRange,
} from '../lib/basemaps';
import i18n, { resources, supportedLngs } from '../lib/i18n';
import ymEntryForms from '../test/fixtures/ymEntryForms.generated.json';

vi.mock('../lib/rleaflet', () => ({
  TileLayer: ({ url }: { url: string }) => <div data-testid="temporal-tilelayer" data-url={url} />,
}));

type YmForm = {
  id: string;
  input: string;
  expected: string | null;
  note: string;
};

const p = 'temporal-basemap';
const nowProvider = () => new Date('2026-08-15T00:00:00Z');

const forms = (ymEntryForms as { forms: YmForm[] }).forms;
const rejectedDistinctInputs = Array.from(
  new Map(forms.filter((form) => form.expected === null).map((form) => [form.input, form])).values(),
);

function renderPicker(props: Partial<TemporalBasemapPickerProps> = {}) {
  const onChange = props.onChange ?? vi.fn();
  const merged: TemporalBasemapPickerProps = {
    temporal: props.temporal ?? true,
    range: props.range ?? null,
    value: props.value ?? null,
    onChange,
    granularity: props.granularity,
    temporalValues: props.temporalValues,
    nowProvider: props.nowProvider ?? nowProvider,
    floorYm: props.floorYm ?? '2016-01',
    idPrefix: props.idPrefix,
  };

  return { onChange, ...render(<TemporalBasemapPicker {...merged} />) };
}

function getSlider(prefix = p): HTMLInputElement {
  return screen.getByTestId(`${prefix}-slider`) as HTMLInputElement;
}

function getEntry(prefix = p): HTMLInputElement {
  return screen.getByTestId(`${prefix}-entry`) as HTMLInputElement;
}

async function replaceEntry(user: ReturnType<typeof userEvent.setup>, text: string): Promise<HTMLInputElement> {
  const el = getEntry();
  await user.clear(el);
  if (text !== '') {
    await user.type(el, text);
  }
  return el;
}

const TemporalUrlHarness: React.FC = () => {
  const [ym, setYm] = React.useState<string | null>(null);
  const bounds = normalizeTemporalBounds(null, '2016-01', nowProvider());
  const safeYm = clampYmToRange(ym, bounds);
  const temporalTileUrl = safeYm ? appendYm('/api/basemap/planet/tiles/{z}/{x}/{y}', safeYm) : null;

  return (
    <>
      <TemporalBasemapPicker
        temporal
        range={null}
        value={safeYm}
        onChange={setYm}
        nowProvider={nowProvider}
        floorYm="2016-01"
      />
      {temporalTileUrl ? <TileLayer url={temporalTileUrl} /> : null}
    </>
  );
};

function pickerCatalog(lng: string, key: 'picker' | 'pickerYear' = 'picker'): Record<string, string> {
  return ((resources as any)[lng]?.map?.[key] ?? {}) as Record<string, string>;
}

function placeholders(s: string): string[] {
  return Array.from(new Set(Array.from(s.matchAll(/\{\{(\w+)\}\}/g), (m) => m[1]))).sort();
}

describe('TemporalBasemapPicker', () => {
  it('absent state renders slider/entry + prompt, with explicit unselected semantics', () => {
    renderPicker({ value: null });

    expect(getSlider()).toBeTruthy();
    expect(getEntry()).toBeTruthy();
    expect(screen.queryByTestId(`${p}-year`)).toBeNull();
    expect(screen.queryByTestId(`${p}-month`)).toBeNull();

    const prompt = screen.getByTestId(`${p}-prompt`);
    expect(prompt.textContent).toBe(i18n.t('picker.selectPrompt', { ns: 'map' }));
    expect(prompt.getAttribute('role')).toBe('status');
    expect(prompt.getAttribute('aria-live')).toBe('polite');
    expect(screen.queryByTestId(`${p}-current`)).toBeNull();

    const group = screen.getByRole('group', { name: i18n.t('picker.label', { ns: 'map' }) });
    expect(group.getAttribute('data-selection')).toBe('absent');
    expect(getEntry().value).toBe('');
    expect(getSlider().getAttribute('aria-valuetext')).toBe(i18n.t('picker.unsetValueText', { ns: 'map' }));
  });

  it('first slider touch from absent emits exactly one in-range YYYY-MM', () => {
    const { onChange } = renderPicker({ value: null });

    fireEvent.change(getSlider(), { target: { value: '53' } });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('2020-06');
  });

  it('selected value projects consistently to slider, readout, entry, and aria-valuetext', () => {
    renderPicker({ value: '2020-06' });

    expect(getSlider().value).toBe('53');
    expect(getSlider().getAttribute('aria-valuetext')).toBe('2020.06');
    expect(screen.getByTestId(`${p}-current`).textContent).toBe('2020.06');
    expect(getEntry().value).toBe('2020.06');

    const group = screen.getByRole('group', { name: i18n.t('picker.label', { ns: 'map' }) });
    expect(group.getAttribute('data-selection')).toBe('selected');
  });

  it('above-range commit is refused loudly (no clamp), preserves rejected text', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPicker({ value: '2020-06' });

    const entry = await replaceEntry(user, '2030-01');
    fireEvent.keyDown(entry, { key: 'Enter' });

    expect(onChange).not.toHaveBeenCalled();
    const err = screen.getByTestId(`${p}-entry-error`);
    expect(err.textContent).toBe(i18n.t('picker.entryRangeError', { ns: 'map', min: '2016.01', max: '2026.08' }));
    expect(err.getAttribute('role')).toBe('status');
    expect(err.getAttribute('aria-live')).toBe('polite');
    expect(getEntry().value).toBe('2030-01');
    expect(screen.getByTestId(`${p}-current`).textContent).toBe('2020.06');
    expect(getSlider().value).toBe('53');
    expect(getEntry().getAttribute('aria-describedby')).toBe(`${p}-entry-error`);
  });

  it('invalid edit after refusal keeps the error visible', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPicker({ value: '2020-06' });

    await replaceEntry(user, '2030-01');
    fireEvent.keyDown(getEntry(), { key: 'Enter' });

    const entry = getEntry();
    await user.type(entry, '1'); // P19-EXCEPTION: append is the act under test

    expect(screen.getByTestId(`${p}-entry-error`)).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
    expect(getEntry().value).toBe('2030-011');
  });

  it('valid edit after refusal clears the error without committing', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPicker({ value: '2020-06' });

    await replaceEntry(user, '2030-01');
    fireEvent.keyDown(getEntry(), { key: 'Enter' });

    await replaceEntry(user, '2021-07');

    expect(screen.queryByTestId(`${p}-entry-error`)).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(getEntry().value).toBe('2021-07');
  });

  it('below-range commit is also refused as RANGE', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPicker({ value: '2020-06' });

    const entry = await replaceEntry(user, '2015-12');
    fireEvent.keyDown(entry, { key: 'Enter' });

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId(`${p}-entry-error`).textContent).toBe(
      i18n.t('picker.entryRangeError', { ns: 'map', min: '2016.01', max: '2026.08' }),
    );
  });

  it('mid-typing partials do not raise errors before commit attempts', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPicker({ value: '2020-06' });

    await replaceEntry(user, '2020-');
    expect(screen.queryByTestId(`${p}-entry-error`)).toBeNull();
    expect(onChange).not.toHaveBeenCalled();

    await replaceEntry(user, '2020-0');
    expect(screen.queryByTestId(`${p}-entry-error`)).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('setup check: imported rejected forms are deduplicated by input to 26 user acts', () => {
    expect(forms).toHaveLength(33);
    expect(rejectedDistinctInputs).toHaveLength(26);
    expect(rejectedDistinctInputs.some((form) => form.id === 'F18' && form.input === '')).toBe(true);
  });

  it.each(rejectedDistinctInputs.map((form) => [form.id, form.input]))(
    'AC-5: rejecting malformed form %s (%j) on commit',
    async (_id, input) => {
      const user = userEvent.setup();
      const { onChange } = renderPicker({ value: '2020-06' });

      const entry = await replaceEntry(user, input as string);
      fireEvent.blur(entry);

      expect(onChange).not.toHaveBeenCalled();
      expect(screen.getByTestId(`${p}-entry-error`).textContent).toBe(i18n.t('picker.entryFormatError', { ns: 'map' }));
    },
  );

  it('deliberate clear (empty string) is a format refusal, not a no-op', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPicker({ value: '2020-06' });

    const entry = getEntry();
    await user.clear(entry); // P19-EXCEPTION: deliberate clear is the act under test
    fireEvent.keyDown(entry, { key: 'Enter' });

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId(`${p}-entry-error`).textContent).toBe(i18n.t('picker.entryFormatError', { ns: 'map' }));
    expect(screen.getByTestId(`${p}-current`).textContent).toBe('2020.06');
  });

  it('both bounds commit successfully', async () => {
    const user = userEvent.setup();
    let current: string | null = null;
    const onChange = vi.fn((ym: string) => { current = ym; });
    const { rerender } = renderPicker({ value: current, onChange });

    fireEvent.blur(await replaceEntry(user, '2016-01'));
    expect(onChange).toHaveBeenNthCalledWith(1, '2016-01');

    rerender(
      <TemporalBasemapPicker
        temporal
        range={null}
        value={current}
        onChange={onChange}
        nowProvider={nowProvider}
        floorYm="2016-01"
      />,
    );

    fireEvent.blur(await replaceEntry(user, '2026-08'));
    expect(onChange).toHaveBeenNthCalledWith(2, '2026-08');
    expect(screen.queryByTestId(`${p}-entry-error`)).toBeNull();
  });

  it('valid draft remains local until commit', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPicker({ value: '2020-06' });

    await replaceEntry(user, '2021-07');

    expect(onChange).not.toHaveBeenCalled();
    expect(getSlider().value).toBe('53');
    expect(screen.getByTestId(`${p}-current`).textContent).toBe('2020.06');
    expect(getEntry().value).toBe('2021-07');
  });

  it('degenerate bounds render and commit without NaN', async () => {
    const user = userEvent.setup();
    const range: TemporalRange = { min: '2020-05', max: '2020-05' };
    const { onChange, container } = renderPicker({ value: null, range });

    expect(getSlider().min).toBe('0');
    expect(getSlider().max).toBe('0');

    fireEvent.blur(await replaceEntry(user, '2020-05'));

    expect(onChange).toHaveBeenCalledWith('2020-05');
    expect(container.innerHTML).not.toContain('NaN');
  });

  it('inverted range collapses safely to fallback max and still enforces range on entry', async () => {
    const user = userEvent.setup();
    let current: string | null = null;
    const onChange = vi.fn((ym: string) => { current = ym; });
    const range: TemporalRange = { min: '2026-08', max: '2016-01' };

    const { rerender } = renderPicker({ value: current, range, onChange });

    expect(getSlider().max).toBe('0');

    fireEvent.blur(await replaceEntry(user, '2016-01'));
    expect(onChange).toHaveBeenNthCalledWith(1, '2016-01');

    rerender(
      <TemporalBasemapPicker
        temporal
        range={range}
        value={current}
        onChange={onChange}
        nowProvider={nowProvider}
        floorYm="2016-01"
      />,
    );

    fireEvent.blur(await replaceEntry(user, '2026-08'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId(`${p}-entry-error`).textContent).toBe(
      i18n.t('picker.entryRangeError', { ns: 'map', min: '2016.01', max: '2016.01' }),
    );
  });

  it('drag action flows through owner state to the URL that the map consumes', () => {
    render(<TemporalUrlHarness />);

    expect(screen.queryByTestId('temporal-tilelayer')).toBeNull();

    fireEvent.change(getSlider(), { target: { value: '53' } });

    const tile = screen.getByTestId('temporal-tilelayer');
    expect(tile.getAttribute('data-url')).toMatch(/\?ym=2020-06$/);
  });

  it('commit via entry, then commit via slider; latest commit wins across all projections', async () => {
    const user = userEvent.setup();
    let current = '2020-06';
    const onChange = vi.fn((ym: string) => { current = ym; });

    const { rerender } = renderPicker({ value: current, onChange });

    fireEvent.blur(await replaceEntry(user, '2019-02'));
    expect(onChange).toHaveBeenNthCalledWith(1, '2019-02');

    rerender(
      <TemporalBasemapPicker
        temporal
        range={null}
        value={current}
        onChange={onChange}
        nowProvider={nowProvider}
        floorYm="2016-01"
      />,
    );

    fireEvent.change(getSlider(), { target: { value: '53' } });
    expect(onChange).toHaveBeenNthCalledWith(2, '2020-06');

    rerender(
      <TemporalBasemapPicker
        temporal
        range={null}
        value={current}
        onChange={onChange}
        nowProvider={nowProvider}
        floorYm="2016-01"
      />,
    );

    expect(screen.queryByTestId(`${p}-entry-error`)).toBeNull();
    expect(getEntry().value).toBe('2020.06');
  });

  it('non-temporal provider renders nothing', () => {
    const { container } = renderPicker({ temporal: false, value: null });
    expect(container.firstChild).toBeNull();
  });

  it('prop-only rerender updates the control (no local committed copy)', () => {
    const { rerender } = renderPicker({ value: '2020-06' });

    rerender(
      <TemporalBasemapPicker
        temporal
        range={null}
        value="2021-07"
        onChange={vi.fn()}
        nowProvider={nowProvider}
        floorYm="2016-01"
      />,
    );

    expect(getSlider().value).toBe('66');
    expect(getSlider().getAttribute('aria-valuetext')).toBe('2021.07');
    expect(screen.getByTestId(`${p}-current`).textContent).toBe('2021.07');
    expect(getEntry().value).toBe('2021.07');
  });

  it('uncommitted draft is discarded when slider commits another value', async () => {
    const user = userEvent.setup();
    let current = '2020-06';
    const onChange = vi.fn((ym: string) => { current = ym; });
    const { rerender } = renderPicker({ value: current, onChange });

    await replaceEntry(user, '2019-02');
    fireEvent.change(getSlider(), { target: { value: '66' } });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('2021-07');
    expect(onChange).not.toHaveBeenCalledWith('2019-02');

    rerender(
      <TemporalBasemapPicker
        temporal
        range={null}
        value={current}
        onChange={onChange}
        nowProvider={nowProvider}
        floorYm="2016-01"
      />,
    );

    expect(getEntry().value).toBe('2021.07');
    expect(screen.queryByTestId(`${p}-entry-error`)).toBeNull();
  });

  it('malformed, out-of-range, and empty incoming values are classified correctly', () => {
    const { rerender } = renderPicker({ value: 'not-a-month' });

    expect(screen.getByTestId(`${p}-prompt`)).toBeTruthy();
    expect(screen.queryByTestId(`${p}-current`)).toBeNull();
    expect(getEntry().value).toBe('');
    expect(screen.getByRole('group', { name: i18n.t('picker.label', { ns: 'map' }) }).getAttribute('data-selection')).toBe('absent');

    rerender(
      <TemporalBasemapPicker
        temporal
        range={null}
        value="2030-01"
        onChange={vi.fn()}
        nowProvider={nowProvider}
        floorYm="2016-01"
      />,
    );

    expect(getSlider().value).toBe('127');
    expect(getSlider().getAttribute('aria-valuetext')).toBe('2026.08');
    expect(screen.getByTestId(`${p}-current`).textContent).toBe('2026.08');

    rerender(
      <TemporalBasemapPicker
        temporal
        range={null}
        value=""
        onChange={vi.fn()}
        nowProvider={nowProvider}
        floorYm="2016-01"
      />,
    );

    expect(screen.getByTestId(`${p}-prompt`)).toBeTruthy();
    expect(screen.queryByTestId(`${p}-current`)).toBeNull();
    expect(getEntry().value).toBe('');
    expect(getSlider().getAttribute('aria-valuetext')).toBe(i18n.t('picker.unsetValueText', { ns: 'map' }));
  });

  it('untouched field blur is a no-op (selected and absent states)', () => {
    const { onChange, rerender } = renderPicker({ value: '2020-06' });

    fireEvent.focus(getEntry());
    fireEvent.blur(getEntry());
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId(`${p}-entry-error`)).toBeNull();

    rerender(
      <TemporalBasemapPicker
        temporal
        range={null}
        value={null}
        onChange={onChange}
        nowProvider={nowProvider}
        floorYm="2016-01"
      />,
    );

    fireEvent.focus(getEntry());
    fireEvent.blur(getEntry());
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId(`${p}-entry-error`)).toBeNull();
  });

  it('new picker strings resolve via i18n in rendered controls', () => {
    renderPicker({ value: null });

    expect(screen.getByLabelText(i18n.t('picker.sliderLabel', { ns: 'map' }))).toBeTruthy();
    expect(screen.getByLabelText(i18n.t('picker.entryLabel', { ns: 'map' }))).toBeTruthy();
    expect(getEntry().getAttribute('placeholder')).toBe(i18n.t('picker.entryPlaceholder', { ns: 'map' }));
    expect(screen.getByText(i18n.t('picker.selectPrompt', { ns: 'map' }))).toBeTruthy();

    for (const key of [
      'picker.sliderLabel',
      'picker.entryLabel',
      'picker.entryPlaceholder',
      'picker.unsetValueText',
      'picker.entryFormatError',
      'picker.entryRangeError',
    ]) {
      expect(screen.queryByText(key)).toBeNull();
    }
  });

  it('year mode slider indexes temporalValues and emits bare years', () => {
    const years = ['2017', '2018', '2020'];
    const { onChange } = renderPicker({
      value: '2018',
      granularity: 'year',
      temporalValues: years,
    });

    expect(getSlider().max).toBe('2');
    expect(getSlider().value).toBe('1');

    fireEvent.change(getSlider(), { target: { value: '0' } });
    fireEvent.change(getSlider(), { target: { value: '2' } });

    expect(onChange).toHaveBeenNthCalledWith(1, '2017');
    expect(onChange).toHaveBeenNthCalledWith(2, '2020');
  });

  it('unresolved or non-member year keeps prompt, pins slider to domain end, and emits no clear sentinel', () => {
    const years = ['2017', '2018', '2020'];
    const { rerender, onChange } = renderPicker({
      value: null,
      granularity: 'year',
      temporalValues: years,
    });

    expect(getSlider().value).toBe('2');
    expect(getSlider().max).toBe('2');
    expect(getSlider().getAttribute('aria-valuetext')).toBe(i18n.t('pickerYear.unsetValueText', { ns: 'map' }));
    expect(screen.getByTestId(`${p}-prompt`)).toBeTruthy();

    rerender(
      <TemporalBasemapPicker
        temporal
        range={null}
        value="2017"
        onChange={onChange}
        granularity="year"
        temporalValues={years}
        nowProvider={nowProvider}
        floorYm="2016-01"
      />,
    );

    expect(getSlider().value).toBe('0');

    fireEvent.change(getSlider(), { target: { value: '1' } });
    expect(onChange).toHaveBeenCalledWith('2018');

    rerender(
      <TemporalBasemapPicker
        temporal
        range={null}
        value="2019"
        onChange={onChange}
        granularity="year"
        temporalValues={years}
        nowProvider={nowProvider}
        floorYm="2016-01"
      />,
    );

    expect(getSlider().value).toBe('2');
    expect(screen.getByTestId(`${p}-prompt`)).toBeTruthy();
    expect(screen.queryByTestId(`${p}-current`)).toBeNull();
  });

  it('year entry accepts YYYY and rejects YYYY-MM with year-specific format copy', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPicker({
      value: '2018',
      granularity: 'year',
      temporalValues: ['2017', '2018', '2020'],
    });

    fireEvent.blur(await replaceEntry(user, '2020'));
    expect(onChange).toHaveBeenCalledWith('2020');

    fireEvent.blur(await replaceEntry(user, '2020-06'));
    const err = screen.getByTestId(`${p}-entry-error`);
    expect(err.textContent).toBe(i18n.t('pickerYear.entryFormatError', { ns: 'map' }));
    expect(err.textContent).not.toBe(i18n.t('picker.entryFormatError', { ns: 'map' }));
  });

  it('year mode with unresolved temporalValues renders no control', () => {
    const { container } = renderPicker({
      value: null,
      granularity: 'year',
      temporalValues: null,
    });

    expect(container.firstChild).toBeNull();
  });

  it('picker catalogs are cross-locale complete, non-empty, and placeholder-consistent', () => {
    const groups: Array<'picker' | 'pickerYear'> = ['picker', 'pickerYear'];

    for (const group of groups) {
      const en = pickerCatalog('en', group);
      const enKeys = Object.keys(en).sort();

      for (const lng of supportedLngs) {
        const picker = pickerCatalog(lng, group);
        expect(Object.keys(picker).sort()).toEqual(enKeys);

        for (const key of enKeys) {
          expect(typeof picker[key]).toBe('string');
          expect(picker[key].trim()).not.toBe('');
          expect(placeholders(picker[key])).toEqual(placeholders(en[key]));
        }
      }
    }
  });

  it('replaceEntry really replaces (does not append)', async () => {
    const user = userEvent.setup();
    renderPicker({ value: '2020-06' });

    await replaceEntry(user, '2030-01');

    expect(getEntry().value).toBe('2030-01');
    expect(getEntry().value.includes('2020-06')).toBe(false);
  });

  it('direct entry clear/type exceptions are explicitly marked and counted', () => {
    const __dirname = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(resolve(__dirname, 'TemporalBasemapPicker.test.tsx'), 'utf-8');

    const exceptionLines = source.split('\n').filter((line) => /\/\/\s*P19-EXCEPTION:/.test(line));
    expect(exceptionLines).toHaveLength(2);

    const directEntryMutations = source
      .split('\n')
      .filter((line) => /await\s+user\.(type|clear)\(entry\b/.test(line));

    expect(directEntryMutations).toHaveLength(2);
    for (const line of directEntryMutations) {
      expect(line).toContain('P19-EXCEPTION:');
    }
  });

  it('empty optional-prop states for range and floorYm fall back safely', async () => {
    const user = userEvent.setup();

    let current: string | null = null;
    const onChange = vi.fn((ym: string) => { current = ym; });

    const { rerender } = renderPicker({
      value: current,
      range: { min: '', max: '' } as unknown as TemporalRange,
      onChange,
    });

    expect(getSlider().max).toBe('127');
    fireEvent.blur(await replaceEntry(user, '2016-01'));
    expect(onChange).toHaveBeenNthCalledWith(1, '2016-01');

    rerender(
      <TemporalBasemapPicker
        temporal
        range={{ min: '', max: '' } as unknown as TemporalRange}
        value={current}
        onChange={onChange}
        nowProvider={nowProvider}
        floorYm="2016-01"
      />,
    );

    fireEvent.blur(await replaceEntry(user, '2015-12'));
    expect(screen.getByTestId(`${p}-entry-error`).textContent).toBe(
      i18n.t('picker.entryRangeError', { ns: 'map', min: '2016.01', max: '2026.08' }),
    );

    rerender(
      <TemporalBasemapPicker
        temporal
        range={null}
        value={null}
        onChange={vi.fn()}
        nowProvider={nowProvider}
        floorYm=""
      />,
    );

    expect(getSlider().max).toBe('127');
  });

  // ---- YYYY-MM must be enterable from a stock mobile numeric keypad, which offers '.', '/'
  // or a space but not a hyphen. The shared parser (lib/basemaps.ts parseYmEntry) normalises
  // those separators to YYYY-MM, so the field and the slider hold the same value. A strict
  // hyphen-only parser would fail all of these with a FORMAT error and no onChange.

  it('a dot-separated month (2025.04) is accepted, normalised, and field+slider agree', async () => {
    const user = userEvent.setup();
    let current: string | null = '2020-06';
    const onChange = vi.fn((ym: string) => { current = ym; });

    const { rerender } = renderPicker({ value: current, onChange });
    fireEvent.blur(await replaceEntry(user, '2025.04'));

    // Accepted (no FORMAT error) and normalised to the store/slider value.
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('2025-04');
    expect(screen.queryByTestId(`${p}-entry-error`)).toBeNull();

    // Field and slider hold one value: rerender with the committed value and every
    // projection (entry, readout, slider aria-valuetext) agrees on 2025-04.
    rerender(
      <TemporalBasemapPicker
        temporal
        range={null}
        value={current}
        onChange={onChange}
        nowProvider={nowProvider}
        floorYm="2016-01"
      />,
    );
    expect(getEntry().value).toBe('2025.04');
    expect(screen.getByTestId(`${p}-current`).textContent).toBe('2025.04');
    expect(getSlider().getAttribute('aria-valuetext')).toBe('2025.04');
  });

  it('slash- and space-separated months are also accepted and normalised', async () => {
    const user = userEvent.setup();
    let current: string | null = '2020-06';
    const onChange = vi.fn((ym: string) => { current = ym; });
    const { rerender } = renderPicker({ value: current, onChange });

    fireEvent.blur(await replaceEntry(user, '2021/07'));
    expect(onChange).toHaveBeenNthCalledWith(1, '2021-07');

    rerender(
      <TemporalBasemapPicker
        temporal
        range={null}
        value={current}
        onChange={onChange}
        nowProvider={nowProvider}
        floorYm="2016-01"
      />,
    );
    fireEvent.blur(await replaceEntry(user, '2019 02'));
    expect(onChange).toHaveBeenNthCalledWith(2, '2019-02');
  });

  it('a dot-separated out-of-range month still gets a RANGE refusal, not acceptance', async () => {
    const user = userEvent.setup();
    const { onChange } = renderPicker({ value: '2020-06' });

    const entry = await replaceEntry(user, '2030.01');
    fireEvent.blur(entry);

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId(`${p}-entry-error`).textContent).toBe(
      i18n.t('picker.entryRangeError', { ns: 'map', min: '2016.01', max: '2026.08' }),
    );
  });
});
