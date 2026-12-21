// SPDX-License-Identifier: Apache-2.0
//
// The chip hint is only for a label the user cannot read. In text mode the label is on screen, so
// hovering or focusing the chip must NOT repeat it in a floating hint; in glyph mode (the text span
// clipped to a sliver) or when the text is ellipsis-truncated, the hint is the only place the name
// appears and must still open. jsdom has no layout, so the measurements are stubbed here.

import { fireEvent, render } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import type { MutableRefObject } from 'react';
import i18n from '../../lib/i18n';
import MapChipTab, { chipTextHidden } from './MapChipTab';
import type { SheetId } from './types';

const mt = (key: string) => i18n.t(key, { ns: 'map' }) as string;

const refs = (): MutableRefObject<Record<SheetId, HTMLButtonElement | null>> => ({
  current: { config: null, datasets: null, basemap: null, style: null, time: null, layers: null, clear: null },
});

function renderTab(sheet: SheetId) {
  return render(
    <div className="map-chip-zone">
      <MapChipTab sheet={sheet} uid="u" tabRefs={refs()} activeSheet={null} focusedSheet={undefined}
        onSheetChange={() => {}} onFocusedSheetChange={() => {}} />
    </div>,
  );
}

/** Give the text span the measurements a real layout would produce. */
function stubSpan(span: HTMLElement, { width, scrollWidth, clientWidth }: { width: number; scrollWidth: number; clientWidth: number }) {
  span.getBoundingClientRect = () => ({ width } as DOMRect);
  Object.defineProperty(span, 'scrollWidth', { configurable: true, value: scrollWidth });
  Object.defineProperty(span, 'clientWidth', { configurable: true, value: clientWidth });
}

const hint = () => document.querySelector('[role="tooltip"].map-control-hint');

describe('chipTextHidden', () => {
  it('a missing span is hidden', () => {
    expect(chipTextHidden(null)).toBe(true);
  });

  it('a span clipped to zero width (glyph mode) is hidden', () => {
    const span = { getBoundingClientRect: () => ({ width: 0 } as DOMRect), scrollWidth: 0, clientWidth: 0 };
    expect(chipTextHidden(span as unknown as HTMLElement)).toBe(true);
  });

  it('a span whose text is wider than its box (truncated) is hidden', () => {
    const span = { getBoundingClientRect: () => ({ width: 80 } as DOMRect), scrollWidth: 120, clientWidth: 80 };
    expect(chipTextHidden(span as unknown as HTMLElement)).toBe(true);
  });

  it('a span showing its whole label is not hidden', () => {
    const span = { getBoundingClientRect: () => ({ width: 80 } as DOMRect), scrollWidth: 80, clientWidth: 80 };
    expect(chipTextHidden(span as unknown as HTMLElement)).toBe(false);
  });
});

describe('the chip hint follows the text visibility', () => {
  it('text visible: pointer-enter and focus open no hint', () => {
    const { container } = renderTab('time');
    stubSpan(container.querySelector('.map-chip-text')!, { width: 80, scrollWidth: 80, clientWidth: 80 });
    const button = container.querySelector('button')!;

    fireEvent.pointerEnter(button);
    expect(hint()).toBeNull();

    fireEvent.focus(button);
    expect(hint()).toBeNull();
  });

  it('glyph mode: pointer-enter opens the hint with the label, pointer-leave removes it', () => {
    const { container } = renderTab('time');
    stubSpan(container.querySelector('.map-chip-text')!, { width: 0, scrollWidth: 0, clientWidth: 0 });
    const button = container.querySelector('button')!;

    fireEvent.pointerEnter(button);
    expect(hint()?.textContent).toBe(mt('chips.time'));

    fireEvent.pointerLeave(button);
    expect(hint()).toBeNull();
  });
});
