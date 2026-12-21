// SPDX-License-Identifier: Apache-2.0

/**
 * Which PDF reports a location offers and what each one is: one integrated report across every available analytic
 * group, or a standalone report per group. The decisions live here; the button and the menu only call them.
 */

import type { MapGroupId } from './mapGroups';

/** A report the user can ask for: everything available, or one group alone. */
export type ReportChoice = 'integrated' | MapGroupId;

export interface ReportAvailabilityInput {
  /** Post-2020 is in scope for the list (the report's base). */
  pdfInScope: boolean;
  /** The list has the emissions factors analysis. */
  hasEf: boolean;
  /** `useMeta()?.ef_lookback`: the EF map exists only when the server published it. */
  efLookbackMeta: unknown;
  /** The location's fetched EF years (`null` = not fetched / failed). */
  efYears: readonly unknown[] | null | undefined;
  /** Post-2020 is not measured but the EF map is mounted on a finished EF analysis: the report is the EF group alone. */
  efReportOnly?: boolean;
}

/** The groups a report can carry for this location, in report order. EF needs the map, so it needs the meta. */
export function availableReportGroups(i: ReportAvailabilityInput): MapGroupId[] {
  if (i.efReportOnly && i.hasEf && i.efLookbackMeta != null && i.efYears != null && i.efYears.length > 0) return ['ef'];
  if (!i.pdfInScope) return [];
  const groups: MapGroupId[] = ['post2020_alerts'];
  if (i.hasEf && i.efLookbackMeta != null && i.efYears != null && i.efYears.length > 0) groups.push('ef');
  return groups;
}

/** The report is the EF group alone (a single button, never a menu). */
export function isEfOnlyReport(groups: readonly MapGroupId[]): boolean {
  return groups.length === 1 && groups[0] === 'ef';
}

/** The menu's entries, in menu order (the integrated report first): empty for one group (today's single button). */
export function reportChoices(groups: readonly MapGroupId[]): ReportChoice[] {
  return groups.length < 2 ? [] : ['integrated', ...groups];
}

/** The groups a choice carries, in report order. */
export function reportGroupsFor(choice: ReportChoice, available: readonly MapGroupId[]): MapGroupId[] {
  return choice === 'integrated' ? [...available] : [choice];
}

/** The download name: the integrated one is today's name; a standalone report adds its group. */
export function reportFilename(choice: ReportChoice, locationId: number): string {
  if (choice === 'integrated') return `location-${locationId}-report.pdf`;
  return `location-${locationId}-${choice === 'ef' ? 'ef' : 'post2020-alerts'}-report.pdf`;
}
