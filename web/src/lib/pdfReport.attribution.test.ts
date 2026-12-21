// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import type { jsPDF } from 'jspdf';
import { composePdfReport } from './pdfReport';

/** A jsPDF-like sink that records text calls and wraps at a fixed character width. */
function fakeDoc() {
  const texts: string[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const doc: any = {
    setFontSize: () => undefined,
    getTextWidth: (s: string) => s.length * 4,
    splitTextToSize: (text: string, maxW: number) => {
      const per = Math.max(1, Math.floor(maxW / 4));
      const out: string[] = [];
      for (let i = 0; i < text.length; i += per) out.push(text.slice(i, i + per));
      return out;
    },
    setDrawColor: () => undefined,
    setTextColor: () => undefined,
    setFillColor: () => undefined,
    rect: () => undefined,
    addImage: () => undefined,
    addPage: () => undefined,
    text: (t: unknown) => { texts.push(Array.isArray(t) ? t.join('\n') : String(t)); },
    output: () => new Blob(['pdf'], { type: 'application/pdf' }),
  };
  doc.internal = { pageSize: { getWidth: () => 842, getHeight: () => 595 } };
  return { doc: doc as jsPDF, texts };
}

function canvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 10;
  c.height = 10;
  return c;
}

describe('composePdfReport attribution block', () => {
  it('draws the heading and every attribution line, wrapped, after the panels', () => {
    const { doc, texts } = fakeDoc();
    const long = 'Hansen, M. C. et al. 2013. High-Resolution Global Maps of 21st-Century Forest Cover Change. '.repeat(4);
    composePdfReport(
      [{ canvas: canvas(), caption: 'left' }, { canvas: canvas(), caption: 'right' }],
      {
        note: null,
        scaleNote: null,
        captions: ['left', 'right'],
        attribution: { heading: 'Data sources', entries: [
          { level: 0, text: 'Global Nature Watch. 2026. World Resources Institute. Accessed on 2026-10-01.' },
          { level: 2, text: long },
        ] },
      },
      { create: () => doc },
    );
    const at = texts.indexOf('Data sources');
    expect(at).toBeGreaterThan(texts.indexOf('right'));
    expect(texts[at + 1]).toBe('Global Nature Watch. 2026. World Resources Institute. Accessed on 2026-10-01.');
    expect(texts.slice(at + 2).join('')).toBe(long);
  });

  it('draws a dataset heading before the citations nested under it', () => {
    const { doc, texts } = fakeDoc();
    composePdfReport(
      [{ canvas: canvas(), caption: 'left' }, { canvas: canvas(), caption: 'right' }],
      {
        note: null,
        scaleNote: null,
        captions: ['left', 'right'],
        attribution: { heading: 'Data sources', entries: [
          { level: 0, text: 'Global Nature Watch. 2026.' },
          { level: 1, text: 'Global Integrated Disturbance Alerts (CC BY 4.0)' },
          { level: 2, text: 'GLAD-L: Hansen, M.C., 2016.' },
          { level: 2, text: 'DIST-ALERT: Pickens, A.H., 2025.' },
        ] },
      },
      { create: () => doc },
    );
    const at = texts.indexOf('Data sources');
    expect(texts.slice(at + 1)).toEqual([
      'Global Nature Watch. 2026.',
      'Global Integrated Disturbance Alerts (CC BY 4.0)',
      'GLAD-L: Hansen, M.C., 2016.',
      'DIST-ALERT: Pickens, A.H., 2025.',
    ]);
  });

  it('draws nothing extra when no attribution is passed', () => {
    const { doc, texts } = fakeDoc();
    composePdfReport([{ canvas: canvas(), caption: 'left' }, { canvas: canvas(), caption: 'right' }], { note: null, scaleNote: null, captions: ['left', 'right'] }, { create: () => doc });
    expect(texts).not.toContain('Data sources');
  });
});
