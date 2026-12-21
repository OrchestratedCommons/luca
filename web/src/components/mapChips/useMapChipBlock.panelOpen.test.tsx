// SPDX-License-Identifier: Apache-2.0
import { renderHook, act } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useMapChipBlock } from './useMapChipBlock';

describe('useMapChipBlock.panelOpen', () => {
  it('is derived from the sheet host and the live-zoom panel', () => {
    const { result } = renderHook(() => useMapChipBlock());
    expect(result.current.panelOpen).toBe(false);
    act(() => result.current.handleSheetChange('layers'));
    expect(result.current.panelOpen).toBe(true);
    act(() => result.current.handleSheetChange(null));
    expect(result.current.panelOpen).toBe(false);
    act(() => result.current.handleLiveZoomOpenChange(true));
    expect(result.current.panelOpen).toBe(true);
    act(() => result.current.handleLiveZoomOpenChange(false));
    expect(result.current.panelOpen).toBe(false);
  });
});
