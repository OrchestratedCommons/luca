// SPDX-License-Identifier: Apache-2.0
//
// ONE MODE, EVERY MOUNT.
//
// THIS FILE IS SEPARATE FROM `cellDetailMode.ts` ON PURPOSE. The store holds no React
// import, so it can be exercised as a plain module — subscribe, set, assert the listener fired — with no renderer
// and no act() ceremony. Moving `useSyncExternalStore` into it would drag React into the one file whose behaviour
// is worth testing in isolation. `savedMapKeyTemplates.ts` / `useSavedTemplates.ts` use the same division.
//
// AND, AS THERE, THE POINT IS WHAT THIS DOES *NOT* DO: it does not own state. A hook wrapping `useState` would
// give the location dialog and the drawer their OWN copies of the mode, so pressing the chip on one surface would
// leave the other reading the opposite value — while looking exactly like the shared control it is supposed to be.
// The mode is SHARED PER SESSION; `useSyncExternalStore` over one module-level value is what
// makes that true rather than merely intended.

import { useSyncExternalStore } from 'react';
import {
  getCellDetailMode,
  subscribeCellDetailMode,
  type CellDetailMode,
} from './cellDetailMode';

/** The live cell-detail mode. Every mount reads the same value; nobody refreshes, because there is nothing to refresh. */
export function useCellDetailMode(): CellDetailMode {
  // The third argument is the server snapshot. This app does not server-render, but passing the same getter costs
  // nothing and keeps the hook from throwing if it is ever rendered in a non-browser pass — the same
  // reasoning as the sibling hooks.
  return useSyncExternalStore(subscribeCellDetailMode, getCellDetailMode, getCellDetailMode);
}
