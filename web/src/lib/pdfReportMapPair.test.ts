// SPDX-License-Identifier: Apache-2.0
//
// The pure move of the map-pair block out of composePdfReport (pdfReportMapPair.ts): the jsPDF call sequence of a full
// report (every section, the legend, the right-panel note, data used, attribution, footer) must be what it was
// BEFORE the move. The expected value is the sequence recorded on the base (3e6e43a), stored as a length and a hash.
import { describe, it, expect } from 'vitest';
import { composePdfReport, type PdfLegendRender, type PdfReportMetadata } from './pdfReport';
import type { PdfDataSections } from './pdfReportData';
import { makeFakeDoc } from './pdfReport.testSupport';

const LEGEND: PdfLegendRender = {
  heading: 'Layer settings', // i18n-ignore
  rows: [{ label: 'JRC', color: '#6366f1', opacityPct: 40 }, { label: 'SBTN', color: '#177e4e', opacityPct: 87 }],
  lossYearsLine: 'Loss years: 2021-2023', // i18n-ignore
  alertRangeLine: 'Alert dates: 2024-02-01 -> 2024-02-29', // i18n-ignore
  resolutionLine: 'Max resolution, 1x', // i18n-ignore
  subPixelPresenceNote: 'Sub-pixel note', // i18n-ignore
};

function fullSections(): PdfDataSections {
  return {
    details: { heading: 'Details', name: 'Parcel 1', areaLine: '100.00 ha', notesLabel: 'Notes', notes: 'a note' }, // i18n-ignore
    loss: { heading: 'Loss', columns: ['Basemap', 'All years'], rows: [{ label: 'SBTN', cells: ['10.00 (10%)'] }] }, // i18n-ignore
    alerts: { heading: 'Alerts', windowLine: 'Window', payload: { kind: 'measured', rows: [{ label: 'Alerts', valueText: '3' }] } }, // i18n-ignore
    drivers: {
      heading: 'Drivers', // i18n-ignore
      payload: { kind: 'slices', slices: [{ key: 'logging', label: 'Logging', value: 5, pct: 100, color: '#1a73e8', path: 'M' }] }, // i18n-ignore
      caption: 'Caption', // i18n-ignore
      legendGroups: [{ title: 'Temporary', items: [{ label: 'Logging', valueText: '5 ha', color: '#1a73e8' }] }], // i18n-ignore
    },
    ef: {
      heading: 'Emissions factors', placeLine: 'Parcel, Cocoa', quantityLine: 'Area 100', // i18n-ignore
      columns: ['Year', 'Total', 'CO2'], unitLine: 'unit', methodNote: 'Method note.', // i18n-ignore
      payload: { kind: 'measured', rows: [{ yearText: '2025', cells: ['3.5', '3.0'], stateText: null, warning: null }] },
    },
  };
}

const hash = (s: string): string => {
  let h = 5381;
  for (let i = 0; i < s.length; i += 1) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(16);
};

function recordFullReport(extra: Partial<PdfReportMetadata> = {}) {
  const d = makeFakeDoc();
  const panel = (w: number, h: number) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  composePdfReport(
    [{ canvas: panel(300, 200), caption: 'Left caption' }, { canvas: panel(300, 200), caption: 'Right caption' }], // i18n-ignore
    {
      title: 'Location 1', note: 'Halt note', scaleNote: 'Scale note', sections: fullSections(), totalAreaLabel: 'Total area:', // i18n-ignore
      captions: ['Left caption', 'Right caption'], legend: LEGEND, rightPanelNote: 'Coarse summary note. '.repeat(6), // i18n-ignore
      dataUsed: { heading: 'Data used', lines: ['tcl_year: 2026-07-08 | local'] }, // i18n-ignore
      attribution: { heading: 'Cite', entries: [{ level: 0, text: 'GNW.' }, { level: 1, text: 'Dataset' }, { level: 2, text: 'Citation' }] }, // i18n-ignore
      footer: { listName: 'L', locationName: 'Loc', order: 3, reportDate: '2026-11-12', reportDateText: 'Report date', pageText: (p, t) => `Page ${p} of ${t}` }, // i18n-ignore
      ...extra,
    },
    { create: () => d.doc, rasterizePie: () => panel(200, 200) },
  );
  return d.calls;
}

describe('the map-pair move', () => {
  it('records the same jsPDF call sequence as before the move', () => {
    const calls = recordFullReport();
    const seq = JSON.stringify(calls.map((c) => [c.kind, c.args.map((a) => (typeof a === 'object' && a !== null && !Array.isArray(a) ? Object.keys(a) : a)), c.page, c.fontSize]));
    expect({ n: calls.length, h: hash(seq) }).toEqual({ n: 153, h: '665de1b3' });
  });
});
