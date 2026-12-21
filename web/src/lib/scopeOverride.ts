// SPDX-License-Identifier: Apache-2.0

import { validateAndClampRange, type DateRange } from './format';
import type { AlertsWindowMeta } from '../types/results';

export interface ScopeOverrideState {
  readonly lossYears: readonly number[] | null;
  readonly alerts: DateRange | null;
}

export type ScopeSource = 'inherited' | 'overridden';

export interface EffectiveLossYearsScope {
  readonly years: readonly number[];
  readonly source: ScopeSource;
}

export interface EffectiveAlertsScope {
  readonly range: DateRange | null;
  readonly source: ScopeSource;
}

export interface LossYearsProvenance {
  readonly surface: 'web';
  readonly target: 'lossYears';
  readonly source: ScopeSource;
  readonly inherited: readonly number[];
  readonly effective: readonly number[];
  readonly isOverridden: boolean;
  readonly isEmpty: boolean;
}

export interface AlertsProvenance {
  readonly surface: 'web';
  readonly target: 'alerts';
  readonly source: ScopeSource;
  readonly inherited: DateRange | null;
  readonly effective: DateRange | null;
  readonly isOverridden: boolean;
  readonly isEmpty: boolean;
}

export type ScopeProvenance = LossYearsProvenance | AlertsProvenance;

export function initialScopeOverride(): ScopeOverrideState {
  return { lossYears: null, alerts: null };
}

export function normalizeLossYears(years: readonly number[]): number[] {
  const normalized = years
    .filter((year) => Number.isFinite(year) && Number.isInteger(year))
    .map((year) => Number(year));
  return [...new Set(normalized)].sort((a, b) => a - b);
}

function normalizeDateRange(range: DateRange | null): DateRange | null {
  if (!range) return null;
  return validateAndClampRange(range.start, range.end, null, null);
}

export function setLossYearsOverride(
  state: ScopeOverrideState,
  years: readonly number[],
  pool: readonly number[],
): ScopeOverrideState {
  const normalizedPool = normalizeLossYears(pool);
  const poolSet = new Set(normalizedPool);
  const normalizedYears = normalizeLossYears(years).filter((year) => poolSet.has(year));
  return { lossYears: normalizedYears, alerts: state.alerts };
}

export function revertLossYears(state: ScopeOverrideState): ScopeOverrideState {
  return { lossYears: null, alerts: state.alerts };
}

export function revertAll(state: ScopeOverrideState): ScopeOverrideState {
  void state;
  return initialScopeOverride();
}

export function isLossYearsOverridden(state: ScopeOverrideState): boolean {
  return state.lossYears !== null;
}

export function setAlertsOverride(
  state: ScopeOverrideState,
  range: DateRange,
  window: AlertsWindowMeta | null,
): ScopeOverrideState {
  const clamped = validateAndClampRange(range.start, range.end, window?.floor, window?.stamp);
  if (!clamped) return state;
  return { lossYears: state.lossYears, alerts: clamped };
}

export function revertAlerts(state: ScopeOverrideState): ScopeOverrideState {
  return { lossYears: state.lossYears, alerts: null };
}

export function isAlertsOverridden(state: ScopeOverrideState): boolean {
  return state.alerts !== null;
}

export function resolveEffectiveLossYears(
  state: ScopeOverrideState,
  inherited: readonly number[],
): EffectiveLossYearsScope {
  if (state.lossYears !== null) {
    return {
      years: normalizeLossYears(state.lossYears),
      source: 'overridden',
    };
  }

  return {
    years: normalizeLossYears(inherited),
    source: 'inherited',
  };
}

export function resolveEffectiveAlerts(
  state: ScopeOverrideState,
  inherited: DateRange | null,
): EffectiveAlertsScope {
  if (state.alerts !== null) {
    return {
      range: normalizeDateRange(state.alerts),
      source: 'overridden',
    };
  }

  return {
    range: normalizeDateRange(inherited),
    source: 'inherited',
  };
}

export function describeLossYearsScope(
  state: ScopeOverrideState,
  inherited: readonly number[],
): LossYearsProvenance {
  const resolved = resolveEffectiveLossYears(state, inherited);
  const normalizedInherited = normalizeLossYears(inherited);
  return {
    surface: 'web',
    target: 'lossYears',
    source: resolved.source,
    inherited: normalizedInherited,
    effective: resolved.years,
    isOverridden: resolved.source === 'overridden',
    isEmpty: resolved.years.length === 0,
  };
}

export function describeAlertsScope(
  state: ScopeOverrideState,
  inherited: DateRange | null,
): AlertsProvenance {
  const resolved = resolveEffectiveAlerts(state, inherited);
  const normalizedInherited = normalizeDateRange(inherited);
  return {
    surface: 'web',
    target: 'alerts',
    source: resolved.source,
    inherited: normalizedInherited,
    effective: resolved.range,
    isOverridden: resolved.source === 'overridden',
    isEmpty: resolved.range === null,
  };
}
