// SPDX-License-Identifier: Apache-2.0
//
// Persistence of the active template record. It lives in one app-global prefs key
// (`lucanalytics.activeMapKeyTemplate`), beside `lucanalytics.mapLayer`, following the seq-pref
// idiom (try/catch, validate, corrupt/absent => null, private-mode safe, never throws). These tests
// cover the accessor pair and the degradation path; the load-then-record write and the
// no-second-store property are covered in the register test that drives the actual load flow.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  getActiveMapKeyTemplate,
  setActiveMapKeyTemplate,
  type ActiveMapKeyTemplate,
} from './prefs';

// Simple localStorage mock in the prefs.test.ts idiom.
const store: Record<string, string> = {};
const localStorageMock = {
  clear: () => {
    for (const key in store) delete store[key];
  },
  getItem: (key: string) => store[key] ?? null,
  setItem: (key: string, value: string) => {
    store[key] = String(value);
  },
  removeItem: (key: string) => {
    delete store[key];
  },
};

vi.stubGlobal('localStorage', localStorageMock);

const KEY = 'lucanalytics.activeMapKeyTemplate';

describe('active-map-key-template record accessor', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('returns null when absent', () => {
    expect(getActiveMapKeyTemplate()).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('round-trips name + the three NEW dimensions', () => {
    const rec: ActiveMapKeyTemplate = {
      name: 'my-config.mpky',
      basemap: 'satellite',
      lossYears: [2021, 2022],
      alertRange: { start: '2021-01-01', end: '2022-12-31' },
    };
    setActiveMapKeyTemplate(rec);
    expect(getActiveMapKeyTemplate()).toEqual(rec);
  });

  it('round-trips a record with only name (no NEW dimensions) and null alertRange', () => {
    setActiveMapKeyTemplate({ name: 'bare.mpky', alertRange: null });
    expect(getActiveMapKeyTemplate()).toEqual({ name: 'bare.mpky', alertRange: null });
  });

  it('round-trips an empty lossYears array (meaningful: all years)', () => {
    setActiveMapKeyTemplate({ name: 'all.mpky', lossYears: [] });
    expect(getActiveMapKeyTemplate()).toEqual({ name: 'all.mpky', lossYears: [] });
  });

  it('the record stores ONLY the four allowed members, never visibility/opacity/color', () => {
    setActiveMapKeyTemplate({ name: 'x.mpky', basemap: 'osm' });
    const raw = localStorage.getItem(KEY)!;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    // Assert key absence of the already-persisted dimension set (the no-second-store
    // property): the record must not be a second source of truth for them.
    expect('visible' in parsed).toBe(false);
    expect('opacity' in parsed).toBe(false);
    expect('color' in parsed).toBe(false);
    expect('showPixelBoundaries' in parsed).toBe(false);
    // and it carries exactly the allowed subset.
    expect(Object.keys(parsed).sort()).toEqual(['basemap', 'name']);
    expect(getActiveMapKeyTemplate()).toEqual({ name: 'x.mpky', basemap: 'osm' });
  });

  it('corrupt JSON degrades to null without throwing', () => {
    localStorage.setItem(KEY, '{oops');
    expect(() => getActiveMapKeyTemplate()).not.toThrow();
    expect(getActiveMapKeyTemplate()).toBeNull();
  });

  it('non-object / malformed records degrade to null', () => {
    localStorage.setItem(KEY, JSON.stringify('nope'));
    expect(getActiveMapKeyTemplate()).toBeNull();
    localStorage.setItem(KEY, JSON.stringify({}));
    expect(getActiveMapKeyTemplate()).toBeNull(); // missing name
    localStorage.setItem(KEY, JSON.stringify({ name: 7 }));
    expect(getActiveMapKeyTemplate()).toBeNull();
    // invalid basemap not in BasemapId set
    localStorage.setItem(KEY, JSON.stringify({ name: 'a', basemap: 'mapbox' }));
    expect(getActiveMapKeyTemplate()).toBeNull();
    // invalid lossYears element
    localStorage.setItem(KEY, JSON.stringify({ name: 'a', lossYears: [2020.5] }));
    expect(getActiveMapKeyTemplate()).toBeNull();
    // alertRange with start > end
    localStorage.setItem(KEY, JSON.stringify({ name: 'a', alertRange: { start: '2024-02-01', end: '2024-01-01' } }));
    expect(getActiveMapKeyTemplate()).toBeNull();
  });

  it('with localStorage throwing, read returns null and set does not throw', () => {
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new Error('storage disabled');
    });
    expect(() => getActiveMapKeyTemplate()).not.toThrow();
    expect(getActiveMapKeyTemplate()).toBeNull();

    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(() => setActiveMapKeyTemplate({ name: 'a.mpky' })).not.toThrow();
  });

  it('corrupt/non-real alertRange dates degrade the record to null (not fed to grid params)', () => {
    localStorage.setItem(KEY, JSON.stringify({ name: 'a.mpky', alertRange: { start: '2024-13-01', end: '2024-99-99' } }));
    expect(getActiveMapKeyTemplate()).toBeNull();
    localStorage.setItem(KEY, JSON.stringify({ name: 'a.mpky', alertRange: { start: 'not-a-date', end: 'zzz' } }));
    expect(getActiveMapKeyTemplate()).toBeNull();
    localStorage.setItem(KEY, JSON.stringify({ name: 'a.mpky', alertRange: { start: '2024-02-30', end: '2024-03-01' } }));
    expect(getActiveMapKeyTemplate()).toBeNull();
  });
});
