// SPDX-License-Identifier: Apache-2.0

import { useTranslation } from 'react-i18next';
import { DATA_EXPLORER_URL } from '../api/attribution';
import '../styles/DataSources.css';

/**
 * Where the datasets come from (WRI, its Data Explorer page) and what reading WRI's bucket directly means
 * for privacy and cost, shown at the top of the data sources in Settings. WRI's Terms of Use for GNW Self-Hosted Monitoring say that its storage logs record which
 * objects are requested (which can hint at the areas analysed), and that each user bears their own cloud
 * costs; a local copy avoids both after the one-time download.
 */
export default function DataPrivacyNotice() {
  const { t } = useTranslation('common');
  return (
    <aside className="settings-data-notice" data-testid="settings-data-notice" aria-label={t('settings.dataNotice.title')}>
      <h3>{t('settings.dataNotice.title')}</h3>
      <p>
        {t('settings.dataNotice.source')}{' '}
        <a href={DATA_EXPLORER_URL} target="_blank" rel="noreferrer">{t('settings.dataNotice.explorer')}</a>
      </p>
      <p>{t('settings.dataNotice.privacy')}</p>
      <p>{t('settings.dataNotice.localCopy')}</p>
      <p>{t('settings.dataNotice.cost')}</p>
    </aside>
  );
}
