// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it } from 'vitest';
import {
  getLayerOpacities, getLayerVisibilities, getMapLayer, getStoredMapLayer,
  setLayerOpacity, setLayerVisibility, setMapLayer,
} from './prefs';

beforeEach(() => localStorage.clear());

describe('group-scoped prefs', () => {
  it('an ef write never changes the unsuffixed key and vice versa', () => {
    setLayerVisibility('pixel-tcl', true, 'ef');
    setLayerOpacity('pixel-tcl', 0.5, 'ef');
    setMapLayer('light', 'ef');
    expect(localStorage.getItem('lucanalytics.layerVisible')).toBeNull();
    expect(localStorage.getItem('lucanalytics.layerOpacity')).toBeNull();
    expect(localStorage.getItem('lucanalytics.mapLayer')).toBeNull();
    expect(getLayerVisibilities('ef')).toEqual({ 'pixel-tcl': true });
    setLayerVisibility('pixel-jrc', false);
    expect(getLayerVisibilities('ef')).toEqual({ 'pixel-tcl': true });
    expect(getLayerVisibilities()).toEqual({ 'pixel-jrc': false });
    expect(getLayerOpacities('ef')).toEqual({ 'pixel-tcl': 0.5 });
    expect(getMapLayer('ef')).toBe('light');
    expect(getMapLayer()).toBe('osm');
  });
  it('absent group = today\'s keys', () => {
    setLayerVisibility('a', true);
    setLayerOpacity('a', 0.3);
    setMapLayer('google');
    expect(localStorage.getItem('lucanalytics.layerVisible')).toBe('{"a":true}');
    expect(localStorage.getItem('lucanalytics.layerOpacity')).toBe('{"a":0.3}');
    expect(localStorage.getItem('lucanalytics.mapLayer')).toBe('google');
    expect(getStoredMapLayer()).toBe('google');
    expect(getStoredMapLayer('ef')).toBeNull();
  });
});
