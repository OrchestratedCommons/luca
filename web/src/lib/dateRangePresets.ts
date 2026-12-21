// SPDX-License-Identifier: Apache-2.0

import type { AlertsWindowMeta } from '../types/results';
import { validateAndClampRange, type DateRange } from './format';

export type AlertsPresetKey = 'post_tcl' | 'ytd';

export function getPostTclRange(window: AlertsWindowMeta): DateRange | null {
  if (!window.floor || !window.stamp) return null;
  return validateAndClampRange(window.floor, window.stamp, window.floor, window.stamp);
}

/**
 * The window a surface SEEDS with and caps its calendar at: the window's resolved end (`end_date`, the
 * operator's override on top), never the raw stored `stamp`. The alerts tab's chip already shows
 * `start_date`/`end_date`, so the map seeding from `floor`/`stamp` made the two disagree whenever the
 * resolution moved the end (a configured override, or a store/publisher end newer than the stored stamp).
 * `floor`/`stamp` remain the bounds a range is clamped to, so a day the run did not compute is still refused.
 */
export function getWindowRange(window: AlertsWindowMeta): DateRange | null {
  const start = window.start_date ?? window.floor;
  const end = window.end_date ?? window.stamp;
  if (!start || !end) return null;
  const floor = window.floor ?? start;
  const stamp = window.stamp ?? end;
  return validateAndClampRange(start, end, floor, stamp);
}

/** The window's end a calendar's `max` reads: the resolved end, falling back to the stored stamp. */
export function windowEnd(window: AlertsWindowMeta | null | undefined): string | undefined {
  return window?.end_date ?? window?.stamp ?? undefined;
}

export function getYtdRange(window: AlertsWindowMeta, now: Date = new Date()): DateRange | null {
  if (!window.floor || !window.stamp) return null;
  const year = now.getFullYear();
  const jan1 = `${year}-01-01`;
  return validateAndClampRange(jan1, window.stamp, window.floor, window.stamp);
}

export function getPresetRange(
  key: AlertsPresetKey,
  window: AlertsWindowMeta,
  now: Date = new Date(),
): DateRange | null {
  if (key === 'post_tcl') return getPostTclRange(window);
  return getYtdRange(window, now);
}
