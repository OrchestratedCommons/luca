// SPDX-License-Identifier: Apache-2.0
//
// The CSV dialect follows the BROWSER's locale, with explicit overrides.
//
// `auto` reads the locale's decimal mark through `Intl.NumberFormat` — the browser's own answer, so no table of
// locales is restated in the app and es-MX (decimal point) stays comma while es-CO and pt-BR (decimal comma) get the
// semicolon form. An explicit choice wins; the choice survives a reload; the download URL carries it only when it is
// not the server default, so a decimal-point browser builds exactly the URL earlier releases built.
//
// Original to LUC Analytics.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import {
  CSV_FORMAT_STORAGE_KEY,
  browserLocale,
  csvFormatForExport,
  csvFormatParam,
  decimalSeparatorFor,
  getCsvFormatChoice,
  resolveCsvFormat,
  setCsvFormatChoice,
} from './csvFormat';

const originalLanguage = Object.getOwnPropertyDescriptor(window.navigator, 'language');

function setBrowserLocale(locale: string): void {
  Object.defineProperty(window.navigator, 'language', { value: locale, configurable: true });
}

beforeEach(() => {
  localStorage.clear();
  // no preference cookie exists: the choice is localStorage only, so any cookie is left over from elsewhere
  document.cookie.split(';').forEach((c) => {
    const name = c.split('=')[0].trim();
    if (name) document.cookie = `${name}=; path=/; max-age=0`;
  });
});

afterEach(() => {
  if (originalLanguage) Object.defineProperty(window.navigator, 'language', originalLanguage);
});

describe('the browser locale decides the dialect in Automatic', () => {
  it.each([
    ['en-US', '.', 'comma'],
    ['es-MX', '.', 'comma'],
    ['pt-BR', ',', 'semicolon'],
    ['es-CO', ',', 'semicolon'],
    ['fr-FR', ',', 'semicolon'],
    ['id-ID', ',', 'semicolon'],
  ])('%s writes a decimal %s, so Automatic picks %s', (locale, mark, expected) => {
    expect(decimalSeparatorFor(locale)).toBe(mark);
    expect(resolveCsvFormat('auto', locale)).toBe(expected);
  });

  it('Mexico is the case that a UI-language rule gets wrong: Spanish, but a decimal POINT', () => {
    expect(resolveCsvFormat('auto', 'es-MX')).toBe('comma');
    expect(resolveCsvFormat('auto', 'es-CO')).toBe('semicolon');
  });

  it('an unparseable locale tag degrades to the comma form instead of failing the download', () => {
    expect(decimalSeparatorFor('not a locale!!')).toBe('.');
    expect(resolveCsvFormat('auto', 'not a locale!!')).toBe('comma');
  });
});

describe('an explicit choice overrides the locale', () => {
  it.each([
    ['en-US', 'semicolon', 'semicolon'],
    ['pt-BR', 'comma', 'comma'],
  ])('%s with the explicit %s choice resolves to %s', (locale, choice, expected) => {
    expect(resolveCsvFormat(choice as 'comma' | 'semicolon', locale)).toBe(expected);
  });
});

describe('the choice is remembered per browser', () => {
  it('defaults to Automatic when nothing is stored', () => {
    expect(getCsvFormatChoice()).toBe('auto');
  });

  it('round-trips through localStorage, and writes no cookie the server never reads', () => {
    setCsvFormatChoice('semicolon');
    expect(localStorage.getItem(CSV_FORMAT_STORAGE_KEY)).toBe('semicolon');
    expect(document.cookie).not.toContain('luc_csv_format');
    expect(getCsvFormatChoice()).toBe('semicolon');
  });

  it('a corrupt stored value reads as Automatic, never as an invalid dialect', () => {
    localStorage.setItem(CSV_FORMAT_STORAGE_KEY, 'tab');
    expect(getCsvFormatChoice()).toBe('auto');
  });
});

describe('the download URL carries the dialect only when it is not the default', () => {
  it('a decimal-point browser sends nothing (comma is the server default)', () => {
    setBrowserLocale('en-US');
    expect(csvFormatForExport()).toBe('comma');
    expect(csvFormatParam()).toBeNull();
  });

  it('a decimal-comma browser sends semicolon', () => {
    setBrowserLocale('pt-BR');
    expect(browserLocale()).toBe('pt-BR');
    expect(csvFormatForExport()).toBe('semicolon');
    expect(csvFormatParam()).toBe('semicolon');
  });

  it('an explicit override wins over the browser locale', () => {
    setBrowserLocale('pt-BR');
    setCsvFormatChoice('comma');
    expect(csvFormatParam()).toBeNull();
  });
});
