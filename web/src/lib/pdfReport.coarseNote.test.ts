// SPDX-License-Identifier: Apache-2.0
//
// The coarse-summary explanation under the right-hand map image.
//
// The note states what a cell of a summarized image means: each cell covers many source pixels, and
// the coloured square inside it shows the share of those pixels with loss or alerts. It is drawn
// under the right-hand panel's caption and only when the compose caller passes one. The caller
// derives it from the same `resolution.merged` claim the resolution line is built from, so a native
// image (merged false) passes `null` and the note is absent.
import { describe, it, expect } from 'vitest';
import { composePdfReport } from './pdfReport';
import type { jsPDF } from 'jspdf';

const PAGE_W = 842;
const PAGE_H = 595;

type Call = { kind: string; args: unknown[] };

/** Recording fake with a Helvetica-like 0.5 em advance, so `splitTextToSize` wraps for real. */
function makeDoc() {
  const calls: Call[] = [];
  let fontSize = 16;
  const widthOf = (s: string) => s.length * fontSize * 0.5;
  const rec = (kind: string) => (...args: unknown[]) => { calls.push({ kind, args }); };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const doc: any = {
    setFontSize: (n: number) => { fontSize = n; calls.push({ kind: 'setFontSize', args: [n] }); },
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
    output: () => { calls.push({ kind: 'output', args: [] }); return new Blob(['pdf'], { type: 'application/pdf' }); },
  };
  doc.internal = { pageSize: { getWidth: () => PAGE_W, getHeight: () => PAGE_H } };
  return { doc: doc as jsPDF, calls };
}

function canvas(): HTMLCanvasElement {
  const c = document.createElement('canvas'); c.width = 400; c.height = 300; return c;
}

const RIGHT_CAPTION = 'Boundary + active analysis layers on basemap';
const NOTE = 'Each cell is a summary of many source pixels; the coloured square shows the share with loss or alerts.';

function compose(rightPanelNote: string | null) {
  const d = makeDoc();
  const blob = composePdfReport(
    [{ canvas: canvas(), caption: 'Boundary on basemap' }, { canvas: canvas(), caption: RIGHT_CAPTION }],
    { captions: ['Boundary on basemap', RIGHT_CAPTION], rightPanelNote },
    { create: () => d.doc },
  );
  return { blob, calls: d.calls };
}

describe('composePdfReport — the coarse-summary note under the right-hand image', () => {
  it('draws the note BELOW the right panel caption, in the RIGHT half of the page', () => {
    const { blob, calls } = compose(NOTE);
    expect(blob).toBeInstanceOf(Blob);

    const noteCall = calls.find((c) => c.kind === 'text' && String(c.args[0]).includes('summary of many source pixels'));
    expect(noteCall, 'the note is page content').toBeTruthy();
    expect(Number(noteCall!.args[1]), 'drawn under the RIGHT-hand image').toBeGreaterThan(PAGE_W / 2);

    const capCall = calls.find((c) => c.kind === 'text' && String(c.args[0]) === RIGHT_CAPTION)!;
    expect(Number(noteCall!.args[2]), 'the note sits below the right caption').toBeGreaterThan(Number(capCall.args[2]));
  });

  it('draws NOTHING when the note is null (a native-resolution image)', () => {
    const { blob, calls } = compose(null);
    expect(blob).toBeInstanceOf(Blob);
    const textCalls = calls.filter((c) => c.kind === 'text').map((c) => String(c.args[0]));
    expect(textCalls.some((s) => s.includes('summary of many source pixels'))).toBe(false);
  });

  // The panel height cap reserves the note's wrapped height as well as the caption. Without that, a
  // tall (portrait) capture fills the cap with the image and pushes the note past the bottom margin
  // and off the page. For the 300x1200 canvas below, a cap of only `availableH - 20` = 487pt would
  // start the note at 558pt, and its four 10pt lines would end at 598pt, past the 555pt bottom
  // margin on a 595pt page.
  it('a PORTRAIT capture keeps the note inside the bottom margin', () => {
    const d = makeDoc();
    const tall = document.createElement('canvas');
    tall.width = 300;
    tall.height = 1200;
    const blob = composePdfReport(
      [{ canvas: tall, caption: 'Boundary on basemap' }, { canvas: tall, caption: RIGHT_CAPTION }],
      { captions: ['Boundary on basemap', RIGHT_CAPTION], rightPanelNote: NOTE },
      { create: () => d.doc },
    );
    expect(blob).toBeInstanceOf(Blob);

    const noteCall = d.calls.find(
      (c) => c.kind === 'text' && Array.isArray(c.args[0])
        && (c.args[0] as string[]).join(' ').includes('summary of many source pixels'),
    );
    expect(noteCall, 'the note is page content').toBeTruthy();
    const lines = noteCall!.args[0] as string[];
    const noteTop = Number(noteCall!.args[2]);
    // The ACTUAL advance jsPDF uses for a wrapped line: fontSize x lineHeightFactor (8 x 1.15).
    const noteBottom = noteTop + lines.length * 8 * 1.15;
    expect(
      noteBottom,
      'the note ends at or above the bottom margin (pageH - 40)',
    ).toBeLessThanOrEqual(PAGE_H - 40);
  });
});
