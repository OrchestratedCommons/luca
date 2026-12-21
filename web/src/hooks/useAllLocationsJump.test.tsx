// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useAllLocationsJump } from './useAllLocationsJump';

const ROWS = [{ location_id: 7, name: 'A' }, { location_id: 9, name: 'B' }];
const VIEW = { center: [-14.3, -55.7] as [number, number], zoom: 13 };

describe('useAllLocationsJump', () => {
  it('a jump to a map closes the all-locations map, opens that row, and offers the way back to the same view', () => {
    const openMap = vi.fn();
    const openDetails = vi.fn();
    const { result } = renderHook(() => useAllLocationsJump(ROWS, openMap, openDetails));
    act(() => result.current.buttonProps.onOpenChange(true));
    expect(result.current.buttonProps.open).toBe(true);
    expect(result.current.cameFromAll).toBe(false);

    act(() => result.current.buttonProps.onOpenLocationMap!(9, VIEW));
    expect(openMap).toHaveBeenCalledWith(ROWS[1]);
    expect(openDetails).not.toHaveBeenCalled();
    expect(result.current.buttonProps.open).toBe(false);
    expect(result.current.cameFromAll).toBe(true);

    act(() => result.current.backToAll());
    expect(result.current.buttonProps.open).toBe(true);
    expect(result.current.buttonProps.initialView).toEqual(VIEW);
    expect(result.current.cameFromAll).toBe(false);
  });

  it('a jump to details opens that row and offers no way back', () => {
    const openDetails = vi.fn();
    const { result } = renderHook(() => useAllLocationsJump(ROWS, vi.fn(), openDetails));
    act(() => result.current.buttonProps.onOpenChange(true));
    act(() => result.current.buttonProps.onOpenLocationDetails(7, VIEW));
    expect(openDetails).toHaveBeenCalledWith(ROWS[0]);
    expect(result.current.buttonProps.open).toBe(false);
    expect(result.current.cameFromAll).toBe(false);
  });

  it('closing the Location Map withdraws the way back; opening from the button starts on the whole list', () => {
    const { result } = renderHook(() => useAllLocationsJump(ROWS, vi.fn(), vi.fn()));
    act(() => result.current.buttonProps.onOpenLocationMap!(7, VIEW));
    act(() => result.current.leave());
    expect(result.current.cameFromAll).toBe(false);
    act(() => result.current.buttonProps.onOpenChange(true));
    expect(result.current.buttonProps.initialView).toBeNull();
  });

  it('a location this tab has no row for changes nothing', () => {
    const openMap = vi.fn();
    const { result } = renderHook(() => useAllLocationsJump(ROWS, openMap, vi.fn()));
    act(() => result.current.buttonProps.onOpenChange(true));
    act(() => result.current.buttonProps.onOpenLocationMap!(404, VIEW));
    expect(openMap).not.toHaveBeenCalled();
    expect(result.current.buttonProps.open).toBe(true);
  });

  it('a tab that cannot open a Location Map offers details only', () => {
    const { result } = renderHook(() => useAllLocationsJump(ROWS, null, vi.fn()));
    expect(result.current.buttonProps.onOpenLocationMap).toBeUndefined();
    expect(typeof result.current.buttonProps.onOpenLocationDetails).toBe('function');
  });
});
