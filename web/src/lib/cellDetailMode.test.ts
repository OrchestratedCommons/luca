// SPDX-License-Identifier: Apache-2.0
//
// Tests for the cell-detail mode store.
//
// There is no renderer in this file: the store is React-free, and the behaviour worth checking is
// subscription and notification. Testing it through a component would measure React's scheduling as
// much as the store's contract.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  CELL_DETAIL_MODE_DEFAULT,
  getCellDetailMode,
  setCellDetailMode,
  subscribeCellDetailMode,
  resetCellDetailModeForTests,
} from './cellDetailMode';

describe('the cell-detail mode is ONE value, shared', () => {
  beforeEach(() => {
    resetCellDetailModeForTests();
  });

  it('defaults to MAX: native is the untouched default', () => {
    expect(CELL_DETAIL_MODE_DEFAULT).toBe('max');
    expect(getCellDetailMode()).toBe('max');
  });

  it('the AUTO member SURVIVES the default flip — only the default moved, the member is live and settable (deletion_replacement)', () => {
    // The literal 'auto' remains a valid CellDetailMode member and is reachable by user
    // selection; only the default is 'max'.
    setCellDetailMode('auto');
    expect(getCellDetailMode()).toBe('auto');
    expect(setCellDetailMode('auto') === undefined).toBe(true);
  });

  it('★ TWO SUBSCRIBERS SEE ONE VALUE — the property component state could not give', () => {
    // The location dialog and the drawer both mount the chip. If this store handed out copies, pressing the chip on
    // one surface would leave the other reading the opposite value while looking like the same control.
    const a = vi.fn();
    const b = vi.fn();
    const offA = subscribeCellDetailMode(a);
    const offB = subscribeCellDetailMode(b);

    setCellDetailMode('auto'); // a real change from the 'max' default

    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    expect(getCellDetailMode()).toBe('auto');
    offA();
    offB();
  });

  it('★★ A NO-OP WRITE NOTIFIES NOBODY — this guard is what keeps the chip from becoming a request storm', () => {
    // Every reader feeds this value into a fetch dependency array. A notification that carries no change is a
    // request that carries no change — and on the drawer it aborts and re-issues an in-flight grid fetch.
    const listener = vi.fn();
    const off = subscribeCellDetailMode(listener);

    setCellDetailMode('max'); // already 'max' (the new default)
    expect(listener).not.toHaveBeenCalled();

    setCellDetailMode('auto'); // a real change
    expect(listener).toHaveBeenCalledTimes(1);

    setCellDetailMode('auto'); // again, no change
    expect(listener).toHaveBeenCalledTimes(1);
    off();
  });

  it('unsubscribing actually stops notifications (a listener set that only grows is a leak)', () => {
    const listener = vi.fn();
    const off = subscribeCellDetailMode(listener);
    off();
    setCellDetailMode('auto'); // a real change from the 'max' default
    expect(listener).not.toHaveBeenCalled();
  });

  it('NEGATIVE CONTROL: the listener fires for a REAL change, so the two zeroes above are not vacuous', () => {
    // Without this, a store whose subscribe() did nothing at all would pass both "does not notify" assertions.
    const listener = vi.fn();
    const off = subscribeCellDetailMode(listener);
    setCellDetailMode('auto'); // a real change from the 'max' default
    expect(listener).toHaveBeenCalledTimes(1);
    off();
  });

  it('the test reset always restores AND always notifies, whatever the history', () => {
    // `setCellDetailMode(default)` cannot serve as a reset: it is guarded against no-op writes, so its behaviour
    // would depend on whether the preceding test had changed the mode — a reset whose effect varies with the state
    // it is erasing.
    const listener = vi.fn();
    const off = subscribeCellDetailMode(listener);

    resetCellDetailModeForTests(); // from 'max' — still notifies
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getCellDetailMode()).toBe('max');

    setCellDetailMode('auto');
    resetCellDetailModeForTests(); // from 'auto'
    expect(getCellDetailMode()).toBe('max');
    off();
  });
});
