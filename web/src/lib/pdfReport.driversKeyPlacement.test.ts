// SPDX-License-Identifier: Apache-2.0
//
// Page 3's drivers layout, on the compose layer with the recording fake doc:
//   the pie on the LEFT; one right-hand column beside it holding the caution note (the bordered explanation box)
//   at the top and the drivers key directly UNDER that note (operator 2026-10-26: "Move the key to the right of
//   the pie chart, under the caution note."). Checked in en and fr, and the report is still exactly four pages.
//
// Original to LUC Analytics.
import { describe, it, expect } from 'vitest';
import { composePdfReport, type PdfReportMetadata } from './pdfReport';
import type { PdfDataSections } from './pdfReportData';
import { makeFakeDoc } from './pdfReport.testSupport';

const PAGE_W = 842;
const PAGE_H = 595;
const MARGIN = 40;
const FOOTER_BAND = 18;
const PIE_PX = 200;

type Call = { kind: string; args: unknown[]; page: number; fontSize: number };

const FOOTER: NonNullable<PdfReportMetadata['footer']> = {
  listName: 'Sample list', // i18n-ignore
  locationName: 'Location', // i18n-ignore
  order: 1,
  reportDate: '2026-10-26',
  reportDateText: 'Report date 2026-10-26', // i18n-ignore
  pageText: (page, total) => `Page ${page} of ${total}`, // i18n-ignore
};

/** A caption long enough that the caution box is several wrapped lines, so its bottom is a real measurement. */
const CAPTION_EN = 'Indicative attribution of tree cover loss to its dominant driver, 2001-2025, from the global '
  + 'drivers dataset at its native resolution; shares are of the loss area inside the location boundary and are '
  + 'indicative only.'; // i18n-ignore
const CAPTION_FR = 'Attribution indicative de la perte de couvert arboré à son facteur dominant, 2001-2025, issue du '
  + 'jeu de données mondial des facteurs à sa résolution native ; les parts portent sur la superficie de perte à '
  + 'l’intérieur du périmètre et sont indicatives.'; // i18n-ignore

/** The en fixture: short key labels, the served shape. */
function sectionsEn(): PdfDataSections {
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
      rows: [{ label: 'SBTN', cells: ['10.00 (10%)', '10.00 (10%)'] }],
    },
    alerts: {
      heading: 'Recent Disturbance Alerts', // i18n-ignore
      windowLine: 'Window: 2024-02-01 -> 2024-02-29', // i18n-ignore
      payload: { kind: 'measured', rows: [{ label: 'Alerts', valueText: '3 alerts' }] }, // i18n-ignore
    },
    drivers: {
      heading: 'Drivers of Tree Cover Loss 2001-2025', // i18n-ignore
      payload: {
        kind: 'slices',
        slices: [{ key: 'logging', label: 'Logging', value: 5, pct: 100, color: '#1a73e8', path: 'M' }], // i18n-ignore
      },
      caption: CAPTION_EN,
      legendGroups: [
        {
          title: 'Permanent', // i18n-ignore
          items: [{ label: 'Permanent agriculture', valueText: '3.00 ha (3% of total area)', color: '#c00' }], // i18n-ignore
        },
        {
          title: 'Temporary', // i18n-ignore
          items: [{ label: 'Logging', valueText: '5.00 ha (5% of total area)', color: '#1a73e8' }], // i18n-ignore
        },
      ],
    },
  };
}

/** The fr fixture: the same shape with the longer served French labels. */
function sectionsFr(): PdfDataSections {
  const s = sectionsEn();
  s.details.heading = 'Détails de l’emplacement'; // i18n-ignore
  s.loss.heading = 'Perte de couvert forestier après 2020'; // i18n-ignore
  s.alerts.heading = 'Alertes de perturbation récentes'; // i18n-ignore
  s.drivers.heading = 'Facteurs de la perte de couvert arboré 2001-2025'; // i18n-ignore
  s.drivers.caption = CAPTION_FR;
  s.drivers.legendGroups = [
    {
      title: 'Permanent', // i18n-ignore
      items: [{ label: 'Agriculture permanente', valueText: '3,00 ha (3 % de la superficie totale)', color: '#c00' }], // i18n-ignore
    },
    {
      title: 'Temporaire', // i18n-ignore
      items: [{ label: 'Exploitation forestière', valueText: '5,00 ha (5 % de la superficie totale)', color: '#1a73e8' }], // i18n-ignore
    },
  ];
  return s;
}

/** The key's own text calls: the group titles and the `<label>: <value>` item lines. */
const KEY_TITLES = ['Permanent', 'Temporary', 'Temporaire'];
const isKeyCall = (c: Call): boolean => {
  const text = String(c.args[0]);
  return KEY_TITLES.includes(text) || /^(Permanent agriculture|Logging|Agriculture permanente|Exploitation forestière):/.test(text);
};

function compose(sections: PdfDataSections) {
  const d = makeFakeDoc();
  const panel = (w: number, h: number) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  };
  const blob = composePdfReport(
    [{ canvas: panel(100, 100), caption: 'Boundary on basemap' }, // i18n-ignore
     { canvas: panel(100, 100), caption: 'Boundary + active analysis layers on basemap' }], // i18n-ignore
    {
      title: 'Location 161',
      sections,
      totalAreaLabel: 'Total area:', // i18n-ignore
      captions: ['Boundary on basemap', 'Boundary + active analysis layers on basemap'], // i18n-ignore
      dataUsed: { heading: 'Data used', lines: ['tcl_year: manifest date 2026-07-08 | local | ver-1 | current at run time'] }, // i18n-ignore
      attribution: { heading: 'How to cite the data', entries: [{ level: 0, text: 'Global Nature Watch, accessed 2026-10-26.' }] }, // i18n-ignore
      footer: FOOTER,
    },
    {
      create: () => d.doc,
      rasterizePie: () => panel(PIE_PX, PIE_PX),
    },
  );
  return { ...d, blob };
}

const texts = (calls: Call[]) => calls.filter((c) => c.kind === 'text');

/** The page-3 geometry the operator asked for, asserted on the recorded calls. */
function expectKeyRightOfPieUnderTheNote(sections: PdfDataSections) {
  const { calls, blob } = compose(sections);
  expect(blob).toBeInstanceOf(Blob);

  // The pie on page 3, at the left margin.
  const pie = calls.filter((c) => c.kind === 'addImage' && c.page === 3).at(-1)!;
  expect(pie, 'the drivers pie is drawn on page 3').toBeTruthy();
  const [, , pieX, pieY, pieW] = pie.args as [unknown, unknown, number, number, number];
  expect(pieX).toBe(MARGIN);
  const pieRight = pieX + pieW;

  // The caution note's box: a stroked rect on page 3 whose left edge is RIGHT of the pie and whose right edge is the
  // right margin.
  const box = calls.find((c) => c.kind === 'rect' && c.args[4] === 'S' && c.page === 3)!;
  expect(box, 'a stroked rect for the caution note on page 3').toBeTruthy();
  const [bx, by, bw, bh] = box.args as [number, number, number, number];
  expect(bx, 'the caution box starts right of the pie').toBeGreaterThan(pieRight);
  expect(by).toBe(pieY);
  expect(bx + bw).toBeCloseTo(PAGE_W - MARGIN, 5);
  const boxBottom = by + bh;

  // The key: every group title and item line is in the right-hand column, under the note, and inside the page.
  const key = texts(calls).filter(isKeyCall);
  expect(key.length, 'two group titles and two item lines').toBe(4);
  for (const call of key) expect(call.page, String(call.args[0])).toBe(3);
  const keyLeft = Math.min(...key.map((c) => Number(c.args[1])));
  const keyTop = Math.min(...key.map((c) => Number(c.args[2])));
  expect(keyLeft, 'the key starts right of the pie').toBeGreaterThan(pieRight);
  expect(keyLeft, 'the key starts inside the right-hand column').toBeGreaterThanOrEqual(bx);
  expect(keyTop, 'the key sits UNDER the caution note').toBeGreaterThan(boxBottom);
  for (const call of key) {
    const text = String(call.args[0]);
    const x = Number(call.args[1]);
    expect(x + text.length * call.fontSize * 0.5, `"${text}" stays inside the right column`)
      .toBeLessThanOrEqual(PAGE_W - MARGIN + 1e-6);
  }
  // Nothing of the key runs into the footer band at the bottom of the page.
  const bandTop = PAGE_H - MARGIN - FOOTER_BAND;
  for (const call of key) expect(Number(call.args[2]), String(call.args[0])).toBeLessThanOrEqual(bandTop);

  // Still exactly four pages, with the footer band on each.
  expect(calls.filter((c) => c.kind === 'addPage')).toHaveLength(3);
  expect(texts(calls).filter((c) => /^Page \d+ of \d+$/.test(String(c.args[0]))).map((c) => String(c.args[0])))
    .toEqual(['Page 1 of 4', 'Page 2 of 4', 'Page 3 of 4', 'Page 4 of 4']);
  return { calls, pieRight, boxBottom };
}

describe('the drivers key sits right of the pie, under the caution note', () => {
  it('en: the key is in the right-hand column, under the note box, never left of the pie', () => {
    expectKeyRightOfPieUnderTheNote(sectionsEn());
  });

  it('fr: the same placement with the longer French labels, all inside the right column', () => {
    expectKeyRightOfPieUnderTheNote(sectionsFr());
  });

  it('the caution box itself is right of the pie and the note stays inside it', () => {
    const { calls } = compose(sectionsEn());
    const pie = calls.filter((c) => c.kind === 'addImage' && c.page === 3).at(-1)!;
    const [, , pieX, , pieW] = pie.args as [unknown, unknown, number, number, number];
    const box = calls.find((c) => c.kind === 'rect' && c.args[4] === 'S' && c.page === 3)!;
    const [bx, , bw] = box.args as [number, number, number];
    expect(bx).toBeGreaterThan(pieX + pieW);
    // the note is the one text call carrying a wrapped line array, drawn from inside the box
    const note = calls.find((c) => c.kind === 'text' && Array.isArray(c.args[0]))!;
    const lines = note.args[0] as string[];
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.join(' ')).toBe(CAPTION_EN);
    const [, nx, ny] = note.args as [unknown, number, number];
    expect(nx).toBeGreaterThan(bx);
    expect(ny).toBeGreaterThanOrEqual(Number(box.args[1]));
    for (const line of lines) {
      expect(nx + line.length * note.fontSize * 0.5, `line "${line}" inside the box`)
        .toBeLessThanOrEqual(bx + bw + 1e-6);
    }
  });
});
