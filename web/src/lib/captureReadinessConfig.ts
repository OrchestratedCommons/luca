// SPDX-License-Identifier: Apache-2.0

// The runtime readiness budget for capture waits.
// The budget is served at RUNTIME from a backend-served document, on the googleMaps.ts
// memoized-promise pattern, including the test reset member that makes that pattern
// testable. There is no build-time environment read for this value (a build-time value would
// need a rebuild to change, which is not configurability); a test checks the source text.
//
//   - In-memory ONLY. Never localStorage/sessionStorage. Lost on reload (re-fetched).
//   - `resolveCaptureReadinessBudgetMs()` is the SOLE producer; no call site invents a
//     number, and the budget is read AT THE MOMENT OF USE (click time) — it is
//     never part of `ReadinessSources` and must not trigger a publish.
//   - Fail loud, never coerce: a landed value that is non-finite, <= 0 or out of bounds
//     throws, naming the value and the bound. A missing document is NOT an error (the
//     default applies).

import { getCaptureReadinessConfig } from '../api/endpoints';

/** Units: milliseconds. */
export const CAPTURE_READINESS_BUDGET_MS_DEFAULT = 10_000;
const BUDGET_MIN_MS = 1;
const BUDGET_MAX_MS = 120_000;

let configPromise: Promise<{ budgetMs: number } | null> | null = null;
// `undefined` = nothing fetched yet; `null` = document absent; otherwise the raw value.
let fetchedRaw: number | null | undefined;

function validateBudgetMs(value: number | null | undefined): number {
  const msg = (reason: string) =>
    `captureReadinessConfig: budgetMs ${String(value)} is ${reason} (must be a finite number within [${BUDGET_MIN_MS}, ${BUDGET_MAX_MS}])`;
  if (typeof value !== 'number') throw new RangeError(msg('not a number'));
  if (!Number.isFinite(value)) throw new RangeError(msg('not finite'));
  if (value <= 0) throw new RangeError(msg('<= 0'));
  if (value < BUDGET_MIN_MS || value > BUDGET_MAX_MS) {
    throw new RangeError(msg(`outside [${BUDGET_MIN_MS}, ${BUDGET_MAX_MS}]`));
  }
  return value;
}

/** Fetch the runtime budget once (memoized in-memory). Primed at drawer mount. A
 *  missing/unreachable document is NOT an error — the default applies. */
export function fetchCaptureReadinessConfig(): Promise<{ budgetMs: number } | null> {
  if (configPromise) return configPromise;
  configPromise = getCaptureReadinessConfig()
    .then((cfg) => {
      fetchedRaw = cfg?.budgetMs ?? null;
      return cfg ?? null;
    })
    .catch(() => {
      // A missing/unreachable document is NOT an error — the default applies.
      configPromise = null;
      fetchedRaw = null;
      return null;
    });
  return configPromise;
}

/** The SOLE producer of the wait budget. Returns the fetched value if landed, else the
 *  default. FAILS LOUD on a landed value that is non-finite, <= 0 or out of bounds. */
export function resolveCaptureReadinessBudgetMs(): number {
  if (fetchedRaw === undefined || fetchedRaw === null) {
    return CAPTURE_READINESS_BUDGET_MS_DEFAULT;
  }
  return validateBudgetMs(fetchedRaw);
}

/** Test-only reset for the memoized in-memory config (makes the
 *  memoized-promise pattern testable — a config edit is honoured by the next resolve). */
export function __resetCaptureReadinessConfigForTest(): void {
  configPromise = null;
  fetchedRaw = undefined;
}
