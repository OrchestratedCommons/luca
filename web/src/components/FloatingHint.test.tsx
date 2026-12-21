// SPDX-License-Identifier: Apache-2.0
//
// The map's floating hints render through the SHARED helper, outside the map's clipping box.
// jsdom has no layout (every rect is zero-sized and the CSS is not applied), so this asserts the
// mechanism: the hint is portalled to <body> (so no map container can clip it), it carries the
// shared `floating-hint` class, and its width is STATED at the readable minimum by the placement
// rule rather than inherited from the map container. The rule's geometry is asserted in
// lib/floatingPlacement.test.ts, and the pixel readout's own portalled render in
// MapLayers.vizgrid.readout.test.tsx.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import { floatingMinWidth } from '../lib/floatingPlacement';
import MapRail from './MapRail';

/** A map stub: the rail only calls zoomIn/zoomOut/fitBounds. */
const mapStub = {
  zoomIn: vi.fn(),
  zoomOut: vi.fn(),
  fitBounds: vi.fn(),
} as unknown as Parameters<typeof MapRail>[0]['map'];

function renderRail() {
  return render(
    <I18nextProvider i18n={i18n}>
      <MapRail map={mapStub} fitBounds={null} />
    </I18nextProvider>,
  );
}

/** The hint currently in the document, if any. */
function hintEl(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.floating-hint.map-control-hint');
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('FloatingHint (map control hints)', () => {
  it('shows the zoom-in hint on hover, portalled out of the map and at the readable minimum width', () => {
    renderRail();
    expect(hintEl()).toBeNull();

    fireEvent.pointerEnter(screen.getByRole('button', { name: i18n.t('rail.zoomIn', { ns: 'map' }) }));

    const hint = hintEl();
    expect(hint).not.toBeNull();
    // Portalled to <body>: the map's box cannot clip it.
    expect(hint!.parentElement).toBe(document.body);
    expect(hint!.textContent).toBe(i18n.t('rail.zoomIn', { ns: 'map' }));
    // The width is stated by the shared rule, never inherited from the anchor's container.
    expect(parseFloat(hint!.style.width)).toBeGreaterThanOrEqual(floatingMinWidth(window.innerWidth));
  });

  it('dismisses the hint when the pointer leaves the button', () => {
    renderRail();
    const zoomOut = screen.getByRole('button', { name: i18n.t('rail.zoomOut', { ns: 'map' }) });

    fireEvent.pointerEnter(zoomOut);
    expect(hintEl()?.textContent).toBe(i18n.t('rail.zoomOut', { ns: 'map' }));

    fireEvent.pointerLeave(zoomOut);
    expect(hintEl()).toBeNull();
  });

  it('shows the hint on keyboard focus and hides it on blur', () => {
    renderRail();
    const fit = screen.getByRole('button', { name: i18n.t('rail.zoomToFit', { ns: 'map' }) });

    fireEvent.focus(fit);
    expect(hintEl()?.textContent).toBe(i18n.t('rail.zoomToFit', { ns: 'map' }));

    fireEvent.blur(fit);
    expect(hintEl()).toBeNull();
  });

  it('no longer carries the native title the squeezed pop-up came from', () => {
    renderRail();
    const zoomIn = screen.getByRole('button', { name: i18n.t('rail.zoomIn', { ns: 'map' }) });
    expect(zoomIn.getAttribute('title')).toBeNull();
    // the accessible name is unchanged
    expect(zoomIn.getAttribute('aria-label')).toBe(i18n.t('rail.zoomIn', { ns: 'map' }));
  });
});
