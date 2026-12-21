// SPDX-License-Identifier: Apache-2.0

import type { jsPDF } from 'jspdf';
import type { PdfDataSections } from './pdfReportData';

/** Fake jsPDF-like sink recording calls, so we assert page content without a raster/PDF parser. */
export function makeFakeDoc() {
  const calls: { kind: string; args: unknown[]; page: number; fontSize: number }[] = [];
  // The fake tracks the current font size and offers jsPDF's text-metric pair
  // (`getTextWidth` / `splitTextToSize`) with a Helvetica-like 0.5 em average advance, so the
  // wrapped-box layout is exercisable here without a real PDF engine. It also tracks the CURRENT PAGE, so a test can
  // say which page a call landed on (`getNumberOfPages` / `setPage` are what the footer band uses).
  let fontSize = 16;
  let page = 1;
  let pageCount = 1;
  const record = (kind: string, args: unknown[]) => {
    calls.push({ kind, args, page, fontSize });
  };
  const widthOf = (s: string) => s.length * fontSize * 0.5;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const doc: any = {
    setFontSize: (...a: unknown[]) => {
      fontSize = Number(a[0]);
      record('setFontSize', a);
    },
    getTextWidth: (s: string) => widthOf(s),
    splitTextToSize: (text: string, maxW: number): string[] => {
      const out: string[] = [];
      let line = '';
      for (const word of String(text).split(/\s+/)) {
        const next = line ? `${line} ${word}` : word;
        if (line && widthOf(next) > maxW) { out.push(line); line = word; } else { line = next; }
      }
      if (line) out.push(line);
      return out;
    },
    setDrawColor: (...a: unknown[]) => {
      record('setDrawColor', a);
    },
    setTextColor: (...a: unknown[]) => {
      record('setTextColor', a);
    },
    text: (...a: unknown[]) => {
      record('text', a);
    },
    addImage: (...a: unknown[]) => {
      record('addImage', a);
    },
    addPage: () => {
      page += 1;
      pageCount = Math.max(pageCount, page);
      record('addPage', []);
    },
    setPage: (n: number) => {
      page = n;
      record('setPage', [n]);
    },
    getNumberOfPages: () => pageCount,
    setFillColor: (...a: unknown[]) => {
      record('setFillColor', a);
    },
    rect: (...a: unknown[]) => {
      record('rect', a);
    },
    output: () => {
      record('output', []);
      return new Blob(['pdf'], { type: 'application/pdf' });
    },
  };
  doc.internal = { pageSize: { getWidth: () => 842, getHeight: () => 595 } };
  return { doc: doc as jsPDF, calls };
}

export function canvas(w = 100, h = 100): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

// ---- sectioned-composition fixtures & helpers --------------------------------
export function sectionFixture(): PdfDataSections {
  return {
    details: {
      heading: 'Location details', // i18n-ignore
      name: 'Parcel 1',
      areaLine: '100.00 ha',
      notesLabel: 'Notes',
      notes: 'a note',
    },
    loss: {
      heading: 'Post-2020 Forest Loss', // i18n-ignore
      columns: ['Basemap', 'All years', '2021'],
      rows: [
        { label: 'SBTN', cells: ['10.00 (10%)', '10.00 (10%)'] },
        { label: 'JRC', cells: ['', ''] },
      ],
    },
    drivers: {
      heading: 'Drivers', // i18n-ignore
      payload: { kind: 'slices', slices: [{ key: 'logging', label: 'Logging', value: 5, pct: 100, color: '#1a73e8', path: 'M' }] }, // i18n-ignore
      caption: 'Indicative caption.',
      legendGroups: [
        { title: 'Temp group', items: [{ label: 'Logging', valueText: '5.00 ha (5% of total area)', color: '#1a73e8' }] }, // i18n-ignore
      ],
    },
    // The default fixture alerts is OUT-OF-SCOPE (draws nothing), so the
    // order/refusal tests are undisturbed. The alerts-section tests use measured/unmeasured.
    alerts: {
      heading: 'Recent Disturbance Alerts', // i18n-ignore
      windowLine: null,
      payload: { kind: 'out-of-scope' },
    },
  };
}

export function firstTextIndex(calls: { kind: string; args: unknown[] }[], needle: string): number {
  return calls.findIndex(c => c.kind === 'text' && String(c.args[0]).includes(needle));
}

export const panels = (): [
  { canvas: HTMLCanvasElement | null; caption: string },
  { canvas: HTMLCanvasElement | null; caption: string },
] => [
  { canvas: canvas(), caption: 'left' },
  { canvas: canvas(), caption: 'right' },
];
