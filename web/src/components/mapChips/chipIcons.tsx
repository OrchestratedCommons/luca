// SPDX-License-Identifier: Apache-2.0
//
// The chip glyphs, ONE module. Glyph plus text where screen space permits; otherwise glyph only,
// with the chip name text by language in ARIA for visually impaired users.
// Monochrome inline SVG in currentColor, never emoji. Colour emoji would put red, green and blue
// marks over a map whose colours are data, and a capture browser without a colour-emoji font draws
// tofu. 16px, aria-hidden: the chip's accessible name is always its localized text.

import React from 'react';

export type ChipIconName = 'config' | 'datasets' | 'basemap' | 'style' | 'time' | 'layers' | 'clear' | 'analysisLayers' | 'liveZoom' | 'cellDetail';

const PATHS: Record<ChipIconName, React.ReactNode> = {
  // Configuration: a folder.
  config: <path d="M1.75 4.25a1 1 0 0 1 1-1h3l1.5 1.5h6a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-10.5a1 1 0 0 1-1-1z" />,
  // Datasets: a LIST of records, one line each (the sheet's own shape: one dataset per line, with its
  // date). Deliberately not another grid and not another stacked-sheets mark: `analysisLayers` is a 2x2
  // grid and `layers` is stacked sheets, and the chip sits immediately beside the Configuration folder
  // in the SAME zone — the rule `cellDetail` records below applies here too, DISCRIMINATE BY GROSS
  // SYMMETRY: a folder, a 2x2 grid, a stack and this list-of-lines are four different silhouettes at 16 px.
  datasets: (
    <>
      <rect x="1.75" y="2.5" width="12.5" height="11" rx="1" />
      <path d="M4.25 5.75h7.5M4.25 8h7.5M4.25 10.25h4.5" />
    </>
  ),
  // Basemap & comparison: a folded map.
  basemap: (
    <>
      <path d="M1.75 3.75 5.5 2.25l5 1.5 3.75-1.5v10l-3.75 1.5-5-1.5-3.75 1.5z" />
      <path d="M5.5 2.25v10M10.5 3.75v10" />
    </>
  ),
  // Style: a palette.
  style: (
    <>
      <path d="M8 1.75a6.25 6.25 0 1 0 0 12.5c.9 0 1.4-.6 1.4-1.3 0-.8-.6-1.1-.6-1.8 0-.7.6-1.2 1.3-1.2h1.4a2.75 2.75 0 0 0 2.75-2.75C14.25 4.1 11.45 1.75 8 1.75z" />
      <circle cx="4.75" cy="7.5" r="0.75" />
      <circle cx="6.75" cy="4.75" r="0.75" />
      <circle cx="10" cy="4.75" r="0.75" />
    </>
  ),
  // Date periods: a calendar.
  time: (
    <>
      <rect x="1.75" y="2.75" width="12.5" height="11.5" rx="1" />
      <path d="M1.75 6.25h12.5M5 1.5v2.5M11 1.5v2.5" />
    </>
  ),
  // Layers: stacked sheets.
  layers: (
    <>
      <path d="M8 1.75 14.25 5 8 8.25 1.75 5z" />
      <path d="M1.75 8 8 11.25 14.25 8" />
      <path d="M1.75 11 8 14.25 14.25 11" />
    </>
  ),
  // Analysis layers: a 2x2 cell grid (the map lexicon's 'cells'). On/off stays in the chip fill and aria-pressed; the glyph never changes.
  analysisLayers: (
    <>
      <rect x="2" y="2" width="5" height="5" rx="0.5" />
      <rect x="9" y="2" width="5" height="5" rx="0.5" />
      <rect x="2" y="9" width="5" height="5" rx="0.5" />
      <rect x="9" y="9" width="5" height="5" rx="0.5" />
    </>
  ),
  // Clear: an ERASER, because that is what the action is (it rubs out stored map data), and because the
  // chip's name is the existing sentence "Clear map data" — a bin would say "delete the thing", and the
  // panel's own explanations are the place that says exactly WHAT is removed. Discriminated from its
  // neighbours by GROSS SYMMETRY, the rule `cellDetail` records below: a tilted rounded body with one
  // diagonal divider, against the folder, the list-of-lines, the folded map, the palette, the calendar
  // and the stacked sheets.
  clear: (
    <>
      <path d="M2.6 9.7 8.4 3.9a1.3 1.3 0 0 1 1.84 0l1.86 1.86a1.3 1.3 0 0 1 0 1.84l-4.55 4.55H4.75z" />
      <path d="M6.7 5.6 10.4 9.3" />
    </>
  ),
  // Live zoom: a magnifier. Its number stays visible beside it in both modes (the number is the chip's readout, not its name).
  liveZoom: (
    <>
      <circle cx="7" cy="7" r="4.75" />
      <path d="m10.5 10.5 3.75 3.75" />
    </>
  ),
  // Cell detail: one coarse block on the left, a fine 3x3 lattice on the right. Coarse-to-fine, read
  // left to right, in ONE mark.
  //
  // Asymmetric on purpose, because of the neighbour: `analysisLayers` above is a UNIFORM 2x2 grid and
  // sits immediately beside this chip in the same BL zone; at 390px the block is glyph-only, so a second
  // grid-like mark would leave the user facing two near-identical squares with no text to tell them
  // apart (a 2x2 grid with one cell subdivided was rejected for exactly that reason). The rule that
  // generalises: DISCRIMINATE BY GROSS SYMMETRY, NOT BY FINE INTERNAL DETAIL — fine detail is the first
  // thing lost at 16px, and gross symmetry is what survives.
  //
  // The left block is the only FILLED shape in the set (the wrapper draws `fill="none"`), which is what
  // makes "solid versus lattice" read at 16px rather than "one box versus another box".
  //
  // The geometry is a starting point, not a measurement: discriminability from `analysisLayers` at 16px
  // should be confirmed on a rendered 390px frame, not asserted from these coordinates.
  //
  // The glyph NEVER changes with state — same rule `analysisLayers` states for itself. AUTO/MAX lives in
  // `aria-pressed` and the chip fill, never in the mark, so the two states cannot drift from one drawing.
  cellDetail: (
    <>
      <rect x="2" y="3" width="5.5" height="10" rx="0.5" fill="currentColor" />
      <rect x="8.5" y="3" width="5.5" height="10" rx="0.5" />
      <path d="M10.33 3v10M12.17 3v10M8.5 6.33h5.5M8.5 9.67h5.5" />
    </>
  ),
};

export const CHIP_ICON_NAMES = Object.keys(PATHS) as ChipIconName[];

/** The resolution chip's warning mark: a TRIANGLE, drawn here so every chip-surface glyph still comes
 *  from ONE module (the rule this file's header states). It is NOT a `ChipIconName`: a chip glyph is
 *  named by a `SheetId` and looks itself up as `chips.<sheet>`, and this mark names no sheet.
 *  `currentColor` + no fill, so the CSS decides the warning hue and the contrast the popup's ground must meet. */
export function WarningGlyph() {
  return (
    <svg
      className="cell-detail-warning-icon"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M8 2.4 14.3 13.3H1.7z" />
      <path d="M8 6.7v3" />
      <path d="M8 11.5v.01" />
    </svg>
  );
}

export function ChipIcon({ name }: { name: ChipIconName }) {
  return (
    <svg
      className="map-chip-icon"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {PATHS[name]}
    </svg>
  );
}
