// SPDX-License-Identifier: Apache-2.0
//
// The standard error number leads an explanation on the import review screen, exactly as it leads the
// explanation cell of every CSV export and the row of the user guide's "Error codes" section.
//
// Original to LUC Analytics.

import { describe, expect, it } from 'vitest';
import { withErrorNumber } from './uploadErrors';

describe('withErrorNumber', () => {
  it('leads the text with the number and the separator the CSV exports use', () => {
    expect(withErrorNumber(1001, 'Row 12: the location geometry could not be read.')).toBe(
      '1001 - Row 12: the location geometry could not be read.',
    );
  });

  it('leaves the text alone when the server sent no number', () => {
    expect(withErrorNumber(null, 'the server said this')).toBe('the server said this');
    expect(withErrorNumber(undefined, 'the server said this')).toBe('the server said this');
  });

  it('leaves an empty text empty rather than showing a bare number', () => {
    expect(withErrorNumber(2001, '')).toBe('');
    expect(withErrorNumber(2001, null)).toBe('');
    expect(withErrorNumber(null, null)).toBe('');
  });

  it('uses a four-digit number as given, never reformatting it', () => {
    expect(withErrorNumber(9002, 'x')).toBe('9002 - x');
  });
});
