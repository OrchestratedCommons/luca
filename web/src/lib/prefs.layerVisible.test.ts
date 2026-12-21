// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getLayerVisibilities, setLayerVisibility } from './prefs';

describe('prefs layer visibility persistence', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('empty store returns empty object', () => {
    expect(getLayerVisibilities()).toEqual({});
  });

  it('getItem throw degrades to empty object without throwing', () => {
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new Error('disabled');
    });

    expect(() => getLayerVisibilities()).not.toThrow();
    expect(getLayerVisibilities()).toEqual({});
  });

  it('setItem throw (quota/private mode) is swallowed', () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });

    expect(() => setLayerVisibility('parcels', false)).not.toThrow();
  });

  it('corrupt or non-object JSON degrades to empty object', () => {
    localStorage.setItem('lucanalytics.layerVisible', '{oops');
    expect(getLayerVisibilities()).toEqual({});

    localStorage.setItem('lucanalytics.layerVisible', '[1,2]');
    expect(getLayerVisibilities()).toEqual({});

    localStorage.setItem('lucanalytics.layerVisible', '"x"');
    expect(getLayerVisibilities()).toEqual({});
  });

  it('non-boolean entries are dropped', () => {
    localStorage.setItem(
      'lucanalytics.layerVisible',
      JSON.stringify({ parcels: 'no', 'pixel-jrc': 1, selection: false }),
    );

    expect(getLayerVisibilities()).toEqual({ selection: false });
  });

  it('setLayerVisibility round-trips and merges layer entries', () => {
    setLayerVisibility('parcels', false);
    expect(getLayerVisibilities()).toEqual({ parcels: false });

    setLayerVisibility('selection', true);
    expect(getLayerVisibilities()).toEqual({ parcels: false, selection: true });
  });
});
