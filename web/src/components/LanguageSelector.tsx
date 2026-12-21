// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { useTranslation } from 'react-i18next';
import i18n, { supportedLngs } from '../lib/i18n';

const LANG_LABELS: Record<string, string> = {
  en: 'English',
  es: 'Español',
  pt: 'Português',
  fr: 'Français',
  id: 'Bahasa Indonesia',
};

const LanguageSelector: React.FC = () => {
  const { i18n: i18nInstance, t } = useTranslation();
  const current = i18nInstance.language || 'en';

  const onChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    void i18n.changeLanguage(e.target.value);
  };

  return (
    <select
      className="lang-select"
      aria-label={t('language.selectorAriaLabel', { ns: 'common' })}
      value={supportedLngs.includes(current) ? current : 'en'}
      onChange={onChange}
    >
      {supportedLngs.map((lng) => (
        <option key={lng} value={lng}>{LANG_LABELS[lng] ?? lng}</option>
      ))}
    </select>
  );
};

export default LanguageSelector;
