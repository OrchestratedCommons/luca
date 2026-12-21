// SPDX-License-Identifier: Apache-2.0
//
// The CSV dialect a download asks the server for.
//
// The server writes two dialects: `comma` (`,` separator, `.` decimal mark) and `semicolon` (`;` separator, `,`
// decimal mark). A spreadsheet in a decimal-comma locale splits every number at its decimal mark unless it gets the
// semicolon form, and which locale a person is in is a fact about their BROWSER, not about the language they read the
// UI in: es-MX writes 1.5 while es-CO and pt-BR write 1,5. So `auto` follows `navigator.language` through
// `Intl.NumberFormat`, exactly the way the browser itself decides, and an explicit choice overrides it.
//
// The choice is stored per browser in localStorage and sent as the `csv_format` query parameter. A resolved `comma`
// sends nothing: comma is the server's default, so a download from a decimal-point browser is byte-for-byte the URL
// earlier releases built. Only localStorage holds it: the server reads the query parameter, never a cookie, so a cookie
// would be a second store nothing reads.
//
// Original to LUC Analytics.

export type CsvFormatChoice = 'auto' | 'comma' | 'semicolon';
export type CsvFormat = 'comma' | 'semicolon';

export const CSV_FORMAT_STORAGE_KEY = 'lucanalytics.csvFormat';

/** The decimal mark a locale writes: `Intl` is the browser's own answer, so no table of locales is restated here. */
export function decimalSeparatorFor(locale: string): string {
  try {
    const part = new Intl.NumberFormat(locale).formatToParts(1.5).find((p) => p.type === 'decimal');
    return part ? part.value : '.';
  } catch {
    return '.'; // an unparseable locale tag is not a reason to fail a download
  }
}

/** The dialect a choice resolves to in a locale: an explicit choice wins, `auto` reads the locale's decimal mark. */
export function resolveCsvFormat(choice: CsvFormatChoice, locale: string): CsvFormat {
  if (choice === 'comma' || choice === 'semicolon') return choice;
  return decimalSeparatorFor(locale) === ',' ? 'semicolon' : 'comma';
}

export function browserLocale(): string {
  return (typeof navigator !== 'undefined' && navigator.language) || 'en';
}

export function getCsvFormatChoice(): CsvFormatChoice {
  try {
    const stored = localStorage.getItem(CSV_FORMAT_STORAGE_KEY);
    return stored === 'comma' || stored === 'semicolon' ? stored : 'auto';
  } catch {
    return 'auto'; // private mode / disabled storage → the browser's own locale
  }
}

export function setCsvFormatChoice(choice: CsvFormatChoice): void {
  try {
    localStorage.setItem(CSV_FORMAT_STORAGE_KEY, choice);
  } catch {
    /* no-op — a non-fatal preference */
  }
}

/** The dialect a download built right now asks for. */
export function csvFormatForExport(): CsvFormat {
  return resolveCsvFormat(getCsvFormatChoice(), browserLocale());
}

/** The `csv_format` value a download URL must carry, or null when the dialect is the server's default (comma). */
export function csvFormatParam(): string | null {
  const format = csvFormatForExport();
  return format === 'comma' ? null : format;
}
