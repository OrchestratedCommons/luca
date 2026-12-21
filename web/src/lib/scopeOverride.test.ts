// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  describeAlertsScope,
  describeLossYearsScope,
  initialScopeOverride,
  isAlertsOverridden,
  isLossYearsOverridden,
  normalizeLossYears,
  resolveEffectiveAlerts,
  resolveEffectiveLossYears,
  revertAlerts,
  revertAll,
  revertLossYears,
  setAlertsOverride,
  setLossYearsOverride,
} from './scopeOverride';

describe('scopeOverride', () => {
  it('defaults to inherited scope and normalizes inherited years', () => {
    const initial = initialScopeOverride();
    expect(initial).toEqual({ lossYears: null, alerts: null });

    const resolved = resolveEffectiveLossYears(initial, [2024, 2022, 2022, 2023]);
    expect(resolved).toEqual({ years: [2022, 2023, 2024], source: 'inherited' });
    expect(isLossYearsOverridden(initial)).toBe(false);
  });

  it('overrides, reverts, and revertAll round-trip', () => {
    const state = setLossYearsOverride(initialScopeOverride(), [2023, 2021, 2021], [2021, 2022, 2023]);
    expect(state).toEqual({ lossYears: [2021, 2023], alerts: null });

    const effective = resolveEffectiveLossYears(state, [2020, 2021]);
    expect(effective).toEqual({ years: [2021, 2023], source: 'overridden' });
    expect(isLossYearsOverridden(state)).toBe(true);

    const reverted = revertLossYears(state);
    expect(reverted).toEqual({ lossYears: null, alerts: null });
    expect(revertLossYears(reverted)).toEqual({ lossYears: null, alerts: null });
    expect(revertAll(state)).toEqual(initialScopeOverride());
    expect(revertAll(initialScopeOverride())).toEqual(initialScopeOverride());
  });

  it('normalizes loss years and never mutates the input array', () => {
    const input = [2023, Number.POSITIVE_INFINITY, 2022, 2022, Number.NaN, 2021.9, 2021];
    const copy = [...input];
    expect(normalizeLossYears(input)).toEqual([2021, 2022, 2023]);
    expect(input).toEqual(copy);
  });

  it('keeps explicit empty override distinct from inherited state', () => {
    const state = setLossYearsOverride(initialScopeOverride(), [], [2021, 2022]);
    const described = describeLossYearsScope(state, [2021, 2022]);
    expect(described.source).toBe('overridden');
    expect(described.effective).toEqual([]);
    expect(described.isEmpty).toBe(true);
    expect(state).not.toEqual(initialScopeOverride());
  });

  it('drops out-of-pool years when setting override', () => {
    const state = setLossYearsOverride(initialScopeOverride(), [2020, 2021, 2024], [2021, 2022, 2023]);
    expect(state).toEqual({ lossYears: [2021], alerts: null });
  });

  it('returns fresh arrays and never mutates inherited input', () => {
    const inherited = [2024, 2025, 2025];
    const state = setLossYearsOverride(initialScopeOverride(), [2025], [2024, 2025]);

    const first = resolveEffectiveLossYears(state, inherited);
    (first.years as number[]).push(9999);

    const second = resolveEffectiveLossYears(state, inherited);
    expect(second).toEqual({ years: [2025], source: 'overridden' });
    expect(inherited).toEqual([2024, 2025, 2025]);
  });

  it('describes provenance with exactly the expected keys and a single derivation path', () => {
    const state = setLossYearsOverride(initialScopeOverride(), [2022], [2022, 2023]);
    const described = describeLossYearsScope(state, [2020, 2021]);

    expect(Object.keys(described).sort()).toEqual([
      'effective',
      'inherited',
      'isEmpty',
      'isOverridden',
      'source',
      'surface',
      'target',
    ]);
    expect(described).toEqual({
      surface: 'web',
      target: 'lossYears',
      source: 'overridden',
      inherited: [2020, 2021],
      effective: [2022],
      isOverridden: true,
      isEmpty: false,
    });
  });

  it('is deterministic for identical inputs', () => {
    const state = setLossYearsOverride(initialScopeOverride(), [2021, 2023], [2021, 2022, 2023]);
    const inherited = [2020, 2020, 2021];

    const a = describeLossYearsScope(state, inherited);
    const b = describeLossYearsScope(state, inherited);

    expect(a).toEqual(b);
  });

  it('alerts override clamps to window bounds and keeps prior state on invalid ranges', () => {
    const window = {
      start_date: '2024-01-01',
      start_mode: 'auto',
      end_date: '2024-01-31',
      end_mode: 'auto',
      floor: '2024-01-05',
      stamp: '2024-01-20',
    };

    const clamped = setAlertsOverride(
      initialScopeOverride(),
      { start: '2024-01-01', end: '2024-01-31' },
      window,
    );
    expect(clamped.alerts).toEqual({ start: '2024-01-05', end: '2024-01-20' });
    expect(isAlertsOverridden(clamped)).toBe(true);

    const invalid = setAlertsOverride(
      clamped,
      { start: '2024-02-10', end: '2024-02-01' },
      window,
    );
    expect(invalid).toBe(clamped);
  });

  it('alerts resolution uses inherited or overridden source and preserves null-safe behavior', () => {
    const initial = initialScopeOverride();

    const inheritedInvalid = resolveEffectiveAlerts(initial, { start: '', end: '2024-04-01' });
    expect(inheritedInvalid).toEqual({ range: null, source: 'inherited' });

    const overridden = setAlertsOverride(initial, { start: '2024-03-01', end: '2024-03-10' }, null);
    const effective = resolveEffectiveAlerts(overridden, { start: '2024-01-01', end: '2024-01-31' });
    expect(effective).toEqual({
      range: { start: '2024-03-01', end: '2024-03-10' },
      source: 'overridden',
    });

    const described = describeAlertsScope(overridden, { start: '2024-01-01', end: '2024-01-31' });
    expect(described).toEqual({
      surface: 'web',
      target: 'alerts',
      source: 'overridden',
      inherited: { start: '2024-01-01', end: '2024-01-31' },
      effective: { start: '2024-03-01', end: '2024-03-10' },
      isOverridden: true,
      isEmpty: false,
    });
  });

  it('preserves alert scope across loss-years updates and preserves loss-years on alert revert', () => {
    const withAlerts = setAlertsOverride(
      initialScopeOverride(),
      { start: '2024-01-10', end: '2024-01-12' },
      null,
    );

    const withBoth = setLossYearsOverride(withAlerts, [2021], [2021, 2022]);
    expect(withBoth).toEqual({
      lossYears: [2021],
      alerts: { start: '2024-01-10', end: '2024-01-12' },
    });

    const revertedLossOnly = revertLossYears(withBoth);
    expect(revertedLossOnly).toEqual({
      lossYears: null,
      alerts: { start: '2024-01-10', end: '2024-01-12' },
    });

    const revertedAlertsOnly = revertAlerts(withBoth);
    expect(revertedAlertsOnly).toEqual({ lossYears: [2021], alerts: null });

    expect(revertAll(withBoth)).toEqual({ lossYears: null, alerts: null });
  });

  it('is a pure module with no react/date/random/lossConfig coupling', () => {
    const src = readFileSync(resolve(__dirname, './scopeOverride.ts'), 'utf-8');
    expect(src).not.toMatch(/from ['"]react['"]/);
    expect(src).not.toContain('Math.random');
    expect(src).not.toContain('new Date(');
    expect(src).not.toContain('lossConfig');
  });
});
