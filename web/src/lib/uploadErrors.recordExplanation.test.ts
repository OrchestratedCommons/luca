// SPDX-License-Identifier: Apache-2.0
//
// The import review's per-record explanations are rendered from the error CODE through the same
// `upload` i18n catalog the upload-error copy uses. Every code the import path can emit must have a
// real translation in all five locales, and an unknown code must fall back to the server English text
// (never blank).
//
// Original to LUC Analytics.

import { describe, expect, it } from 'vitest';
import i18n, { supportedLngs } from './i18n';
import { RECORD_ERROR_CODES, getRecordErrorExplanation } from './uploadErrors';

describe('record error explanations: all five locales', () => {
  it.each(RECORD_ERROR_CODES)('code %s exists in every locale and is translated', (code) => {
    const en = i18n.t(`records.${code}`, { ns: 'upload', row: 3 });
    expect(en).toContain('3');
    for (const lng of supportedLngs) {
      expect(i18n.exists(`records.${code}`, { ns: 'upload', lng }), `${lng} missing ${code}`).toBe(true);
      const text = i18n.t(`records.${code}`, { ns: 'upload', lng, row: 3 });
      expect(text.trim(), `${lng} ${code} is blank`).not.toBe('');
      expect(text).toContain('3');
      if (lng !== 'en') expect(text, `${lng} ${code} is byte-identical to en`).not.toBe(en);
    }
  });
});

describe('getRecordErrorExplanation', () => {
  it('renders the localized sentence from the code and interpolates the row', () => {
    expect(getRecordErrorExplanation('GEOMETRY_INVALID', 'server English', { row: 12 }))
      .toBe(i18n.t('records.GEOMETRY_INVALID', { ns: 'upload', row: 12 }));
    expect(getRecordErrorExplanation('GEOMETRY_INVALID', 'server English', { row: 12 })).toContain('12');
  });

  it('is case-insensitive about the code (server casing drift)', () => {
    expect(getRecordErrorExplanation('geometry_invalid', null, { row: 1 }))
      .toBe(i18n.t('records.GEOMETRY_INVALID', { ns: 'upload', row: 1 }));
  });

  it('lists every code of a multi-code record, localized and led by its own number', () => {
    const codes = ['POINT_SIZE_REQUIRED', 'GEOMETRY_NOT_AREA'];
    const got = getRecordErrorExplanation(codes, null, { row: 2 }, [1002, 1004]);
    expect(got).toBe(
      `1002 - ${i18n.t('records.POINT_SIZE_REQUIRED', { ns: 'upload', row: 2 })}; `
      + `1004 - ${i18n.t('records.GEOMETRY_NOT_AREA', { ns: 'upload', row: 2 })}`,
    );
    expect(got.split('; ')).toHaveLength(2);
  });

  it('a row without a code list shows its one code exactly as before', () => {
    expect(getRecordErrorExplanation('GEOMETRY_INVALID', 'server English', { row: 12 }, [1001]))
      .toBe(`1001 - ${i18n.t('records.GEOMETRY_INVALID', { ns: 'upload', row: 12 })}`);
  });

  it('an unknown code falls back to the server English text', () => {
    expect(getRecordErrorExplanation('BRAND_NEW_CODE', 'the server said this', { row: 2 }))
      .toBe('the server said this');
  });

  it('never returns a blank cell: an unknown code with no server text returns the code', () => {
    expect(getRecordErrorExplanation('BRAND_NEW_CODE', null, { row: 2 })).toBe('BRAND_NEW_CODE');
  });
});
