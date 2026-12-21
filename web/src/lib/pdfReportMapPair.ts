// SPDX-License-Identifier: Apache-2.0

/**
 * The map-pair page: two captured panels side by side, each with its caption, the optional coarse-summary note under
 * the right-hand one, and the settings legend below, all on the page the cursor `l` is on. Moved out of
 * `composePdfReport` unchanged so a second pair (the emissions-factor map) draws through this ONE routine.
 */

import type { PdfPanelSource, PdfLegendRender, Layout } from './pdfReport';
import { drawSettingsLegend, legendHeight } from './pdfReport';

// The map-panel caption: its top sits CAPTION_GAP pt below the image (drawn with baseline 'top',
// so the glyphs, not the baseline, start 6 pt under the picture and never touch it); CAPTION_H is
// the block the caption occupies below the image (gap + one 9 pt line).
const CAPTION_FONT_PT = 9;
const CAPTION_GAP = 6;
const CAPTION_H = CAPTION_GAP + Math.ceil(CAPTION_FONT_PT * 1.15);
// The coarse-summary note below the right-hand panel: font size and line height of the wrapped
// explanation. jsPDF advances each wrapped line by fontSize x lineHeightFactor (default 1.15), and
// the same factor is passed to `doc.text` below, so the height reserved in the panel height cap is
// the height actually drawn.
const PANEL_NOTE_FONT_PT = 8;
const PANEL_NOTE_LINE_FACTOR = 1.15;
const PANEL_NOTE_LINE_H = PANEL_NOTE_FONT_PT * PANEL_NOTE_LINE_FACTOR;

const PANEL_RIGHT = 1;

/** Draw the pair (left, right) and the legend at the cursor; leaves `l.y` below the pair/legend block. */
export function drawMapPairPage(
  l: Layout,
  panels: [PdfPanelSource, PdfPanelSource],
  legend: PdfLegendRender | null | undefined,
  rightPanelNote: string | null | undefined,
): void {
  const gap = 20;
  const panelW = (l.pageW - l.margin * 2 - gap) / 2;

  // The height cap must reserve the note as well as the caption, or a tall (portrait) capture
  // fills the cap with the image and pushes the note past the bottom margin. The note is wrapped
  // to the right-hand cell's width, never the fitted image's (which would make its line count
  // depend on the very height being capped), so its block height is known before the cap and is
  // subtracted from it. Wrapping to the cell also keeps the note inside the table edge when the
  // fitted image is narrower.
  const rightCellX = l.margin + (panelW + gap);
  let noteLines: string[] = [];
  if (rightPanelNote) {
    l.doc.setFontSize(PANEL_NOTE_FONT_PT);
    noteLines = l.doc.splitTextToSize(rightPanelNote, panelW) as string[];
  }
  // The note's own gap under the caption plus its wrapped lines, both reserved in the cap.
  const noteBlockH = noteLines.length > 0 ? CAPTION_GAP + noteLines.length * PANEL_NOTE_LINE_H : 0;
  // The settings legend below the pair is measured BEFORE the panels: it belongs on this page, so its whole block
  // (and the gap above it) is subtracted from the panels' height cap instead of being pushed to the next page.
  const legendBlockH = legend?.rows.length ? 12 + legendHeight(legend) : 0;
  const availableH = l.pageH - l.y - l.margin - l.footerBand;
  const heightCap = Math.max(20, availableH - 20 - noteBlockH - legendBlockH);

  let maxPanelBottom = 0; // the tallest drawn panel bottom (incl. caption + note)
  for (const idx of [0, 1]) {
    const source = panels[idx];
    const canvas = source.canvas as HTMLCanvasElement;
    // Fit panel to available width, preserving aspect ratio, capped by available height. The cap is
    // the same for both panels so the pair stays symmetric; it already excludes the note's block.
    const aspect = canvas.width > 0 && canvas.height > 0 ? canvas.width / canvas.height : 1;
    let w = panelW;
    let h = w / aspect;
    if (h > heightCap) {
      h = heightCap;
      w = h * aspect;
    }
    const x = l.margin + idx * (panelW + gap) + (panelW - w) / 2;
    l.doc.addImage(canvas, 'PNG', x, l.y, w, h);

    // Panel caption below each cell so each panel survives cropping alone. Drawn with baseline
    // 'top' at image-bottom + CAPTION_GAP, so the glyph tops start 6 pt under the image (a
    // baseline there would let ascenders reach back up and touch the picture).
    l.doc.setFontSize(CAPTION_FONT_PT);
    const capY = l.y + h + CAPTION_GAP;
    l.doc.text(source.caption, x, capY, { baseline: 'top' });
    maxPanelBottom = Math.max(maxPanelBottom, l.y + h + CAPTION_H);

    // The coarse-summary explanation, directly below the right-hand image (under its caption). It
    // was wrapped to the cell's width above, so the height reserved in the cap is exactly the
    // height drawn; `lineHeightFactor` is passed explicitly so jsPDF's advance equals
    // PANEL_NOTE_LINE_H. Whether the note is passed at all is the same `resolution.merged`
    // predicate the resolution line uses (resolved at the call site, never re-derived here).
    if (idx === PANEL_RIGHT && noteLines.length > 0) {
      l.doc.setFontSize(PANEL_NOTE_FONT_PT);
      const noteTop = capY + CAPTION_H;
      l.doc.text(noteLines, rightCellX, noteTop, { baseline: 'top', lineHeightFactor: PANEL_NOTE_LINE_FACTOR });
      maxPanelBottom = Math.max(maxPanelBottom, noteTop + noteLines.length * PANEL_NOTE_LINE_H);
    }
  }

  // The settings legend block below the pair (never clipped; a missing or empty legend simply
  // draws nothing and composition still succeeds).
  if (legend?.rows.length) {
    l.y = maxPanelBottom + 12;
    drawSettingsLegend(l, legend);
  } else {
    l.y = Math.max(l.y, maxPanelBottom);
  }
}
