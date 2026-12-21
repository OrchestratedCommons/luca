// SPDX-License-Identifier: Apache-2.0
//
// A hint must not outlive the gesture that opened it. On a phone a tap leaves focus on the button and
// no pointer ever "leaves" it, so the hint ("Zoom in") stayed drawn over the map while the user
// dragged it; a chip that opens a panel kept its hint drawn across that panel. The shared trigger
// (`useFloatingHintAnchor`) owns the closes asserted here, so every hint on the map gets them.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import MapRail from './MapRail';
import { TOUCH_HINT_MS } from './FloatingHint';

const mapStub = {
  zoomIn: vi.fn(),
  zoomOut: vi.fn(),
  fitBounds: vi.fn(),
} as unknown as Parameters<typeof MapRail>[0]['map'];

function renderRail() {
  return render(
    <I18nextProvider i18n={i18n}>
      <div data-testid="map-surface" />
      <MapRail map={mapStub} fitBounds={null} />
    </I18nextProvider>,
  );
}

const hintEl = () => document.querySelector<HTMLElement>('.floating-hint.map-control-hint');
const zoomIn = () => screen.getByRole('button', { name: i18n.t('rail.zoomIn', { ns: 'map' }) });

/**
 * A pointer event carrying its `pointerType`. jsdom has no PointerEvent, so `fireEvent.pointerDown(el,
 * { pointerType })` drops the field; React derives pointer-enter from `pointerover`.
 */
function pointer(el: HTMLElement, type: 'pointerover' | 'pointerdown' | 'pointerup', pointerType: 'touch' | 'mouse') {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'pointerType', { value: pointerType });
  fireEvent(el, e);
}

/** The events a finger tap delivers to a button, in browser order. */
function tap(el: HTMLElement) {
  pointer(el, 'pointerover', 'touch');
  pointer(el, 'pointerdown', 'touch');
  fireEvent.focus(el);
  pointer(el, 'pointerup', 'touch');
  fireEvent.click(el);
}

beforeEach(() => {
  cleanup();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('FloatingHint: a hint does not outlive its gesture', () => {
  it('a tapped hint closes when the user presses the map (drag start)', () => {
    renderRail();
    tap(zoomIn());
    expect(hintEl()).not.toBeNull();

    pointer(screen.getByTestId('map-surface'), 'pointerdown', 'touch');
    expect(hintEl()).toBeNull();
  });

  it('a tapped hint closes by itself after the touch hold time', () => {
    renderRail();
    tap(zoomIn());
    expect(hintEl()).not.toBeNull();

    act(() => { vi.advanceTimersByTime(TOUCH_HINT_MS + 10); });
    expect(hintEl()).toBeNull();
  });

  it('a mouse click on the button closes the hint, and the focus it leaves does not reopen it', () => {
    renderRail();
    const btn = zoomIn();
    pointer(btn, 'pointerover', 'mouse');
    expect(hintEl()).not.toBeNull();

    pointer(btn, 'pointerdown', 'mouse');
    fireEvent.focus(btn);
    fireEvent.click(btn);
    expect(hintEl()).toBeNull();
  });

  it('a hovered (mouse) hint has no timer: it stays until the pointer leaves', () => {
    renderRail();
    const btn = zoomIn();
    pointer(btn, 'pointerover', 'mouse');
    act(() => { vi.advanceTimersByTime(TOUCH_HINT_MS * 4); });
    expect(hintEl()).not.toBeNull();

    fireEvent.pointerLeave(btn);
    expect(hintEl()).toBeNull();
  });

  it('keyboard focus still opens the hint, and blur closes it', () => {
    renderRail();
    const btn = zoomIn();
    fireEvent.focus(btn);
    expect(hintEl()).not.toBeNull();

    fireEvent.blur(btn);
    expect(hintEl()).toBeNull();
  });
});
