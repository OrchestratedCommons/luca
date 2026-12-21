// SPDX-License-Identifier: Apache-2.0
//
// The report's fixed page structure, on the compose layer with the recording fake doc:
//   page 1  location details, the loss table and the alerts;
//   page 2  both map panels and every settings-legend row they were drawn with;
//   page 3  the drivers block — heading, pie, explanation box and the WHOLE grouped key (never split);
//   page 4  "Data used" and "How to cite the data" (after the emissions factor page when the list has one; the
//           citation flows onto further pages as it needs);
// and the footer band on every page (list · location (order), report date, "Page X of N"), which no body text may
// enter.
//
// Original to LUC Analytics.
import { describe, it, expect } from 'vitest';
import { composePdfReport, legendHeight, type PdfLegendRender, type PdfReportMetadata } from './pdfReport';
import type { PdfDataSections } from './pdfReportData';
import { makeFakeDoc } from './pdfReport.testSupport';

const PAGE_H = 595;
const MARGIN = 40;
// the footer band the composer reserves on every page
const FOOTER_BAND = 18;

type Call = { kind: string; args: unknown[]; page: number; fontSize: number };

const LEGEND: PdfLegendRender = {
  heading: 'Layer settings used for these images', // i18n-ignore
  rows: [
    { label: 'JRC', color: '#6366f1', opacityPct: 40 },
    { label: 'SBTN', color: '#177e4e', opacityPct: 87 },
  ],
  lossYearsLine: 'Loss years: 2021-2023', // i18n-ignore
  alertRangeLine: 'Alert dates: 2024-02-01 -> 2024-02-29', // i18n-ignore
  resolutionLine: 'Max resolution, 1x', // i18n-ignore
  subPixelPresenceNote: null,
};

const FOOTER: NonNullable<PdfReportMetadata['footer']> = {
  listName: 'Sample list', // i18n-ignore
  locationName: 'Location', // i18n-ignore
  order: 3,
  reportDate: '2026-10-26',
  reportDateText: 'Report date 2026-10-26', // i18n-ignore
  pageText: (page, total) => `Page ${page} of ${total}`, // i18n-ignore
};

function sections(): PdfDataSections {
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
      caption: 'Indicative attribution of tree cover loss to its dominant driver, 2001-2025.', // i18n-ignore
      legendGroups: [
        { title: 'Permanent', items: [{ label: 'Permanent agriculture', valueText: '3.00 ha (3% of total area)', color: '#c00' }] }, // i18n-ignore
        { title: 'Temporary', items: [{ label: 'Logging', valueText: '5.00 ha (5% of total area)', color: '#1a73e8' }] }, // i18n-ignore
      ],
    },
  };
}

/** Four groups and nine items: the payload the report must keep together on one page. */
function longKeySections(): PdfDataSections {
  const s = sections();
  s.drivers.legendGroups = [
    { title: 'Group A', items: [1, 2, 3].map((n) => ({ label: `A${n}`, valueText: `${n}.00 ha`, color: '#c00' })) }, // i18n-ignore
    { title: 'Group B', items: [1, 2].map((n) => ({ label: `B${n}`, valueText: `${n}.00 ha`, color: '#0c0' })) }, // i18n-ignore
    { title: 'Group C', items: [1, 2].map((n) => ({ label: `C${n}`, valueText: `${n}.00 ha`, color: '#00c' })) }, // i18n-ignore
    { title: 'Group D', items: [1, 2].map((n) => ({ label: `D${n}`, valueText: `${n}.00 ha`, color: '#cc0' })) }, // i18n-ignore
  ];
  return s;
}

function compose(
  overrides: Partial<PdfReportMetadata> = {},
  dataSections: PdfDataSections = sections(),
  // a portrait capture: the shape that makes the panels want the whole page height
  panelSize: [number, number] = [100, 100],
) {
  const d = makeFakeDoc();
  const panel = () => {
    const c = document.createElement('canvas');
    c.width = panelSize[0];
    c.height = panelSize[1];
    return c;
  };
  const blob = composePdfReport(
    [{ canvas: panel(), caption: 'Boundary on basemap' }, // i18n-ignore
     { canvas: panel(), caption: 'Boundary + active analysis layers on basemap' }], // i18n-ignore
    {
      title: 'Location 161',
      sections: dataSections,
      totalAreaLabel: 'Total area:', // i18n-ignore
      captions: ['Boundary on basemap', 'Boundary + active analysis layers on basemap'], // i18n-ignore
      legend: LEGEND,
      dataUsed: { heading: 'Data used', lines: ['tcl_year: manifest date 2026-07-08 | local | ver-1 | current at run time'] }, // i18n-ignore
      attribution: { heading: 'How to cite the data', entries: [{ level: 0, text: 'Global Nature Watch, accessed 2026-10-26.' }] }, // i18n-ignore
      footer: FOOTER,
      ...overrides,
    },
    {
      create: () => d.doc,
      rasterizePie: () => {
        const c = document.createElement('canvas');
        c.width = 200;
        c.height = 200;
        return c;
      },
    },
  );
  return { ...d, blob };
}

const texts = (calls: Call[]) => calls.filter((c) => c.kind === 'text');
const pageOf = (calls: Call[], needle: string): number | undefined =>
  texts(calls).find((c) => String(c.args[0]).includes(needle))?.page;
const isFooterCall = (c: Call): boolean => {
  const text = String(c.args[0]);
  return /^Page \d+ of \d+$/.test(text) || text.startsWith('Report date ') || text.includes('Sample list · Location (3)');
};

describe('the report has four fixed pages, one per section', () => {
  it('B1: each section heading lands on its expected page', () => {
    const { calls, blob } = compose();
    expect(blob).toBeInstanceOf(Blob);
    // page 1
    expect(pageOf(calls, 'Location details')).toBe(1);
    expect(pageOf(calls, 'Post-2020 Forest Loss')).toBe(1);
    expect(pageOf(calls, 'Recent Disturbance Alerts')).toBe(1);
    // page 2: the map pair and the legend they were drawn with
    expect(pageOf(calls, 'Boundary on basemap')).toBe(2);
    expect(pageOf(calls, 'Boundary + active analysis layers on basemap')).toBe(2);
    expect(pageOf(calls, 'Layer settings used for these images')).toBe(2);
    // page 3: the drivers block
    expect(pageOf(calls, 'Drivers of Tree Cover Loss 2001-2025')).toBe(3);
    // page 4: what the run read and how to cite it
    expect(pageOf(calls, 'Data used')).toBe(4);
    expect(pageOf(calls, 'How to cite the data')).toBe(4);
    // exactly four pages: three page breaks, and the footer band says so
    expect(calls.filter((c) => c.kind === 'addPage')).toHaveLength(3);
    expect(texts(calls).some((c) => String(c.args[0]) === 'Page 4 of 4')).toBe(true);
  });

  it('B2: a four-group, nine-item key is on the SAME page as the pie, never split', () => {
    const { calls, blob } = compose({}, longKeySections());
    expect(blob).toBeInstanceOf(Blob);
    const pie = calls.find((c) => c.kind === 'addImage' && c.page === 3);
    expect(pie, 'the drivers pie is drawn on the drivers page').toBeTruthy();
    const driversPage = pie!.page;
    const keyCalls = texts(calls).filter((c) => /^(Group [A-D]$|[A-D]\d:)/.test(String(c.args[0])));
    // every group title and every item is on the page that carries the pie
    expect(keyCalls.length).toBe(4 + 9);
    for (const call of keyCalls) expect(call.page, String(call.args[0])).toBe(driversPage);
    // and the drivers heading and explanation box are there too
    expect(pageOf(calls, 'Drivers of Tree Cover Loss 2001-2025')).toBe(driversPage);
  });

  it('B2 control: a key too tall for one column moves to TWO columns on the same page instead of spilling', () => {
    const tall = longKeySections();
    tall.drivers.legendGroups = tall.drivers.legendGroups.map((g) => ({
      ...g,
      items: [...g.items, ...g.items, ...g.items, ...g.items].map((item, i) => ({ ...item, label: `${item.label}-${i}` })),
    }));
    const { calls, blob } = compose({}, tall);
    expect(blob).toBeInstanceOf(Blob);
    const piePage = calls.find((c) => c.kind === 'addImage' && c.page === 3)!.page;
    const itemCalls = texts(calls).filter((c) => /^[A-D]\d-\d+:/.test(String(c.args[0])));
    expect(itemCalls.length).toBe((3 + 2 + 2 + 2) * 4);
    for (const call of itemCalls) expect(call.page, String(call.args[0])).toBe(piePage);
    // two columns: items appear at two distinct x positions
    const xs = new Set(itemCalls.map((c) => Number(c.args[1])));
    expect(xs.size).toBe(2);
    // nothing overflowed into a fifth page
    expect(calls.filter((c) => c.kind === 'addPage')).toHaveLength(3);
  });

  it('B5: the map panels and every settings-legend row are on one page, even for a portrait capture', () => {
    // A portrait capture wants the whole remaining height: the legend's own block is measured and reserved BEFORE the
    // panels are fitted, so it stays on the map page instead of falling to the next one.
    const { calls, blob } = compose({}, sections(), [400, 900]);
    expect(blob).toBeInstanceOf(Blob);
    const images = calls.filter((c) => c.kind === 'addImage' && c.page === 2);
    expect(images).toHaveLength(2);
    const legendTexts = ['Layer settings used for these images', 'JRC — 40%', 'SBTN — 87%', 'Loss years: 2021-2023',
      'Alert dates: 2024-02-01 -> 2024-02-29', 'Max resolution, 1x'];
    for (const needle of legendTexts) {
      const call = texts(calls).find((c) => String(c.args[0]).includes(needle));
      expect(call, `the legend row "${needle}" was not drawn`).toBeTruthy();
      expect(call!.page, needle).toBe(2);
    }
  });

  it('legendHeight measures the block the legend actually draws', () => {
    // heading (20) + 2 rows + 3 optional lines, at 14 pt each
    expect(legendHeight(LEGEND)).toBe(20 + 2 * 14 + 3 * 14);
    expect(legendHeight({ ...LEGEND, rows: [], lossYearsLine: null, alertRangeLine: null, resolutionLine: null })).toBe(20);
  });
});

describe('the footer band is on every page', () => {
  it('B3: one "Page X of N" per page with the correct N, and one line naming the list and Location (3)', () => {
    const { calls } = compose();
    const pageCalls = texts(calls).filter((c) => /^Page \d+ of \d+$/.test(String(c.args[0])));
    expect(pageCalls).toHaveLength(4);
    for (const call of pageCalls) {
      expect(String(call.args[0])).toBe(`Page ${call.page} of 4`);
    }
    // one footer line per page names the list and the location with its order
    const placeCalls = texts(calls).filter((c) => String(c.args[0]).includes('Sample list · Location (3)'));
    expect(placeCalls.map((c) => c.page).sort()).toEqual([1, 2, 3, 4]);
    // and one report-date line per page
    const dateCalls = texts(calls).filter((c) => String(c.args[0]) === 'Report date 2026-10-26');
    expect(dateCalls.map((c) => c.page).sort()).toEqual([1, 2, 3, 4]);
  });

  it('a location without an order prints the names alone, never a bare "(null)"', () => {
    const { calls } = compose({ footer: { ...FOOTER, order: null } });
    const placeCalls = texts(calls).filter((c) => String(c.args[0]).includes('Sample list · Location'));
    expect(placeCalls).toHaveLength(4);
    for (const call of placeCalls) expect(String(call.args[0])).toBe('Sample list · Location');
  });

  it('B4: no body text lies inside the footer band', () => {
    const { calls } = compose();
    const bandTop = PAGE_H - MARGIN - FOOTER_BAND;
    const body = texts(calls).filter((c) => !isFooterCall(c));
    expect(body.length).toBeGreaterThan(10);
    for (const call of body) {
      const y = Number(call.args[2]);
      expect(y, `"${String(call.args[0])}" on page ${call.page} enters the footer band`).toBeLessThanOrEqual(bandTop);
    }
    // the footer itself sits BELOW the band top, on every page
    const footerY = texts(calls).filter(isFooterCall).map((c) => Number(c.args[2]));
    expect(footerY).toHaveLength(12); // 3 lines x 4 pages
    for (const y of footerY) expect(y).toBeGreaterThan(bandTop);
  });

  it('the legacy two-panel path keeps one page and still carries the footer', () => {
    const { calls, blob } = compose({ sections: undefined, legend: null, dataUsed: null, attribution: null });
    expect(blob).toBeInstanceOf(Blob);
    expect(calls.filter((c) => c.kind === 'addPage')).toHaveLength(0);
    expect(texts(calls).filter((c) => /^Page 1 of 1$/.test(String(c.args[0])))).toHaveLength(1);
    expect(texts(calls).some((c) => String(c.args[0]).includes('Sample list · Location (3)'))).toBe(true);
  });
});

// ── S5 / N1: page 1 and the drivers scale under stress; the citations flow ────────────────────────────────────────────────
const LONG_TITLE = 'Emplacement 161 — zone de démonstration à très long nom, commune de la forêt de la rivière '
  + 'et ses environs immédiats, rapport de synthèse'; // i18n-ignore
const LONG_NOTE = 'Note de commit à mi-parcours : '.repeat(12); // i18n-ignore
const LONG_SCALE_NOTE = 'Échelle de capture réduite : les cellules dessinées sont une synthèse de plusieurs pixels source, '
  + 'voir la note de résolution ci-dessous. '.repeat(4); // i18n-ignore

/** Long French notes, twelve alert rows, long names and long key labels: the stress case the brief names. */
function stressSections(): PdfDataSections {
  const s = sections();
  s.details = {
    heading: 'Détails de l’emplacement — informations complètes', // i18n-ignore
    name: 'Zone de démonstration à très long nom '.repeat(8).trim(),
    areaLine: '1 234,56 ha',
    notesLabel: 'Notes',
    notes: 'Note très longue sur cet emplacement, sa géométrie, son historique et les données utilisées. '.repeat(10),
  };
  s.loss.columns = ['Fond de carte', 'Toutes les années', '2021', '2022'];
  s.loss.rows = Array.from({ length: 4 }, (_, i) => ({
    label: `Couche ${i + 1} — nom très long`,
    cells: ['10,00 (10 %)', '10,00 (10 %)', '10,00 (10 %)'],
  }));
  s.alerts = {
    heading: 'Alertes de perturbation récentes', // i18n-ignore
    windowLine: 'Fenêtre : 2024-02-01 → 2024-02-29', // i18n-ignore
    payload: {
      kind: 'measured',
      rows: Array.from({ length: 12 }, (_, i) => ({
        label: `Alerte ${i + 1} — type de perturbation`,
        valueText: `${i + 1} alertes détectées dans la fenêtre`,
      })),
    },
  };
  return s;
}

const STRESS_DATA_USED = {
  heading: 'Données utilisées', // i18n-ignore
  lines: Array.from({ length: 8 }, (_, i) => `jeu_${i}: date du manifeste 2026-07-08 | local | ver-${i} | `
    + 'à jour au moment de l’exécution — ligne de statement très longue pour forcer le retour à la ligne et la '
    + 'mesure de la page 4 avant tout dessin. Le texte continue encore pour dépasser largement la largeur de la page '
    + 'et produire plusieurs lignes mesurées, sans jamais déborder sur une cinquième page du rapport.'),
};
const STRESS_ATTRIBUTION = {
  heading: 'Comment citer les données', // i18n-ignore
  entries: Array.from({ length: 10 }, (_, i) => ({
    level: i === 0 ? 1 : 2,
    text: `Global Nature Watch, consulté le 2026-10-26 (source ${i}). `
      + 'Citation très longue répétée pour forcer plusieurs lignes dans le bloc de citation et la mesure de la page. '
      + 'Le texte ne doit jamais déborder sur une cinquième page. Il continue encore et encore pour que la mesure '
      + 'dépasse la hauteur disponible et déclenche la réduction de la page 4, comme la page 1.',
  })),
};

describe('the report under stress: page 1 and the drivers scale, the citations flow onto further pages', () => {
  it('S5: long notes, 12 alert rows, long names and fr labels scale page 1, draw page 4 at full size and flow the citations, each page with the footer band', () => {
    const longFooter = {
      ...FOOTER,
      listName: 'Liste de démonstration à très long nom', // i18n-ignore
      locationName: 'Zone de démonstration à très long nom', // i18n-ignore
    };
    const { calls, blob } = compose(
      { title: LONG_TITLE, note: LONG_NOTE, scaleNote: LONG_SCALE_NOTE, footer: longFooter,
        dataUsed: STRESS_DATA_USED, attribution: STRESS_ATTRIBUTION },
      stressSections(),
    );
    expect(blob).toBeInstanceOf(Blob);
    // page 1 was measured and scaled: its title is smaller than the full 14 pt, never below the 0.6 floor
    const title = calls.find((c) => c.kind === 'text' && String(c.args[0]).startsWith('Emplacement 161'))!;
    expect(title.fontSize).toBeLessThan(14);
    expect(title.fontSize).toBeGreaterThanOrEqual(14 * 0.6 - 1e-6);
    // page 4 is NOT scaled: its heading is the full 12 pt, and the citations flow onto further pages
    const dataHeading = calls.find((c) => c.kind === 'text' && String(c.args[0]) === 'Données utilisées')!;
    expect(dataHeading.fontSize).toBe(12);
    expect(dataHeading.page).toBe(4);
    const pageCount = calls.filter((c) => c.kind === 'addPage').length + 1;
    expect(pageCount).toBeGreaterThan(4);
    const citationPages = new Set(texts(calls).filter((c) => String(c.args[0]).startsWith('Global Nature Watch')).map((c) => c.page));
    expect(Math.max(...citationPages)).toBe(pageCount);
    // the footer band says N of N on every page
    const pageCalls = texts(calls).filter((c) => /^Page \d+ of \d+$/.test(String(c.args[0])));
    const expected = Array.from({ length: pageCount }, (_, i) => i + 1);
    expect(pageCalls.map((c) => String(c.args[0]))).toEqual(expected.map((n) => `Page ${n} of ${pageCount}`));
    expect(pageCalls.map((c) => c.page)).toEqual(expected);
    // and the list/location line and the report date are on every page (truncated for these long names)
    const placeCalls = texts(calls).filter((c) => String(c.args[0]).startsWith('Liste de démonstration'));
    expect(placeCalls.map((c) => c.page)).toEqual(expected);
    const dateCalls = texts(calls).filter((c) => String(c.args[0]) === 'Report date 2026-10-26');
    expect(dateCalls.map((c) => c.page)).toEqual(expected);
    // no body text on any page enters the footer band
    const bandTop = PAGE_H - MARGIN - FOOTER_BAND;
    const body = texts(calls).filter((c) => !isFooterCall(c) && !String(c.args[0]).startsWith('Liste de démonstration'));
    for (const call of body) expect(Number(call.args[2])).toBeLessThanOrEqual(bandTop);
  });

  it('S5: the drivers explanation-box font scales with the block (floor 0.6) and key labels stay inside the right column', () => {
    const huge = sections();
    huge.drivers.legendGroups = [1, 2, 3, 4].map((g) => ({
      title: `Groupe ${g} — titre très long`, // i18n-ignore
      items: Array.from({ length: 50 }, (_, i) => ({
        label: `Libellé de pilote très long numéro ${g}-${i} `.repeat(3).trim(),
        valueText: `${i}.00 ha (${i} % de la superficie totale)`,
        color: '#c00',
      })),
    }));
    const { calls } = compose({}, huge);
    // the block is scaled (needed > usable at the full 9 pt), never left at the full 9 pt and never below the floor
    const box = calls.find((c) => c.kind === 'text' && Array.isArray(c.args[0]))!;
    expect(box.fontSize).toBeLessThan(9);
    expect(box.fontSize).toBeGreaterThanOrEqual(9 * 0.6 - 1e-6);
    // every key label is in the RIGHT-HAND COLUMN beside the pie: right of the pie's edge, truncated to its own
    // sub-column (an ellipsis) and never past the right margin
    const pie = calls.find((c) => c.kind === 'addImage' && c.page === 3)!;
    const pieRight = Number(pie.args[2]) + Number(pie.args[4]);
    const items = texts(calls).filter((c) => /^Libellé de pilote/.test(String(c.args[0])));
    expect(items.length).toBe(200);
    const bandTop = PAGE_H - MARGIN - FOOTER_BAND;
    for (const call of items) {
      const text = String(call.args[0]);
      const x = Number(call.args[1]);
      expect(call.page, text).toBe(3);
      expect(x, text).toBeGreaterThan(pieRight);
      expect(text.endsWith('...'), text).toBe(true);
      expect(x + text.length * call.fontSize * 0.5, text).toBeLessThanOrEqual(842 - MARGIN + 1e-6);
      expect(Number(call.args[2]), text).toBeLessThanOrEqual(bandTop);
    }
    // a key this long needs more than one sub-column inside the right column, and the report is still four pages
    expect(new Set(items.map((c) => Number(c.args[1]))).size).toBeGreaterThan(1);
    expect(calls.filter((c) => c.kind === 'addPage')).toHaveLength(3);
  });

  it('N1: a long list/location footer is truncated with an ellipsis before the centred date', () => {
    const footer = {
      ...FOOTER,
      listName: 'L'.repeat(120),
      locationName: 'N'.repeat(120),
    };
    const { calls } = compose({ footer });
    const placeCalls = texts(calls).filter((c) => String(c.args[0]).endsWith('...'));
    expect(placeCalls).toHaveLength(4);
    for (const call of placeCalls) {
      const text = String(call.args[0]);
      const x = Number(call.args[1]);
      expect(text.length).toBeLessThan(250);
      // the left text stops before the centred date's own space
      expect(x + text.length * call.fontSize * 0.5).toBeLessThanOrEqual(842 / 2 - 16 + 1e-6);
    }
  });
});

// ── the emissions factor page and the flowing citation ────────────────────────────────────────────────────────
function efSection(): NonNullable<PdfDataSections['ef']> {
  return {
    heading: 'Emissions factors (direct land-use change)', // i18n-ignore
    placeLine: 'Parcel 1 · Commodity: Cocoa', // i18n-ignore
    quantityLine: 'Area (ha): 100.00 · Yield (kg/ha): 1500', // i18n-ignore
    columns: ['Reporting year', 'Total (sum of gases)', 'CO2', 'CH4', 'N2O'], // i18n-ignore
    unitLine: 't CO2e / t',
    payload: {
      kind: 'measured',
      rows: [
        { yearText: '2025 (latest)', cells: ['3.5118', '3.0433', '0.4446', '0.0239'], stateText: null, warning: null }, // i18n-ignore
        { yearText: '2024', cells: [], stateText: 'Yield needed', warning: null }, // i18n-ignore
      ],
    },
    methodNote: 'Method note for the factors.', // i18n-ignore
  };
}

const LONG_CITATIONS = {
  heading: 'How to cite the data', // i18n-ignore
  entries: Array.from({ length: 60 }, (_, i) => ({
    level: 2,
    text: `Citation number ${i}: a reference long enough to occupy a full line of the page and then some more words.`, // i18n-ignore
  })),
};

describe('the emissions factor page and the flowing citation', () => {
  it('a list with the analysis has the emissions factor page 4 and Data used on page 5', () => {
    const { calls, blob } = compose({}, { ...sections(), ef: efSection() });
    expect(blob).toBeInstanceOf(Blob);
    expect(pageOf(calls, 'Emissions factors (direct land-use change)')).toBe(4);
    expect(pageOf(calls, '2025 (latest)')).toBe(4);
    expect(pageOf(calls, 'Yield needed')).toBe(4);
    expect(pageOf(calls, 'Method note for the factors.')).toBe(4);
    expect(pageOf(calls, 'Data used')).toBe(5);
    expect(pageOf(calls, 'How to cite the data')).toBe(5);
    expect(calls.filter((c) => c.kind === 'addPage')).toHaveLength(4);
    expect(texts(calls).some((c) => String(c.args[0]) === 'Page 5 of 5')).toBe(true);
  });

  it('a flagged row draws the outside-coverage warning on the emissions factor page', () => {
    const base = efSection();
    const ef = {
      ...base,
      payload: {
        kind: 'measured' as const,
        rows: [{ yearText: '2025 (latest)', cells: ['1.0000', '1.0000', '0.0000', '0.0000'], stateText: null, warning: 'Outside tree cover loss coverage' }], // i18n-ignore
      },
    };
    const { calls } = compose({}, { ...sections(), ef });
    expect(pageOf(calls, 'Outside tree cover loss coverage')).toBe(4);
  });

  it('a flagged row and its warning are drawn on the same page wherever the row falls', () => {
    const base = efSection();
    for (let n = 1; n <= 60; n++) {
      const rows = Array.from({ length: n }, (_, i) => ({
        yearText: `Row ${i}`, // i18n-ignore
        cells: ['1.0000', '1.0000', '0.0000', '0.0000'],
        stateText: null,
        warning: i === n - 1 ? 'Warning for the last row' : null, // i18n-ignore
      }));
      const { calls } = compose({}, { ...sections(), ef: { ...base, payload: { kind: 'measured' as const, rows } } });
      expect(pageOf(calls, 'Warning for the last row'), `rows ${n}`).toBe(pageOf(calls, `Row ${n - 1}`));
    }
  });

  it('an out-of-scope emissions factor section draws no page', () => {
    const ef = { ...efSection(), payload: { kind: 'out-of-scope' as const } };
    const { calls } = compose({}, { ...sections(), ef });
    expect(pageOf(calls, 'Emissions factors (direct land-use change)')).toBeUndefined();
    expect(calls.filter((c) => c.kind === 'addPage')).toHaveLength(3);
  });

  it('a long citation after the emissions factor page flows onto pages 5 and 6 at full size, with the footer on every page', () => {
    const { calls } = compose({ attribution: LONG_CITATIONS }, { ...sections(), ef: efSection() });
    const pageCount = calls.filter((c) => c.kind === 'addPage').length + 1;
    expect(pageCount).toBeGreaterThanOrEqual(6);
    const heading = calls.find((c) => c.kind === 'text' && String(c.args[0]) === 'How to cite the data')!;
    expect(heading.fontSize).toBe(12);
    const last = texts(calls).filter((c) => String(c.args[0]).startsWith('Citation number 59'))[0];
    expect(last.page).toBe(pageCount);
    const pageCalls = texts(calls).filter((c) => /^Page \d+ of \d+$/.test(String(c.args[0])));
    expect(pageCalls).toHaveLength(pageCount);
    expect(String(pageCalls[pageCount - 1].args[0])).toBe(`Page ${pageCount} of ${pageCount}`);
  });
});
