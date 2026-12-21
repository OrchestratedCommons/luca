// SPDX-License-Identifier: Apache-2.0
//
// N3: the report date is read from the clock ONCE per export. Two reads can straddle midnight, so the footer's ISO
// day and the date text it states would disagree; one read makes them the same day by construction. The control reads
// the component's source, because the defect is a second call site (the same precedent as sourceCard.test.ts's
// "no component formats bytes itself"). Original to LUC Analytics.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const SOURCE = readFileSync(join(process.cwd(), 'src', 'components', 'PdfReportButton.tsx'), 'utf-8');

describe('the report date is computed once per export', () => {
  it('N3: localReportDate(new Date()) is called once, so the ISO day and its text cannot straddle midnight', () => {
    const reads = SOURCE.match(/localReportDate\(new Date\(\)\)/g) ?? [];
    expect(reads).toHaveLength(1);
  });
});
