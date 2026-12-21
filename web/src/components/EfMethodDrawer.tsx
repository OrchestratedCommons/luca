// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { useTranslation } from 'react-i18next';
import { useModalFocus } from '../hooks/useModalFocus';
import '../styles/LocationDetailDrawer.css';
import '../styles/EfTab.css';

interface EfMethodDrawerProps {
  onClose: () => void;
}

const POINT_KEYS = ['deforestation', 'scope', 'gross', 'weights', 'production', 'gases', 'rounding', 'perLocation'] as const;

/** How the emission factors are calculated: the drawer opened from the tab's methodology link. */
const EfMethodDrawer: React.FC<EfMethodDrawerProps> = ({ onClose }) => {
  const { t } = useTranslation('common');
  const overlayRef = useModalFocus<HTMLDivElement>(onClose, true);
  return (
    <div ref={overlayRef} tabIndex={-1} className="drawer-overlay" role="dialog" aria-modal="true" aria-labelledby="ef-method-title" onClick={onClose}>
      <div className="drawer-content" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <h2 id="ef-method-title">{t('ef.method.title')}</h2>
          <button className="close-button" aria-label={t('actions.close')} onClick={onClose}>×</button>
        </div>
        <div className="drawer-body ef-method-body">
          <p>{t('ef.method.lead')}</p>
          <ul>
            {POINT_KEYS.map((key) => <li key={key}>{t(`ef.method.${key}`)}</li>)}
          </ul>
        </div>
      </div>
    </div>
  );
};

export default EfMethodDrawer;
