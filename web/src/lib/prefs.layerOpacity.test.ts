// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getLayerOpacities, setLayerOpacity } from './prefs';

describe('prefs layer opacity persistence', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('empty store returns empty object', () => {
    expect(getLayerOpacities()).toEqual({});
  });

  it('getItem throw degrades to empty object without throwing', () => {
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new Error('disabled');
    });

    expect(() => getLayerOpacities()).not.toThrow();
    expect(getLayerOpacities()).toEqual({});
  });

  it('setItem throw is swallowed', () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });

    expect(() => setLayerOpacity('pixel-tcl', 0.4)).not.toThrow();
  });

  it('corrupt or non-object JSON degrades to empty object', () => {
    localStorage.setItem('lucanalytics.layerOpacity', '{oops');
    expect(getLayerOpacities()).toEqual({});

    localStorage.setItem('lucanalytics.layerOpacity', '[1,2]');
    expect(getLayerOpacities()).toEqual({});

    localStorage.setItem('lucanalytics.layerOpacity', '"x"');
    expect(getLayerOpacities()).toEqual({});
  });

  it('invalid entries are dropped (string/out-of-range/NaN), not clamped', () => {
    localStorage.setItem(
      'lucanalytics.layerOpacity',
      JSON.stringify({
        'pixel-tcl': '0.5',
        'pixel-sbtn': 1.7,
        'pixel-jrc': -0.2,
        'pixel-alerts': Number.NaN,
        valid: 0.4,
      }),
    );

    expect(getLayerOpacities()).toEqual({ valid: 0.4 });
  });

  it('setLayerOpacity round-trips and merges layer entries', () => {
    setLayerOpacity('pixel-tcl', 0.4);
    expect(getLayerOpacities()).toEqual({ 'pixel-tcl': 0.4 });

    setLayerOpacity('pixel-sbtn', 0.7);
    expect(getLayerOpacities()).toEqual({ 'pixel-tcl': 0.4, 'pixel-sbtn': 0.7 });
  });

  it('out-of-domain writes are ignored', () => {
    setLayerOpacity('pixel-tcl', 0.4);
    setLayerOpacity('pixel-tcl', 1.2);
    setLayerOpacity('pixel-tcl', -0.1);
    setLayerOpacity('pixel-tcl', Number.NaN);

    expect(getLayerOpacities()).toEqual({ 'pixel-tcl': 0.4 });
  });
});
