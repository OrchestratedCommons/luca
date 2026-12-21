// SPDX-License-Identifier: Apache-2.0
//
// The three-value granularity axis, the as-of clamp, the window floor and the `[Year]`
// attribution substitution, each with a control that proves the guard can fail.
//
// None of these cases would be caught by a typechecker or a build: in each, the code runs,
// returns something plausible, and is wrong.
import { describe, expect, it } from 'vitest';

import { attributionWithYear, defaultDatesWindow, providerMinDate } from './basemaps';
import {
  applyPeriodChange,
  asOfInRange,
  clampAsOf,
  DAY_PROVIDER_MIN_DATE,
  effectiveAsOf,
  periodForGranularity,
} from './temporalGranularity';

const PERIODS = { year: '2021', ym: '2023-04', asOf: '2026-09-11' };

describe('periodForGranularity — the three-value axis', () => {
  it('year reads the year', () => {
    expect(periodForGranularity('year', PERIODS)).toBe('2021');
  });

  it('month reads the ym', () => {
    expect(periodForGranularity('month', PERIODS)).toBe('2023-04');
  });

  // Every two-way `year ? a : b` ternary sends `day` into the ym arm, where the value is null by
  // construction, so the gate would silently refuse the one provider whose date had just been
  // plumbed through.
  it('day reads the as-of date — NOT the ym', () => {
    expect(periodForGranularity('day', PERIODS)).toBe('2026-09-11');
    expect(periodForGranularity('day', PERIODS)).not.toBe(PERIODS.ym);
  });

  it('RED control: a two-way implementation would return the ym for day', () => {
    const twoWay = (g: string) => (g === 'year' ? PERIODS.year : PERIODS.ym);
    expect(twoWay('day')).toBe('2023-04');
    expect(periodForGranularity('day', PERIODS)).not.toBe(twoWay('day'));
  });
});

describe('applyPeriodChange — the dispatch', () => {
  const spy = () => {
    const calls: Array<[string, string]> = [];
    return {
      calls,
      setters: {
        setYear: (v: string) => calls.push(['year', v]),
        setYm: (v: string) => calls.push(['ym', v]),
        setAsOf: (v: string) => calls.push(['asOf', v]),
      },
    };
  };

  it('routes each granularity to its own setter', () => {
    const a = spy();
    applyPeriodChange('year', '2020', a.setters);
    applyPeriodChange('month', '2020-03', a.setters);
    applyPeriodChange('day', '2020-03-04', a.setters);
    expect(a.calls).toEqual([
      ['year', '2020'],
      ['ym', '2020-03'],
      ['asOf', '2020-03-04'],
    ]);
  });

  // An empty value resolves to `?dates=`, which is the 400 that left the map grey.
  it('an empty day value is ignored — the last good date stands', () => {
    const a = spy();
    applyPeriodChange('day', '', a.setters);
    expect(a.calls).toEqual([]);
  });

  // The dispatch deliberately does not clamp. Clamping here would break keyboard entry:
  // retyping a year fires a complete change per keystroke, because the other segments are
  // already filled: ["2026-02-11", "", "2026-02-02", "0006-02-02"]. Clamping each of those
  // rewrites the controlled input under the user's cursor.
  //
  // The invariant is not "no impossible value may be held" but "no impossible window is
  // ever sent". State holds what was typed; the request holds what is valid.
  it('an out-of-range day value is PASSED THROUGH — the clamp is not on the keystroke path', () => {
    const a = spy();
    applyPeriodChange('day', '1066-10-14', a.setters);
    expect(a.calls).toEqual([['asOf', '1066-10-14']]);
  });
});

describe('asOfInRange / effectiveAsOf — the clamp moved to composition time', () => {
  const MIN = '2015-06-23';
  const MAX = '2026-09-11';

  it('range membership is inclusive at both ends, matching the server', () => {
    expect(asOfInRange(MIN, MIN, MAX)).toBe(true);
    expect(asOfInRange(MAX, MIN, MAX)).toBe(true);
    expect(asOfInRange('2020-01-01', MIN, MAX)).toBe(true);
    expect(asOfInRange('2015-06-22', MIN, MAX)).toBe(false);
    expect(asOfInRange('2026-09-12', MIN, MAX)).toBe(false);
    expect(asOfInRange('', MIN, MAX)).toBe(false);
    expect(asOfInRange(null, MIN, MAX)).toBe(false);
  });

  it('an in-range value is used as-is', () => {
    expect(effectiveAsOf('2020-05-05', '2019-01-01', MIN, MAX)).toBe('2020-05-05');
  });

  // Last-good, not clamped, and the difference is visible on screen. Clamping a half-typed
  // year to the floor would request 2015 imagery on the way to 2026, a flash of the wrong
  // answer plus a burst of upstream requests. Last-good means the map keeps showing what it was
  // showing until the user finishes typing.
  it('an out-of-range or partial value falls back to the LAST GOOD value, not to the floor', () => {
    expect(effectiveAsOf('0006-02-02', '2026-09-11', MIN, MAX)).toBe('2026-09-11');
    expect(effectiveAsOf('', '2026-09-11', MIN, MAX)).toBe('2026-09-11');
    expect(effectiveAsOf('2099-12-31', '2026-09-11', MIN, MAX)).toBe('2026-09-11');
  });

  // A value that was valid is not necessarily still valid. `lastGood` is accepted under
  // whatever floor was in force when it was stored, and the floor can move under it: the
  // layer switches to a provider with a later floor, or /capabilities loads after the
  // first render. Returning it unchecked would let `defaultDatesWindow` clamp the window start
  // up to the new floor while the end stayed below it: an inverted window, and a 400
  // 'start must be <= end'.
  it('a remembered value that the CURRENT floor no longer admits is NOT returned', () => {
    // valid under the old floor of 2015-06-23, invalid once the floor moves to 2020-01-01
    expect(effectiveAsOf('bad', '2016-03-03', '2020-01-01', MAX)).not.toBe('2016-03-03');
  });

  it('and the value it falls back to is itself IN RANGE — never an inverted window', () => {
    const out = effectiveAsOf('bad', '2016-03-03', '2020-01-01', MAX);
    expect(asOfInRange(out, '2020-01-01', MAX)).toBe(true);
  });

  it('RED control: returning lastGood unchecked would have produced an out-of-range value', () => {
    // the old implementation, verbatim
    const old = (raw: string, lastGood: string, min: string, max: string) =>
      asOfInRange(raw, min, max) ? raw : lastGood;
    expect(old('bad', '2016-03-03', '2020-01-01', MAX)).toBe('2016-03-03');
    expect(asOfInRange(old('bad', '2016-03-03', '2020-01-01', MAX), '2020-01-01', MAX)).toBe(false);
  });

  it('RED control: a clamping implementation would return the FLOOR for a half-typed year', () => {
    expect(clampAsOf('0006-02-02', MIN, MAX)).toBe(MIN);
    expect(effectiveAsOf('0006-02-02', '2026-09-11', MIN, MAX)).not.toBe(MIN);
  });

  // The whole measured keystroke sequence, replayed. The request value must never leave the
  // last good date until a complete in-range date arrives.
  it('replaying the MEASURED keystroke sequence never moves the request off the last good date', () => {
    let lastGood = '2026-09-11';
    const requested: string[] = [];
    for (const raw of ['2026-02-11', '', '2026-02-02', '0006-02-02']) {
      const eff = effectiveAsOf(raw, lastGood, MIN, MAX);
      if (asOfInRange(raw, MIN, MAX)) lastGood = raw;
      requested.push(eff);
    }
    expect(requested).toEqual(['2026-02-11', '2026-02-11', '2026-02-02', '2026-02-02']);
    for (const r of requested) {
      expect(asOfInRange(r, MIN, MAX)).toBe(true);
    }
  });
});

describe('providerMinDate — the floor is the SERVER\'s', () => {
  const cfg = (temporal_min_date?: string | null) =>
    ({
      providers: [
        {
          id: 'cdse',
          label: 'S2',
          auth: 'key',
          temporal: true,
          scope: 'all',
          configured: true,
          temporal_min_date,
        },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    }) as never;

  it('uses the served floor when the server declares one', () => {
    expect(providerMinDate('cdse', cfg('2020-01-01'))).toBe('2020-01-01');
  });

  // An operator moves the config, and the client follows. A hardcoded client copy would go
  // on composing windows the server refuses (400, grey map, no error) after a config edit.
  it('a MOVED server floor moves the client floor with it', () => {
    const moved = providerMinDate('cdse', cfg('2020-01-01'));
    expect(moved).not.toBe(DAY_PROVIDER_MIN_DATE);
    expect(defaultDatesWindow(new Date('2020-01-10T00:00:00Z'), 28, moved)).toBe(
      '2020-01-01/2020-01-10',
    );
  });

  it('falls back to the constant only when the server declares nothing', () => {
    expect(providerMinDate('cdse', cfg(null))).toBe(DAY_PROVIDER_MIN_DATE);
    expect(providerMinDate('cdse', cfg(undefined))).toBe(DAY_PROVIDER_MIN_DATE);
    expect(providerMinDate('cdse', cfg('   '))).toBe(DAY_PROVIDER_MIN_DATE);
  });
});

describe('clampAsOf', () => {
  it('passes an in-range date through untouched', () => {
    expect(clampAsOf('2020-01-01', '2015-06-23', '2026-09-11')).toBe('2020-01-01');
  });

  it('clamps below first light up, and beyond today down', () => {
    expect(clampAsOf('1999-01-01', '2015-06-23', '2026-09-11')).toBe('2015-06-23');
    expect(clampAsOf('2099-12-31', '2015-06-23', '2026-09-11')).toBe('2026-09-11');
  });

  it('the boundaries themselves are IN range (inclusive, matching the server)', () => {
    expect(clampAsOf('2015-06-23', '2015-06-23', '2026-09-11')).toBe('2015-06-23');
    expect(clampAsOf('2026-09-11', '2015-06-23', '2026-09-11')).toBe('2026-09-11');
  });
});

describe('defaultDatesWindow — the floor the lookback could cross', () => {
  it('an ordinary as-of date yields a 28-day closed window', () => {
    expect(defaultDatesWindow(new Date('2026-09-11T00:00:00Z'))).toBe('2026-08-14/2026-09-11');
  });

  // Clamping `asOf` is not enough: a perfectly legal as-of date in the first 28 days after
  // first light produces a window whose start is before it. The input floor looks correct; it
  // is the lookback, not the input, that crosses the line.
  it('a window straddling first light has its START clamped, not its end', () => {
    const w = defaultDatesWindow(new Date('2015-06-25T00:00:00Z'));
    expect(w).toBe(DAY_PROVIDER_MIN_DATE + '/2015-06-25');
    expect(w.split('/')[0] >= DAY_PROVIDER_MIN_DATE).toBe(true);
  });

  it('RED control: an unclamped lookback would fall below the floor', () => {
    const end = new Date('2015-06-25T00:00:00Z');
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - 28);
    expect(start.toISOString().slice(0, 10) < DAY_PROVIDER_MIN_DATE).toBe(true);
  });

  it('first light itself yields a degenerate but LEGAL window, never a refused one', () => {
    expect(defaultDatesWindow(new Date(DAY_PROVIDER_MIN_DATE + 'T00:00:00Z'))).toBe(
      DAY_PROVIDER_MIN_DATE + '/' + DAY_PROVIDER_MIN_DATE,
    );
  });
});

describe('attributionWithYear — the placeholder that reached the screen', () => {
  const TPL = 'Contains modified Copernicus Sentinel data [Year]';

  it('substitutes the year from a dates RANGE', () => {
    expect(attributionWithYear(TPL, '2026-08-14/2026-09-11')).toBe(
      'Contains modified Copernicus Sentinel data 2026',
    );
  });

  // The year comes from the end of the window, not the start, and this is a real
  // attribution error rather than an edge case. The provider resolves with PRIORITY=mostRecent,
  // so the imagery is the latest acquisition inside the window. A 28-day window ending in early
  // January starts in the previous year, so taking the leading characters names the year the
  // imagery is least likely to be from, confidently and legibly wrong for one month in twelve.
  it('a window crossing New Year is attributed to the END year', () => {
    expect(attributionWithYear(TPL, '2025-12-20/2026-01-17')).toBe(
      'Contains modified Copernicus Sentinel data 2026',
    );
  });

  it('RED control: a start-of-range implementation would name the previous year', () => {
    const startOfRange = '2025-12-20/2026-01-17'.slice(0, 4);
    expect(startOfRange).toBe('2025');
    expect(attributionWithYear(TPL, '2025-12-20/2026-01-17')).not.toContain('2025');
  });

  it('substitutes from a year, a ym and a single date alike', () => {
    expect(attributionWithYear(TPL, '2021')).toContain('2021');
    expect(attributionWithYear(TPL, '2023-04')).toContain('2023');
    expect(attributionWithYear(TPL, '2019-07-02')).toContain('2019');
  });

  it('falls back to the current year when no period is picked', () => {
    const out = attributionWithYear(TPL, undefined);
    expect(out).toBe(
      'Contains modified Copernicus Sentinel data ' + String(new Date().getUTCFullYear()),
    );
  });

  // The property that matters: the bracket must never survive to a screen.
  it('NO input leaves the placeholder in the output', () => {
    const inputs: Array<string | null | undefined> = [
      undefined,
      null,
      '',
      'not-a-date',
      '2020',
      '2020-05',
      '2020-05-06/2020-06-03',
    ];
    for (const p of inputs) {
      expect(attributionWithYear(TPL, p)).not.toContain('[Year]');
    }
  });

  it('leaves an attribution without the placeholder exactly as it is', () => {
    expect(attributionWithYear('© OpenStreetMap contributors', '2021')).toBe(
      '© OpenStreetMap contributors',
    );
  });
});
