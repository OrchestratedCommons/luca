// SPDX-License-Identifier: Apache-2.0

/**
 * summaryRetention: SUMMARY is deliberately hidden from the UI (not removed).
 * Keep FormatMode.'summary' and the format === 'summary' branches in PostTab.tsx
 * and AlertsTab.tsx as a preserved extension point for a future per-organization
 * risk-score / risk-meter display format.
 * Retention rule: OPERATOR-RULINGS-20260803-morning-drain (sha256/16: 64a22f80ae4e61a2)
 * Executable guard: src/components/FormatToggle.summaryRetention.test.tsx
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import { FormatMode } from '../types/results';
import InfoChip from './InfoChip';
import '../styles/FormatToggle.css';

interface FormatToggleProps {
  value: FormatMode;
  onChange: (value: FormatMode) => void;
}

const FormatToggle: React.FC<FormatToggleProps> = ({ value, onChange }) => {
  const { t } = useTranslation('common');

  return (
    <div className="format-toggle">
      <div className="format-toggle-buttons">
        <button
          className={`toggle-button ${value === 'hectares' ? 'active' : ''}`}
          onClick={() => onChange('hectares')}
        >
          {t('format.hectares')}
        </button>
        <button
          className={`toggle-button ${value === 'pct' ? 'active' : ''}`}
          onClick={() => onChange('pct')}
        >
          {t('format.pctOfLocation')}
        </button>
      </div>
      <InfoChip id="pct_of_location" />
    </div>
  );
};

export default FormatToggle;