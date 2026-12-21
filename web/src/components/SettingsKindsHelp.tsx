// SPDX-License-Identifier: Apache-2.0
//
// The "?" help for the copy kinds: one line per kind (what it is, whether it counts toward the space limit,
// whether the app deletes it).

import React from 'react';
import type { TFunction } from 'i18next';

export const kindsHelp = (t: TFunction): React.ReactNode => (
  <span className="settings-kinds-help">
    <span className="settings-kinds-help-lead">{t('settings.localData.chipKinds')}</span>
    {(['shared', 'download', 'manual'] as const).map((k) => (
      <span key={k} className="settings-kinds-help-line" data-testid={`kinds-help-${k}`}>
        <strong>{t(`settings.localData.kind.${k}`)}</strong>{': '}{t(`settings.localData.chipKind.${k}`)}
      </span>
    ))}
  </span>
);
