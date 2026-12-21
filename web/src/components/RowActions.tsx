// SPDX-License-Identifier: Apache-2.0
//
// The row's actions (DETAILS always; MAP only when a caller passes `onMap`, so a tab with no map view of its own offers none),
// rendered from ONE component in TWO places of a locations table so that they are reachable at every width without horizontal scroll:
//   - `placement="wide"`   — the trailing actions column (the desktop layout);
//   - `placement="narrow"` — stacked inside the row's FIRST cell (the order column), shown only at narrow widths.
// Exactly ONE placement is in the DOM at a time: the component reads the SAME media query DataTable.css uses
// (`(max-width: 480px)`) through `matchMedia` and renders only the placement for the current width, so the document
// never carries interactive controls inside a hidden element, and the accessibility tree always exposes one pair.
// DataTable.css lays the narrow pair out stacked and hides the trailing column's cells at that width, so no empty
// column is left behind. Both placements call the SAME handlers.
import React, { useEffect, useState } from 'react';

export type RowActionsPlacement = 'wide' | 'narrow';

export interface RowActionsProps {
  placement: RowActionsPlacement;
  detailsLabel: string;
  /** The Map button's label; the button renders only when `onMap` is also given. */
  mapLabel?: string;
  onDetails: () => void;
  /** Absent: no Map button (a tab with no map view of its own offers none). */
  onMap?: () => void;
}

/** Column meta the table reads to tag the trailing actions column's cells (hidden at narrow widths). */
export const ACTIONS_COLUMN_META = { actions: true } as const;

/** The ONE breakpoint, byte-equal to the `@media` rule in DataTable.css (AlertsTab.css and MapLayers.css share it). */
export const NARROW_ACTIONS_QUERY = '(max-width: 480px)';

/** The breakpoint's pixel value, for the fallback decider below (kept equal to NARROW_ACTIONS_QUERY). */
const NARROW_ACTIONS_MAX_PX = 480;

/** The same question the CSS asks, answered without `matchMedia`: the window's own width against the breakpoint. */
function narrowByWidth(): boolean {
  return typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth <= NARROW_ACTIONS_MAX_PX;
}

/** Whether the viewport matches the narrow breakpoint. Decided by `matchMedia` on the CSS's own query; where that API
 *  is unavailable the window width answers the same question (never a fixed default: a fixed "wide" at a narrow width
 *  would leave a table with the trailing column hidden by CSS and no pair rendered). jsdom: no matchMedia, innerWidth
 *  1024, so the wide placement renders. */
export function useNarrowViewport(): boolean {
  const [narrow, setNarrow] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(NARROW_ACTIONS_QUERY).matches : narrowByWidth(),
  );
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    if (typeof window.matchMedia !== 'function') {
      const onResize = () => setNarrow(narrowByWidth());
      onResize();
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }
    const mql = window.matchMedia(NARROW_ACTIONS_QUERY);
    const sync = () => setNarrow(mql.matches);
    sync();
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', sync);
      return () => mql.removeEventListener('change', sync);
    }
    // legacy MediaQueryList API
    mql.addListener(sync);
    return () => mql.removeListener(sync);
  }, []);
  return narrow;
}

const RowActions: React.FC<RowActionsProps> = ({ placement, detailsLabel, mapLabel, onDetails, onMap }) => {
  const narrow = useNarrowViewport();
  // one placement in the DOM at a time: narrow at <= 480px, wide otherwise
  if ((placement === 'narrow') !== narrow) return null;
  return (
    <div className={`row-actions row-actions--${placement}`} data-placement={placement}>
      <button
        type="button"
        className="action-button"
        onClick={(e) => {
          e.stopPropagation();
          onDetails();
        }}
      >
        {detailsLabel}
      </button>
      {onMap && (
        <button
          type="button"
          className="action-button"
          onClick={(e) => {
            e.stopPropagation();
            onMap();
          }}
        >
          {mapLabel}
        </button>
      )}
    </div>
  );
};

export default RowActions;
