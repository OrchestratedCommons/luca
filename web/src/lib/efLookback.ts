// SPDX-License-Identifier: Apache-2.0

// The EF look-back window on the client. `windowYears` is ALWAYS the server's
// `meta.ef_lookback.window_years`; no window length is declared here.

/** The loss years the EF of `year` counts: [year - windowYears + 1, year] (inclusive). */
export function efWindow(year: number, windowYears: number): [number, number] {
  return [year - windowYears + 1, year];
}

/** The default look-back range: the EF window of `year` clipped to `pool` (ascending), as a year list. */
export function defaultEfRange(year: number, windowYears: number, pool: number[]): number[] {
  const [lo, hi] = efWindow(year, windowYears);
  return pool.filter((y) => y >= lo && y <= hi); // i18n-ignore
}
