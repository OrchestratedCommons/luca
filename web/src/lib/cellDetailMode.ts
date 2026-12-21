// SPDX-License-Identifier: Apache-2.0
//
// The cell-detail mode: one value for every surface that renders the analysis grid.
//
// The chip is a two-state DETAIL control: AUTO (the server's own zoom-driven band selection) and MAX (ask for
// the finest band the wire will ADMIT at the current zoom). The mode is shared per session, and two surfaces
// mount the chip — the location dialog (MapView) and the drawer (LocationBoundaryMap). So it cannot be
// component state.
//
// Why an external store and not a hook with `useState`: a hook is not shared state. A hook wrapping `useState`
// gives every caller its OWN snapshot, so the dialog and the drawer would drift apart the instant either one
// toggled.
//
// What is deliberately not copied from the `savedMapKeyTemplates` store: it keys its snapshot cache on the raw
// stored string, because its source is `localStorage` re-parsed into a fresh array on every call and React
// compares snapshots with `Object.is` — without the cache it re-renders forever. None of that applies here: the
// mode is a primitive held in memory, so the value is already a stable snapshot. Reuse the pattern, not the
// machinery.
//
// In memory only — never localStorage, never sessionStorage. That is what "shared per session" means: the value
// lives for this page's lifetime and is gone on reload. It follows the `captureReadinessConfig` posture, and it
// is the reason this module holds no persistence at all.
//
// Open question: whether MAX should persist (in the saved map configuration, or across a reload) is not
// settled. Until it is, the default below is the whole of the configuration story and it is stated in one place.

/** AUTO = the server's zoom-driven selection. MAX = ask for the finest ADMISSIBLE band. */
export type CellDetailMode = 'auto' | 'max';

/**
 * The default, in one place.
 *
 * MAX — the native render is the default: on first open of Details, with no user interaction, the Cell-detail
 * chip reads `Max` and the grid request carries the (zoom, band, agg) tuple from
 * `finestAdmissibleBand` — the finest band the wire will admit. The served factor is
 * the server's budget, not a client promise: at z16 it resolves to 1x, and at lower zooms the server MAY coarsen
 * with the budget notice (that is expected, not a failure — demanding a literal 1x at an arbitrary zoom would be
 * unsatisfiable and would be met by raising the render budget, the wrong lever).
 *
 * The default stays in exactly one place — that is why this is a named export
 * rather than inlined at the call sites. The mode is shared per session (one store)
 * across the Details drawer AND the location dialog (MapView); flipping the default
 * makes BOTH surfaces native-by-default, and a per-surface default would be a second copy of the same intent.
 */
export const CELL_DETAIL_MODE_DEFAULT: CellDetailMode = 'max';

type Listener = () => void;

const listeners = new Set<Listener>();
let mode: CellDetailMode = CELL_DETAIL_MODE_DEFAULT;

/** `getSnapshot` for `useSyncExternalStore`. A primitive is its own stable snapshot — no cache needed or wanted. */
export function getCellDetailMode(): CellDetailMode {
  return mode;
}

/** Subscribe to mode changes. Returns the unsubscribe, as `useSyncExternalStore` requires. */
export function subscribeCellDetailMode(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Set the mode and notify every mount.
 *
 * A no-op write notifies nobody. Setting the mode to the value it already holds must not wake subscribers: every
 * surface that reads this value also feeds it into a fetch dependency array, so a spurious notification is a
 * spurious REQUEST — and on the drawer that request aborts and restarts an in-flight grid fetch. The guard is here,
 * in the one writer, rather than at each reader.
 */
export function setCellDetailMode(next: CellDetailMode): void {
  if (next === mode) return;
  mode = next;
  for (const listener of Array.from(listeners)) listener();
}

/**
 * The opening rule, in one place.
 *
 * Every Location map opens with the user's choice at Max, even if Auto was chosen earlier in the session.
 * The choice is still shared per session while a map is open (the store above is unchanged); what this adds is
 * that OPENING a Location map re-states the default. So a dialog or drawer opened at a fit zoom where native
 * cannot be drawn opens in the FORCED AUTO state — the user's choice is Max, the screen cannot show it, and the
 * map says so — rather than silently inheriting an Auto choice made earlier.
 *
 * It reuses `setCellDetailMode`, whose no-op guard is exactly right here: opening a map while the mode is
 * already the default notifies nobody, so no spurious re-fetch is triggered by a plain open.
 */
export function resetCellDetailModeOnOpen(): void {
  setCellDetailMode(CELL_DETAIL_MODE_DEFAULT);
}

/**
 * Test seam. The module holds process-global state, so a test that
 * flips the mode would leak into every later test in the same file. `setCellDetailMode` cannot serve as the reset:
 * it is guarded against no-op writes, so calling it with the default after a test that never changed the mode
 * notifies nobody, while calling it after a test that did notifies — a reset whose behaviour depends on the history
 * it is trying to erase. This one always restores and always notifies.
 */
export function resetCellDetailModeForTests(): void {
  mode = CELL_DETAIL_MODE_DEFAULT;
  for (const listener of Array.from(listeners)) listener();
}
