// SPDX-License-Identifier: Apache-2.0

// `dominant_driver_key === null` safety.
//
// `app/results/drivers.py::dominant_driver()` returns `dominant_driver_key: None` for
// both no-dominant-driver states: 'None detected' and 'Mixed (tie)'. The key alone
// therefore cannot tell those two states apart, and the accompanying flag is optional on
// the wire (`Post2020Row.is_tie?: boolean`, `LocationDetail.is_tie?: boolean`, and
// pydantic `LocationDetail.is_tie: bool | None = None`). A tie row whose flag is absent
// or null must not silently degrade to 'None detected', the i18n vocab lookup must never
// be handed a null key (`drivers.null.label`), and neither state may crash or blank the
// drivers surface in any locale. The vocab catalog is not touched by any of this.

import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../lib/i18n';
import {
  driverDescription,
  driverLabel,
  formatDominantDriver,
} from '../../lib/driverDisplay';
import LocationDetailDrawer from '../../components/LocationDetailDrawer';

vi.mock('../../api/endpoints', () => ({
  getLocationDetail: vi.fn(),
  updateLocation: vi.fn(),
  getLocationExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  getCaptureReadinessConfig: vi.fn(() => Promise.reject(new Error('unmocked getCaptureReadinessConfig'))),
}));

import { getLocationDetail } from '../../api/endpoints';

const tFor = (lng: string) =>
  i18n.getFixedT(lng, 'common') as unknown as (key: string, options?: any) => any;

const LOCALES = ['en', 'es', 'pt', 'fr', 'id'] as const;

/** The exact backend payload for the two key-is-null states (drivers.py). */
const NONE_DETECTED = {
  dominant_driver: 'None detected',
  dominant_driver_key: null,
  dominant_share: null,
  is_mixed: false,
  is_none: true,
  is_tie: false,
};
const TIE = {
  dominant_driver: 'Mixed (tie)',
  dominant_driver_key: null,
  dominant_share: 0.5,
  is_mixed: true,
  is_none: false,
  is_tie: true,
};

describe('the two key-is-null states stay distinguishable', () => {
  const t = tFor('en');

  it('renders the tie state when `is_tie` is absent from the payload (wire-optional)', () => {
    const { is_tie: _omitted, ...tieWithoutFlag } = TIE;
    expect(formatDominantDriver(t, tieWithoutFlag)).toBe('Mixed (tie)');
  });

  it('renders the tie state when `is_tie` arrives null (pydantic bool | None)', () => {
    expect(formatDominantDriver(t, { ...TIE, is_tie: null } as any)).toBe('Mixed (tie)');
  });

  it('renders the tie state when NEITHER flag survives, from dominant_share alone', () => {
    // drivers.py invariant: dominant_share is None only for 'None detected'; for a tie
    // it carries the top share. That is the last-resort discriminator.
    expect(
      formatDominantDriver(t, {
        dominant_driver: 'Mixed (tie)',
        dominant_driver_key: null,
        dominant_share: 0.5,
      }),
    ).toBe('Mixed (tie)');
  });

  it('still renders none-detected for the genuine no-dominant-driver row (regression)', () => {
    expect(formatDominantDriver(t, NONE_DETECTED)).toBe('None detected');
    const { is_none: _o1, is_tie: _o2, ...bare } = NONE_DETECTED;
    expect(formatDominantDriver(t, bare)).toBe('None detected');
  });

  it('composes a non-empty localized line for both states in every locale', () => {
    for (const lng of LOCALES) {
      for (const row of [NONE_DETECTED, TIE]) {
        const line = formatDominantDriver(tFor(lng), row);
        expect(typeof line).toBe('string');
        expect(line).toBeTruthy();
        expect(line).not.toContain('drivers.dominant');
        expect(line).not.toContain('null');
        expect(line).not.toContain('undefined');
      }
    }
  });
});

describe('the vocab lookup never receives a null key', () => {
  it('driverLabel returns a string (never null) and never builds `drivers.null.label`', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seen: string[] = [];
    const spyT = ((key: string, opts?: any) => {
      seen.push(key);
      return opts?.defaultValue ?? '';
    }) as any;

    for (const bad of [null, undefined, '']) {
      const label = driverLabel(spyT, bad as any, {});
      expect(typeof label).toBe('string');
      expect(label).toBe('');
      expect(() => driverDescription(spyT, bad as any)).not.toThrow();
    }
    expect(seen.some(k => /^drivers\.(null|undefined|)\./.test(k))).toBe(false);
    warn.mockRestore();
  });

  it('formatDominantDriver never throws on a hostile row', () => {
    const t = tFor('en');
    const hostile = [
      { dominant_driver: 'x', dominant_driver_key: null },
      { dominant_driver: 'x', dominant_driver_key: undefined },
      { dominant_driver: 'x', dominant_driver_key: '' },
      { dominant_driver: 'x', dominant_driver_key: null, dominant_share: null, is_mixed: true },
    ];
    for (const row of hostile) {
      expect(() => formatDominantDriver(t, row as any)).not.toThrow();
      expect(typeof formatDominantDriver(t, row as any)).toBe('string');
    }
  });
});

describe('the drivers surface renders both states without crashing', () => {
  const baseDetail = {
    location_id: 10,
    name: 'Loc 10',
    total_area_ha: 100,
    centroid_lat: null,
    centroid_lon: null,
    loss_by_year_sbtn: {},
    loss_by_year_jrc: {},
    post2020_wire_state: 'Complete',
    drivers: {},
    alert_area_ha: null,
    sbtn_alert_area_ha: null,
    jrc_alert_area_ha: null,
    window_start: null,
    window_end: null,
  };

  const renderDrawer = async () => {
    render(
      <LocationDetailDrawer listId="list-1" locationId={10} isOpen={true} onClose={() => {}} />,
    );
    return screen.findByText('Dominant driver:');
  };

  it('a tie row WITHOUT the is_tie flag renders the tie line, not "None detected"', async () => {
    vi.resetAllMocks();
    const { is_tie: _omitted, ...tieWithoutFlag } = TIE;
    vi.mocked(getLocationDetail).mockResolvedValue({
      ...baseDetail,
      ...tieWithoutFlag,
    } as any);

    const heading = await renderDrawer();
    const line = heading.parentElement?.textContent ?? '';
    expect(line).toContain('Mixed (tie)');
    expect(line).not.toContain('None detected');
  });

  it('a genuine no-dominant-driver row renders the none-detected line', async () => {
    vi.resetAllMocks();
    vi.mocked(getLocationDetail).mockResolvedValue({
      ...baseDetail,
      ...NONE_DETECTED,
    } as any);

    const heading = await renderDrawer();
    expect(heading.parentElement?.textContent ?? '').toContain('None detected');
  });
});
