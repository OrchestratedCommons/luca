// SPDX-License-Identifier: Apache-2.0
//
// The three lower-left map chips and the Cell detail warning triangle use the SAME haloed hint rule
// as the chip row above them (`useChipHint`). They used to carry the native `title` attribute, which
// the browser drew itself as a box — squeezed and clipped beside the map's edge at phone width, and
// shown as a box at desktop where the label was already on screen.
//
// Two properties per control, and both are the ones that regressed:
//   1. NO `title` attribute (a leftover `title` would keep drawing the box beside the halo).
//   2. In glyph mode (the text span clipped to a sliver) hovering DOES open the haloed hint.
//
// jsdom has no layout, so the text span's measurements are stubbed: width 0 is glyph mode.

import { fireEvent, render } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import i18n from '../../lib/i18n';
import AnalysisLayersToggleChip from '../AnalysisLayersToggleChip';
import CellDetailChip from '../CellDetailChip';
import ZoomLevelIndicator from '../ZoomLevelIndicator';

const mt = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, { ns: 'map', ...opts }) as string;

const hint = () => document.querySelector('[role="tooltip"].map-control-hint');

/** Glyph mode: the text span is clipped to a 1px sliver (MapView.css), so its width is 0 in jsdom. */
function glyphMode(root: HTMLElement) {
  const span = root.querySelector<HTMLElement>('.map-chip-text');
  expect(span, 'the chip must keep its .map-chip-text span: the predicate measures it').not.toBeNull();
  span!.getBoundingClientRect = () => ({ width: 0 } as DOMRect);
  Object.defineProperty(span!, 'scrollWidth', { configurable: true, value: 0 });
  Object.defineProperty(span!, 'clientWidth', { configurable: true, value: 0 });
}

/** Text mode: the whole label is on screen, so its measurements say so. */
function textMode(root: HTMLElement) {
  const span = root.querySelector<HTMLElement>('.map-chip-text')!;
  span.getBoundingClientRect = () => ({ width: 80 } as DOMRect);
  Object.defineProperty(span, 'scrollWidth', { configurable: true, value: 80 });
  Object.defineProperty(span, 'clientWidth', { configurable: true, value: 80 });
}

describe('AnalysisLayersToggleChip: the shared hint rule, not a native title', () => {
  it('carries no title attribute and opens the haloed hint in glyph mode', () => {
    const { container } = render(<AnalysisLayersToggleChip checked={false} onChange={() => {}} />);
    const button = container.querySelector('button')!;
    expect(button.hasAttribute('title'), 'a native title would draw the box beside the halo').toBe(false);

    glyphMode(container);
    fireEvent.pointerEnter(button);
    expect(hint()?.textContent).toBe(button.getAttribute('aria-label'));
    expect(hint()?.textContent).toBe(mt('key.zarrMaster.label'));

    fireEvent.pointerLeave(button);
    expect(hint()).toBeNull();
  });

  it('text mode: the label is on screen, so hovering shows no hint', () => {
    const { container } = render(<AnalysisLayersToggleChip checked={false} onChange={() => {}} />);
    textMode(container);
    fireEvent.pointerEnter(container.querySelector('button')!);
    expect(hint()).toBeNull();
  });
});

describe('CellDetailChip: the shared hint rule, not a native title', () => {
  it('carries no title attribute and opens the haloed hint in glyph mode', () => {
    const { container } = render(<CellDetailChip mode="max" onChange={() => {}} ratio={8} />);
    const button = container.querySelector<HTMLButtonElement>('.cell-detail-chip')!;
    expect(button.hasAttribute('title'), 'a native title would draw the box beside the halo').toBe(false);

    glyphMode(container);
    fireEvent.pointerEnter(button);
    expect(hint()?.textContent).toBe(button.getAttribute('aria-label'));
    // The accessible name is untouched: the hint repeats the SAME label.
    expect(button.getAttribute('aria-label')).toContain(mt('chips.cellDetail'));

    fireEvent.pointerLeave(button);
    expect(hint()).toBeNull();
  });

  it('text mode: the label is on screen, so hovering shows no hint', () => {
    const { container } = render(<CellDetailChip mode="auto" onChange={() => {}} ratio={null} />);
    textMode(container);
    fireEvent.pointerEnter(container.querySelector<HTMLButtonElement>('.cell-detail-chip')!);
    expect(hint()).toBeNull();
  });
});

describe('CellDetailChip warning triangle: its reason shows once, in the popup, not as a halo hint', () => {
  it('carries no title attribute and hovering shows NO halo hint while the reason popup is visible', () => {
    const { container } = render(<CellDetailChip mode="max" onChange={() => {}} ratio={8} merged forcedReason="sub_pixel" />);
    const warning = container.querySelector<HTMLButtonElement>('.cell-detail-warning')!;
    expect(warning.hasAttribute('title'), 'a native title would draw a second box').toBe(false);
    expect(container.querySelector('.cell-detail-warning .map-chip-text')).toBeNull();

    fireEvent.pointerEnter(warning);
    expect(hint()).toBeNull();
    expect(container.querySelector<HTMLElement>('.cell-detail-forced-reason')!.hidden).toBe(false);

    fireEvent.pointerLeave(warning);
    expect(hint()).toBeNull();
  });
});

describe('ZoomLevelIndicator: the shared hint rule, not a native title', () => {
  const props = {
    servedBand: null,
    centerLat: 0,
    projectionMPerPxZ0: 156543.03392,
  };

  it('carries no title attribute and opens the haloed hint in glyph mode', () => {
    const { container } = render(<ZoomLevelIndicator zoom={16} {...props} />);
    const button = container.querySelector<HTMLButtonElement>('.map-live-zoom-chip')!;
    expect(button.hasAttribute('title'), 'a native title would draw the box beside the halo').toBe(false);

    glyphMode(container);
    fireEvent.pointerEnter(button);
    expect(hint()?.textContent).toBe(mt('view.zoomLevelLive', { z: 16 }));
    expect(hint()?.textContent).toBe(button.getAttribute('aria-label'));

    fireEvent.pointerLeave(button);
    expect(hint()).toBeNull();
  });

  it('text mode: the label is on screen, so hovering shows no hint', () => {
    const { container } = render(<ZoomLevelIndicator zoom={16} {...props} />);
    textMode(container);
    fireEvent.pointerEnter(container.querySelector<HTMLButtonElement>('.map-live-zoom-chip')!);
    expect(hint()).toBeNull();
  });
});
