// SPDX-License-Identifier: Apache-2.0
//
// THE ONE PLACE THE THREE-VALUE QUESTION IS ASKED.
//
// `temporalGranularity` is a THREE-VALUE axis — 'year' | 'month' | 'day' — and interrogating it with
// separate `granularity === 'year' ? a : b` ternaries in several components is a trap: a two-way ternary sends a
// `day` provider into the `month` arm, where the value is null by construction. The third value does not error;
// it silently takes the else arm.
//
// A DUPLICATED PREDICATE IS WORSE THAN A DUPLICATED FUNCTION. The copies never have to agree,
// nothing compares them, and a fix applied to one LOOKS like a fix to all of them — green build,
// happy typechecker, unchanged screen. Hence one function, and every component takes it up rather than
// keeping its own copy.
//
// THE MEMBER IS `month`, NOT `ym`: `ym` is the VALUE FORMAT ('YYYY-MM'), `month` is the GRANULARITY. Two
// names from one word-family on two different axes is a subject-identity trap.
export type TemporalGranularity = 'day' | 'month' | 'year';

/** The three period values a map may hold, one per granularity. */
export interface TemporalPeriods {
  /** 'YYYY' — year-granularity providers. */
  year: string | null;
  /** 'YYYY-MM' — month-granularity providers. */
  ym: string | null;
  /** 'YYYY-MM-DD' — the AS-OF date for day-granularity providers (CDSE). */
  asOf: string | null;
}

/** Sentinel-2A first light. The SERVER is the authority (`cdse_min_date` in MapsConfig, enforced
 *  by `_validate_cdse_dates` → 400 IMPLAUSIBLE_DATES); this is the client-side floor so the
 *  browser never composes a request the server must refuse. A client floor is advice; the server
 *  refusal is the rule. Both exist, and they must agree on the number. */
export const DAY_PROVIDER_MIN_DATE = '2015-06-23';

/** THE derivation. Which period value does this granularity read? */
export function periodForGranularity(
  granularity: TemporalGranularity | undefined,
  periods: TemporalPeriods,
): string | null {
  if (granularity === 'year') return periods.year;
  if (granularity === 'day') return periods.asOf;
  return periods.ym; // 'month' — the value is 'YYYY-MM'
}

/** Setters for the three period values — whichever the host component happens to hold. */
export interface TemporalPeriodSetters {
  setYear: (v: string) => void;
  setYm: (v: string) => void;
  setAsOf?: (v: string) => void;
}

/**
 * THE dispatch. Route a picker change to the setter its granularity owns.
 *
 * `day` VALUES ARE PASSED THROUGH RAW, AND THE CLAMP HAPPENS WHERE THE REQUEST IS COMPOSED.
 * Clamping here, on every onChange, breaks keyboard entry (confirmed by measurement in a real
 * browser). Typing into a date input
 * fires a change per keystroke with a COMPLETE intermediate value, because the other segments are
 * already filled. Measured events while retyping a year:
 *
 *     ["2026-02-11", "", "2026-02-02", "0006-02-02"]
 *
 * Clamping each of those rewrites the controlled input UNDER THE USER'S CURSOR, resetting the
 * segment they are typing in and changing the other segments too, so only the calendar popup
 * would work. It also fires a tile request for each intermediate value.
 *
 * The invariant is that no IMPOSSIBLE WINDOW IS EVER SENT — not that no impossible value may
 * ever be held. State holds what the user typed; the request holds what is valid. Clamp at the
 * boundary, not in the input path.
 *
 * Note the measured `""`: an EMPTY value arrives mid-typing, not only when the user clears the
 * control, which is a second reason ignoring it (rather than resolving to `?dates=`) is right.
 */
export function applyPeriodChange(
  granularity: TemporalGranularity | undefined,
  next: string,
  setters: TemporalPeriodSetters,
): void {
  if (granularity === 'year') {
    setters.setYear(next);
    return;
  }
  if (granularity === 'day') {
    if (!next) return;
    setters.setAsOf?.(next);
    return;
  }
  setters.setYm(next);
}

/** Today, UTC, as 'YYYY-MM-DD'. */
export function todayIso(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Clamp an as-of date into [DAY_PROVIDER_MIN_DATE, today]. ISO-8601 date strings are
 * lexicographically ordered, so string comparison IS date comparison here — no parsing, and no
 * timezone to get wrong.
 */
export function clampAsOf(
  value: string,
  minIso: string = DAY_PROVIDER_MIN_DATE,
  maxIso: string = todayIso(),
): string {
  if (value < minIso) return minIso;
  if (value > maxIso) return maxIso;
  return value;
}

/** Is this as-of value one the server will accept as a window end? */
export function asOfInRange(
  value: string | null | undefined,
  minIso: string = DAY_PROVIDER_MIN_DATE,
  maxIso: string = todayIso(),
): boolean {
  return !!value && value >= minIso && value <= maxIso;
}

/**
 * The as-of value the REQUEST should use, given what the user has typed so far.
 *
 * LAST-GOOD, NOT CLAMPED. Clamping an in-progress value to the floor would request 2015 imagery
 * on the way to typing 2026 — a visible flash of the wrong answer, and a burst of upstream
 * requests nobody asked for. Holding the last valid value instead means the map simply keeps
 * showing what it was showing until the user finishes.
 *
 * Pure, and takes `lastGood` as an argument rather than owning state, so it is testable without a
 * renderer and callable from either component.
 */
export function effectiveAsOf(
  raw: string | null | undefined,
  lastGood: string,
  minIso: string = DAY_PROVIDER_MIN_DATE,
  maxIso: string = todayIso(),
): string {
  if (asOfInRange(raw, minIso, maxIso)) return raw as string;
  // THE REMEMBERED VALUE IS RE-CHECKED AGAINST THE CURRENT FLOOR, NOT TRUSTED BECAUSE IT WAS
  // VALID ONCE. `lastGood` is accepted under whatever floor was in force when it
  // was stored, and THE FLOOR CAN MOVE UNDER IT — the layer switches to a provider with a later
  // floor, or /capabilities loads after the first render. `defaultDatesWindow` would then clamp
  // the window START up to the new floor while the END stayed below it, producing an INVERTED
  // window and a 400 'start must be <= end'.
  // A value that was valid is not a value that is valid. Anything remembered across a change of
  // the rule that admitted it has to be re-admitted, or the memory outlives its own justification.
  if (asOfInRange(lastGood, minIso, maxIso)) return lastGood;
  return maxIso;
}
