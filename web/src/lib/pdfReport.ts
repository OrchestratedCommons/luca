// SPDX-License-Identifier: Apache-2.0

/**
 * Pure PDF report composition.
 *
 * This module is side-effect-free composition: it takes two captured raster panels, an optional
 * set of data sections, plus a metadata block, and emits a PDF `Blob`. All rendering is delegated
 * to the injected `jsPDF` factory so the note/panel/data weaving is unit-testable in jsdom
 * without a real raster pipeline.
 *
 * Orientation: the report is landscape throughout. Per-section orientation is not implemented.
 * Page-1 orientation is fixed at document construction by the factory: the default in `composePdfReport`
 * (`new jsPDF({ orientation: 'landscape', ... })`), or a test's `PdfDeps.create` (`PdfReportButton.tsx` passes
 * its optional `deps` prop through; the app itself never sets one). Because a caller may inject the factory,
 * `composePdfReport` cannot rely on the orientation of the page it is handed, only of pages it adds itself; a
 * mixed-orientation mechanism built on that seam would be silently wrong whenever an injected factory disagreed.
 * The loss table (2+N columns, the widest artifact) reads better landscape anyway.
 */

import { jsPDF } from 'jspdf';
import type { PdfDataSections, PdfEfSection } from './pdfReportData';
import type { PieSlice } from './lossChart';
import type { MapGroupId } from './mapGroups';
import { dataUsedBlocks, drawEfPairPage, planReport, refusedByPlan } from './pdfReportGroups';
import { drawMapPairPage } from './pdfReportMapPair';
import { drawEfLegendBar, efLegendBarHeight, type PdfEfLegendRender } from './pdfReportEfLegend';

/**
 * The resolved settings legend the compose step draws below the map pair.
 * Heading and row labels are RESOLVED (i18n) at the call site; every state-derived value
 * (colour, opacity, ranges, the row set itself) comes from the capture snapshot.
 */
export interface PdfLegendRender {
  heading: string;
  rows: Array<{ label: string; color: string; opacityPct: number }>;
  lossYearsLine: string | null;
  alertRangeLine: string | null;
  /** One line stating the resolution of the map images above it: "Max resolution, 1x" when they are native and
   *  the user's choice is Max, "Auto resolution, 1x (native cells)" when the user chose Auto and the drawn cells
   *  are still native (a native cell is never called merged), "Auto resolution, 8x" when they are a summary, and,
   *  in the forced state, the same reason statement the map shows. `null` means the line is not rendered
   *  (nothing was served to state).
   *
   *  This is deliberately separate from the sub-pixel note: the note states a limit of the printed figure (an
   *  isolated cell may not be visible); this line states what the figure is. A reader who has only the note
   *  knows something is wrong and not what they are looking at. */
  resolutionLine: string | null;
  /** The sub-pixel presence disclosure note, resolved at the call site. `null` means the note is not
   *  rendered. The disclosure travels into the export so a figure that left the screen that gave it
   *  context still says so. */
  subPixelPresenceNote: string | null;
  /** The EF year bar and range line (the 'ef' group's legend); absent = none drawn and none counted. */
  ef?: PdfEfLegendRender;
}

export interface HaltCommitMeta {
  list_status: 'COMPLETE' | 'INCOMPLETE';
  computed: number | null;
  total: number | null;
  counts_trustworthy: boolean;
}

/** i18n-backed note templates. The quantified form must carry both `{{computed}}/{{total}}`
 * and `{{percent}}` so both figures can be asserted on the extracted text. */
export interface PdfNoteTemplates {
  committedMidway: (computed: number, total: number, percent: number) => string;
  committedMidwayUnquantified: string;
}

/**
 * The halt-commit note: rendered string or null.
 *  - COMPLETE list → no note.
 *  - INCOMPLETE + !counts_trustworthy (or nulled counts) → UNQUANTIFIED disclosure
 *    (never a fraction — a nulled computed is untrustworthy-counts, not zero).
 *  - INCOMPLETE + trustworthy → quantified `{{computed}}/{{total}} · {{percent}}%`,
 *    percent clamped to 99 like the on-screen surface (never 100% on a partial list).
 */
export function buildHaltCommitNote(
  meta: HaltCommitMeta,
  t: PdfNoteTemplates,
): string | null {
  if (meta.list_status !== 'INCOMPLETE') return null;
  if (!meta.counts_trustworthy || meta.computed == null || meta.total == null || meta.total <= 0) {
    return t.committedMidwayUnquantified;
  }
  const percent = Math.min(Math.round((meta.computed / meta.total) * 100), 99);
  return t.committedMidway(meta.computed, meta.total, percent);
}

export interface PdfPanelSource {
  /** Rasterized panel. `null` → refuses (no file), caller treats as failure. */
  canvas: HTMLCanvasElement | null;
  caption: string;
}

export interface PdfReportMetadata {
  title?: string;
  /** Pre-built halt-commit note (see buildHaltCommitNote). Drawn into page content, not metadata. */
  note?: string | null;
  /** Discloses any non-1.0 capture scale. When present it is rendered into page content. */
  scaleNote?: string | null;
  captions: [string, string];
  /**
   * A short explanation drawn directly below the right-hand panel (under its caption), when the
   * drawn cells are a summary of many source pixels (resolved at the call site from the same
   * `resolution.merged` claim the resolution line is built from: one claim, never a second
   * predicate). `null`/absent means nothing is drawn (native cells).
   *
   * `merged` alone does not mean the square's size is what is drawn; that is the density-display
   * state, which this snapshot does not carry (see the call site). The note's wording is therefore
   * true in every merged mode: it states presence, and guards the share claim on a square actually
   * being drawn inside the cell. The renderer reserves this note's wrapped height in the panel
   * height cap, so it can never run past the bottom margin. */
  rightPanelNote?: string | null;
  /**
   * The data sections (details, loss, drivers). Rides inside `meta` so the 3-parameter
   * `composePdfReport` arity is preserved. `undefined` means exactly "this report claims no data
   * sections": the legacy two-panel path. Never a silently-unwired location report (the call site
   * discriminates that case).
   */
  sections?: PdfDataSections;
  /**
   * Prefix for the area line. `sections.details.areaLine` is the bare `${HA(area)} ha`, unprefixed;
   * the renderer applies `${totalAreaLabel} ${areaLine}` to mirror the on-screen surface
   * (`LocationDetailDrawer.tsx` drawer.totalArea + area). It is not carried inside
   * `PdfDataSections`, so it rides here alongside `sections`, inside `meta`.
   */
  totalAreaLabel?: string;
  /**
   * The resolved settings legend drawn below the map pair. Absent, `null` or `rows: []` means no
   * legend block is drawn and composition still succeeds: it is a disclosure surface, not a guard.
   */
  legend?: PdfLegendRender | null;
  /**
   * The "Data used" block: one line per source dataset with its date stamp, local or S3, version
   * and currency at run time, plus the dataset profile (pre-rendered by lib/dataUsed.ts from the
   * one server statement; "vintage not recorded" for a run that predates recording). Drawn after
   * the map pair and its legend, so the page-1 sections and the page-2 panels keep their geometry.
   */
  dataUsed?: { heading: string; lines: string[]; /** The EF statement, drawn after the first block, only when the report includes 'ef'. */ second?: { heading: string; lines: string[] } } | null;
  /** Which analysis groups the report carries; absent = today's report (see lib/pdfReportGroups.ts). */
  reportGroups?: MapGroupId[];
  /** The EF map pair, drawn on its own page before the EF data page when `reportGroups` has both groups. */
  efMapPair?: { panels: [PdfPanelSource, PdfPanelSource]; legend: PdfLegendRender | null; rightPanelNote: string | null };
  /**
   * The footer band drawn on EVERY page: the list and location names (with the location's order in the tables), the
   * report date and "Page X of N". `order` is `null` when the location has no order. `reportDateText` and `pageText`
   * are the i18n-resolved lines (resolved at the call site, like every other label); absent, the composer prints the
   * ASCII defaults so a unit test still reads a complete band. Absent `footer` ⇒ no band at all (the legacy path).
   */
  footer?: {
    listName: string;
    locationName: string;
    order: number | null;
    /** `YYYY-MM-DD`, the generation date in local time (the day `reportDateText` states). */
    reportDate: string;
    /** The resolved date line (`report.footerReportDate`, `{{date}}` filled in at the call site). */
    reportDateText: string;
    /** The resolved page line (`report.footerPage`, `{{page}}` / `{{total}}` filled in per page). */
    pageText: (page: number, total: number) => string;
  };
  /**
   * The data attribution block (GET /api/attribution: the GNW citation with the access date, then each
   * dataset's citation, nested under its dataset heading). Drawn last, after "Data used". WRI's Terms of
   * Use require it on every report built from its data. `level` is the entry's depth (0 general, 1 dataset
   * heading, 2 citation), the same value the server renders the CSV block from.
   */
  attribution?: { heading: string; entries: { level: number; text: string }[] } | null;
}

export interface PdfDeps {
  /** Injectable factory for testability; defaults to the real jsPDF. */
  create?: () => jsPDF;
  /**
   * Injectable pie rasteriser. jsdom has no 2D context, so the production default returns a
   * canvas only where one can actually be drawn. Injectable so the sectioned composition is
   * unit-testable without a real raster pipeline.
   */
  rasterizePie?: (slices: PieSlice[], sizePx: number) => HTMLCanvasElement | null;
}

const PANEL_LEFT = 0;
const PANEL_RIGHT = 1;
const PIE_PX = 200;

// ---- section layout constants ---------------------------------------------------------------
const ROW_H = 14;      // loss table row height
const GROUP_H = 16;    // legend group title height
const ITEM_H = 13;     // legend item height
const LEGEND_ROW_H = 14; // settings-legend row height
// The drivers explanation box to the right of the pie: gap from the pie, inner padding, font and
// line height of the wrapped text.
const DRIVERS_BOX_GAP = 16;
const DRIVERS_BOX_PAD = 8;
const DRIVERS_BOX_FONT_PT = 9;
const DRIVERS_BOX_LINE_H = 11;
// The gap between the caution note's box and the key directly UNDER it, inside the same right-hand column.
const DRIVERS_KEY_GAP = 8;
// The most sub-columns the key may be spread over INSIDE the right-hand column: more than this and each label is too
// narrow to read, so the block scales down instead.
const MAX_KEY_COLUMNS = 4;
// The report footer band: reserved on every page so no body text ever lies inside it (8 pt line + air).
const FOOTER_BAND = 18;
const FOOTER_FONT_PT = 8;
// The heading block height `drawHeading` advances (and the drivers/legend block measurement uses).
const HEADING_H = 20;
// The floor a page's content may be scaled to when it is measured too tall for its fixed page: below this the text
// stops being readable, so a report scales to this and no further.
const MIN_PAGE_SCALE = 0.6;

/** Mutable layout cursor so each draw helper advances a shared vertical position with overflow. */
export interface Layout {
  doc: jsPDF;
  pageW: number;
  pageH: number;
  margin: number;
  y: number;
  /** Points reserved at the bottom of every page for the footer band (0 when no footer is drawn). */
  footerBand: number;
  /** The current page's content scale (1 = full size). Page 1 measures its content and scales it down to fit its
   *  fixed page, as does the drivers block; never below MIN_PAGE_SCALE. The emissions factor, "Data used" and
   *  citation pages are never scaled: their text flows onto further pages through `ensureSpace`. */
  scale: number;
}

/** If the next `needed` points would cross the bottom margin (or the footer band), start a fresh page. Never clips. */
export function ensureSpace(l: Layout, needed: number): void {
  if (l.y + needed > l.pageH - l.margin - l.footerBand) {
    l.doc.addPage();
    l.y = l.margin;
  }
}

/** Set a font size through the page's scale (one place that knows the scale applies to text size too). */
function setFont(l: Layout, pt: number): void {
  l.doc.setFontSize(pt * l.scale);
}

function drawText(l: Layout, text: string, yPad = ROW_H, x = l.margin): void {
  const step = yPad * l.scale;
  ensureSpace(l, step);
  l.doc.text(text, x, l.y);
  l.y += step;
}

/** A paragraph wrapped to the page width, `pt` high with `lineH` per line (both scaled by the page). `indent`
 *  shifts the block right and narrows it by the same amount, so a nested line never runs past the margin. */
function drawParagraph(l: Layout, text: string, pt: number, lineH = ROW_H, indent = 0): void {
  setFont(l, pt);
  const width = l.pageW - 2 * l.margin - indent;
  const lines = l.doc.splitTextToSize(text, width) as string[];
  for (const part of lines) drawText(l, part, lineH, l.margin + indent);
}

/** A paragraph wrapped to the page width (citations are long), one 10 pt line at a time. */
function drawWrapped(l: Layout, text: string, pt = 10, lineH = 10, indent = 0): void {
  drawParagraph(l, text, pt, lineH, indent);
  l.y += 2 * l.scale;
}

/** Section heading, used for the details, loss, alerts, drivers and data-used sections. */
function drawHeading(l: Layout, text: string): void {
  ensureSpace(l, HEADING_H * l.scale);
  setFont(l, 12);
  l.doc.setTextColor(0, 0, 0);
  l.doc.text(text, l.margin, l.y);
  l.y += HEADING_H * l.scale;
}

/** `text` shortened to `maxW` points at the CURRENT font size, with an ASCII ellipsis when it had to be cut. A label
 *  that would run into the next column is truncated, never allowed to overlap it. */
function truncateToWidth(doc: jsPDF, text: string, maxW: number): string {
  if (maxW <= 0) return '';
  if (doc.getTextWidth(text) <= maxW) return text;
  const ellipsis = '...';
  let out = text;
  while (out.length > 1 && doc.getTextWidth(out + ellipsis) > maxW) out = out.slice(0, -1);
  return out + ellipsis;
}

// ---- the settings legend (below the map pair) ---------------------------------------------
/**
 * Draw the resolved settings legend below the map pair. Same swatch idiom the drivers
 * legend uses (`setFillColor` + `rect` + `text`), so the two legends read as one system.
 * Every step flows through `ensureSpace` — the legend moves to a new page rather than
 * clipping. Missing (`null`) range lines are omitted, never drawn as empty values.
 */
export function drawSettingsLegend(l: Layout, legend: PdfLegendRender): void {
  drawHeading(l, legend.heading);
  l.doc.setFontSize(9);
  for (const row of legend.rows) {
    ensureSpace(l, LEGEND_ROW_H);
    l.doc.setFillColor(row.color);
    l.doc.rect(l.margin, l.y - 6, 8, 8, 'F');
    l.doc.text(`${row.label} — ${row.opacityPct}%`, l.margin + 12, l.y);
    l.y += LEGEND_ROW_H;
  }
  if (legend.ef) drawEfLegendBar(l, legend.ef);
  if (legend.lossYearsLine) {
    ensureSpace(l, LEGEND_ROW_H);
    l.doc.text(legend.lossYearsLine, l.margin, l.y);
    l.y += LEGEND_ROW_H;
  }
  if (legend.alertRangeLine) {
    ensureSpace(l, LEGEND_ROW_H);
    l.doc.text(legend.alertRangeLine, l.margin, l.y);
    l.y += LEGEND_ROW_H;
  }
  if (legend.resolutionLine) {
    ensureSpace(l, LEGEND_ROW_H);
    l.doc.text(legend.resolutionLine, l.margin, l.y);
    l.y += LEGEND_ROW_H;
  }
  if (legend.subPixelPresenceNote) {
    ensureSpace(l, LEGEND_ROW_H);
    l.doc.setTextColor(120, 20, 20);
    l.doc.text(legend.subPixelPresenceNote, l.margin, l.y);
    l.y += LEGEND_ROW_H;
    l.doc.setTextColor(0, 0, 0);
  }
}

// ---- section 1: DETAILS --------------------------------------------------------------------
function drawDetails(l: Layout, d: PdfDataSections['details'], totalAreaLabel: string): void {
  drawHeading(l, d.heading);
  setFont(l, 10);
  // A long location name / notes wraps inside the page instead of running past the right margin.
  drawParagraph(l, d.name, 10);
  drawParagraph(l, `${totalAreaLabel} ${d.areaLine}`, 10);
  if (d.notes) drawParagraph(l, `${d.notesLabel}: ${d.notes}`, 10);
  else drawParagraph(l, d.notesLabel, 10);
  l.y += 4 * l.scale;
}

// ---- section 2: LOSS TABLE -----------------------------------------------------------------
function drawLossTable(l: Layout, loss: PdfDataSections['loss']): void {
  drawHeading(l, loss.heading);
  setFont(l, 9);

  const rowLabelW = 110;
  // `columns[0]` heads the row-label column (it names what the row labels are), exactly as the
  // on-screen table emits it above the row `<th>` in LocationDetailDrawer.tsx. The rest head the
  // value columns, one per cell in every row. The value area is divided by the value-column count
  // only, so each value lines up under its own header.
  const [rowLabelHeader, ...valueColumns] = loss.columns;
  const cellW =
    valueColumns.length > 0 ? (l.pageW - l.margin * 2 - rowLabelW) / valueColumns.length : 0;

  // header row + 2 data rows must fit to avoid a clipped table.
  ensureSpace(l, (3 * ROW_H + 6) * l.scale);
  l.doc.setTextColor(0, 0, 0);
  if (rowLabelHeader !== undefined) l.doc.text(truncateToWidth(l.doc, rowLabelHeader, rowLabelW - 6), l.margin, l.y);
  let x = l.margin + rowLabelW;
  for (const col of valueColumns) {
    l.doc.text(truncateToWidth(l.doc, col, cellW - 6), x, l.y);
    x += cellW;
  }
  l.y += ROW_H * l.scale;

  for (const row of loss.rows) {
    l.doc.text(truncateToWidth(l.doc, row.label, rowLabelW - 6), l.margin, l.y);
    let cx = l.margin + rowLabelW;
    for (const cell of row.cells) {
      l.doc.text(truncateToWidth(l.doc, cell, cellW - 6), cx, l.y);
      cx += cellW;
    }
    l.y += ROW_H * l.scale;
  }
  l.y += 4 * l.scale;
}

// ---- section 3: ALERTS (drawn per kind) ---------------------------------------------
/**
 * Draw the alerts section: `drawHeading`, an optional `windowLine` via `drawText`, then per
 * `payload.kind`:
 *   out-of-scope   → draw NOTHING at all, not even the heading (the section is absent).
 *   unmeasured     → drawText(stateText) — the honest not-computed state.
 *   none-detected  → drawText(noneDetectedText) — one measured "none", never three zero rows.
 *   measured       → one drawText per row, `` `${label}: ${valueText}` ``.
 * No bars, no swatches: the drawer's horizontal bars are a screen affordance; the PDF states
 * the numbers. Every draw step flows through `ensureSpace` (never clips).
 */
function drawAlerts(l: Layout, alerts: PdfDataSections['alerts']): void {
  if (alerts.payload.kind === 'out-of-scope') return;
  drawHeading(l, alerts.heading);
  setFont(l, 10);
  if (alerts.windowLine) {
    drawParagraph(l, alerts.windowLine, 10);
  }
  switch (alerts.payload.kind) {
    case 'unmeasured':
      drawParagraph(l, alerts.payload.stateText, 10);
      break;
    case 'none-detected':
      drawParagraph(l, alerts.payload.noneDetectedText, 10);
      break;
    case 'measured':
      for (const row of alerts.payload.rows) {
        drawParagraph(l, `${row.label}: ${row.valueText}`, 10);
      }
      break;
  }
  l.y += 4 * l.scale;
}

// ---- section 4: DRIVERS (pie + grouped key, or the stated-empty answer) --------------------
/**
 * The drivers section is ONE block on ONE page: the heading, the pie, the explanation box and the whole grouped
 * key are placed together and never split. The pie is the LEFT column; the right-hand column beside it holds the
 * explanation box at the top and the key directly UNDER it. The column is measured before anything is drawn, and
 * when it is taller than the usable page it is scaled down (floor MIN_PAGE_SCALE) and, only when a sub-column split
 * buys a larger scale, spread over sub-columns of whole groups — never spilled onto the next page.
 *
 * Returns `false` if the rasterised pie could not be produced (refusal), `true` otherwise. The verdict is always
 * `payload.kind`; `slice.pct`/`slice.color` are geometry/paint only, downstream of the switch.
 */
function drawDrivers(
  l: Layout,
  drivers: PdfDataSections['drivers'],
  rasterizePie: NonNullable<PdfDeps['rasterizePie']>,
): boolean {
  drawHeading(l, drivers.heading);
  // The height still usable UNDER the heading: the block is measured against it, never against the page top.
  const usable = l.pageH - l.margin - l.footerBand - l.y;
  l.doc.setFontSize(10);
  switch (drivers.payload.kind) {
    case 'stated-empty':
      // A real answer, distinguishable from absent (which produces NO output at all).
      drawParagraph(l, drivers.payload.statedEmptyText, 10);
      drawParagraph(l, drivers.caption, 9);
      return true;
    case 'slices': {
      const pieCanvas = rasterizePie(drivers.payload.slices, PIE_PX);
      if (pieCanvas == null) return false; // fail-closed — never claim a pie we could not draw

      // The pie keeps the LEFT column (its own width and place, never moved by the column beside it). The RIGHT-hand
      // column beside it carries the caution note at the top and the drivers key directly UNDER the note
      // (operator 2026-10-26: "Move the key to the right of the pie chart, under the caution note.").
      const columnX = l.margin + PIE_PX + DRIVERS_BOX_GAP;
      const columnW = l.pageW - l.margin - columnX;

      // The note wraps inside the bordered box that spans the right column. Measured at its full font, before anything
      // is drawn, so the key's own top can be placed under the box's real bottom.
      l.doc.setFontSize(DRIVERS_BOX_FONT_PT);
      const lines: string[] = l.doc.splitTextToSize(drivers.caption, columnW - 2 * DRIVERS_BOX_PAD);
      const boxH = lines.length * DRIVERS_BOX_LINE_H + 2 * DRIVERS_BOX_PAD;

      // Measure the key (whole groups) before drawing: the TALLEST of the `columns` split's columns is the block height.
      const groups = drivers.legendGroups;
      const keyHeight = (cols: PdfDataSections['drivers']['legendGroups'][]) => cols.reduce(
        (h, column) => Math.max(h, column.reduce((ch, g) => ch + GROUP_H + g.items.length * ITEM_H, 0)),
        0,
      );
      // One column first; whole groups are spread over sub-columns INSIDE the same right column only when that buys a
      // larger scale (a group's title never leaves its items). The most readable arrangement wins — the largest scale,
      // and on a tie the fewest sub-columns — so the key is scaled only as far as it must be. Beyond MAX_KEY_COLUMNS
      // sub-columns the labels themselves get too narrow to read, so the block scales instead.
      let columns = 1;
      let keyH = 0;
      let scale = 0;
      const maxColumns = Math.max(1, Math.min(groups.length, MAX_KEY_COLUMNS));
      for (let k = 1; k <= maxColumns; k += 1) {
        const candidateH = keyHeight(splitGroupsIntoColumns(groups, k));
        const needed = boxH + DRIVERS_KEY_GAP + candidateH;
        const candidateScale = needed <= usable ? 1 : usable / needed;
        if (candidateScale > scale + 1e-9) {
          columns = k;
          keyH = candidateH;
          scale = candidateScale;
        }
      }
      // A single group taller than the whole column cannot be spread, so the block is still scaled to fit its page
      // rather than spilling: MIN_PAGE_SCALE is the readability aim, the fixed four pages are the guarantee.
      const groupH = GROUP_H * scale;
      const itemH = ITEM_H * scale;

      l.doc.addImage(pieCanvas, 'PNG', l.margin, l.y, PIE_PX, PIE_PX);
      l.doc.setDrawColor(150, 150, 150);
      l.doc.rect(columnX, l.y, columnW, boxH * scale, 'S');
      l.doc.setTextColor(0, 0, 0);
      // The explanation box's FONT scales with the column (the line advance is the same ratio at every scale), so the
      // text stays inside its box instead of overflowing a shrunken one at the full 9 pt.
      l.doc.setFontSize(DRIVERS_BOX_FONT_PT * scale);
      l.doc.text(lines, columnX + DRIVERS_BOX_PAD * scale, l.y + DRIVERS_BOX_PAD * scale, {
        baseline: 'top',
        lineHeightFactor: DRIVERS_BOX_LINE_H / DRIVERS_BOX_FONT_PT,
      });

      // The grouped key (legendGroups reflect GNW_DRIVER_GROUPS), directly UNDER the note, inside the right column.
      // A label too long for its column is truncated to it, never run into the next column (fr / pt labels are longer
      // than en).
      const keyTop = l.y + boxH * scale + DRIVERS_KEY_GAP * scale;
      l.doc.setFontSize(9 * scale);
      const columnWidth = columnW / columns;
      const labelWidth = columnWidth - 14 * scale;
      splitGroupsIntoColumns(groups, columns).forEach((column, index) => {
        const x = columnX + index * columnWidth;
        let y = keyTop;
        for (const group of column) {
          l.doc.text(truncateToWidth(l.doc, group.title, labelWidth), x, y);
          y += groupH;
          for (const item of group.items) {
            l.doc.setFillColor(item.color);
            l.doc.rect(x, y - 6 * scale, 8 * scale, 8 * scale, 'F');
            l.doc.text(truncateToWidth(l.doc, `${item.label}: ${item.valueText}`, labelWidth), x + 12 * scale, y);
            y += itemH;
          }
        }
      });
      // The block ends at the bottom of its tallest key column: nothing is drawn below the note-and-key column.
      l.y = keyTop + keyH * scale;
      return true;
    }
    case 'absent':
      // Refused at the top of composePdfReport; reaching here is a defensive last resort.
      return false;
  }
}

/**
 * Split legend groups into `columns` columns by HEIGHT, keeping every group whole (a group's title never ends up in
 * a different column from its items). Each group joins the currently shortest column, so the tallest column — the
 * height the key block actually occupies — is as small as whole groups allow.
 */
function splitGroupsIntoColumns(
  groups: PdfDataSections['drivers']['legendGroups'],
  columns: number,
): PdfDataSections['drivers']['legendGroups'][] {
  const height = (g: PdfDataSections['drivers']['legendGroups'][number]) => GROUP_H + g.items.length * ITEM_H;
  const out: PdfDataSections['drivers']['legendGroups'][] = Array.from(
    { length: Math.max(1, columns) },
    () => [] as PdfDataSections['drivers']['legendGroups'],
  );
  const heights = out.map(() => 0);
  for (const group of groups) {
    let shortest = 0;
    for (let i = 1; i < out.length; i += 1) if (heights[i] < heights[shortest]) shortest = i;
    out[shortest].push(group);
    heights[shortest] += height(group);
  }
  return out;
}

/**
 * The settings legend's block height (heading + one line per row and per optional line), measured BEFORE the map
 * panels so the pair and the legend are placed on one page instead of the legend falling to the next.
 */
export function legendHeight(legend: PdfLegendRender): number {
  let height = HEADING_H;
  height += legend.rows.length * LEGEND_ROW_H;
  if (legend.ef) height += efLegendBarHeight(legend.ef);
  for (const line of [legend.lossYearsLine, legend.alertRangeLine, legend.resolutionLine, legend.subPixelPresenceNote]) {
    if (line) height += LEGEND_ROW_H;
  }
  return height;
}

/**
 * Rasterise the drivers pie onto an offscreen canvas. Angles derive from `slice.pct`, paint from
 * `slice.color` — arithmetic, downstream of the `payload.kind` switch. Arcs are used instead of
 * `PieSlice.path` because `Path2D(d)` SVG-string parsing is not available in the test environment
 * and `pct` is already the exact share (no new dependency, no path parser). Fail-closed: no 2D
 * context ⇒ `null` ⇒ the composition refuses.
 */
export function rasterizeDriverPie(
  slices: PieSlice[],
  sizePx: number,
): HTMLCanvasElement | null {
  const canvas = document.createElement('canvas');
  canvas.width = sizePx;
  canvas.height = sizePx;
  let ctx: CanvasRenderingContext2D | null;
  try {
    ctx = canvas.getContext('2d');
  } catch (err) {
    // Bind the thrown value so the cause reaches the console instead of being discarded.
    // jsdom has no 2D context and may throw rather than return null.
    console.error('pdfReport: rasterizeDriverPie getContext threw', err);
    ctx = null;
  }
  if (ctx == null) return null; // fail-closed — never a drivers section claiming a pie it could not draw
  const cx = sizePx / 2;
  const cy = sizePx / 2;
  const r = sizePx / 2 - 2;
  let start = -Math.PI / 2; // 12 o'clock, clockwise
  for (const slice of slices) {
    const sweep = (Math.max(0, slice.pct) / 100) * 2 * Math.PI;
    const end = start + sweep;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, start, end);
    ctx.closePath();
    ctx.fillStyle = slice.color;
    ctx.fill();
    start = end;
  }
  return canvas;
}

// ---- fixed-page measurement -----------------------------------------------------------------
/** The wrapped height of one paragraph at `pt` with `lineH` per line (scale 1). */
function paragraphHeight(doc: jsPDF, text: string, pt: number, lineH: number, width: number): number {
  doc.setFontSize(pt);
  const lines = doc.splitTextToSize(text, width) as string[];
  return lines.length * lineH;
}

/** The page-1 prologue (title, halt-commit note, scale note), each wrapped. */
function prologueHeight(doc: jsPDF, meta: PdfReportMetadata, width: number): number {
  let h = 0;
  if (meta.title) h += paragraphHeight(doc, meta.title, 14, 16, width) + 6;
  if (meta.note) h += paragraphHeight(doc, meta.note, 11, 16, width);
  if (meta.scaleNote) h += paragraphHeight(doc, meta.scaleNote, 9, 14, width);
  return h + 8;
}

function drawPrologue(l: Layout, meta: PdfReportMetadata): void {
  if (meta.title) {
    drawParagraph(l, meta.title, 14, 16);
    l.y += 6 * l.scale;
  }
  // The halt-commit note and scale note are page content, not metadata or filename.
  if (meta.note) {
    l.doc.setTextColor(120, 20, 20);
    drawParagraph(l, meta.note, 11, 16);
    l.doc.setTextColor(0, 0, 0);
  }
  if (meta.scaleNote) drawParagraph(l, meta.scaleNote, 9, 14);
  l.y += 8 * l.scale;
}

/** The page-1 content height at scale 1: prologue + details + loss table + alerts. */
function page1Height(doc: jsPDF, meta: PdfReportMetadata, width: number): number {
  const sections = meta.sections as PdfDataSections;
  let h = prologueHeight(doc, meta, width);

  const d = sections.details;
  h += HEADING_H;
  h += paragraphHeight(doc, d.name, 10, ROW_H, width);
  h += paragraphHeight(doc, `${meta.totalAreaLabel ?? ''} ${d.areaLine}`, 10, ROW_H, width);
  h += paragraphHeight(doc, d.notes ? `${d.notesLabel}: ${d.notes}` : d.notesLabel, 10, ROW_H, width);
  h += 4;

  const loss = sections.loss;
  h += HEADING_H + (1 + loss.rows.length) * ROW_H + 4;

  const alerts = sections.alerts;
  if (alerts.payload.kind !== 'out-of-scope') {
    h += HEADING_H;
    if (alerts.windowLine) h += paragraphHeight(doc, alerts.windowLine, 10, ROW_H, width);
    if (alerts.payload.kind === 'measured') {
      for (const row of alerts.payload.rows) h += paragraphHeight(doc, `${row.label}: ${row.valueText}`, 10, ROW_H, width);
    } else if (alerts.payload.kind === 'unmeasured') {
      h += paragraphHeight(doc, alerts.payload.stateText, 10, ROW_H, width);
    } else {
      h += paragraphHeight(doc, alerts.payload.noneDetectedText, 10, ROW_H, width);
    }
    h += 4;
  }
  return h;
}

// ---- section 5: EMISSIONS FACTOR (its own page; a table with one row per processed year) ------------------------
/** The year column's width and the gas columns' share of the rest. */
const EF_YEAR_COL_W = 130;

/**
 * Draw the emissions factor page: heading, the location/commodity line, the area/yield/production line, the year
 * table and the method note. `out-of-scope` draws nothing. A row with no factor shows its state text across the
 * value columns, never a number. Every step flows through `ensureSpace` (never clips).
 */
function drawEf(l: Layout, ef: PdfEfSection): void {
  if (ef.payload.kind === 'out-of-scope') return;
  drawHeading(l, ef.heading);
  setFont(l, 10);
  drawParagraph(l, ef.placeLine, 10);
  if (ef.quantityLine) drawParagraph(l, ef.quantityLine, 10);
  l.y += 4;

  const cellW = (l.pageW - l.margin * 2 - EF_YEAR_COL_W) / (ef.columns.length - 1);
  setFont(l, 9);
  ensureSpace(l, 2 * ROW_H + 6);
  l.doc.setTextColor(0, 0, 0);
  let x = l.margin;
  ef.columns.forEach((col, i) => {
    l.doc.text(truncateToWidth(l.doc, col, (i === 0 ? EF_YEAR_COL_W : cellW) - 6), x, l.y);
    x += i === 0 ? EF_YEAR_COL_W : cellW;
  });
  l.y += ROW_H;
  l.doc.text(ef.unitLine, l.margin + EF_YEAR_COL_W, l.y);
  l.y += ROW_H;
  for (const row of ef.payload.rows) {
    ensureSpace(l, row.warning ? 2 * ROW_H : ROW_H);
    l.doc.text(truncateToWidth(l.doc, row.yearText, EF_YEAR_COL_W - 6), l.margin, l.y);
    if (row.stateText != null) {
      l.doc.text(truncateToWidth(l.doc, row.stateText, cellW * (ef.columns.length - 1) - 6), l.margin + EF_YEAR_COL_W, l.y);
    } else {
      row.cells.forEach((cell, i) => {
        l.doc.text(truncateToWidth(l.doc, cell, cellW - 6), l.margin + EF_YEAR_COL_W + i * cellW, l.y);
      });
    }
    l.y += ROW_H;
    if (row.warning) {
      l.doc.text(truncateToWidth(l.doc, row.warning, cellW * (ef.columns.length - 1) - 6), l.margin + EF_YEAR_COL_W, l.y);
      l.y += ROW_H;
    }
  }
  l.y += 8;
  drawWrapped(l, ef.methodNote, 9, 12);
}

/** The type one level of the attribution hierarchy is drawn at: a dataset heading reads as a heading, and a
 *  citation is indented under it. */
function attributionLine(level: number): { pt: number; lineH: number; indent: number } {
  if (level === 1) return { pt: 9, lineH: 11, indent: 0 };
  if (level >= 2) return { pt: 8, lineH: 10, indent: 12 };
  return { pt: 8, lineH: 10, indent: 0 };
}

/**
 * Compose the PDF report.
 *
 * Layout (minimal, no invented brand): landscape A4 with FIXED pages, each section starting on its own page and
 * nothing split across pages:
 *   page 1  title, the halt-commit and scale notes, DETAILS, the LOSS table, the ALERTS section;
 *   page 2  the map pair and the settings legend it was drawn with (the legend's block is measured first and
 *           reserved, so it never falls onto the next page);
 *   page 3  DRIVERS as one block: the pie on the left, and beside it one right-hand column holding the
 *           explanation box with the whole grouped key directly UNDER it (scaled down, then spread over
 *           sub-columns inside that column, rather than spilled);
 *   page 4  the EMISSIONS FACTOR page (only when the list has that analysis);
 *   next    "Data used" and the citation (added when the report carries either); they flow onto further pages as
 *           the citation needs.
 * A footer band on every page carries the list and location names (with the location's order), the report date and
 * "Page X of N"; body text never enters it.
 *
 * Without `meta.sections` the sole legacy two-panel map pair stays on the single existing page (plus the footer).
 *
 * Fail-closed: a null panel canvas refuses (returns null), and a drivers verdict of `'absent'`
 * (or an unrasterisable `'slices'` pie) refuses — the caller must never turn a missing capture or
 * a missing drivers section into an incomplete report.
 */
export function composePdfReport(
  panels: [PdfPanelSource, PdfPanelSource],
  meta: PdfReportMetadata,
  deps: PdfDeps = {},
): Blob | null {
  if (panels[PANEL_LEFT].canvas == null || panels[PANEL_RIGHT].canvas == null) {
    return null;
  }
  // Refuse on absent drivers: never a report silently missing its drivers section.
  const plan = planReport(meta);
  if (plan.post && meta.sections?.drivers.payload.kind === 'absent') {
    return null;
  }
  if (refusedByPlan(meta, plan)) return null;
  const Ctor = deps.create ?? (() => new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' }));
  const doc = Ctor();

  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 40;
  // The footer band is reserved from the first draw, so no body text can ever overlap it.
  const footerBand = meta.footer ? FOOTER_BAND : 0;

  const l: Layout = { doc, pageW, pageH, margin, y: margin, footerBand, scale: 1 };
  const contentWidth = pageW - margin * 2;

  if (meta.sections && plan.post) {
    // PAGE 1 is measured BEFORE anything is drawn: long notes, many alert rows or long names scale the WHOLE page
    // down (never below MIN_PAGE_SCALE) rather than pushing a fifth page out of a report that has exactly four.
    const usable = pageH - margin - footerBand - l.y;
    const needed = page1Height(doc, meta, contentWidth);
    l.scale = needed > usable ? Math.max(MIN_PAGE_SCALE, usable / needed) : 1;
  }
  drawPrologue(l, meta);

  if (meta.sections && plan.post) {
    // PAGE 1: DETAILS → LOSS TABLE → ALERTS. Each later section starts on its own page.
    drawDetails(l, meta.sections.details, meta.totalAreaLabel ?? '');
    drawLossTable(l, meta.sections.loss);
    drawAlerts(l, meta.sections.alerts);

    // PAGE 2: the map pair and the settings legend it was drawn with, on one page.
    l.scale = 1;
    doc.addPage();
    l.y = margin;
  }

  // --- THE MAP PAIR (two panels, each with its own caption) and the settings legend ---
  drawMapPairPage(l, panels, meta.legend, meta.rightPanelNote);

  // PAGE 3: the drivers block, whole. Its height is measured before anything is drawn, so the pie, its explanation
  // box and the entire grouped key land on this one page (two columns, then scaled down, rather than split).
  if (meta.sections && plan.post) {
    doc.addPage();
    l.y = margin;
    const rasterizePie = deps.rasterizePie ?? rasterizeDriverPie;
    if (!drawDrivers(l, meta.sections.drivers, rasterizePie)) {
      return null; // fail-closed — an unrasterisable pie refuses, never claims a pie it could not draw.
    }
  }

  // PAGE 4 (the emissions factor page, when the list has the analysis): its own page, between the drivers and
  // "Data used". Never scaled; a long method note flows onto the next page through `ensureSpace`.
  if (plan.efPair) drawEfPairPage(l, meta.efMapPair!);
  if (plan.ef && meta.sections?.ef && meta.sections.ef.payload.kind !== 'out-of-scope') {
    doc.addPage();
    l.y = margin;
    drawEf(l, meta.sections.ef);
  }

  // Which data the analysis read and the citation it must carry: its own page, added only when the report has one
  // of them (an empty page is not a section). Never scaled: the citation flows onto further pages as it needs
  // (`ensureSpace`), and the footer band is drawn on every one of them.
  const usedBlocks = dataUsedBlocks(meta, plan);
  if (meta.sections && (usedBlocks.length || meta.attribution?.entries.length)) {
    doc.addPage();
    l.y = margin;
    l.scale = 1;
  }

  // Which data the analysis read (wrapped; never clipped).
  for (const block of usedBlocks) {
    l.y += 14 * l.scale;
    drawHeading(l, block.heading);
    for (const line of block.lines) drawWrapped(l, line, 9, 12);
  }

  if (meta.attribution?.entries.length) {
    l.y += 14 * l.scale;
    drawHeading(l, meta.attribution.heading);
    for (const entry of meta.attribution.entries) {
      const { pt, lineH, indent } = attributionLine(entry.level);
      drawWrapped(l, entry.text, pt, lineH, indent);
    }
  }

  drawFooters(doc, meta, pageW, pageH, margin);
  return doc.output('blob');
}

/**
 * The footer band on EVERY page, drawn after composition: the list and location names with the location's order on
 * the left, the report date in the centre and "Page X of N" on the right. Text is resolved at the call site (the
 * i18n keys live there); absent, ASCII defaults keep the band readable in a unit test.
 */
function drawFooters(
  doc: jsPDF,
  meta: PdfReportMetadata,
  pageW: number,
  pageH: number,
  margin: number,
): void {
  const footer = meta.footer;
  if (!footer) return;
  const total = doc.getNumberOfPages();
  const y = pageH - margin / 2;
  const fullPlace = footer.order == null
    ? `${footer.listName} · ${footer.locationName}`
    : `${footer.listName} · ${footer.locationName} (${footer.order})`;
  // The left text is cut to the space before the centred date (with a gap), so a long list/location name can never
  // run into the report date; the ellipsis says it was cut.
  doc.setFontSize(FOOTER_FONT_PT);
  const place = truncateToWidth(doc, fullPlace, pageW / 2 - margin - 16);
  for (let page = 1; page <= total; page += 1) {
    doc.setPage(page);
    doc.setFontSize(FOOTER_FONT_PT);
    doc.setTextColor(0, 0, 0);
    doc.text(place, margin, y);
    doc.text(footer.reportDateText, pageW / 2, y, { align: 'center' });
    doc.text(footer.pageText(page, total), pageW - margin, y, { align: 'right' });
  }
}
