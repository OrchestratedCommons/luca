// SPDX-License-Identifier: Apache-2.0

import { getLocale } from './i18n';

export function finiteNumberOrNull(v: number | null | undefined): number | null {
  return v != null && Number.isFinite(v) ? v : null;
}

export const HA = (v: number, locale?: string) =>
  (v ?? 0).toLocaleString(locale ?? getLocale(), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

/** A number with exactly `digits` decimals in the user's language (decimal separator and grouping), the
 *  locale-aware form of `toFixed` for anything shown to the user. */
export function fixed(v: number, digits: number, locale?: string): string {
  return new Intl.NumberFormat(locale ?? getLocale(), {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(v);
}

/** A number as supplied: grouped in the user's language, no padding, at most `maxDigits` decimals. */
export function upTo(v: number, maxDigits: number, locale?: string): string {
  return new Intl.NumberFormat(locale ?? getLocale(), { maximumFractionDigits: maxDigits }).format(v);
}

export function pct(value: number, total: number): string {
  if (!total || total <= 0) return "—";              // guard div-by-zero
  if (value > 0 && value / total < 0.01) return "<1%"; // real loss below one percent
  return `${Math.round((value / total) * 100)}%`;    // whole-number %
}

/** CSV numeric formatter — round ha/share to 4 dp engine precision.
 *  Returns a NUMBER (not string) so it bypasses csvCell's string formula-guard.
 *  Non-finite/null → NaN, which csvCell renders as ''. */
export function csvHa(v: number | null | undefined): number {
  if (v === null || v === undefined || !Number.isFinite(v)) return NaN;
  return Math.round(v * 1e4) / 1e4;
}
export const yesNo = (v: number) => (v > 0 ? "Yes" : "No");
export const sumYears = (byYear: Record<number, number>, years: number[]) =>
  years.reduce((s, y) => s + (byYear[y] ?? 0), 0);

/** Format a bare 'YYYY-MM-DD' WITHOUT Date() UTC parsing (avoids off-by-one in UTC-minus TZs). */
export function fmtISODate(iso: string | null | undefined, locale?: string): string {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString(locale ?? getLocale());  // local constructor — no UTC parse
}

/** Tint predicate: affirmative class only when a metric value is strictly positive. */
export function alertTintClass(value: number | null | undefined): string {
  return value != null && value > 0 ? "alerts-cell--present" : "";
}

export interface DateRange {
  start: string;
  end: string;
}

/** Enforce boundaries (start >= floor, end <= stamp, start <= end). Returns null if invalid or clamps appropriately. */
export function validateAndClampRange(
  start: string,
  end: string,
  floor: string | null | undefined,
  stamp: string | null | undefined
): DateRange | null {
  if (!start || !end) return null;
  let finalStart = start;
  let finalEnd = end;
  if (floor && start < floor) {
    finalStart = floor;
  }
  if (stamp && end > stamp) {
    finalEnd = stamp;
  }
  if (finalStart > finalEnd) {
    return null;
  }
  return { start: finalStart, end: finalEnd };
}