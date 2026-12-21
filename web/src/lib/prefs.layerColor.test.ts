// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getLayerColors, setLayerColor } from './prefs';

describe('prefs layer color persistence', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('empty store returns empty object', () => {
    expect(getLayerColors()).toEqual({});
  });

  it('getItem throw degrades to empty object without throwing', () => {
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new Error('disabled');
    });

    expect(() => getLayerColors()).not.toThrow();
    expect(getLayerColors()).toEqual({});
  });

  it('setItem throw (quota/private mode) is swallowed', () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });

    expect(() => setLayerColor('parcels', '#c6ec6a')).not.toThrow();
  });

  it('corrupt or non-object JSON degrades to empty object', () => {
    localStorage.setItem('lucanalytics.layerColor', '{oops');
    expect(getLayerColors()).toEqual({});

    localStorage.setItem('lucanalytics.layerColor', '[1,2]');
    expect(getLayerColors()).toEqual({});

    localStorage.setItem('lucanalytics.layerColor', '"x"');
    expect(getLayerColors()).toEqual({});
  });

  it('malformed / non-string entries are rejected (treated as absent); any #rrggbb is kept', () => {
    localStorage.setItem(
      'lucanalytics.layerColor',
      JSON.stringify({
        parcels: '#12345', // malformed
        selection: 7,
        parcels2: '#123456', // a free colour: kept (the closed palette dropped it)
      }),
    );

    expect(getLayerColors()).toEqual({ parcels2: '#123456' });
  });

  it('setLayerColor round-trips and merges layer entries', () => {
    setLayerColor('parcels', '#177e4e');
    expect(getLayerColors()).toEqual({ parcels: '#177e4e' });

    setLayerColor('selection', '#c0299b');
    expect(getLayerColors()).toEqual({ parcels: '#177e4e', selection: '#c0299b' });
  });

  it('malformed writes are ignored; a free colour overwrites', () => {
    setLayerColor('parcels', '#c6ec6a');
    setLayerColor('parcels', 'red');
    expect(getLayerColors()).toEqual({ parcels: '#c6ec6a' });

    setLayerColor('parcels', '#123456');
    expect(getLayerColors()).toEqual({ parcels: '#123456' });
  });
});
