// SPDX-License-Identifier: Apache-2.0
//
// PDF layout checks on the compose layer with the recording fake doc (real PDF bytes are held by the
// served-build e2e, tests/e2e/pdf-report-layout.e2e.mjs):
//   - the drivers explanation text wraps inside a bordered box right of the pie, with no text past the
//     right margin, and page 2 starts with the two map panels (both on one page);
//   - each map caption's top sits >= 6 pt below its image (baseline 'top'), never touching.
// The caption is drawn as wrapped lines inside the box (not one unwrapped `text` call at x = margin
// whose right edge runs past pageW - margin), and the panel captions use a baseline option 6 pt below
// the image so ascenders do not touch the picture.
import { describe, it, expect } from 'vitest';
import { composePdfReport } from './pdfReport';
import type { PdfDataSections } from './pdfReportData';
import type { jsPDF } from 'jspdf';

const PAGE_W = 842;
const PAGE_H = 595;
const MARGIN = 40;
const PIE_PX = 200;

type Call = { kind: string; args: unknown[]; fontSize: number };

/** Recording fake with a Helvetica-like 0.5 em advance; every call remembers the font size in force. */
function makeDoc() {
  const calls: Call[] = [];
  let fontSize = 16;
  const widthOf = (s: string) => s.length * fontSize * 0.5;
  const rec = (kind: string) => (...args: unknown[]) => { calls.push({ kind, args, fontSize }); };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const doc: any = {
    setFontSize: (n: number) => { fontSize = n; calls.push({ kind: 'setFontSize', args: [n], fontSize }); },
    getTextWidth: (s: string) => widthOf(s),
    splitTextToSize: (text: string, maxW: number): string[] => {
      const out: string[] = []; let line = '';
      for (const word of String(text).split(/\s+/)) {
        const next = line ? `${line} ${word}` : word;
        if (line && widthOf(next) > maxW) { out.push(line); line = word; } else { line = next; }
      }
      if (line) out.push(line);
      return out;
    },
    setTextColor: rec('setTextColor'), setDrawColor: rec('setDrawColor'), setFillColor: rec('setFillColor'),
    text: rec('text'), addImage: rec('addImage'), addPage: rec('addPage'), rect: rec('rect'),
    output: () => { calls.push({ kind: 'output', args: [], fontSize }); return new Blob(['pdf'], { type: 'application/pdf' }); },
  };
  doc.internal = { pageSize: { getWidth: () => PAGE_W, getHeight: () => PAGE_H } };
  return { doc: doc as jsPDF, calls, widthAt: (s: string, fs: number) => s.length * fs * 0.5 };
}

function canvas(w = 400, h = 300): HTMLCanvasElement {
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}

// The served caption (en report.driversCaption): long enough that one unwrapped line at x = 40 would
// overrun an 842 pt page by a wide margin.
const LONG_CAPTION = 'Indicative attribution of tree cover loss to its dominant driver, 2001-2025, from the global drivers dataset '
  + 'at its native resolution; shares are of the loss area inside the location boundary and are indicative only.';

function sections(): PdfDataSections {
  return {
    details: { heading: 'Location details', name: 'Parcel 1', areaLine: '100.00 ha', notesLabel: 'Notes', notes: 'a note' },
    loss: { heading: 'Post-2020 Forest Loss', columns: ['Basemap', 'All years', '2021'], rows: [{ label: 'SBTN', cells: ['10.00 (10%)', '10.00 (10%)'] }, { label: 'JRC', cells: ['', ''] }] },
    alerts: { heading: 'Recent Disturbance Alerts', windowLine: null, payload: { kind: 'out-of-scope' } },
    drivers: {
      heading: 'Drivers of Tree Cover Loss 2001-2025',
      payload: { kind: 'slices', slices: [{ key: 'logging', label: 'Logging', value: 5, pct: 100, color: '#1a73e8', path: 'M' }] },
      caption: LONG_CAPTION,
      legendGroups: [
        { title: 'Permanent', items: [{ label: 'Permanent agriculture', valueText: '3.00 ha (3% of total area)', color: '#c00' }, { label: 'Hard commodities', valueText: '1.00 ha (1%)', color: '#0c0' }] },
        { title: 'Temporary', items: [{ label: 'Logging', valueText: '5.00 ha (5% of total area)', color: '#1a73e8' }, { label: 'Wildfire', valueText: '0.50 ha (1%)', color: '#f80' }] },
      ],
    },
  };
}

function compose() {
  const d = makeDoc();
  const blob = composePdfReport(
    [{ canvas: canvas(), caption: 'Boundary on basemap' }, { canvas: canvas(), caption: 'Boundary + active analysis layers on basemap' }],
    { title: 'Location 161', sections: sections(), totalAreaLabel: 'Total area:', captions: ['Boundary on basemap', 'Boundary + active analysis layers on basemap'] },
    { create: () => d.doc, rasterizePie: () => canvas(PIE_PX, PIE_PX) },
  );
  return { ...d, blob };
}

describe('drivers explanation in a bordered box right of the pie', () => {
  it('the caption is wrapped into >= 2 lines drawn INSIDE a stroked rect to the right of the pie, none past the right margin', () => {
    const { calls, blob, widthAt } = compose();
    expect(blob).toBeInstanceOf(Blob);
    // the drivers pie is the image drawn on the drivers page (the map panels are on the page before it)
    const pie = calls.filter((c) => c.kind === 'addImage').at(-1)!;
    const [, , pieX, pieY, pieW] = pie.args as [unknown, unknown, number, number, number];
    expect(pieX).toBe(MARGIN);
    // the box: a stroked rect whose left edge is right of the pie and whose right edge is the right margin
    const box = calls.find((c) => c.kind === 'rect' && c.args[4] === 'S')!;
    expect(box, 'a stroked rect beside the pie').toBeTruthy();
    const [bx, by, bw, bh] = box.args as [number, number, number, number];
    expect(bx).toBeGreaterThanOrEqual(pieX + pieW);
    expect(by).toBe(pieY);
    expect(bx + bw).toBeCloseTo(PAGE_W - MARGIN, 5);
    // the wrapped lines: one text call with a string[] and baseline 'top', inside the box
    const wrapped = calls.find((c) => c.kind === 'text' && Array.isArray(c.args[0]))!;
    expect(wrapped, 'the caption is drawn as wrapped lines').toBeTruthy();
    const lines = wrapped.args[0] as string[];
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.join(' ')).toBe(LONG_CAPTION);
    const [, tx, ty, opts] = wrapped.args as [unknown, number, number, { baseline?: string }];
    expect(opts?.baseline).toBe('top');
    expect(tx).toBeGreaterThan(bx);
    expect(ty).toBeGreaterThanOrEqual(by);
    for (const line of lines) {
      expect(tx + widthAt(line, wrapped.fontSize), `line "${line}" inside the box`).toBeLessThanOrEqual(bx + bw);
    }
    expect(by + bh).toBeLessThanOrEqual(PAGE_H - MARGIN);
    // the caption is NOT also drawn below the legend as one unwrapped line
    expect(calls.some((c) => c.kind === 'text' && c.args[0] === LONG_CAPTION)).toBe(false);
  });

  it('no text on page 1 extends past the right margin (every text call: x + width <= pageW - margin)', () => {
    const { calls, widthAt } = compose();
    const firstPageBreak = calls.findIndex((c) => c.kind === 'addPage');
    for (const c of calls.slice(0, firstPageBreak).filter((c) => c.kind === 'text')) {
      const strings = Array.isArray(c.args[0]) ? (c.args[0] as string[]) : [String(c.args[0])];
      const x = Number(c.args[1]);
      for (const s of strings) expect(x + widthAt(s, c.fontSize), `"${s}"`).toBeLessThanOrEqual(PAGE_W - MARGIN);
    }
  });

  it('page 2 starts with the two map panels: the first page break opens it, and its first two draws are the panel images', () => {
    const { calls } = compose();
    const breaks = calls.map((c, i) => (c.kind === 'addPage' ? i : -1)).filter((i) => i >= 0);
    // one break per section page this fixture has content for: page 2 (maps) and page 3 (drivers); a report that
    // carries "Data used" or a citation adds page 4 (see pdfReport.pages.test.ts)
    expect(breaks).toHaveLength(2);
    const page2 = calls.slice(breaks[0] + 1, breaks[1]).filter((c) => ['addImage', 'text', 'rect'].includes(c.kind));
    expect(page2[0].kind).toBe('addImage');
    const imgs = page2.filter((c) => c.kind === 'addImage');
    expect(imgs).toHaveLength(2);
    // both on page 2: the next break starts page 3, after the pair
    expect(calls.slice(breaks[0] + 1, breaks[1]).filter((c) => c.kind === 'addPage')).toHaveLength(0);
    // page 3 opens with the drivers heading: the key follows its own pie, on its own page
    const page3 = calls.slice(breaks[1] + 1).filter((c) => c.kind === 'text');
    expect(String(page3[0].args[0])).toBe('Drivers of Tree Cover Loss 2001-2025');
  });
});

describe('map captions sit >= 6 pt below their image, never touching', () => {
  it('each caption is drawn with baseline top at image-bottom + 6', () => {
    const { calls } = compose();
    const pageBreak = calls.findIndex((c) => c.kind === 'addPage');
    const nextBreak = calls.findIndex((c, i) => i > pageBreak && c.kind === 'addPage');
    const page2 = calls.slice(pageBreak + 1, nextBreak);
    const imgs = page2.filter((c) => c.kind === 'addImage');
    const captions = page2.filter((c) => c.kind === 'text' && ['Boundary on basemap', 'Boundary + active analysis layers on basemap'].includes(String(c.args[0])));
    expect(imgs).toHaveLength(2);
    expect(captions).toHaveLength(2);
    imgs.forEach((img, i) => {
      const [, , ix, iy, , ih] = img.args as [unknown, unknown, number, number, number, number];
      const cap = captions[i];
      const [, cx, cy, opts] = cap.args as [unknown, number, number, { baseline?: string }];
      expect(cx).toBe(ix);
      expect(opts?.baseline, 'the caption must be positioned by its TOP edge').toBe('top');
      expect(cy - (iy + ih)).toBeGreaterThanOrEqual(6);
    });
  });
});
