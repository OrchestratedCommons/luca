// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import LanguageSelector from './LanguageSelector';
import HelpMenu from './HelpMenu';
import MachineTranslationNotice from './MachineTranslationNotice';
import '../styles/AppShell.css';

const AppShell: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const location = useLocation();
  const { t } = useTranslation('common');

  return (
    <div className="app-shell">
      <nav className="top-nav">
        <div className="nav-content">
          <Link
            to="/"
            className="nav-brand-wordmark"
            aria-label="LUC Analytics"
          >
            <svg viewBox="0 0 104 104" width="28" height="28" aria-hidden="true">
              <circle cx="52" cy="52" r="40" fill="none" stroke="#13233A" stroke-width="12" stroke-dasharray="14 17.4"/>
              <path d="M63.3 40.7 A16 16 0 1 0 63.3 63.3" fill="none" stroke="#E07A3A" stroke-width="12" stroke-linecap="round"/>
            </svg>
            <span className="nav-brand-text">
              <span className="nav-brand-line" aria-hidden="true">LUC</span>
              <span className="nav-brand-line" aria-hidden="true">Analytics</span>
            </span>
          </Link>
          <Link to="/" className={`nav-link ${location.pathname === '/' ? 'active' : ''}`}>
            {t('nav.lists')}
          </Link>
          <Link to="/settings" className={`nav-link ${location.pathname === '/settings' ? 'active' : ''}`} aria-label={t('nav.settings')}>
            {t('nav.settingsIcon')}
          </Link>
          <LanguageSelector />
          <HelpMenu />
        </div>
      </nav>
      <MachineTranslationNotice />
      <main className="main-content">
        {children}
      </main>
    </div>
  );
};

export default AppShell;