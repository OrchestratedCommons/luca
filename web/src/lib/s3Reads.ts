// SPDX-License-Identifier: Apache-2.0
//
// The words for a measured (or estimated) S3 read. The numbers and the cost come from the server
// (app/results/s3cost.py, prices from datasets.cost_model); this module only formats them.

import { fixed } from './format';

const MB = 1024 * 1024;

export function formatMegabytes(bytes: number, locale: string): string {
  const mb = bytes / MB;
  return mb.toLocaleString(locale, { maximumFractionDigits: mb < 10 ? 2 : 1 });
}

/** Small costs keep four decimals (a few requests cost fractions of a cent); larger ones two. The decimal
 *  separator follows the user's language. */
export function formatCostUsd(cost: number, locale?: string): string {
  return fixed(cost, cost < 0.01 ? 4 : 2, locale);
}

/** An UPPER BOUND on a cost: rounded UP at the same precision as `formatCostUsd`, so the number shown is never
 *  lower than the bound the server stated. */
export function formatCostUsdBound(cost: number, locale?: string): string {
  const digits = cost < 0.01 ? 4 : 2;
  const factor = 10 ** digits;
  const up = cost > 0 ? Math.ceil(cost * factor - 1e-9) / factor : 0;
  return fixed(up, digits, locale);
}
