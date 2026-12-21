// SPDX-License-Identifier: Apache-2.0
//
// The map's alert-date DEFAULT, and saying so when a saved configuration sets it.
//
// Operator report (2026-10-30 11:15 PT): a newly uploaded List's map opened on "Alert dates: 1/1/2026 → 6/30/2026"
// while the Recent Disturbance Alerts tab's default was something else, and nothing on the panel said why. Two
// properties are pinned here:
//
//  (1) with NO configuration carrying an `alertRange`, the map's range IS the alerts tab's default for that list
//      (one seed function, one value);
//  (2) with a configuration carrying an `alertRange`, the range is labelled with the configuration's name, a
//      "Use list default" control restores the list default WITHOUT touching the saved configuration, and a
//      hand-picked range drops the label.
//
// The window fixture is an `auto`/`auto` window (`start_date`/`end_date` equal `floor`/`stamp`), the shape every
// new list has, so the tab's displayed default and its post-TCL seed are the same pair — see the DONE note for the
// narrowed-window case, where the two differ inside the alerts tab itself.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import i18n from '../lib/i18n';
import MapDateRangeChip from './MapDateRangeChip';
import MapTimeFilterBar from './MapTimeFilterBar';
import { listDefaultAlertRange, resolveTemporalSeed } from './MapView.hooks';
import { getPostTclRange } from '../lib/dateRangePresets';
import { fmtISODate } from '../lib/format';
import { setActiveMapKeyTemplate } from '../lib/prefs';
import { createMapHandlers } from './MapView.handlers';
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

const badge = () => screen.getByRole('button', { name: /Map alert date range filter/i });
const useDefaultButton = () => screen.queryByRole('button', {
  name: i18n.t('chip.useListDefaultAlertsAria', { ns: 'map' }),
});

beforeEach(() => {
  localStorage.clear();
});

describe('the map alert-date default and its source', () => {
  it('AC-1 a configuration WITHOUT alertRange seeds the alerts tab default for the same window', () => {
    // A configuration in play that carries no temporal range at all.
    setActiveMapKeyTemplate({ name: 'mapkey_0001.mpky' });

    const seed = resolveTemporalSeed([], null, WINDOW);
    // The alerts tab's own default for this list is the post-TCL range of its window; on an auto/auto window that is
    // the pair the tab displays, and it is what the map opens with.
    const tabDefault = getPostTclRange(WINDOW);
    expect(tabDefault).toEqual({ start: '2026-01-01', end: '2026-06-30' });
    expect(seed.effectiveSeedRange).toEqual(tabDefault);
    // …and the one shared list-default function agrees with it, so the reset control restores the same pair.
    expect(listDefaultAlertRange(null, WINDOW)).toEqual(tabDefault);
    // No source is claimed: this range is the list's own default.
    expect(seed.seedRangeFromConfig).toBeNull();

    render(<MapDateRangeChip window={WINDOW} value={seed.effectiveSeedRange} onChange={() => {}} />);
    expect(badge().textContent).toBe(
      `${i18n.t('chip.alertDates', { ns: 'map' })} ${fmtISODate('2026-01-01')} → ${fmtISODate('2026-06-30')}`,
    );
    expect(useDefaultButton()).toBeNull();
  });

  it('AC-1 a configuration WITH alertRange names itself, and "Use list default" restores the list default', () => {
    setActiveMapKeyTemplate({ name: 'mapkey_0001.mpky', alertRange: { start: '2026-03-01', end: '2026-04-30' } });

    const seed = resolveTemporalSeed([], null, WINDOW);
    expect(seed.effectiveSeedRange).toEqual({ start: '2026-03-01', end: '2026-04-30' });
    expect(seed.seedRangeFromConfig).toBe('mapkey_0001.mpky');

    const onUseListDefault = vi.fn();
    render(
      <MapDateRangeChip
        window={WINDOW}
        value={seed.effectiveSeedRange}
        onChange={() => {}}
        sourceName={seed.seedRangeFromConfig}
        onUseDefault={onUseListDefault}
      />,
    );

    // The range says where it came from.
    expect(badge().textContent).toBe(
      `${i18n.t('chip.alertDatesFromConfig', { ns: 'map', name: 'mapkey_0001.mpky' })} `
      + `${fmtISODate('2026-03-01')} → ${fmtISODate('2026-04-30')}`,
    );

    // One click restores the list default. The saved configuration itself is NOT changed or deleted.
    const useDefault = useDefaultButton();
    expect(useDefault, 'the way back to the list default is offered').not.toBeNull();
    // The accessible name is the ALERTS one: the loss-years control beside it shows the same visible words.
    expect(useDefault!.textContent).toBe(i18n.t('chip.useListDefault', { ns: 'map' }));
    fireEvent.click(useDefault!);
    expect(onUseListDefault).toHaveBeenCalledTimes(1);
  });

  it('AC-1 the "Use list default" click hands back the alerts tab default, not a new range', () => {
    // The button's handler is the map's (`listDefaultAlertRange`), pinned here at the function the panel calls.
    const tabDefault = getPostTclRange(WINDOW);
    expect(listDefaultAlertRange(null, WINDOW)).toEqual(tabDefault);
    // A range the parent table supplies wins over the window, so the map follows the tab the operator is looking at.
    expect(listDefaultAlertRange({ start: '2026-02-01', end: '2026-02-28' }, WINDOW))
      .toEqual({ start: '2026-02-01', end: '2026-02-28' });
  });

  it('AC-1 a hand-picked range drops the label (the source is not claimed for a range the user chose)', () => {
    setActiveMapKeyTemplate({ name: 'mapkey_0001.mpky', alertRange: { start: '2026-03-01', end: '2026-04-30' } });
    const seed = resolveTemporalSeed([], null, WINDOW);
    const onAlertRangeChange = vi.fn();

    const { rerender } = render(
      <MapTimeFilterBar
        lossYears={[]}
        onLossYearsChange={() => {}}
        alertsWindow={WINDOW}
        alertRange={seed.effectiveSeedRange}
        onAlertRangeChange={onAlertRangeChange}
        alertRangeSourceName={seed.seedRangeFromConfig}
        onUseListDefault={() => {}}
      />,
    );
    expect(badge().textContent).toContain(i18n.t('chip.alertDatesFromConfig', { ns: 'map', name: 'mapkey_0001.mpky' }));
    expect(useDefaultButton()).not.toBeNull();

    // The user picks a range by hand through the chip's own editor.
    fireEvent.click(badge());
    fireEvent.change(screen.getByLabelText(/Start Date/i), { target: { value: '2026-05-01' } });
    fireEvent.change(screen.getByLabelText(/End Date/i), { target: { value: '2026-05-20' } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('actions.applyRange', { ns: 'common' }) }));
    expect(onAlertRangeChange).toHaveBeenCalledWith({ start: '2026-05-01', end: '2026-05-20' });

    // The map clears the source when its handler runs; the panel then shows no "(from …)" and no reset control.
    rerender(
      <MapTimeFilterBar
        lossYears={[]}
        onLossYearsChange={() => {}}
        alertsWindow={WINDOW}
        alertRange={{ start: '2026-05-01', end: '2026-05-20' }}
        onAlertRangeChange={onAlertRangeChange}
        alertRangeSourceName={null}
        onUseListDefault={() => {}}
      />,
    );
    expect(badge().textContent).toBe(
      `${i18n.t('chip.alertDates', { ns: 'map' })} ${fmtISODate('2026-05-01')} → ${fmtISODate('2026-05-20')}`,
    );
    expect(badge().textContent).not.toContain(i18n.t('chip.alertDatesFromConfig', { ns: 'map', name: 'mapkey_0001.mpky' }));
    expect(useDefaultButton()).toBeNull();
  });

  it('AC-1 a configuration range outside this list\'s window is clamped to the window', () => {
    // Saved against another list's data: 2019-…-2027, while this list holds 2026-01-01 … 2026-06-30.
    setActiveMapKeyTemplate({ name: 'old.mpky', alertRange: { start: '2019-01-01', end: '2027-12-31' } });
    expect(resolveTemporalSeed([], null, WINDOW).effectiveSeedRange)
      .toEqual({ start: '2026-01-01', end: '2026-06-30' });

    // A range wholly outside the window clamps to nothing and is NOT applied: the list default stands.
    setActiveMapKeyTemplate({ name: 'elsewhere.mpky', alertRange: { start: '2019-01-01', end: '2019-12-31' } });
    const seed = resolveTemporalSeed([], null, WINDOW);
    expect(seed.effectiveSeedRange).toEqual({ start: '2026-01-01', end: '2026-06-30' });
    expect(seed.seedRangeFromConfig, 'no source is claimed for a range that was not applied').toBeNull();
  });

  it('AC-1 the collapsed summary tags a configuration-set range as such', () => {
    const { container } = render(
      <MapTimeFilterBar
        lossYears={[2021]}
        onLossYearsChange={() => {}}
        alertsWindow={WINDOW}
        alertRange={{ start: '2026-03-01', end: '2026-04-30' }}
        onAlertRangeChange={() => {}}
        alertRangeSourceName="mapkey_0001.mpky"
        onUseListDefault={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: i18n.t('filters.collapse', { ns: 'map' }) }));
    const summary = container.querySelector('.map-time-filter-summary');
    expect(summary?.textContent).toContain(' · config');
  });

  it('AC-1 the map handlers are the wiring: a hand-picked range drops the source, an applied configuration sets it', () => {
    const setConfigRangeInUse = vi.fn();
    const setLocalAlertRange = vi.fn();
    const handlers = createMapHandlers({
      layer: 'osm',
      setLayerState: () => {},
      imagery: {} as never,
      userTouchedRef: { current: false },
      setLocalLossYears: vi.fn(),
      setLocalAlertRange,
      setConfigRangeInUse,
      setConfigYearsInUse: vi.fn(),
      listAlertRange: null,
      effectiveAlertsWindow: WINDOW,
      leafletMap: null,
    });

    // A range the user picked is theirs: no configuration is credited for it.
    handlers.handleMapAlertRangeChange({ start: '2026-05-01', end: '2026-05-20' });
    expect(setLocalAlertRange).toHaveBeenCalledWith({ start: '2026-05-01', end: '2026-05-20' });
    expect(setConfigRangeInUse).toHaveBeenCalledWith(false);

    // A configuration's range is clamped to this list's window and labelled as the configuration's.
    handlers.handleTemplateExtras({ alertRange: { start: '2019-01-01', end: '2027-12-31' } });
    expect(setLocalAlertRange).toHaveBeenLastCalledWith({ start: '2026-01-01', end: '2026-06-30' });
    expect(setConfigRangeInUse).toHaveBeenLastCalledWith(true);
  });
});
