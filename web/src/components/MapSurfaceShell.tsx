// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { Trans, useTranslation } from 'react-i18next';
import type { PreflightResponse } from '../types/results';
import '../styles/StateViews.css';
import '../styles/MapSurfaceShell.css';
import { fixed } from '../lib/format';

// Discriminated union on a REQUIRED `gate` field. The gate is a property the CALLER declares, not
// something the shell infers from a view name — a shell that has to know its callers' identities
// is the same conflation one level down.
type MapSurfaceShellProps =
  | {
      /** ANALYSIS-BOUND caller: this surface drives raster work, so the memory gate applies. */
      gate: 'analysis';
      preflight: PreflightResponse | null;
      loading: boolean;
      error: string | null;
      onRetry?: () => void;
      children: React.ReactNode;
    }
  | {
      /** NOT analysis-bound (e.g. polygon-collection visualization): no raster work, no gate.
       *  Justified by measurement, not assertion — see tests/api/test_overlays.py. */
      gate: 'none';
      children: React.ReactNode;
    };

function gb(bytes: number): string {
  return `${fixed(bytes / 1024 ** 3, 1)} GB`;
}

const TooLargePanel: React.FC<{ preflight: PreflightResponse }> = ({ preflight }) => {
  const { t } = useTranslation('map');

  return (
    <div className="too-large-panel" role="status" aria-live="polite">
      <h3>{t('surface.tooLarge.title')}</h3>
      <p>{t('surface.tooLarge.estimate', { estimate: gb(preflight.est_bytes), budget: gb(preflight.budget_bytes) })}</p>
      <ol>
        <li><strong>{t('surface.tooLarge.narrowArea')}</strong> {t('surface.tooLarge.narrowAreaDetail')}</li>
        <li><strong>{t('surface.tooLarge.scaleOut')}</strong> {t('surface.tooLarge.scaleOutDetail')}</li>
        <li><strong>{t('surface.tooLarge.split')}</strong> {t('surface.tooLarge.splitDetail')}</li>
      </ol>
      <p className="too-large-footnote">
        <Trans
          t={t}
          i18nKey="surface.tooLarge.footnote"
          values={{ key: t('surface.tooLarge.configKey') }}
          components={{ code: <code /> }}
        />
      </p>
    </div>
  );
};

const MapSurfaceShell: React.FC<MapSurfaceShellProps> = (props) => {
  const { t } = useTranslation('map');

  // The exempt population (e.g. polygon-collection visualization) performs no raster work, so the
  // closure is the analysis gate's only role — short-circuit to the children before any preflight
  // branch is reached.
  if (props.gate === 'none') {
    return <>{props.children}</>;
  }

  const { preflight, loading, error, onRetry, children } = props;

  if (loading) {
    return <div className="map-status">{t('surface.checking')}</div>;
  }

  if (error) {
    return (
      <div className="error-panel">
        <h3>{t('state.error', { ns: 'common' })}</h3>
        <p>{error}</p>
        {onRetry && (
          <button type="button" onClick={onRetry} className="retry-button">
            {t('state.retry', { ns: 'common' })}
          </button>
        )}
      </div>
    );
  }

  if (preflight === null) {
    return <div className="map-status">{t('surface.checking')}</div>;
  }

  if (preflight.state === 'beyond') {
    return <TooLargePanel preflight={preflight} />;
  }

  return (
    <>
      {preflight.state === 'near' && (
        <div className="near-budget-banner" role="status">
          {t('surface.near')}
        </div>
      )}
      {children}
    </>
  );
};

export default MapSurfaceShell;
