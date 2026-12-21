// SPDX-License-Identifier: Apache-2.0
//
// The EF year bar of the PDF settings legend: swatches in efLegendBar order, tick years, the range line; counted by
// legendHeight and drawn by drawSettingsLegend only when `legend.ef` is present.
import { describe, expect, it } from 'vitest';
import { composePdfReport, legendHeight, type PdfLegendRender } from './pdfReport';
import { efLegendBar } from './efPalette';
import { makeFakeDoc, canvas } from './pdfReport.testSupport';

const YEARS = [2006, 2007, 2008, 2009, 2010, 2011, 2012];
const bar = efLegendBar(YEARS);
const LEGEND: PdfLegendRender = {
  heading: 'Layer settings', // i18n-ignore
  rows: [{ label: 'EF loss', color: '#aa5500', opacityPct: 80 }], // i18n-ignore
  lossYearsLine: null, alertRangeLine: null, resolutionLine: null, subPixelPresenceNote: null,
};
const WITH_EF: PdfLegendRender = { ...LEGEND, ef: { caption: 'Loss year', bar, rangeLine: '2006-2012' } }; // i18n-ignore

const run = (legend: PdfLegendRender) => {
  const d = makeFakeDoc();
  composePdfReport(
    [{ canvas: canvas(), caption: 'a' }, { canvas: canvas(), caption: 'b' }],
    { captions: ['a', 'b'], legend },
    { create: () => d.doc },
  );
  return d.calls;
};

describe('drawEfLegendBar', () => {
  it('draws one swatch per year in efLegendBar order, the tick years and the range line', () => {
    const calls = run(WITH_EF);
    const fills = calls.filter((c) => c.kind === 'setFillColor').map((c) => c.args[0]);
    const rowFill = fills.indexOf('#aa5500');
    expect(fills.slice(rowFill + 1, rowFill + 1 + bar.swatches.length)).toEqual(bar.swatches.map((s) => s.color));
    const texts = calls.filter((c) => c.kind === 'text').map((c) => String(c.args[0]));
    for (const y of bar.ticks) expect(texts).toContain(String(y));
    expect(texts).toContain('Loss year');
    expect(texts).toContain('2006-2012');
  });

  it('draws nothing of it, and legendHeight does not count it, without legend.ef', () => {
    const texts = run(LEGEND).filter((c) => c.kind === 'text').map((c) => String(c.args[0]));
    expect(texts).not.toContain('Loss year');
    expect(texts).not.toContain('2006-2012');
    expect(legendHeight(WITH_EF)).toBeGreaterThan(legendHeight(LEGEND));
    expect(legendHeight({ ...WITH_EF, ef: { ...WITH_EF.ef!, rangeLine: null } })).toBeLessThan(legendHeight(WITH_EF));
  });
});
