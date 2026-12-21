// SPDX-License-Identifier: Apache-2.0
//
// `meta.reportGroups` / `meta.efMapPair` on the compose layer (jsPDF spy): page count and order per group set, the
// EF-only report (no Post pages, page 1 never scaled by Post content), the F-1 refusals, and the second "Data used"
// block. An absent `reportGroups` is today's report: its call sequence is pinned in pdfReportMapPair.test.ts (hash
// recorded on the base); here it is shown that `efMapPair` and `second` do not leak into it.
import { describe, it, expect } from 'vitest';
import { composePdfReport, type PdfLegendRender, type PdfReportMetadata } from './pdfReport';
import type { PdfDataSections } from './pdfReportData';
import { makeFakeDoc } from './pdfReport.testSupport';

type Call = { kind: string; args: unknown[]; page: number; fontSize: number };

const LEGEND: PdfLegendRender = {
  heading: 'Layer settings', // i18n-ignore
  rows: [{ label: 'Row', color: '#6366f1', opacityPct: 40 }], // i18n-ignore
  lossYearsLine: null, alertRangeLine: null, resolutionLine: null, subPixelPresenceNote: null,
};

function sections(): PdfDataSections {
  return {
    details: { heading: 'DETAILS-H', name: 'Parcel 1', areaLine: '100.00 ha', notesLabel: 'Notes', notes: 'a note' },
    loss: { heading: 'LOSS-H', columns: ['Basemap', 'All years'], rows: [{ label: 'SBTN', cells: ['10.00 (10%)'] }] },
    alerts: { heading: 'ALERTS-H', windowLine: null, payload: { kind: 'measured', rows: [{ label: 'Alerts', valueText: '3' }] } },
    drivers: {
      heading: 'DRIVERS-H',
      payload: { kind: 'slices', slices: [{ key: 'logging', label: 'Logging', value: 5, pct: 100, color: '#1a73e8', path: 'M' }] },
      caption: 'Caption',
      legendGroups: [{ title: 'Temporary', items: [{ label: 'Logging', valueText: '5 ha', color: '#1a73e8' }] }],
    },
    ef: {
      heading: 'EF-H', placeLine: 'Parcel, Cocoa', quantityLine: null, columns: ['Year', 'Total'], unitLine: 'unit',
      methodNote: 'Method note.',
      payload: { kind: 'measured', rows: [{ yearText: '2025', cells: ['3.5'], stateText: null, warning: null }] },
    },
  };
}

const cv = (w = 300, h = 200): HTMLCanvasElement => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const pair = (a: string, b: string): [{ canvas: HTMLCanvasElement | null; caption: string }, { canvas: HTMLCanvasElement | null; caption: string }] =>
  [{ canvas: cv(), caption: a }, { canvas: cv(), caption: b }];

const META: PdfReportMetadata = {
  title: 'TITLE-T', sections: sections(), totalAreaLabel: 'Total area:', captions: ['a', 'b'], legend: LEGEND,
  dataUsed: { heading: 'USED-H', lines: ['main line'], second: { heading: 'USED-EF-H', lines: ['ef line'] } },
  attribution: { heading: 'CITE-H', entries: [{ level: 0, text: 'GNW.' }] },
};
const EF_PAIR = { panels: pair('EF left', 'EF right'), legend: LEGEND, rightPanelNote: null };

function compose(meta: Partial<PdfReportMetadata>, panels = pair('Post left', 'Post right')) {
  const d = makeFakeDoc();
  const blob = composePdfReport(panels, { ...META, ...meta }, { create: () => d.doc, rasterizePie: () => cv(200, 200) });
  return { ...d, blob };
}
const texts = (calls: Call[]) => calls.filter((c) => c.kind === 'text');
const pageOf = (calls: Call[], needle: string) => texts(calls).find((c) => String(c.args[0]).includes(needle))?.page;
const has = (calls: Call[], needle: string) => pageOf(calls, needle) !== undefined;
const imagePages = (calls: Call[]) => calls.filter((c) => c.kind === 'addImage').map((c) => c.page);
const addPages = (calls: Call[]) => calls.filter((c) => c.kind === 'addPage').length;

describe('absent reportGroups', () => {
  it('is today\'s report: efMapPair is ignored, and so is nothing else', () => {
    const plain = compose({ dataUsed: { heading: 'USED-H', lines: ['main line'] } });
    const withPair = compose({ dataUsed: { heading: 'USED-H', lines: ['main line'] }, efMapPair: EF_PAIR });
    expect(withPair.calls).toEqual(plain.calls);
    expect(addPages(plain.calls)).toBe(4); // map pair, drivers, EF, data used
  });
});

describe('both groups', () => {
  it('draws today\'s pages, then the EF pair page, then the EF data page, then data used', () => {
    const { calls, blob } = compose({ reportGroups: ['post2020_alerts', 'ef'], efMapPair: EF_PAIR });
    expect(blob).not.toBeNull();
    expect([pageOf(calls, 'DETAILS-H'), pageOf(calls, 'Post left'), pageOf(calls, 'DRIVERS-H'), pageOf(calls, 'EF left'), pageOf(calls, 'EF-H'), pageOf(calls, 'USED-H')])
      .toEqual([1, 2, 3, 4, 5, 6]);
    expect(imagePages(calls).filter((p) => p === 4)).toHaveLength(2); // the pair, own page
    expect(pageOf(calls, 'USED-EF-H')).toBe(6);
  });

  it('without efMapPair, the EF data page follows the drivers with no pair (today)', () => {
    const { calls } = compose({ reportGroups: ['post2020_alerts', 'ef'] });
    expect([pageOf(calls, 'DRIVERS-H'), pageOf(calls, 'EF-H'), pageOf(calls, 'USED-H')]).toEqual([3, 4, 5]);
    expect(imagePages(calls).some((p) => p === 4)).toBe(false);
  });

  it('refuses a null EF pair canvas', () => {
    const bad = { ...EF_PAIR, panels: [{ canvas: null, caption: 'x' }, EF_PAIR.panels[1]] as typeof EF_PAIR.panels };
    expect(compose({ reportGroups: ['post2020_alerts', 'ef'], efMapPair: bad }).blob).toBeNull();
  });

  it('keeps the absent-drivers refusal', () => {
    const s = sections();
    s.drivers = { ...s.drivers, payload: { kind: 'absent' } as never };
    expect(compose({ reportGroups: ['post2020_alerts', 'ef'], sections: s }).blob).toBeNull();
  });
});

describe('post group only', () => {
  it('is today\'s pages without the EF data page or the EF Data used block', () => {
    const { calls, blob } = compose({ reportGroups: ['post2020_alerts'], efMapPair: EF_PAIR });
    expect(blob).not.toBeNull();
    expect(has(calls, 'EF-H')).toBe(false);
    expect(has(calls, 'EF left')).toBe(false);
    expect(pageOf(calls, 'USED-H')).toBe(4);
    expect(has(calls, 'USED-EF-H')).toBe(false);
  });
});

describe('ef group only', () => {
  it('draws prologue + the pair + legend on page 1, the EF page, then data used; no Post sections', () => {
    const { calls, blob } = compose({ reportGroups: ['ef'] }, pair('EF left', 'EF right'));
    expect(blob).not.toBeNull();
    expect([pageOf(calls, 'TITLE-T'), pageOf(calls, 'EF left'), pageOf(calls, 'Layer settings'), pageOf(calls, 'EF-H'), pageOf(calls, 'USED-H'), pageOf(calls, 'USED-EF-H')])
      .toEqual([1, 1, 1, 2, 3, 3]);
    expect(imagePages(calls)).toEqual([1, 1]);
    for (const h of ['DETAILS-H', 'LOSS-H', 'ALERTS-H', 'DRIVERS-H', 'Caption']) expect(has(calls, h)).toBe(false);
    expect(addPages(calls)).toBe(2); // pair -> EF, EF -> data used: no p1 -> p2 of the Post set
  });

  it('page 1 is never scaled by Post page-1 content', () => {
    const huge = 'long note '.repeat(400);
    const { calls } = compose({ reportGroups: ['ef'], scaleNote: huge });
    const scale = texts(calls).find((c) => String(c.args[0]).startsWith('long note'));
    expect(scale?.fontSize).toBe(9); // unscaled; the Post page-1 measurement would shrink it
    const post = compose({ reportGroups: ['post2020_alerts'], scaleNote: huge });
    expect(texts(post.calls).find((c) => String(c.args[0]).startsWith('long note'))?.fontSize).toBeLessThan(9);
  });

  it('F-1: no EF section, or an out-of-scope one, refuses rather than emit an EF-less PDF', () => {
    const none = sections(); delete none.ef;
    const oos = sections(); oos.ef = { ...oos.ef!, payload: { kind: 'out-of-scope' } };
    expect(compose({ reportGroups: ['ef'], sections: none }).blob).toBeNull();
    expect(compose({ reportGroups: ['ef'], sections: oos }).blob).toBeNull();
    expect(compose({ reportGroups: ['ef'], sections: undefined }).blob).toBeNull();
  });

  it('refuses a null panel canvas, and ignores an absent-drivers section', () => {
    expect(compose({ reportGroups: ['ef'] }, [{ canvas: null, caption: 'x' }, { canvas: cv(), caption: 'y' }]).blob).toBeNull();
    const s = sections();
    s.drivers = { ...s.drivers, payload: { kind: 'absent' } as never };
    expect(compose({ reportGroups: ['ef'], sections: s }).blob).not.toBeNull();
  });
});
