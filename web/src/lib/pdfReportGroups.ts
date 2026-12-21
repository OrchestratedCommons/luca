// SPDX-License-Identifier: Apache-2.0

/**
 * Which analysis groups a report carries (`meta.reportGroups`) and what that changes in `composePdfReport`:
 * absent = today's report, byte for byte; `['post2020_alerts']` = today's pages without the EF data page;
 * `['ef']` = prologue + the EF map pair + its legend on page 1, the EF data page, then "Data used" / attribution
 * (no details, loss, alerts or drivers); both = today's pages, plus an EF pair page before the EF data page when
 * `meta.efMapPair` is given. The decisions live here; pdfReport.ts only calls them.
 */

import type { Layout, PdfReportMetadata } from './pdfReport';
import { drawMapPairPage } from './pdfReportMapPair';

export interface ReportPlan {
  /** Details, loss, alerts and drivers pages (the Post group's pages) are drawn. */
  post: boolean;
  /** The EF data page and the EF "Data used" block are drawn. */
  ef: boolean;
  /** A second map pair (the EF pair) is drawn on its own page before the EF data page. */
  efPair: boolean;
  /** Page 1 carries the EF pair and its legend instead of the Post details. */
  efOnly: boolean;
}

export function planReport(meta: PdfReportMetadata): ReportPlan {
  const groups = meta.reportGroups;
  if (!groups) return { post: true, ef: true, efPair: false, efOnly: false };
  const post = groups.includes('post2020_alerts');
  const ef = groups.includes('ef');
  return { post, ef, efPair: post && ef && meta.efMapPair != null, efOnly: ef && !post };
}

/**
 * True when the report must be refused (the caller returns null). F-1: an EF report with no finished EF section
 * (absent or out-of-scope) is never emitted as an EF-less PDF; a null EF pair canvas refuses like a null panel.
 */
export function refusedByPlan(meta: PdfReportMetadata, plan: ReportPlan): boolean {
  if (meta.reportGroups?.includes('ef')) {
    const ef = meta.sections?.ef;
    if (ef == null || ef.payload.kind === 'out-of-scope') return true;
  }
  if (plan.efPair) {
    const pair = meta.efMapPair!.panels;
    if (pair[0].canvas == null || pair[1].canvas == null) return true;
  }
  return false;
}

/** The EF map pair on its own page, between the drivers and the EF data page. */
export function drawEfPairPage(l: Layout, pair: NonNullable<PdfReportMetadata['efMapPair']>): void {
  l.doc.addPage();
  l.y = l.margin;
  drawMapPairPage(l, pair.panels, pair.legend, pair.rightPanelNote);
}

/** The "Data used" blocks to draw, in order: the main statement, then the EF one only when the report includes EF. */
export function dataUsedBlocks(meta: PdfReportMetadata, plan: ReportPlan): { heading: string; lines: string[] }[] {
  const first = meta.dataUsed;
  const blocks: { heading: string; lines: string[] }[] = [];
  if (first?.lines.length) blocks.push({ heading: first.heading, lines: first.lines });
  if (plan.ef && first?.second?.lines.length) blocks.push(first.second);
  return blocks;
}
