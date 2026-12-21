// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { useTranslation } from 'react-i18next';
import { getLossYears } from '../lib/lossConfig';
import InfoChip from './InfoChip';
import '../styles/LossYearsSelector.css';

interface LossYearsSelectorProps {
  selected: number[];
  onChange: (selected: number[]) => void;
}

const LossYearsSelector: React.FC<LossYearsSelectorProps> = ({ selected, onChange }) => {
  const { t } = useTranslation('common');
  const years = getLossYears();
  const allSelected = selected.length === years.length;

  const handleToggle = (year: number) => {
    if (selected.includes(year)) {
      onChange(selected.filter(y => y !== year));
    } else {
      onChange([...selected, year].sort((a, b) => a - b));
    }
  };

  const handleToggleAll = () => {
    onChange(allSelected ? [] : [...years]);
  };

  return (
    <div className="loss-years-selector-container">
      <span className="selector-label">{t('lossYears.filterLabel')} <InfoChip id="loss_years" /></span>
      <div className="chips-row">
        {years.map(year => {
          const isSelected = selected.includes(year);
          return (
            <button
              key={year}
              type="button"
              className={`year-chip ${isSelected ? 'active' : ''}`}
              onClick={() => handleToggle(year)}
              aria-pressed={isSelected}
            >
              {year}
            </button>
          );
        })}
        <button
          type="button"
          className={`selector-action-button ${allSelected ? 'active' : ''}`}
          onClick={handleToggleAll}
          aria-pressed={allSelected}
        >
          {t('actions.all')}
        </button>
      </div>
    </div>
  );
};

export default LossYearsSelector;
