// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { composePdfReport } from './pdfReport';
import type { PdfDataSections } from './pdfReportData';
import { canvas, firstTextIndex, makeFakeDoc, panels, sectionFixture } from './pdfReport.testSupport';

// ---- the ALERTS section (via the textCalls idiom) -------------
/** A full sections fixture whose alerts payload is the given one (others unchanged). */
function alertsSections(
  payload: PdfDataSections['alerts']['payload'],
  windowLine: string | null = null,
): PdfDataSections {
  const base = sectionFixture();
  return { ...base, alerts: { heading: 'Recent Disturbance Alerts', windowLine, payload } };
}

const alertKinds: PdfDataSections['alerts']['payload'][] = [
  { kind: 'out-of-scope' },
  { kind: 'unmeasured', stateText: 'Processing…' },
  { kind: 'none-detected', noneDetectedText: 'None detected' },
  { kind: 'measured', rows: [{ label: 'All Alerts', valueText: '12.00 (12%)' }] },
];

describe('composePdfReport — alerts section', () => {
  it('measured alerts render the heading, window line and all three row labels + HA (pct) values', () => {
    const { doc, calls } = makeFakeDoc();
    const sections = alertsSections(
      {
        kind: 'measured',
        rows: [
          { label: 'Alerts in Natural Forest (SBTN)', valueText: '5.00 (5%)' },
          { label: 'Alerts in JRC Forest', valueText: '7.00 (7%)' },
          { label: 'All Alerts', valueText: '12.00 (12%)' },
        ],
      },
      'Alerts window: Feb 1 → Feb 29',
    );
    const blob = composePdfReport(
      panels(),
      { sections, totalAreaLabel: 'Total area:', captions: ['left', 'right'] },
      { create: () => doc, rasterizePie: () => canvas() },
    );
    expect(blob).toBeInstanceOf(Blob);

    const textCalls = calls.filter(c => c.kind === 'text').map(c => String(c.args[0]));
    expect(textCalls).toContain('Recent Disturbance Alerts');
    expect(textCalls).toContain('Alerts window: Feb 1 → Feb 29');
    expect(textCalls.some(s => s.includes('Alerts in Natural Forest (SBTN): 5.00 (5%)'))).toBe(true);
    expect(textCalls.some(s => s.includes('Alerts in JRC Forest: 7.00 (7%)'))).toBe(true);
    expect(textCalls.some(s => s.includes('All Alerts: 12.00 (12%)'))).toBe(true);
  });

  it('unmeasured renders ONLY the honest state line — no value string, no 0', () => {
    const { doc, calls } = makeFakeDoc();
    const sections = alertsSections({ kind: 'unmeasured', stateText: 'Processing…' });
    const blob = composePdfReport(
      panels(),
      { sections, totalAreaLabel: 'Total area:', captions: ['left', 'right'] },
      { create: () => doc, rasterizePie: () => canvas() },
    );
    expect(blob).toBeInstanceOf(Blob);
    const textCalls = calls.filter(c => c.kind === 'text').map(c => String(c.args[0]));
    expect(textCalls).toContain('Recent Disturbance Alerts');
    expect(textCalls).toContain('Processing…');
    // No alert ROW is rendered: no `Alerts in Natural Forest`, `Alerts in JRC Forest`, or
    // `All Alerts:` label-with-value. (The loss table legitimately renders SBTN/JRC decimals,
    // so the assertion is scoped to ALERT rows, not to any decimal anywhere.)
    expect(
      textCalls.some(
        s => s.includes('Alerts in Natural Forest') || s.includes('Alerts in JRC Forest') || s.includes('All Alerts:'),
      ),
    ).toBe(false);
  });

  it('out-of-scope draws NOTHING — no alerts heading, no row, no state line (omission means exactly one thing)', () => {
    const { doc, calls } = makeFakeDoc();
    const sections = alertsSections({ kind: 'out-of-scope' });
    const blob = composePdfReport(
      panels(),
      { sections, totalAreaLabel: 'Total area:', captions: ['left', 'right'] },
      { create: () => doc, rasterizePie: () => canvas() },
    );
    expect(blob).toBeInstanceOf(Blob);
    const textCalls = calls.filter(c => c.kind === 'text').map(c => String(c.args[0]));
    expect(textCalls.some(s => s.includes('Recent Disturbance Alerts'))).toBe(false);
    expect(textCalls.some(s => s.includes('All Alerts'))).toBe(false);
    expect(textCalls.some(s => s.includes('Processing…'))).toBe(false);
  });

  it('none-detected renders ONE answer, not three zero rows', () => {
    const { doc, calls } = makeFakeDoc();
    const sections = alertsSections({ kind: 'none-detected', noneDetectedText: 'None detected' });
    const blob = composePdfReport(
      panels(),
      { sections, totalAreaLabel: 'Total area:', captions: ['left', 'right'] },
      { create: () => doc, rasterizePie: () => canvas() },
    );
    expect(blob).toBeInstanceOf(Blob);
    const textCalls = calls.filter(c => c.kind === 'text').map(c => String(c.args[0]));
    expect(textCalls).toContain('None detected');
    expect(textCalls.some(s => s.includes('All Alerts:'))).toBe(false);
  });

  for (const payload of alertKinds) {
    it(`${payload.kind} NEVER refuses the report (non-null Blob)`, () => {
      const { doc, calls } = makeFakeDoc();
      const blob = composePdfReport(
        panels(),
        { sections: alertsSections(payload), totalAreaLabel: 'Total area:', captions: ['left', 'right'] },
        { create: () => doc, rasterizePie: () => canvas() },
      );
      expect(blob).toBeInstanceOf(Blob);
      expect(calls.filter(c => c.kind === 'output')).toHaveLength(1);
    });
  }

  it('section ORDER: alerts heading AFTER loss heading and BEFORE drivers heading', () => {
    const { doc, calls } = makeFakeDoc();
    const sections = alertsSections({ kind: 'unmeasured', stateText: 'Processing…' });
    composePdfReport(
      panels(),
      { sections, totalAreaLabel: 'Total area:', captions: ['left', 'right'] },
      { create: () => doc, rasterizePie: () => canvas() },
    );
    const lossIdx = firstTextIndex(calls, 'Post-2020 Forest Loss');
    const alertsIdx = firstTextIndex(calls, 'Recent Disturbance Alerts');
    const driversIdx = firstTextIndex(calls, 'Drivers');
    expect(lossIdx).toBeGreaterThanOrEqual(0);
    expect(driversIdx).toBeGreaterThanOrEqual(0);
    expect(lossIdx).toBeLessThan(alertsIdx);
    expect(alertsIdx).toBeLessThan(driversIdx);
  });

  it('NO REGRESSION: details, loss rows, drivers and both map captions still render alongside alerts', () => {
    const { doc, calls } = makeFakeDoc();
    const sections = alertsSections({
      kind: 'measured',
      rows: [{ label: 'All Alerts', valueText: '12.00 (12%)' }],
    });
    const blob = composePdfReport(
      panels(),
      { sections, totalAreaLabel: 'Total area:', captions: ['left', 'right'] },
      { create: () => doc, rasterizePie: () => canvas() },
    );
    expect(blob).toBeInstanceOf(Blob);
    const textCalls = calls.filter(c => c.kind === 'text').map(c => String(c.args[0]));
    // Details heading + name + area line, both loss rows, drivers heading, both captions.
    expect(textCalls).toContain('Location details');
    expect(textCalls).toContain('Parcel 1');
    expect(textCalls).toContain('Total area: 100.00 ha');
    expect(textCalls).toContain('SBTN');
    expect(textCalls).toContain('JRC');
    expect(textCalls).toContain('Drivers');
    expect(textCalls).toContain('left');
    expect(textCalls).toContain('right');
    // The alerts section is present in the same report.
    expect(textCalls.some(s => s.includes('All Alerts: 12.00 (12%)'))).toBe(true);
  });
});
