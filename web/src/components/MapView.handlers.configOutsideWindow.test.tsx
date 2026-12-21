// SPDX-License-Identifier: Apache-2.0
//
// A configuration whose alertRange lies WHOLLY OUTSIDE this list's window.
//
// The template handler used to set the range to null and mark it as
// configuration-sourced when the clamp came back empty — an empty range labelled "(from <config>)". It now falls
// back to the LIST DEFAULT and claims no source, through the same helper `resolveTemporalSeed` uses, so the two
// paths cannot drift.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../lib/i18n';
import MapDateRangeChip from './MapDateRangeChip';
import { createMapHandlers } from './MapView.handlers';
import { configAlertRangeOrListDefault, listDefaultAlertRange, resolveTemporalSeed } from './MapView.hooks';
import { fmtISODate } from '../lib/format';
import { setActiveMapKeyTemplate } from '../lib/prefs';
import type { AlertsWindowMeta } from '../types/results';

const WINDOW: AlertsWindowMeta = {
  start_date: '2026-01-01',
  start_mode: 'auto',
  end_date: '2026-06-30',
  end_mode: 'auto',
  floor: '2026-01-01',
  stamp: '2026-06-30',
  stamp_source: 'declared',
};

// A range saved against another list's data: no overlap at all with this list's window.
const OUTSIDE = { start: '2019-01-01', end: '2019-12-31' };

const badge = () => screen.getByRole('button', { name: /Map alert date range filter/i });

function handlers(overrides: { listAlertRange?: { start: string; end: string } | null } = {}) {
  const setConfigRangeInUse = vi.fn();
  const setLocalAlertRange = vi.fn();
  const created = createMapHandlers({
    layer: 'osm',
    setLayerState: () => {},
    imagery: {} as never,
    userTouchedRef: { current: false },
    setLocalLossYears: vi.fn(),
    setLocalAlertRange,
    setConfigRangeInUse,
    setConfigYearsInUse: vi.fn(),
    listAlertRange: overrides.listAlertRange ?? null,
    effectiveAlertsWindow: WINDOW,
    leafletMap: null,
  });
  return { created, setConfigRangeInUse, setLocalAlertRange };
}

beforeEach(() => {
  localStorage.clear();
});

describe('a configuration range wholly outside the list window', () => {
  it('AC-1 the handler leaves the list default and claims no source', () => {
    const { created, setConfigRangeInUse, setLocalAlertRange } = handlers();

    created.handleTemplateExtras({ alertRange: OUTSIDE });

    expect(setLocalAlertRange).toHaveBeenLastCalledWith(listDefaultAlertRange(null, WINDOW));
    expect(setLocalAlertRange).toHaveBeenLastCalledWith({ start: '2026-01-01', end: '2026-06-30' });
    expect(setConfigRangeInUse).toHaveBeenLastCalledWith(false);
  });

  it('AC-1 the handler falls back to the LIST default, not the bare window range', () => {
    // The alerts tab supplies its own default for this list; a configuration that cannot apply must land on it.
    const tabDefault = { start: '2026-02-01', end: '2026-02-28' };
    const { created, setConfigRangeInUse, setLocalAlertRange } = handlers({ listAlertRange: tabDefault });

    created.handleTemplateExtras({ alertRange: OUTSIDE });

    expect(setLocalAlertRange).toHaveBeenLastCalledWith(tabDefault);
    expect(setConfigRangeInUse).toHaveBeenLastCalledWith(false);
  });

  it('AC-1 an explicit null alertRange is still applied as no range', () => {
    const { created, setConfigRangeInUse, setLocalAlertRange } = handlers();

    created.handleTemplateExtras({ alertRange: null });

    expect(setLocalAlertRange).toHaveBeenLastCalledWith(null);
    expect(setConfigRangeInUse).toHaveBeenLastCalledWith(true);
  });

  it('AC-1 the seeded and applied paths agree, and no "(from …)" label renders', () => {
    // The seed path, for the same configuration record.
    setActiveMapKeyTemplate({ name: 'elsewhere.mpky', alertRange: OUTSIDE });
    const seed = resolveTemporalSeed([], null, WINDOW);
    expect(seed.effectiveSeedRange).toEqual({ start: '2026-01-01', end: '2026-06-30' });
    expect(seed.seedRangeFromConfig).toBeNull();

    // The applied path resolves to the same pair and the same "no source" answer — one helper, one answer.
    expect(configAlertRangeOrListDefault(true, OUTSIDE, null, WINDOW))
      .toEqual({ range: seed.effectiveSeedRange, fromConfig: false });
    const { created, setConfigRangeInUse, setLocalAlertRange } = handlers();
    created.handleTemplateExtras({ alertRange: OUTSIDE });
    expect(setLocalAlertRange).toHaveBeenLastCalledWith(seed.effectiveSeedRange);
    expect(setConfigRangeInUse).toHaveBeenLastCalledWith(false);

    // What the panel shows for that range: the list default, with no "(from …)" and no reset control.
    render(
      <MapDateRangeChip
        window={WINDOW}
        value={seed.effectiveSeedRange}
        onChange={() => {}}
        sourceName={null}
      />,
    );
    expect(badge().textContent).toBe(
      `${i18n.t('chip.alertDates', { ns: 'map' })} ${fmtISODate('2026-01-01')} → ${fmtISODate('2026-06-30')}`,
    );
    expect(badge().textContent).not.toContain(
      i18n.t('chip.alertDatesFromConfig', { ns: 'map', name: 'elsewhere.mpky' }),
    );
  });
});
