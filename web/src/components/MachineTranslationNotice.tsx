// SPDX-License-Identifier: Apache-2.0

import { useTranslation } from 'react-i18next';

/**
 * Persistent notice shown when the active catalog is marked machine-translated
 * by its `_meta.mt` sentinel. English carries no `_meta` block, so no flag list
 * is kept here: flipping the sentinel changes what is shown.
 */
export default function MachineTranslationNotice() {
  const { t, i18n } = useTranslation('common');
  const language = i18n.language || 'en';
  const bundle = i18n.getResourceBundle(language, 'common') as
    | { _meta?: { mt?: boolean } }
    | undefined;
  if (bundle?._meta?.mt !== true) return null;
  return (
    <p className="mt-notice" role="note" data-testid="mt-notice">
      {t('language.machineTranslatedNotice')}
    </p>
  );
}
