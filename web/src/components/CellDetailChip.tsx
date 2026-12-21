// SPDX-License-Identifier: Apache-2.0
//
// The cell detail chip: a standalone two-state control on the map, one tap, no sheet.
//
// Shaped like `AnalysisLayersToggleChip`: a plain `<button type="button" aria-pressed>` rendered as a sibling in the
// bottom-left chip zone. Deliberately not `role="tab"` and not in `MAP_CHIP_ORDER`: it owns no tabpanel, and
// `aria-pressed` is invalid on `role="tab"`.
//
// The control is named `Cell detail`, not `Coarsening`: "Coarsening · Max" would read as maximum coarsening, the
// inverse of what Max does, so a user tapping toward Max for more detail would read a label promising less. Name a
// control for the quantity its extreme maximises, not for the process it suppresses. (`Resolution` and `Native` were
// rejected too: the first collides with the analysis-resolution invariant, the second is reserved for the
// originating zarr layer.)
//
// The label states what the server did, never what was asked. It carries the achieved factor, read from the served
// factor (the vizgrid path) or the served band (the legacy `/grid` path). An "off" that cannot be delivered at the
// zooms where it is visible would be a false statement about the data, so the control reports its outcome instead
// of its intent.
//
// The two names are the two resolutions. A merged cell cannot claim "Max resolution" and must switch to "Auto
// resolution" with the least coarse cell size that can be represented at screen resolution:
//
//   - `Max resolution, 1x` is claimed only when the cells actually drawn are native (`forcedReason === null`).
//   - `Auto resolution, 8x` is claimed otherwise, for a user-chosen Auto and for the forced state alike, because
//     both are merged views and neither may claim Max (no visible or accessible text contains "Max resolution" or
//     "Max,").
//
// The forced state is its own argument and not a third mode. The user's choice is still Max, and that choice is
// what makes the view return to Max by itself when the map is zoomed in. The forced state is a fact about what the
// screen can show, so it arrives here as `forcedReason` (`'sub_pixel'` or `'envelope'`, from the single
// declaration `resolutionClaim`), never as a mutated mode. Collapsing it into the mode would make "Auto because the
// user chose it" and "Auto because the screen forced it" the same state.
//
// The choice is not what `aria-pressed` reports: the pressed segment is the current resolution, which while merged
// is Auto whatever caused the merge. See the `aria-pressed` line below.
//
// While the Max choice is unavailable it is shown so with `aria-disabled`, deliberately not the `disabled`
// attribute. A `disabled` button is removed from the tab order and swallows its click, so neither a keyboard user
// nor a test could reach the control to learn why it is unavailable. The button stays focusable and clickable; the
// click is a no-op (activating it changes nothing and shows the reason), and the reason is rendered beside the
// control, in the accessible description (`aria-describedby`), and visibly on the map.
//
// There is no "substituted" state here, on purpose. When the budget forces a coarser band, the chip still reads the
// factor it got; why it got that is carried, non-dismissibly, by the existing coarse-disclosure banner and, for the
// forced resolution state, by the reason statement below.

import React from 'react';
import { markEscapeHandled } from '../hooks/useModalFocus';
import { useTranslation } from 'react-i18next';
import { ChipIcon, WarningGlyph } from './mapChips/chipIcons';
import { useChipHint } from './mapChips/useChipHint';
import type { CellDetailMode } from '../lib/cellDetailMode';
import type { ResolutionReason } from '../lib/subPixelPresence';

interface CellDetailChipProps {
  mode: CellDetailMode;
  onChange: (next: CellDetailMode) => void;
  /**
   * The ACHIEVED ratio — the served factor (vizgrid) or `nativeRatio(servedBand)` (legacy `/grid`) — or `null`
   * when nothing has been served yet.
   *
   * It is passed in rather than derived here because the served factor is already resolved once per surface
   * (`resolveServedBand` / the hook's `servedFactor`), and a second derivation of the same fact would be two
   * oracles for one property: each consulted alone, never visibly disagreeing, one of them eventually wrong.
   */
  ratio: number | null;
  /**
   * True iff the drawn cells are coarser than native (from `resolutionClaim`). It is the label predicate: a merged
   * view reads Auto resolution whether the user chose Auto or the screen forced it.
   */
  merged?: boolean;
  /**
   * The forced state's reason, or `null` when the drawn cells are native or the merge is the user's own Auto choice.
   * Non-null means the Max choice reads unavailable and the reason statement is shown.
   */
  forcedReason?: ResolutionReason | null;
}

const CellDetailChip: React.FC<CellDetailChipProps> = ({
  mode,
  onChange,
  ratio,
  merged = false,
  forcedReason = null,
}) => {
  const { t } = useTranslation('map');
  const name = t('chips.cellDetail');
  const reasonId = React.useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const reasonText = forcedReason != null
    ? t(forcedReason === 'envelope' ? 'chips.cellDetailForcedEnvelope' : 'chips.cellDetailForcedSubPixel')
    : null;

  // The reason is a popup, not a permanent paragraph: an always-on sentence beside the chip is clutter, so the caveat
  // is an orange warning the user can open. It is reachable three ways (hover, keyboard focus and tap), and the
  // element that carries it is `hidden` until one of them happens.
  //
  // The element is always rendered (when a reason exists) and `hidden` when closed, rather than conditionally
  // mounted: the chip's `aria-describedby` must resolve in every state. A description that only exists while the
  // popup is open describes the popup, not the control, and a screen-reader user who never opens it would be told
  // nothing about why Max is unavailable. `hidden` is the browser's own "not rendered": no author `display` is
  // declared on this element (see MapView.css), so the UA rule applies and the text leaves the page while the
  // reference still resolves.
  //
  // `pinned` is the tap state, kept separate from `open` on purpose. A pointer hover opens and closes with the
  // pointer; a tap has no pointer-out, so it must survive until the user taps again, taps elsewhere or presses
  // Escape. Collapsing the two would either make the popup vanish the instant a touch ends, or make hover sticky.
  const [open, setOpen] = React.useState(false);
  const [pinned, setPinned] = React.useState(false);
  const warningRef = React.useRef<HTMLButtonElement>(null);

  const closePopup = React.useCallback(() => { setOpen(false); setPinned(false); }, []);

  // The popup must not outlive the state it explains.
  //
  // If the forced reason clears while the popup is open (the user zooms with the wheel while hovering, or a
  // re-render unmounts the button under a keyboard user's focus), no pointerleave and no blur ever reaches the
  // triangle, so `open` would stay true and the tap-outside listener would stay bound while `pinned` is true. When
  // the forced state came back the reason would then appear with no user action at all, an always-on notice
  // reintroduced by a state that survived its own predicate.
  //
  // One effect on the one predicate (`forcedReason`), not a second predicate: `open` and `pinned` are only ever true
  // in a state that renders the warning button, so the two cannot disagree.
  React.useEffect(() => {
    setOpen(false);
    setPinned(false);
  }, [forcedReason]);

  // Tap outside dismisses a tap-opened popup. Bound in the capture phase so a control that stops propagation
  // inside the panel cannot keep it open, and scoped to the triangle by the ref so a tap on the triangle itself is
  // the toggle path below rather than a dismiss.
  React.useEffect(() => {
    if (!pinned) return undefined;
    const onDown = (e: Event) => {
      if (e.target instanceof Node && warningRef.current?.contains(e.target)) return;
      closePopup();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [pinned, closePopup]);

  // `forcedReason == null` means no triangle and no popup at all, the same predicate that makes the Max choice
  // unavailable. One predicate, so the mark and the state it explains cannot disagree.
  const warning = reasonText != null;
  const popupId = `cell-detail-forced-${reasonId}`;

  // The label withholds a claim rather than inventing a number. Max can be pressed while nothing has been served
  // (computing, beyond, or a refusal), and then there is no achieved factor to report. Rendering the Max string with
  // an empty operand would produce a malformed claim, and a claim missing the one number it exists to carry is worse
  // than no claim. So the chip falls back to its bare name: the control still reads as pressed via `aria-pressed`,
  // and it does not assert a factor it does not have.
  //
  // The two labels are resolutions, and `merged` outranks the mode. A merged view is Auto resolution whatever the
  // user asked for; only an unmerged Max view may say Max resolution.
  const hasRatio = ratio != null && Number.isFinite(ratio);
  const detail = merged
    ? hasRatio
      ? t('chips.cellDetailAutoRatio', { ratio: Math.round(ratio) })
      : t('chips.cellDetailAuto')
    : mode === 'max'
      ? hasRatio
        ? t('chips.cellDetailMax', { ratio: Math.round(ratio) })
        : t('chips.cellDetailMaxBare')
      : hasRatio
        ? t('chips.cellDetailAutoRatio', { ratio: Math.round(ratio) })
        : t('chips.cellDetailAuto');

  // `detail` is non-null in both modes, so the label is always composed. There is deliberately no `detail ? … : name`
  // fallback: a branch that cannot be reached would suggest the bare name is a legitimate state.
  const label = t('chips.withDetail', { name, detail });

  // The same haloed hint rule as the chips beside it (`useChipHint`), replacing the native `title` box this
  // control used to carry; the chip's hint follows the text visibility. The warning triangle carries NO halo hint:
  // its reason is shown once, in the reason popup below.
  const { textRef, hintHandlers, hintNode } = useChipHint(label);

  // The Max choice is unavailable while the screen forces Auto. The click is a no-op (never a silent fall-through
  // into a request the user did not ask for); `aria-disabled` states the fact without deleting the control from the
  // tab order. It is keyed on the forced reason, not on `merged`: a user-chosen Auto is merged too, and its control
  // must stay usable.
  const maxUnavailable = mode === 'max' && forcedReason != null;

  return (
    <>
      <button
        type="button"
        className={`cell-detail-chip${maxUnavailable ? ' cell-detail-chip--unavailable' : ''}`}
        // Auto is the default and Max is the deliberate act, so Max is the pressed state. Naming it the other way
        // would make the untouched default read as engaged.
        //
        // `merged` outranks the mode, exactly as it does in the label. The mode is what the user asked for;
        // `aria-pressed` is what the control reports as current, and while merged cells are on screen the current
        // resolution is Auto, whatever caused the merge. Without this the forced state would render "Auto resolution,
        // 8x" and tell assistive tech Max was on in the same breath. A user-chosen Auto is merged too and is already
        // un-pressed, so the two agree.
        aria-pressed={mode === 'max' && !merged}
        // `aria-disabled`, not `disabled`: focusable, clickable, and the reason is attached below.
        aria-disabled={maxUnavailable || undefined}
        {...(warning ? { 'aria-describedby': popupId } : {})}
        // One composed label in both places. At 390 the block is glyph-only and only `.map-chip-text` is clipped, so
        // the factor is already in the accessible name; a second aria string could drift from
        // the visible one.
        aria-label={label}
        data-forced-reason={forcedReason ?? undefined}
        onClick={() => {
          if (maxUnavailable) return;
          onChange(mode === 'max' ? 'auto' : 'max');
        }}
        onPointerEnter={hintHandlers.onPointerEnter}
        onPointerLeave={hintHandlers.onPointerLeave}
        onPointerDown={hintHandlers.onPointerDown}
        onFocus={hintHandlers.onFocus}
        onBlur={hintHandlers.onBlur}
      >
        <ChipIcon name="cellDetail" />
        <span className="map-chip-text" ref={textRef}>{label}</span>
        {/* The factor survives glyph mode. The chip carries the coarsening fact in text mode, but `MapView.css` clips
            `.map-chip-text` to a 1px sliver in glyph mode, so at 390 the coarsening would be stated nowhere visible:
            present to assistive tech via `aria-label`, and in the haloed hint on hover or focus, neither of which is
            a visible readout on a phone.

            This reuses an existing idiom: `ZoomLevelIndicator.tsx` renders the same span for the live zoom number, and
            the `MapView.css` rules for `.map-chip-value` are generic (display:none, flipped to inline under
            `[data-chip-mode="glyph"]`, with `::before { content: attr(data-value) }`). So it needs no new key and no
            new CSS. A name may collapse in glyph mode; a readout may not, and the resolution factor is a readout.

            `aria-hidden` because the accessible name already carries the factor; exposing it twice would let the two
            drift apart.

            Rendered only when a factor exists (the same predicate as the label): Max with nothing served shows no
            phantom readout, and at native it reads `1x`, consistent with the label. */}
        {hasRatio && (
          <span className="map-chip-value" data-value={`${Math.round(ratio)}x`} aria-hidden="true" />
        )}
      </button>
      {hintNode}
      {/* The warning mark is a sibling of the chip's button, not a child.

          A control inside a <button> is not a control: its events reach the chip's handler, its focus is the chip's, and
          its name is part of the chip's name. So the triangle is a real <button> of its own, in the tab order, with its
          own accessible name, and activating it can never toggle Auto/Max (its handler does not call `onChange`, and
          its click never reaches the chip's handler, which is a different element).

          Its accessible name is the reason itself. A bare "warning" label would leave a screen-reader user with a
          control that says nothing about why Max is unavailable, and the reason must not be silently withheld. */}
      {warning && (
        <button
          type="button"
          ref={warningRef}
          className="cell-detail-warning"
          data-cell-detail-warning={forcedReason ?? undefined}
          aria-label={reasonText!}
          aria-expanded={open}
          aria-controls={popupId}
          onPointerEnter={() => { setOpen(true); }}
          onPointerLeave={() => { if (!pinned) setOpen(false); }}
          onFocus={() => { setOpen(true); }}
          onBlur={() => { closePopup(); }}
          onKeyDown={(e) => { if (e.key === 'Escape') { if (open) markEscapeHandled(e.nativeEvent); closePopup(); } }}
          onClick={() => {
            // A tap toggles. Not a mode change, not a close of something else: the same control opens and closes the
            // explanation, which is the only thing it is for.
            if (pinned) closePopup();
            else { setPinned(true); setOpen(true); }
          }}
        >
          <WarningGlyph />
        </button>
      )}
      {/* The statement is a popup over the map rather than a permanent line beside the chip. It stays a sibling of
          the button (never inside it: a button's content is its name) and is referenced by the chip's
          `aria-describedby`, so the fact reaches assistive tech with the control rather than only in the visual column.
          `hidden` (not a class) is what removes it from the page while closed, and it is the state the tests read. */}
      {warning && (
        <span
          id={popupId}
          className="cell-detail-forced-reason"
          data-forced-reason={forcedReason ?? undefined}
          role="note"
          hidden={!open}
        >
          {reasonText}
        </span>
      )}
    </>
  );
};

export default CellDetailChip;
