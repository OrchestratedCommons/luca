// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { useTranslation } from 'react-i18next';
import '../styles/StateViews.css';

export const Loading: React.FC = () => {
  const { t } = useTranslation('common');

  return (
    <div className="loading-state">
      <div className="spinner"></div>
      <p>{t('state.loading')}</p>
    </div>
  );
};

export const EmptyState: React.FC<{ message: string }> = ({ message }) => {
  return (
    <div className="empty-state">
      <p>{message}</p>
    </div>
  );
};

export const ErrorPanel: React.FC<{
  error: string;
  onRetry?: () => void;
}> = ({ error, onRetry }) => {
  const { t } = useTranslation('common');

  return (
    <div className="error-panel">
      <h3>{t('state.error')}</h3>
      <p>{error}</p>
      {onRetry && (
        <button onClick={onRetry} className="retry-button">
          {t('state.retry')}
        </button>
      )}
    </div>
  );
};
