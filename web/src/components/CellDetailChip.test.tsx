// SPDX-License-Identifier: Apache-2.0

// The Cell detail chip's label and state.
//
// The property under test is that the chip reports what the server did. Every assertion here is about the label
// being a statement about the RESULT (the achieved factor) rather than about what the control asked for.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import i18n from '../lib/i18n';
import CellDetailChip from './CellDetailChip';

const chipName = () => i18n.t('chips.cellDetail', { ns: 'map' });
const autoDetail = () => i18n.t('chips.cellDetailAuto', { ns: 'map' });
const maxDetail = (ratio: number) => i18n.t('chips.cellDetailMax', { ns: 'map', ratio });
const maxBare = () => i18n.t('chips.cellDetailMaxBare', { ns: 'map' });
const autoRatio = (ratio: number) => i18n.t('chips.cellDetailAutoRatio', { ns: 'map', ratio });
const composed = (detail: string) =>
  i18n.t('chips.withDetail', { ns: 'map', name: chipName(), detail });

describe('Cell detail chip', () => {
  it('AUTO: reads "Cell detail · Auto" and is NOT pressed', () => {
    render(<CellDetailChip mode="auto" onChange={() => {}} ratio={null} />);
    const btn = screen.getByRole('button');
    expect(btn.getAttribute('aria-label')).toBe(composed(autoDetail()));
    // AUTO is the untouched default. Marking it pressed would make every user who never touched the control read as
    // having engaged it.
    expect(btn.getAttribute('aria-pressed')).toBe('false');
  });

  it('MAX with an achieved factor: reads the FACTOR, and is pressed', () => {
    render(<CellDetailChip mode="max" onChange={() => {}} ratio={8} />);
    const btn = screen.getByRole('button');
    expect(btn.getAttribute('aria-label')).toBe(composed(maxDetail(8)));
    expect(btn.getAttribute('aria-pressed')).toBe('true');
  });

  it('MAX at native: 1x source', () => {
    render(<CellDetailChip mode="max" onChange={() => {}} ratio={1} />);
    expect(screen.getByRole('button').getAttribute('aria-label')).toBe(composed(maxDetail(1)));
  });

  it('★★ MAX WITH NOTHING SERVED: the chip WITHHOLDS the claim rather than printing an empty operand', () => {
    // The label has three forms, and this is a fourth state they do not cover: MAX pressed while the grid
    // is computing, beyond, or refused, so there is no achieved factor to report. Rendering the MAX string with an
    // empty ratio would produce exactly the malformed claim the wire copy already guards against elsewhere, and a
    // claim missing the one number it exists to carry is worse than no claim.
    render(<CellDetailChip mode="max" onChange={() => {}} ratio={null} />);
    const btn = screen.getByRole('button');
    // The chip withholds the FACTOR, not the MODE. A bare name would drop the word "Max" while the control read as
    // pressed, and on the drawer that is the guaranteed path after every toggle, not a rare state.
    expect(btn.getAttribute('aria-label')).toBe(composed(maxBare()));
    // Still pressed: the control IS engaged; it simply has no FACTOR to state yet.
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    // The withheld half is the operand: no factor, no "source" claim.
    expect(btn.textContent).not.toMatch(/source/i);
  });

  it('a non-finite ratio is also withheld (NaN is not a factor)', () => {
    render(<CellDetailChip mode="max" onChange={() => {}} ratio={Number.NaN} />);
    expect(screen.getByRole('button').getAttribute('aria-label')).toBe(composed(maxBare()));
  });

  it('★★ AUTO CARRIES THE ACHIEVED FACTOR WHEN THE VIEW IS COARSENED', () => {
    // The factor appears in AUTO too. The server treats served_agg > 1 as `overview`, and the band table's
    // minimum agg is 1, so below z16 the view IS coarsened by the server's own test, and the chip is where that is
    // stated.
    render(<CellDetailChip mode="auto" onChange={() => {}} ratio={125} />);
    const btn = screen.getByRole('button');
    expect(btn.getAttribute('aria-label')).toBe(composed(autoRatio(125)));
    expect(btn.textContent).toMatch(/125/);
    // AUTO is still the untouched default: carrying a factor is not the same as being engaged.
    expect(btn.getAttribute('aria-pressed')).toBe('false');
  });

  it('★★ AUTO AT NATIVE STATES 1x — THE SETTLED STATE MUST NOT LOOK LIKE THE UNSETTLED ONE (15e)', () => {
    // The factor appears whenever a completed response exists. The assertion is built around the one thing that
    // must hold regardless of copy: `null` is always bare, and `1` must be DISTINGUISHABLE from `null`. WHICH STRING
    // carries that is a copy decision that may change; pinning the invariant rather than the copy keeps this test
    // from inverting for a reason that is not a defect.
    const { rerender } = render(<CellDetailChip mode="auto" onChange={() => {}} ratio={1} />);
    const atNative = screen.getByRole('button').getAttribute('aria-label');
    expect(atNative).toBe(composed(autoRatio(1)));

    rerender(<CellDetailChip mode="auto" onChange={() => {}} ratio={null} />);
    const atNull = screen.getByRole('button').getAttribute('aria-label');
    expect(atNull).toBe(composed(autoDetail()));

    // The load-bearing line: whatever the copy, a COMPLETED NATIVE response and NO RESPONSE AT ALL must never
    // render identically, because otherwise nothing compares the two renderings to each other.
    expect(atNative).not.toBe(atNull);
  });

  it('AUTO with NO completed response is bare — and after 15e it is the ONLY state that is', () => {
    render(<CellDetailChip mode="auto" onChange={() => {}} ratio={null} />);
    expect(screen.getByRole('button').getAttribute('aria-label')).toBe(composed(autoDetail()));
  });

  it('NEGATIVE CONTROL: a non-finite ratio never reaches AUTO’s factor branch either', () => {
    // `Number.isFinite` is the ONLY thing standing between a NaN ratio and a label reading "Auto, NaNx source"
    // (NaN > 1 is false only by JavaScript's comparison rules, not by an intended check), so it is tested directly.
    render(<CellDetailChip mode="auto" onChange={() => {}} ratio={Number.NaN} />);
    expect(screen.getByRole('button').getAttribute('aria-label')).toBe(composed(autoDetail()));
  });

  it('one tap toggles, in BOTH directions', () => {
    const onChange = vi.fn();
    const { rerender } = render(<CellDetailChip mode="auto" onChange={onChange} ratio={null} />);
    fireEvent.click(screen.getByRole('button'));
    expect(onChange).toHaveBeenLastCalledWith('max');

    rerender(<CellDetailChip mode="max" onChange={onChange} ratio={8} />);
    fireEvent.click(screen.getByRole('button'));
    expect(onChange).toHaveBeenLastCalledWith('auto');
  });

  it('★ THE 390 PROPERTY, SATISFIED BY CONSTRUCTION: the SAME label is in the accessible name AND the text span', () => {
    // At 390 the chip block is glyph-only and only `.map-chip-text` is clipped, so the factor reaches a screen
    // reader precisely because the accessible name already carries it. Asserting the two are EQUAL is what keeps a
    // future "helpful" second aria string from drifting away from what is on screen.
    const { container } = render(<CellDetailChip mode="max" onChange={() => {}} ratio={8} />);
    const btn = screen.getByRole('button');
    const span = container.querySelector('.map-chip-text');
    expect(span).not.toBeNull();
    expect(span!.textContent).toBe(btn.getAttribute('aria-label'));
    // The label reaches the user as the haloed hint (`useChipHint`) and, in glyph mode, through the
    // floating hint; the native `title` box is gone, so there is no second, un-haloed copy of the name.
    expect(btn.hasAttribute('title')).toBe(false);
  });

  it('it is a plain button, NOT a tab, and carries the stable class the fold policy keys on', () => {
    // `aria-pressed` is invalid on `role="tab"`, and foldPolicy's NEVER_FOLD row selects `.cell-detail-chip`; a
    // renamed class would silently disarm that row's browser sweep.
    const { container } = render(<CellDetailChip mode="auto" onChange={() => {}} ratio={null} />);
    const btn = screen.getByRole('button');
    expect(btn.getAttribute('role')).toBeNull();
    expect(container.querySelector('.cell-detail-chip')).not.toBeNull();
  });

  it('★★ 15f — THE FACTOR SURVIVES GLYPH MODE: a readout span carries it, aria-hidden', () => {
    // The chip carries the coarsening notice. That fails in glyph mode, where MapView.css clips `.map-chip-text` to
    // a 1px sliver: at 390 the factor would be visible nowhere, reachable only by hover (which touch does not have)
    // or a tap. The readout is the shipped Live-zoom idiom.
    const { container } = render(<CellDetailChip mode="auto" onChange={() => {}} ratio={16} />);
    const value = container.querySelector('.map-chip-value');
    expect(value, 'a factor exists, so the glyph-mode readout must be rendered').not.toBeNull();
    expect(value!.getAttribute('data-value')).toBe('16x');
    // `aria-hidden` is deliberate: the accessible name already carries the factor, so exposing
    // it twice creates two sources for one fact that can drift apart.
    expect(value!.getAttribute('aria-hidden')).toBe('true');
    // And it must not have been added by duplicating the whole label into the readout.
    expect(value!.textContent).toBe('');
  });

  it('★ 15f NEGATIVE CONTROL: with NO completed response there is no readout to render', () => {
    // The same predicate the label uses, deliberately not a second one. Without this the span could render an
    // empty `data-value` and glyph mode would show a bare "x", a malformed claim in the one mode that cannot
    // be read any other way.
    const { container } = render(<CellDetailChip mode="auto" onChange={() => {}} ratio={null} />);
    expect(container.querySelector('.map-chip-value')).toBeNull();
  });
});

// The forced reason is an openable warning, not a permanent paragraph.
//
// The always-on sentence beside the chip is clutter; the caveat is an orange warning you can open. Three things
// are witnessed here, in jsdom:
//   1. the paragraph is GONE in every state (the popup element is `hidden` until it is opened);
//   2. the triangle exists exactly on the SAME predicate that makes Max unavailable, never for a user-chosen Auto
//      or a native Max;
//   3. the reason is reachable by hover, focus and tap, opening it changes NO mode, and the accessibility the
//      always-on paragraph carried (the chip's description, the triangle's name and tab order) survives.
const reasonText = (r: 'sub_pixel' | 'envelope') =>
  i18n.t(r === 'envelope' ? 'chips.cellDetailForcedEnvelope' : 'chips.cellDetailForcedSubPixel', { ns: 'map' });

const warningOf = (c: HTMLElement) => c.querySelector<HTMLButtonElement>('[data-cell-detail-warning]');
const popupOf = (c: HTMLElement) => c.querySelector<HTMLElement>('.cell-detail-forced-reason');

describe('no always-on notice; the triangle is on the SAME predicate as the forced state', () => {
  it('forced (sub_pixel): the triangle renders and NO reason paragraph is visible', () => {
    const { container } = render(
      <CellDetailChip mode="max" onChange={() => {}} ratio={8} merged forcedReason="sub_pixel" />,
    );
    const warning = warningOf(container);
    expect(warning, 'the warning triangle must render when the screen forced the merge').not.toBeNull();
    expect(warning!.getAttribute('data-cell-detail-warning')).toBe('sub_pixel');

    // The reason EXISTS (the chip's description depends on it) and is NOT SHOWN: `hidden` is the browser's own
    // "not rendered", which is what "no visible reason paragraph in any state" means.
    const popup = popupOf(container);
    expect(popup, 'the reason element must exist so the chip can describe itself in every state').not.toBeNull();
    expect(popup!.hidden, 'the always-on paragraph is gone until the warning is opened').toBe(true);
    expect(popup!.textContent).toBe(reasonText('sub_pixel'));
  });

  it('forced (envelope): the triangle renders for the OTHER reason too — one predicate, not one string', () => {
    const { container } = render(
      <CellDetailChip mode="max" onChange={() => {}} ratio={8} merged forcedReason="envelope" />,
    );
    const warning = warningOf(container);
    expect(warning, 'the envelope reason gets the same warning as the sub-pixel one').not.toBeNull();
    expect(warning!.getAttribute('data-cell-detail-warning')).toBe('envelope');
    expect(popupOf(container)!.hidden).toBe(true);
    expect(popupOf(container)!.textContent).toBe(reasonText('envelope'));
  });

  it('user-chosen Auto: no triangle and no reason element at all', () => {
    const { container } = render(<CellDetailChip mode="auto" onChange={() => {}} ratio={8} merged />);
    expect(warningOf(container), 'a merge the USER chose is not a forced state').toBeNull();
    expect(popupOf(container)).toBeNull();
    expect(container.querySelector('.cell-detail-forced-reason')).toBeNull();
  });

  it('native Max: no triangle and no reason element at all', () => {
    const { container } = render(<CellDetailChip mode="max" onChange={() => {}} ratio={1} />);
    expect(warningOf(container), 'native cells are not a forced state').toBeNull();
    expect(popupOf(container)).toBeNull();
  });
});

describe('the popup opens by hover, focus and tap; the chip stays accessible', () => {
  function renderForced(onChange = vi.fn()) {
    const view = render(
      <CellDetailChip mode="max" onChange={onChange} ratio={8} merged forcedReason="sub_pixel" />,
    );
    return { ...view, onChange, warning: warningOf(view.container)!, popup: popupOf(view.container)!, chip: view.container.querySelector<HTMLButtonElement>('.cell-detail-chip')! };
  }

  it('hover opens it and pointer-out closes it (the pointer path)', () => {
    const h = renderForced();
    expect(h.popup.hidden).toBe(true);
    fireEvent.pointerOver(h.warning);
    expect(h.popup.hidden, 'hovering the triangle must show the reason').toBe(false);
    fireEvent.pointerOut(h.warning);
    expect(h.popup.hidden, 'the pointer leaving closes it again').toBe(true);
  });

  it('keyboard focus opens it and blur closes it (the keyboard path)', () => {
    const h = renderForced();
    fireEvent.focus(h.warning);
    expect(h.popup.hidden, 'focusing the triangle must show the reason').toBe(false);
    fireEvent.blur(h.warning);
    expect(h.popup.hidden, 'blur closes it').toBe(true);
  });

  it('a tap opens it, a second tap closes it, and Escape closes it (the touch path)', () => {
    const h = renderForced();
    fireEvent.click(h.warning);
    expect(h.popup.hidden, 'a tap must show the reason').toBe(false);
    fireEvent.click(h.warning);
    expect(h.popup.hidden, 'a second tap closes it — a tap has no pointer-out to rely on').toBe(true);

    fireEvent.click(h.warning);
    expect(h.popup.hidden).toBe(false);
    fireEvent.keyDown(h.warning, { key: 'Escape' });
    expect(h.popup.hidden, 'Escape closes it').toBe(true);
  });

  it('a tap-opened popup closes on a tap OUTSIDE it', () => {
    const h = renderForced();
    fireEvent.click(h.warning);
    expect(h.popup.hidden).toBe(false);
    fireEvent.pointerDown(document.body);
    expect(h.popup.hidden, 'a tap elsewhere must dismiss a tap-opened popup').toBe(true);
  });

  it('★ the popup and its PIN do not OUTLIVE the forced state that explains them', () => {
    // A TAP sets `open` AND `pinned`, and neither can be cleared by a pointerleave or a blur once the warning
    // button is unmounted. The reason can clear while the popup is open (the user zooms with the wheel while
    // hovering), and if `open` survived that, the reason would reappear with NO user action the next time the
    // screen forced the merge: exactly the always-on notice this design removed.
    const { container, rerender } = render(
      <CellDetailChip mode="max" onChange={() => {}} ratio={8} merged forcedReason="sub_pixel" />,
    );
    fireEvent.click(warningOf(container)!);
    expect(popupOf(container)!.hidden).toBe(false);

    // The forced state clears: the button unmounts, so no pointerleave and no blur can arrive.
    rerender(<CellDetailChip mode="max" onChange={() => {}} ratio={1} />);
    expect(warningOf(container), 'native cells carry no triangle').toBeNull();

    // ... and when the forced state RETURNS, the popup must be closed, because the user has done nothing.
    rerender(<CellDetailChip mode="max" onChange={() => {}} ratio={8} merged forcedReason="sub_pixel" />);
    expect(popupOf(container)!.hidden, 'the popup must not outlive the state it explains').toBe(true);
  });

  it('★ ACTIVATING THE TRIANGLE CHANGES NO MODE — the whole reason it is a sibling, not a child', () => {
    const h = renderForced();
    fireEvent.click(h.warning);
    fireEvent.keyDown(h.warning, { key: 'Enter' });
    expect(h.onChange, 'the warning must never toggle Auto/Max').not.toHaveBeenCalled();

    // Positive control: with NO forced state the chip DOES toggle, so "no call" above is not a dead handler.
    const free = render(<CellDetailChip mode="max" onChange={h.onChange} ratio={1} />);
    fireEvent.click(free.container.querySelector<HTMLButtonElement>('.cell-detail-chip')!);
    expect(h.onChange).toHaveBeenCalledWith('auto');
  });

  it('the triangle has an accessible name and is IN THE TAB ORDER', () => {
    const h = renderForced();
    expect(h.warning.getAttribute('aria-label')).toBe(reasonText('sub_pixel'));
    // The triangle carries no halo hint (its reason shows once, in the popup) and no
    // native `title` box: the accessible name is unchanged.
    expect(h.warning.hasAttribute('title')).toBe(false);
    expect(h.warning.tagName).toBe('BUTTON');
    expect(h.warning.disabled, 'a disabled control is unreachable and could never state its reason').toBe(false);
    expect(h.warning.tabIndex, 'the triangle must be reachable by Tab').toBe(0);
  });

  it('the chip still DESCRIBES itself with the reason text, and stays aria-disabled with a no-op click', () => {
    const h = renderForced();
    const describedBy = h.chip.getAttribute('aria-describedby');
    expect(describedBy, 'the chip must point at the reason').toBeTruthy();
    const target = document.getElementById(describedBy!);
    expect(target, 'the described element must exist').not.toBeNull();
    expect(target!.textContent).toBe(reasonText('sub_pixel'));

    // The FORCED state's own contract, unchanged: focusable and clickable, never silently ignored, never toggling.
    expect(h.chip.getAttribute('aria-disabled')).toBe('true');
    h.onChange.mockClear();
    fireEvent.click(h.chip);
    expect(h.onChange, 'the Max choice is unavailable while the screen forces Auto').not.toHaveBeenCalled();
  });
});
