// SPDX-License-Identifier: Apache-2.0
//
// The no-period disclosure. A temporal basemap with no period picked draws no imagery, and that is a state the user
// cannot tell by looking, so the prompt fires on the condition. The picker's own prompt lives in the Basemap &
// comparison sheet and is hidden whenever the sheet is closed. This line sits in its own bottom-left lane (never
// folds), with one tap to the sheet. The owner hides it while that sheet is open: the in-sheet picker prompt is
// already a live region, and two would announce twice.

import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TemporalGranularity } from '../lib/temporalGranularity';

export interface ImageryPeriodPromptProps {
  show: boolean;
  granularity: TemporalGranularity;
  onChooseDate: () => void;
}

const ImageryPeriodPrompt: React.FC<ImageryPeriodPromptProps> = ({ show, granularity, onChooseDate }) => {
  const { t } = useTranslation('map');
  if (!show) return null;
  const scope = granularity === 'year' ? 'pickerYear' : 'picker';
  return (
    <div className="map-imagery-prompt" role="status" aria-live="polite">
      <span className="map-imagery-prompt-text">{t(`${scope}.selectPrompt`)}</span>
      <button type="button" className="map-imagery-prompt-action" onClick={onChooseDate}>
        {t('picker.chooseDate')}
      </button>
    </div>
  );
};

export default ImageryPeriodPrompt;
