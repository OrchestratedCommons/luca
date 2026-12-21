// SPDX-License-Identifier: Apache-2.0
//
// Settings carries one select, "CSV for spreadsheets", with Automatic (the browser's
// locale) as the default and the two explicit dialects beside it. The choice decides what every CSV download asks the
// server for, and the sidecar download follows its export's dialect.
//
// Original to LUC Analytics.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import SettingsCsvFormat from './SettingsCsvFormat';
import i18n from '../lib/i18n';
import { CSV_FORMAT_STORAGE_KEY, getCsvFormatChoice } from '../lib/csvFormat';
import { dataUsedSidecarUrl, getExportUrl, getLocationExportUrl } from '../api/endpoints';

const originalLanguage = Object.getOwnPropertyDescriptor(window.navigator, 'language');

function setBrowserLocale(locale: string): void {
  Object.defineProperty(window.navigator, 'language', { value: locale, configurable: true });
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  if (originalLanguage) Object.defineProperty(window.navigator, 'language', originalLanguage);
});

describe('the Settings CSV format select', () => {
  it('defaults to Automatic and shows the dialect Automatic resolves to', () => {
    setBrowserLocale('pt-BR');
    render(<SettingsCsvFormat />);

    const select = screen.getByTestId('csv-format-select') as HTMLSelectElement;
    expect(select.value).toBe('auto');
    // three options, in the documented order, each named in the user's language
    expect(Array.from(select.options).map((o) => o.value)).toEqual(['auto', 'comma', 'semicolon']);
    expect(select.options[0].textContent).toBe(i18n.t('settings.csvFormatAuto', { ns: 'common' }));
    expect(screen.getByTestId('csv-format-resolved').getAttribute('data-format')).toBe('semicolon');
  });

  it('an explicit choice is stored and changes the resolved dialect', () => {
    setBrowserLocale('pt-BR');
    render(<SettingsCsvFormat />);

    fireEvent.change(screen.getByTestId('csv-format-select'), { target: { value: 'comma' } });

    expect(getCsvFormatChoice()).toBe('comma');
    expect(localStorage.getItem(CSV_FORMAT_STORAGE_KEY)).toBe('comma');
    expect(screen.getByTestId('csv-format-resolved').getAttribute('data-format')).toBe('comma');
  });

  it('seeds the select from the stored choice, so the setting survives a reopen', () => {
    localStorage.setItem(CSV_FORMAT_STORAGE_KEY, 'semicolon');
    render(<SettingsCsvFormat />);
    expect((screen.getByTestId('csv-format-select') as HTMLSelectElement).value).toBe('semicolon');
  });
});

describe('the export URLs carry the chosen dialect', () => {
  it('a decimal-point browser builds exactly the URL earlier releases built', () => {
    setBrowserLocale('en-US');
    expect(getExportUrl('L1', 'post2020')).toBe('/api/lists/L1/export?analysis=post2020');
    expect(getLocationExportUrl('L1', 7)).toBe('/api/lists/L1/locations/7/export');
  });

  it('a decimal-comma browser asks for the semicolon dialect, on both scopes', () => {
    setBrowserLocale('pt-BR');
    expect(getExportUrl('L1', 'post2020')).toBe('/api/lists/L1/export?analysis=post2020&csv_format=semicolon');
    expect(getLocationExportUrl('L1', 7, { start: '2026-02-01', end: '2026-05-31' })).toBe(
      '/api/lists/L1/locations/7/export?start=2026-02-01&end=2026-05-31&csv_format=semicolon',
    );
  });

  it('the data-used sidecar follows its export, dialect included', () => {
    expect(dataUsedSidecarUrl('/api/lists/L1/export?analysis=post2020&csv_format=semicolon')).toBe(
      '/api/lists/L1/export/data-used?analysis=post2020&csv_format=semicolon',
    );
    expect(dataUsedSidecarUrl('/api/lists/L1/locations/7/export?csv_format=semicolon')).toBe(
      '/api/lists/L1/export/data-used?loc_id=7&csv_format=semicolon',
    );
    // and a comma export's sidecar carries no dialect, as before
    expect(dataUsedSidecarUrl('/api/lists/L1/export?analysis=alerts')).toBe(
      '/api/lists/L1/export/data-used?analysis=alerts',
    );
  });

  it('the sidecar URL really follows the URL a download builds (no drift between the two builders)', () => {
    setBrowserLocale('pt-BR');
    const exportUrl = getExportUrl('L1', 'alerts');
    expect(dataUsedSidecarUrl(exportUrl)).toBe('/api/lists/L1/export/data-used?analysis=alerts&csv_format=semicolon');
  });
});

describe('the download path uses the real URL builder', () => {
  it('the download button\'s URL builder is the one the dialect is applied in', async () => {
    setBrowserLocale('pt-BR');
    const endpoints = await import('../api/endpoints');
    expect(endpoints.getExportUrl('L2', 'post2020')).toContain('csv_format=semicolon');
    vi.resetModules();
  });
});
