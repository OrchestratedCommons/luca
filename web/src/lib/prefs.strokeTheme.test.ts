// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it } from 'vitest';
import { getLayerColors, getStrokeStyle, getThemePack, setLayerColor, setStrokeStyle, setThemePack } from './prefs';
import { DEFAULT_THEME_PACK } from './palette';
import { DEFAULT_STROKE_STYLE } from './mapStrokeStyles';

describe('prefs — a free colour, the stroke choices and the theme pack survive a reload', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('a free colour persists (the closed palette silently dropped it)', () => {
    setLayerColor('parcels', '#1f7a5a');
    expect(getLayerColors()).toEqual({ parcels: '#1f7a5a' });
  });

  it('a malformed colour is still refused on write and ignored on read', () => {
    setLayerColor('parcels', 'red');
    expect(getLayerColors()).toEqual({});
    localStorage.setItem('lucanalytics.layerColor', JSON.stringify({ parcels: '#12345', selection: '#7dd3fc' }));
    expect(getLayerColors()).toEqual({ selection: '#7dd3fc' });
  });

  it('stroke choices: the default when absent or corrupt, a valid choice round-trips, an off-menu value is refused', () => {
    expect(getStrokeStyle()).toEqual(DEFAULT_STROKE_STYLE);
    const chosen = { boundaryWidth: 1, haloWidth: 10, haloOpacity: 0.25 };
    setStrokeStyle(chosen);
    expect(getStrokeStyle()).toEqual(chosen);
    setStrokeStyle({ ...chosen, boundaryWidth: 4 });
    expect(getStrokeStyle(), 'an off-menu width does not overwrite the stored choice').toEqual(chosen);
    localStorage.setItem('lucanalytics.strokeStyle', '{oops');
    expect(getStrokeStyle()).toEqual(DEFAULT_STROKE_STYLE);
  });

  it('theme pack: the default when absent, a custom pack round-trips, a malformed pack is refused', () => {
    expect(getThemePack()).toEqual([...DEFAULT_THEME_PACK]);
    const pack = ['#123456', ...DEFAULT_THEME_PACK.slice(1)];
    setThemePack(pack);
    expect(getThemePack()).toEqual(pack);
    setThemePack(pack.slice(0, 7));
    expect(getThemePack(), 'a seven-colour pack does not overwrite the stored one').toEqual(pack);
    localStorage.setItem('lucanalytics.themePack', JSON.stringify(['#fff']));
    expect(getThemePack()).toEqual([...DEFAULT_THEME_PACK]);
  });
});
