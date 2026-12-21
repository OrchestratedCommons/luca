// SPDX-License-Identifier: Apache-2.0
//
// THE chip hint rule, tested once at its source (`useChipHint`). The chips themselves only spread
// these handlers, so a wrong rule here is wrong everywhere; the per-chip test
// (`lowerLeftChipHints.test.tsx`) proves each chip actually uses it.
//
// jsdom has no layout, so the text span's measurements are stubbed: the predicate reads them, and a
// real browser's numbers are what they stand in for.

import { fireEvent, render } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { chipTextHidden, useChipHint } from './useChipHint';
import { chipTextHidden as chipTextHiddenFromTab } from './MapChipTab';

/** A chip shaped like the real ones: one button, its `.map-chip-text` span, and the hint as a SIBLING. */
function Harness({ label, always }: { label: string; always?: boolean }) {
  const { textRef, hintHandlers, hintNode } = useChipHint(label, { always });
  return (
    <div>
      <button type="button" {...hintHandlers}>
        <span className="map-chip-text" ref={textRef}>{label}</span>
      </button>
      {hintNode}
    </div>
  );
}

/** A host whose button can unmount while the hook stays mounted (the Cell detail warning triangle). */
function DetachableHarness({ label, showButton }: { label: string; showButton: boolean }) {
  const { textRef, hintHandlers, hintNode } = useChipHint(label, { always: true });
  return (
    <div>
      {showButton && (
        <button type="button" {...hintHandlers}>
          <span className="map-chip-text" ref={textRef}>{label}</span>
        </button>
      )}
      {hintNode}
    </div>
  );
}

/** Give the text span the measurements a real layout would produce. */
function stubSpan(span: HTMLElement, { width, scrollWidth, clientWidth }: { width: number; scrollWidth: number; clientWidth: number }) {
  span.getBoundingClientRect = () => ({ width } as DOMRect);
  Object.defineProperty(span, 'scrollWidth', { configurable: true, value: scrollWidth });
  Object.defineProperty(span, 'clientWidth', { configurable: true, value: clientWidth });
}

const hint = () => document.querySelector('[role="tooltip"].map-control-hint');

describe('chipTextHidden is re-exported from MapChipTab unchanged', () => {
  it('the re-export IS the shared function (one rule, not a copy)', () => {
    // A second implementation would agree today and drift silently later: existing importers and
    // tests name `MapChipTab`, so the re-export must be the same object the chips use.
    expect(chipTextHiddenFromTab).toBe(chipTextHidden);
  });
});

describe('useChipHint: the hint follows the text visibility', () => {
  it('visible text: pointer-enter and focus open NO hint', () => {
    const { container } = render(<Harness label="Live zoom 16" />);
    stubSpan(container.querySelector('.map-chip-text')!, { width: 80, scrollWidth: 80, clientWidth: 80 });
    const button = container.querySelector('button')!;

    fireEvent.pointerEnter(button);
    expect(hint()).toBeNull();

    fireEvent.focus(button);
    expect(hint()).toBeNull();
  });

  it('hidden text: pointer-enter opens the hint with the label, pointer-leave removes it', () => {
    const { container } = render(<Harness label="Live zoom 16" />);
    stubSpan(container.querySelector('.map-chip-text')!, { width: 0, scrollWidth: 0, clientWidth: 0 });
    const button = container.querySelector('button')!;

    fireEvent.pointerEnter(button);
    expect(hint()?.textContent).toBe('Live zoom 16');

    fireEvent.pointerLeave(button);
    expect(hint()).toBeNull();
  });

  it('hidden text: focus opens it and blur removes it (keyboard follows the same rule)', () => {
    const { container } = render(<Harness label="Live zoom 16" />);
    stubSpan(container.querySelector('.map-chip-text')!, { width: 0, scrollWidth: 0, clientWidth: 0 });
    const button = container.querySelector('button')!;

    fireEvent.focus(button);
    expect(hint()?.textContent).toBe('Live zoom 16');

    fireEvent.blur(button);
    expect(hint()).toBeNull();
  });

  it('always: true opens the hint even when the text is fully visible', () => {
    // The icon-only control (the Cell detail warning triangle): it has no text span at all, so the
    // visibility rule would never open its hint.
    const { container } = render(<Harness label="Sub-pixel cells" always />);
    stubSpan(container.querySelector('.map-chip-text')!, { width: 80, scrollWidth: 80, clientWidth: 80 });
    const button = container.querySelector('button')!;

    fireEvent.pointerEnter(button);
    expect(hint()?.textContent).toBe('Sub-pixel cells');

    fireEvent.pointerLeave(button);
    expect(hint()).toBeNull();
  });
});

describe('useChipHint: the open hint follows the CURRENT label', () => {
  it('rerendering with a new label updates the open hint text', () => {
    // Hover "Live zoom 16" in glyph mode, then wheel-zoom: the hint must show the number on screen
    // now, not the one captured when the pointer entered.
    const { container, rerender } = render(<Harness label="Live zoom 16" />);
    stubSpan(container.querySelector('.map-chip-text')!, { width: 0, scrollWidth: 0, clientWidth: 0 });
    const button = container.querySelector('button')!;

    fireEvent.pointerEnter(button);
    expect(hint()?.textContent).toBe('Live zoom 16');

    rerender(<Harness label="Live zoom 17" />);
    stubSpan(container.querySelector('.map-chip-text')!, { width: 0, scrollWidth: 0, clientWidth: 0 });

    expect(hint()?.textContent).toBe('Live zoom 17');
  });

  it('an empty label closes the open hint', () => {
    const { container, rerender } = render(<Harness label="Sub-pixel cells" always />);
    const button = container.querySelector('button')!;

    fireEvent.pointerEnter(button);
    expect(hint()?.textContent).toBe('Sub-pixel cells');

    rerender(<Harness label="" always />);

    expect(hint()).toBeNull();
  });

  it('unmounting the anchor closes the open hint while the host stays mounted', () => {
    // The Cell detail triangle unmounts when its forced reason clears; no leave/blur event ever
    // reaches it, so the hint would otherwise stay stranded on screen.
    const { rerender } = render(<DetachableHarness label="Sub-pixel cells" showButton />);
    const button = document.querySelector('button')!;

    fireEvent.pointerEnter(button);
    expect(hint()?.textContent).toBe('Sub-pixel cells');

    rerender(<DetachableHarness label="Sub-pixel cells" showButton={false} />);

    expect(hint()).toBeNull();
  });
});
