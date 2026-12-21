// SPDX-License-Identifier: Apache-2.0
//
// The map handlers' side of the loss-years source flag.
//
// The panel can only label the years as a configuration's while the map says so, so the flag's two edges are pinned
// here at the handlers: a hand-picked year set clears it, and applying a configuration sets it — present `lossYears`
// (an empty set means all years) claims the source, an absent one claims nothing.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMapHandlers } from './MapView.handlers';
import { setActiveMapKeyTemplate } from '../lib/prefs';

function handlers() {
  const setLocalLossYears = vi.fn();
  const setConfigYearsInUse = vi.fn();
  const setConfigRangeInUse = vi.fn();
  const created = createMapHandlers({
    layer: 'osm',
    setLayerState: () => {},
    imagery: {} as never,
    userTouchedRef: { current: false },
    setLocalLossYears,
    setLocalAlertRange: vi.fn(),
    setConfigRangeInUse,
    setConfigYearsInUse,
    listAlertRange: null,
    effectiveAlertsWindow: null,
    leafletMap: null,
  });
  return { created, setLocalLossYears, setConfigYearsInUse, setConfigRangeInUse };
}

beforeEach(() => {
  localStorage.clear();
  setActiveMapKeyTemplate({ name: 'mapkey_0001.mpky' });
});

describe('the loss-years source flag at the handlers', () => {
  it('AC-3 a hand-picked year set drops the source', () => {
    const { created, setLocalLossYears, setConfigYearsInUse } = handlers();

    created.handleMapLossYearsChange([2019, 2020]);

    expect(setLocalLossYears).toHaveBeenCalledWith([2019, 2020]);
    expect(setConfigYearsInUse).toHaveBeenCalledWith(false);
  });

  it('AC-4 an applied configuration carrying lossYears claims the source, and one without it does not', () => {
    const { created, setLocalLossYears, setConfigYearsInUse } = handlers();

    created.handleTemplateExtras({ lossYears: [2022, 2023] });
    expect(setLocalLossYears).toHaveBeenLastCalledWith([2022, 2023]);
    expect(setConfigYearsInUse).toHaveBeenLastCalledWith(true);

    // An empty set is a real answer (all years) and is still the configuration's.
    created.handleTemplateExtras({ lossYears: [] });
    expect(setLocalLossYears).toHaveBeenLastCalledWith([]);
    expect(setConfigYearsInUse).toHaveBeenLastCalledWith(true);

    // A configuration that says nothing about years leaves them in play but attributable to nobody.
    created.handleTemplateExtras({ zoom: 8 });
    expect(setConfigYearsInUse).toHaveBeenLastCalledWith(false);
  });

  it('AC-4 the years flag and the range flag are set independently', () => {
    const { created, setConfigYearsInUse, setConfigRangeInUse } = handlers();

    // Years from the configuration, no range in it: the years are labelled, the range is not.
    created.handleTemplateExtras({ lossYears: [2022] });
    expect(setConfigYearsInUse).toHaveBeenLastCalledWith(true);
    expect(setConfigRangeInUse).toHaveBeenLastCalledWith(false);
  });
});
