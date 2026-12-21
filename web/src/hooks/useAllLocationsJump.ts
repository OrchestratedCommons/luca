// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';

/** Where the all-locations map was looking when the user left it for one location. */
export interface AllLocationsView {
  center: [number, number];
  zoom: number;
}

export type OverlayJump = (locationId: number, view: AllLocationsView | null) => void;

/**
 * The all-locations map's state for one results tab: whether it is open, the view to restore on return, and
 * whether the open Location Map was reached from it. The all-locations map is CLOSED while a Location Map is open
 * (one map at a time), so returning re-opens it at the view it was left on.
 *
 * `openMap` is null where the tab cannot open a Location Map; the all-locations map then offers details only.
 */
export function useAllLocationsJump<Row extends { location_id: number }>(
  rows: readonly Row[],
  openMap: ((row: Row) => void) | null,
  openDetails: (row: Row) => void,
) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<AllLocationsView | null>(null);
  const [cameFromAll, setCameFromAll] = useState(false);

  const jump = (opener: (row: Row) => void, toMap: boolean): OverlayJump => (locationId, at) => {
    const row = rows.find((r) => r.location_id === locationId);
    if (!row) return;
    setView(at);
    setCameFromAll(toMap);
    setOpen(false);
    opener(row);
  };

  return {
    /** Spread onto `AllLocationsMapButton`. */
    buttonProps: {
      open,
      // Opened from the button or closed by the user: a fresh start, nothing to restore.
      onOpenChange: (next: boolean) => {
        setView(null);
        setCameFromAll(false);
        setOpen(next);
      },
      initialView: view,
      onOpenLocationMap: openMap ? jump(openMap, true) : undefined,
      onOpenLocationDetails: jump(openDetails, false),
    },
    /** True while the open Location Map was reached from the all-locations map. */
    cameFromAll,
    /** Re-opens the all-locations map where it was left. The caller closes its Location Map. */
    backToAll: () => {
      setCameFromAll(false);
      setOpen(true);
    },
    /** The Location Map was closed or left another way: there is no way back to offer. */
    leave: () => setCameFromAll(false),
  };
}
