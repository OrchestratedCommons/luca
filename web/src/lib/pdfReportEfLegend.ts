// SPDX-License-Identifier: Apache-2.0

/**
 * The EF year bar of the settings legend: one swatch per year in `efLegendBar` order (the on-screen map key's bar), the
 * tick years under it, and the range line ("2006-2025"). Drawn with the swatch idiom `drawSettingsLegend` uses
 * (`setFillColor` + `rect` + `text`). The bar is derived once, by `efLegendBar` (lib/efPalette.ts), at the call site.
 */

import type { EfLegendBar } from './efPalette';
import type { Layout } from './pdfReport';
import { ensureSpace } from './pdfReport';

/** The resolved EF legend block a report draws (caption is i18n-resolved at the call site). */
export interface PdfEfLegendRender {
  caption: string;
  bar: EfLegendBar;
  /** "2006-2025", or `null` (no line). */
  rangeLine: string | null;
}

const CAPTION_H = 14;
const BAR_H = 10;
const TICKS_H = 12;
const RANGE_LINE_H = 14;
const TICK_FONT_PT = 7;
/** The bar spans at most this width, so a long year range never runs the full page. */
const BAR_MAX_W = 360;

/** The block's height: caption, bar, tick row and the optional range line. */
export function efLegendBarHeight(ef: PdfEfLegendRender): number {
  return CAPTION_H + BAR_H + TICKS_H + (ef.rangeLine ? RANGE_LINE_H : 0);
}

/** Draw the EF year bar at the cursor and advance `l.y` past it (the block moves to a new page whole, never split). */
export function drawEfLegendBar(l: Layout, ef: PdfEfLegendRender): void {
  const swatches = ef.bar.swatches;
  if (swatches.length === 0) return;
  ensureSpace(l, efLegendBarHeight(ef));
  l.doc.setFontSize(9);
  l.doc.setTextColor(0, 0, 0);
  l.doc.text(ef.caption, l.margin, l.y);
  l.y += CAPTION_H;
  const cellW = Math.min(BAR_MAX_W, l.pageW - 2 * l.margin) / swatches.length;
  swatches.forEach((sw, i) => {
    l.doc.setFillColor(sw.color);
    l.doc.rect(l.margin + i * cellW, l.y, cellW, BAR_H, 'F');
  });
  l.y += BAR_H;
  l.doc.setFontSize(TICK_FONT_PT);
  l.y += TICKS_H - 2;
  swatches.forEach((sw, i) => {
    if (ef.bar.ticks.includes(sw.year)) l.doc.text(String(sw.year), l.margin + (i + 0.5) * cellW, l.y, { align: 'center' });
  });
  l.y += 2;
  l.doc.setFontSize(9);
  if (ef.rangeLine) {
    l.doc.text(ef.rangeLine, l.margin, l.y + RANGE_LINE_H - 4);
    l.y += RANGE_LINE_H;
  }
}
