// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getShowPixelBoundaries, setShowPixelBoundaries } from './prefs';

vi.mock('./rleaflet', () => ({
  useMapZoom: () => null,
  useDevicePixelRatio: () => 1,
  Pane: ({ children }: any) => React.createElement('div', null, children),
  GeoJSON: () => React.createElement('div', { 'data-testid': 'map-el', 'data-role': 'geojson' }),
  Circle: () => React.createElement('div', { 'data-testid': 'map-el', 'data-role': 'alert-circle' }),
  Rectangle: ({ pathOptions }: any) => React.createElement('div', {
    'data-testid': 'rectangle',
    'data-stroke': String(pathOptions?.stroke),
    'data-opacity': String(pathOptions?.opacity),
    'data-fill-opacity': String(pathOptions?.fillOpacity),
  }),
}));


describe('prefs showPixelBoundaries persistence', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('returns false by default when key is absent', () => {
    expect(getShowPixelBoundaries()).toBe(false);
  });

  it('round-trips true/false via localStorage string values', () => {
    setShowPixelBoundaries(true);
    expect(getShowPixelBoundaries()).toBe(true);

    setShowPixelBoundaries(false);
    expect(getShowPixelBoundaries()).toBe(false);
  });

  it('treats any non-"true" stored value as false', () => {
    localStorage.setItem('lucanalytics.showPixelBoundaries', 'TRUE');
    expect(getShowPixelBoundaries()).toBe(false);

    localStorage.setItem('lucanalytics.showPixelBoundaries', '1');
    expect(getShowPixelBoundaries()).toBe(false);

    localStorage.setItem('lucanalytics.showPixelBoundaries', 'false');
    expect(getShowPixelBoundaries()).toBe(false);
  });

  it('getItem throw degrades to false without throwing', () => {
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new Error('disabled');
    });

    expect(() => getShowPixelBoundaries()).not.toThrow();
    expect(getShowPixelBoundaries()).toBe(false);
  });

  it('setItem throw is swallowed', () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });

    expect(() => setShowPixelBoundaries(true)).not.toThrow();
  });

});
