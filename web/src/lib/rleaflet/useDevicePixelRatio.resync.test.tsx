// SPDX-License-Identifier: Apache-2.0
//
// False-negative guard for `useDevicePixelRatio`.
//
// The hook must never read DPR once and freeze it. In a browser exposing only a legacy
// `MediaQueryList.addListener`, or no media-query event surface at all, a missing
// `matchMedia`/`addEventListener` must not make the hook return early and drop the
// `resize`-based resync. A stale high DPR reads as not below the floor, a false negative at
// exactly the zoom where presence must be preserved. The hook must resync DPR through a
// `resize` listener (+ legacy `addListener`, + polling fallback) so a display migration / zoom
// change is never invisible.
import { describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { useDevicePixelRatio } from './index';

// ── the probe ──────────────────────────────────────────────────────────────────────
function Probe({ holder }: { holder: { current: number } }) {
  holder.current = useDevicePixelRatio();
  return null;
}

/** Reset to a browser that exposes NO media-query event surface. */
function stubNoMatchMedia() {
  vi.stubGlobal('matchMedia', undefined);
}

describe('useDevicePixelRatio — resync when matchMedia is unavailable (FIX 1)', () => {
  it('RED: DPR goes stale-HIGH → a resize must resync so the floor still reports below', () => {
    stubNoMatchMedia();
    (window as unknown as { devicePixelRatio: number }).devicePixelRatio = 1;
    const holder = { current: -1 };
    render(<Probe holder={holder} />);
    expect(holder.current).toBe(1);

    // The display migrates to DPR 2 (zoom-in / new monitor). With no matchMedia event
    // surface the hook must still hear the change via the `resize` fallback.
    (window as unknown as { devicePixelRatio: number }).devicePixelRatio = 2;
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(holder.current, 'DPR must resync on resize — never read once and frozen').toBe(2);

    // And back down to DPR 1 (zoom-out), the stale-high direction that would read as
    // not below floor. The hook must follow the change in both directions.
    (window as unknown as { devicePixelRatio: number }).devicePixelRatio = 1;
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(holder.current, 'DPR must resync back down on resize').toBe(1);
  });
});
