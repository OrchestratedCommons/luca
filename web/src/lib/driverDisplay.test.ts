// SPDX-License-Identifier: Apache-2.0

// Composition of all four dominant-driver forms, and percentage fidelity.
// The pct golden table below was produced by the backend expression
// `round(share * 100)` (Python, banker's rounding); see app/results/drivers.py.

import { describe, expect, it, vi } from 'vitest';
import i18n from './i18n';
import { DRIVER_KEYS } from './drivers';
import {
  analysisTagLabel,
  driverLabel,
  driverLabelMap,
  driversResearchValidationPending,
  enumLabel,
  formatDominantDriver,
  roundLikePython,
} from './driverDisplay';

const tFor = (lng: string) => i18n.getFixedT(lng, 'common') as unknown as
  (key: string, options?: any) => any;

// share -> Python round(share*100). Half-way cases are the interesting ones: JS
// Math.round() would return 13, 61, 78, 25, 26 for four of these and drift the UI
// away from the backend-composed string.
const PY_ROUND_GOLDEN: Array<{ share: number; pct: number }> = [
  { share: 0.6, pct: 60 },
  { share: 0.5, pct: 50 },
  { share: 0.125, pct: 12 },
  { share: 0.135, pct: 14 },
  { share: 0.605, pct: 60 },
  { share: 0.615, pct: 62 },
  { share: 0.775, pct: 78 },
  { share: 1.0, pct: 100 },
  { share: 0.3333333333, pct: 33 },
  { share: 0.4999999, pct: 50 },
  { share: 0.005, pct: 0 },
  { share: 0.015, pct: 2 },
  { share: 0.025, pct: 2 },
  { share: 0.245, pct: 24 },
  { share: 0.255, pct: 26 },
];

describe('roundLikePython — reproduces the backend round(share*100)', () => {
  it.each(PY_ROUND_GOLDEN)('share $share -> $pct%', ({ share, pct }) => {
    expect(roundLikePython(share * 100)).toBe(pct);
  });

  it('differs from Math.round exactly on the half-to-even cases (negative control)', () => {
    const divergent = PY_ROUND_GOLDEN.filter(
      ({ share, pct }) => Math.round(share * 100) !== pct,
    );
    // If this ever hits zero the golden table has lost its half-way cases and the
    // rounding assertion above would pass with a plain Math.round implementation.
    expect(divergent.length).toBeGreaterThan(0);
  });
});

describe('formatDominantDriver — all four composed forms', () => {
  const t = tFor('en');

  it('returns null when the row carries no dominant_driver at all', () => {
    expect(formatDominantDriver(t, { dominant_driver: null })).toBeNull();
    expect(formatDominantDriver(t, undefined)).toBeNull();
  });

  it('noneDetected — key is null and it is not a tie', () => {
    expect(
      formatDominantDriver(t, {
        dominant_driver: 'None detected',
        dominant_driver_key: null,
        dominant_share: null,
        is_mixed: false,
        is_tie: false,
      }),
    ).toBe('None detected');
  });

  it('mixedTie — is_tie wins over everything else', () => {
    expect(
      formatDominantDriver(t, {
        dominant_driver: 'Mixed (tie)',
        dominant_driver_key: null,
        dominant_share: 0.5,
        is_mixed: true,
        is_tie: true,
      }),
    ).toBe('Mixed (tie)');
  });

  it('single — label + pct', () => {
    expect(
      formatDominantDriver(t, {
        dominant_driver: 'Permanent agriculture · 60%',
        dominant_driver_key: 'perm_agric',
        dominant_share: 0.6,
        is_mixed: false,
        is_tie: false,
      }),
    ).toBe('Permanent agriculture · 60%');
  });

  it('mixedTop — label + pct', () => {
    expect(
      formatDominantDriver(t, {
        dominant_driver: 'Mixed · top: Permanent agriculture 40%',
        dominant_driver_key: 'perm_agric',
        dominant_share: 0.4,
        is_mixed: true,
        is_tie: false,
      }),
    ).toBe('Mixed · top: Permanent agriculture 40%');
  });

  it('composes in the active language, not English (es)', () => {
    const composed = formatDominantDriver(tFor('es'), {
      dominant_driver: 'Permanent agriculture · 60%',
      dominant_driver_key: 'perm_agric',
      dominant_share: 0.6,
      is_mixed: false,
      is_tie: false,
    });
    expect(composed).toBe('Agricultura permanente · 60%');
    expect(composed).not.toContain('Permanent agriculture');
  });

  it('the displayed pct matches the backend-composed pct for every golden share', () => {
    for (const { share, pct } of PY_ROUND_GOLDEN) {
      expect(
        formatDominantDriver(t, {
          dominant_driver: 'x',
          dominant_driver_key: 'logging',
          dominant_share: share,
          is_mixed: false,
          is_tie: false,
        }),
      ).toBe(`Logging · ${pct}%`);
    }
  });
});

describe('driverLabel / driverLabelMap — catalog first, /api/meta as non-display fallback', () => {
  it('resolves every driver key from the catalog in every locale', () => {
    for (const lng of ['en', 'es', 'pt', 'fr', 'id']) {
      const map = driverLabelMap(tFor(lng));
      expect(Object.keys(map)).toEqual([...DRIVER_KEYS]);
      for (const key of DRIVER_KEYS) {
        expect(map[key]).toBeTruthy();
        expect(map[key]).not.toBe(key);
      }
    }
  });

  it('falls back to the /api/meta label and warns when the catalog key is missing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const emptyT = ((_key: string, opts?: any) => opts?.defaultValue ?? '') as any;
    expect(driverLabel(emptyT, 'logging', { logging: 'API Logging' })).toBe('API Logging');
    expect(driverLabel(emptyT, 'logging', {})).toBe('logging');
    warn.mockRestore();
  });
});

describe('analysisTagLabel / enumLabel', () => {
  it('localizes the two analysis tags', () => {
    expect(analysisTagLabel(tFor('en'), 'post2020')).toBe('POST-2020');
    expect(analysisTagLabel(tFor('en'), 'alerts')).toBe('ALERTS');
    expect(analysisTagLabel(tFor('fr'), 'alerts')).toBe('ALERTES');
  });

  it('renders an unknown tag verbatim rather than blank', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(analysisTagLabel(tFor('en'), 'not_a_tag')).toBe('not_a_tag');
    warn.mockRestore();
  });

  it('localizes the class-(c) enum values', () => {
    expect(enumLabel(tFor('en'), 'phase', 'parse')).toBe('Parse');
    expect(enumLabel(tFor('en'), 'status', 'error')).toBe('Error');
    expect(enumLabel(tFor('fr'), 'status', 'error')).toBe('Erreur');
    expect(enumLabel(tFor('en'), 'providerStatus', 'configured')).toBe('Configured');
  });
});

describe('driversResearchValidationPending — derived from _meta.controlledVocab', () => {
  it('is true for the MT locales and false for en', () => {
    for (const lng of ['es', 'pt', 'fr', 'id']) {
      expect(driversResearchValidationPending(i18n, lng)).toBe(true);
    }
    expect(driversResearchValidationPending(i18n, 'en')).toBe(false);
  });
});
