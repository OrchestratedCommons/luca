// SPDX-License-Identifier: Apache-2.0
//
// The Clear chip's panel: one component for every surface that clears. The drawer's Clear menu and
// the Location Map dialog open the same chip panel. Clear sends `hard: false`; Hard clear reads the
// overlap first and opens the one `MapClearDialog`. Both the actions and the consent live in one
// place (`hooks/useVizClear.ts` owns the flow and this component owns its rendering), so a later
// change to the consent rule cannot land on one surface and silently not the other.
//
// Each action carries an explanation, so the control explains itself before it is used. The three
// sentences say what Clear keeps (cells other Lists use), what Hard clear takes (all of it, after a
// confirmation naming those Lists), and what neither touches (the Location, its boundary, its
// results-table figures; the map simply recalculates when it is next viewed). The last two are
// shared, because they are true of both actions and a second copy could drift.

import React from 'react';
import { useTranslation } from 'react-i18next';

import MapClearDialog from './MapClearDialog';
import type { VizClearController } from '../hooks/useVizClear';

export interface MapClearPanelProps {
  /** The flow, from `useVizClear` — the surface's own instance, never a second one. */
  clear: VizClearController;
  /** The `data-testid` prefix for this surface's controls (`drawer-vizgrid`, `mapview-vizgrid`). */
  testId: string;
}

const MapClearPanel: React.FC<MapClearPanelProps> = ({ clear, testId }) => {
  const { t } = useTranslation('map');
  const { busy, notice, warnOpen, warnText, cancelWarn, confirmWarn } = clear;

  return (
    <div className="map-clear-panel" data-testid={`${testId}-panel`}>
      <div className="map-clear-panel__action">
        <button
          type="button"
          className="map-clear-panel__button"
          data-testid={`${testId}-clear`}
          disabled={busy}
          onClick={() => { void clear.clear(false, []); }}
        >
          {t('vizgridClear.clear')}
        </button>
        <p className="map-clear-panel__explain" data-testid={`${testId}-clear-explain`}>
          {t('vizgridClear.clearExplain')}
        </p>
      </div>
      <div className="map-clear-panel__action">
        <button
          type="button"
          className="map-clear-panel__button"
          data-testid={`${testId}-clear-hard`}
          disabled={busy}
          onClick={() => { void clear.openHardClear(); }}
        >
          {t('vizgridClear.hardClearOpen')}
        </button>
        <p className="map-clear-panel__explain" data-testid={`${testId}-hard-explain`}>
          {t('vizgridClear.hardClearExplain')}
        </p>
      </div>
      {/* The two clauses that are true of BOTH actions, stated once. */}
      <p className="map-clear-panel__note" data-testid={`${testId}-keep`}>
        {t('vizgridClear.keepExplain')}
      </p>
      {/* The outcome line (done / kept / unconfirmed) renders INSIDE this panel, beside the actions that produced
          it: the panel is where the reader is looking, and the drawer's own status line keeps the map's own state. */}
      <div role="status" className="map-clear-panel__status" data-testid={`${testId}-panel-status`}>
        {notice ? <span data-testid={`${testId}-clear-message`}>{' '}{notice}</span> : null}
      </div>
      {/* The one consent dialog, opened only after the overlap route answers, so the warning always names
          the Lists the server just reported. Wrapped in a propagation stop: on the drawer it renders inside
          `.drawer-overlay`, whose onClick closes the drawer, and React synthetic clicks bubble. */}
      {warnOpen ? (
        <div onClick={(e) => e.stopPropagation()}>
          <MapClearDialog
            testId={`${testId}-hard-dialog`}
            title={t('vizgridClear.hardClear')}
            message={warnText}
            confirmLabel={t('vizgridClear.hardClear')}
            busy={busy}
            onCancel={cancelWarn}
            onConfirm={confirmWarn}
          />
        </div>
      ) : null}
    </div>
  );
};

export default MapClearPanel;
