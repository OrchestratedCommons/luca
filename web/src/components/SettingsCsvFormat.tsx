// SPDX-License-Identifier: Apache-2.0
//
// Settings → "CSV for spreadsheets" one select, Automatic by default.
//
// The choice decides the dialect every CSV download asks the server for (lib/csvFormat.ts). Automatic follows the
// BROWSER's locale, not the UI language: a spreadsheet in a decimal-comma locale needs the semicolon form whatever
// language the person reads, and es-MX writes a decimal point while es-CO and pt-BR write a decimal comma.
//
// Original to LUC Analytics.

import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  browserLocale,
  getCsvFormatChoice,
  resolveCsvFormat,
  setCsvFormatChoice,
  type CsvFormatChoice,
} from '../lib/csvFormat';

const SettingsCsvFormat: React.FC = () => {
  const { t } = useTranslation('common');
  const [choice, setChoice] = useState<CsvFormatChoice>(getCsvFormatChoice);
  const resolved = resolveCsvFormat(choice, browserLocale());

  return (
    <section className="settings-csv-format" data-testid="settings-section-csv-format">
      <h2>{t('settings.csvFormatTitle')}</h2>
      <label>
        {t('settings.csvFormatTitle')}
        <select
          value={choice}
          data-testid="csv-format-select"
          onChange={(e) => {
            const next = e.target.value as CsvFormatChoice;
            setChoice(next);
            setCsvFormatChoice(next);
          }}
        >
          <option value="auto">{t('settings.csvFormatAuto')}</option>
          <option value="comma">{t('settings.csvFormatComma')}</option>
          <option value="semicolon">{t('settings.csvFormatSemicolon')}</option>
        </select>
      </label>
      <p className="settings-status" data-testid="csv-format-resolved" data-format={resolved}>
        {resolved === 'semicolon' ? t('settings.csvFormatSemicolon') : t('settings.csvFormatComma')}
      </p>
      <p className="settings-status">{t('settings.csvFormatHelp')}</p>
    </section>
  );
};

export default SettingsCsvFormat;
