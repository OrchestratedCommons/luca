// SPDX-License-Identifier: Apache-2.0

// Decimal numbers shown to the user follow the user's language (decimal separator and grouping), not the
// JavaScript default that `toFixed` gives.

import { afterEach, describe, expect, it } from 'vitest';
import i18n from './i18n';
import { fixed } from './format';
import { formatCostUsd } from './s3Reads';
import { formatDeviation } from '../components/AreaReconciliationMark';

afterEach(async () => { await i18n.changeLanguage('en'); });

describe('fixed', () => {
  it('keeps exactly the asked decimals and the locale separators', () => {
    expect(fixed(12.5, 2, 'en')).toBe('12.50');
    expect(fixed(12.5, 2, 'fr')).toBe('12,50');
    expect(fixed(12.5, 2, 'pt')).toBe('12,50');
    expect(fixed(1234.567, 1, 'en')).toBe('1,234.6');
    expect(fixed(1234.567, 1, 'es')).toBe(new Intl.NumberFormat('es', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(1234.567));
  });

  it('defaults to the current language', async () => {
    await i18n.changeLanguage('id');
    expect(fixed(0.25, 2)).toBe('0,25');
  });
});

describe('the formatters built on it', () => {
  it('the area-check deviation and the S3 cost use the current language', async () => {
    expect(formatDeviation(-0.9975)).toBe('−99.8%');
    expect(formatCostUsd(0.5)).toBe('0.50');
    expect(formatCostUsd(0.0012)).toBe('0.0012');
    await i18n.changeLanguage('fr');
    expect(formatDeviation(-0.9975)).toBe('−99,8%');
    expect(formatCostUsd(0.5)).toBe('0,50');
  });
});
