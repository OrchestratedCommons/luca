// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { useTranslation } from 'react-i18next';
import type { PreflightResponse } from '../types/results';
import type { useVizgridMap } from '../hooks/useVizgridMap';
import { getLocale } from '../lib/i18n';

interface GridStatusLaneProps {
  vizgridOn: boolean;
  preflightLoading: boolean;
  preflight: PreflightResponse | null;
  vizgrid: ReturnType<typeof useVizgridMap>;
  vizgridNotice: 'native' | 'coarse' | null;
  vizgridLoadingText: boolean;
}

/** The grid status texts and disclosures shown over the location map. */
export const GridStatusLane: React.FC<GridStatusLaneProps> = ({
  vizgridOn,
  preflightLoading,
  preflight,
  vizgrid,
  vizgridNotice,
  vizgridLoadingText,
}) => {
  const { t } = useTranslation('map');
  return (
    <>
      {/* The global grid's lane is the only lane; the basemap-tile error below is not part of it. The
          `vizgridOn` conjunct below is constant true on every surface that reaches this JSX (the
          overlay surface returns early), kept as the lane's own label rather than assumed. */}
      {vizgridOn && !preflightLoading && preflight?.state !== 'beyond' && vizgrid.status === 'zoom_floor' && (
        <div className="map-grid-status map-vizgrid-zoom-floor" role="status">{t('vizgrid.zoomFloor')}</div>
      )}

      {vizgridOn && !preflightLoading && preflight?.state !== 'beyond' && vizgrid.status === 'loading' && (
        <div className="map-grid-status" role="status">{t('view.gridLoading')}</div>
      )}

      {vizgridOn && !preflightLoading && preflight?.state !== 'beyond'
        && vizgrid.status === 'computing' && vizgrid.refreshing && (
          <div className="map-grid-status" role="status">{t('view.gridRefreshing')}</div>
        )}

      {vizgridOn && !preflightLoading && preflight?.state !== 'beyond'
        && vizgrid.status === 'computing' && !vizgrid.refreshing && (
          <div className="map-grid-computing" role="status" aria-live="polite">{t('view.computing')}</div>
        )}

      {vizgridOn && !preflightLoading && preflight?.state !== 'beyond' && vizgrid.status === 'gave_up' && (
        <div className="map-grid-compute-gave-up" role="status">{t('view.computeGaveUp')}</div>
      )}

      {/* The one-time tier-switch notice. Precedence: zoom floor > grid error > loading / refreshing >
          notice, so it renders only where none of those does. */}
      {vizgridOn && !preflightLoading && preflight?.state !== 'beyond'
        && vizgridNotice != null && !vizgridLoadingText
        && vizgrid.status !== 'zoom_floor' && vizgrid.status !== 'failed' && (
          <div className="map-grid-status map-vizgrid-tier-notice" role="status" aria-live="polite">
            {vizgridNotice === 'native'
              ? t('vizgrid.notice.native')
              : t('vizgrid.notice.zoomedOut')}
          </div>
        )}

      {/* An ensure refusal, a cells refusal or a network error. Ungated by preflight: a refusal is a
          fact about the data, and it must be readable even where the preflight probe could not run. */}
      {vizgridOn && vizgrid.status === 'failed' && (
        <div className="map-grid-error map-vizgrid-error" role="status">{t('vizgrid.loadFailed')}</div>
      )}

      {/* The one admission disclosure, reusing `surface.substituted`, with the ratio read from the
          served factor. */}
      {vizgridOn && vizgrid.response?.state === 'substituted' && vizgrid.servedFactor != null && (
        <div className="map-grid-disclosure" role="status" data-vizgrid-substituted="true">
          {t('surface.substituted', { ratio: vizgrid.servedFactor.toLocaleString(getLocale()) })}
        </div>
      )}

      {/* Storage for map visualizations is full. It shows as soon as the server serves `session_only`:
          `persist` is job-wide, and a user whose map will not survive the tab should be told before
          the job finishes. */}
      {vizgridOn && vizgrid.sessionOnly && (
        <div
          className="map-grid-disclosure map-vizgrid-storage-full"
          role="status"
          data-vizgrid-storage-full="true"
        >
          {t('vizgrid.storageFull')}
        </div>
      )}
    </>
  );
};
