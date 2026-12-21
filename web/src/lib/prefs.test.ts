// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  getDriversExpanded,
  getLanguage,
  getMapLayer,
  setDriversExpanded,
  setLanguage,
  setMapLayer,
} from './prefs';

// Simple mock for localStorage in node environment
const store: Record<string, string> = {};
const localStorageMock = {
  clear: () => {
    for (const key in store) {
      delete store[key];
    }
  },
  getItem: (key: string) => store[key] || null,
  setItem: (key: string, value: string) => {
    store[key] = String(value);
  },
  removeItem: (key: string) => {
    delete store[key];
  }
};

vi.stubGlobal('localStorage', localStorageMock);

describe('prefs helper', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('defaults to true when the key is absent', () => {
    expect(getDriversExpanded()).toBe(true);
  });

  it('defaults to true on a fresh profile (cleared localStorage)', () => {
    localStorage.setItem('lucanalytics.driversExpanded', 'false');
    localStorage.clear();
    expect(getDriversExpanded()).toBe(true);
  });

  it('map layer round-trips satellite', () => {
    expect(getMapLayer()).toBe('osm');
    setMapLayer('satellite');
    expect(getMapLayer()).toBe('satellite');
  });

  it('map layer falls back to osm for corrupt/unrecognized values', () => {
    // The retired provider id is no longer in the allowlist, so a persisted legacy value
    // (any unrecognized string) resolves to the default provider 'osm': a controlled
    // fallback, never a crash.
    localStorage.setItem('lucanalytics.mapLayer', 'broken');
    expect(getMapLayer()).toBe('osm');
  });

  it('sets and retrieves true / false successfully', () => {
    setDriversExpanded(true);
    expect(getDriversExpanded()).toBe(true);

    setDriversExpanded(false);
    expect(getDriversExpanded()).toBe(false);
  });

  it('falls back to the expanded default if the stored value is unrecognized or corrupt', () => {
    localStorage.setItem('lucanalytics.driversExpanded', 'corrupt');
    expect(getDriversExpanded()).toBe(true);
  });

  it('gracefully returns true when localStorage.getItem throws (e.g. private mode)', () => {
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new Error('Storage disabled');
    });

    expect(getDriversExpanded()).toBe(true);
  });

  it('persists an explicit collapsed preference across subsequent reads', () => {
    setDriversExpanded(false);
    expect(getDriversExpanded()).toBe(false);
    expect(getDriversExpanded()).toBe(false);
  });

  it('gracefully handles storage quota exceptions on setDriversExpanded', () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('Quota exceeded');
    });

    // Should not throw
    expect(() => setDriversExpanded(true)).not.toThrow();
  });

  describe('language pref', () => {
    it('returns null when unset', () => {
      expect(getLanguage()).toBeNull();
    });

    it('round-trips a set language', () => {
      setLanguage('es');
      expect(getLanguage()).toBe('es');
    });

    it('setLanguage swallows storage errors', () => {
      vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
        throw new Error('quota');
      });

      expect(() => setLanguage('fr')).not.toThrow();
    });
  });
});
