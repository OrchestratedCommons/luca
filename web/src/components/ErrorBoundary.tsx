// SPDX-License-Identifier: Apache-2.0
//
// Render-error containment. A render exception inside the routes or inside one map surface shows a translated
// message in that place instead of blanking the whole app. The boundary adds no DOM while nothing has failed.
// Errors thrown in event handlers or async work (a PDF build, a fetch) are not render errors; their callers
// handle them.

import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

interface Props {
  children: React.ReactNode;
  /** What to show after a render error; `reset` renders the children again. */
  fallback: (reset: () => void) => React.ReactNode;
  /** A change of this value clears a caught error (the route path, so navigating away recovers). */
  resetKey?: unknown;
}

export class ErrorBoundary extends React.Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('LUC Analytics: a view failed to render', error, info.componentStack);
  }

  componentDidUpdate(prev: Props) {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return this.props.fallback(() => this.setState({ failed: false }));
  }
}

/** The page-level fallback: the message, Retry, and the way back to the lists. */
export const PageErrorFallback: React.FC<{ onRetry: () => void }> = ({ onRetry }) => {
  const { t } = useTranslation('common');
  return (
    <div className="error-panel" role="alert" data-testid="page-error-fallback">
      <h3>{t('state.renderFailedTitle')}</h3>
      <p>{t('state.renderFailedBody')}</p>
      <button type="button" className="retry-button" onClick={onRetry}>{t('state.retry')}</button>
      {' '}
      <Link to="/">{t('state.backToLists')}</Link>
    </div>
  );
};

/** A map overlay's fallback: the message and the overlay's own Close, so the page under it stays usable. */
export const MapOverlayErrorFallback: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { t } = useTranslation('common');
  return (
    <div className="map-overlay" role="dialog" aria-modal="true" aria-labelledby="map-error-title" data-testid="map-error-fallback">
      <div className="map-content error-panel" role="alert">
        <h3 id="map-error-title">{t('state.mapFailedTitle')}</h3>
        <p>{t('state.mapFailedBody')}</p>
        <button type="button" className="retry-button" onClick={onClose}>{t('state.close')}</button>
      </div>
    </div>
  );
};

/** An embedded map's fallback (the location drawer): the message in the map's place. */
export const MapInlineErrorFallback: React.FC<{ onRetry: () => void }> = ({ onRetry }) => {
  const { t } = useTranslation('common');
  return (
    <div className="map-container error-panel" role="alert" data-testid="map-error-fallback">
      <p>{t('state.mapFailedBody')}</p>
      <button type="button" className="retry-button" onClick={onRetry}>{t('state.retry')}</button>
    </div>
  );
};

/** The catch-all route. */
export const NotFoundPage: React.FC = () => {
  const { t } = useTranslation('common');
  return (
    <div className="empty-state" data-testid="route-not-found">
      <p>{t('state.notFound')}</p>
      <Link to="/">{t('state.backToLists')}</Link>
    </div>
  );
};
