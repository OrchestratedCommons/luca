// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi } from 'vitest';
import {
  buildHaltCommitNote,
  composePdfReport,
  rasterizeDriverPie,
  type HaltCommitMeta,
  type PdfNoteTemplates,
} from './pdfReport';
import type { PieSlice } from './lossChart';
import { buildLayerRegistry } from './layerRegistry';
import {
  buildLegendSnapshot,
  formatAlertRange,
  formatLossYears,
  legendOpacityPercent,
  legendSwatchColor,
} from './pdfLegend';
import { canvas, firstTextIndex, makeFakeDoc, panels, sectionFixture } from './pdfReport.testSupport';

const templates: PdfNoteTemplates = {
  committedMidway: (computed, total, percent) => `Note ${computed}/${total} · ${percent}%`,
  committedMidwayUnquantified: 'Note-unquantified',
};

describe('buildHaltCommitNote', () => {
  it('INCOMPLETE trustworthy — carries BOTH {{computed}}/{{total}} and {{percent}}', () => {
    const meta: HaltCommitMeta = {
      list_status: 'INCOMPLETE',
      computed: 37,
      total: 100,
      counts_trustworthy: true,
    };
    expect(buildHaltCommitNote(meta, templates)).toBe('Note 37/100 · 37%');
  });

  it('always < 100% on a partial list (clamp), same as the on-screen surface', () => {
    const meta: HaltCommitMeta = {
      list_status: 'INCOMPLETE',
      computed: 99,
      total: 100,
      counts_trustworthy: true,
    };
    // 99/100 → 99%; but an INCOMPLETE list must never print 100%.
    const meta2: HaltCommitMeta = {
      list_status: 'INCOMPLETE',
      computed: 100,
      total: 100,
      counts_trustworthy: true, // would be false in practice; here tests the clamp
    };
    expect(buildHaltCommitNote(meta, templates)).toContain('99%');
    expect(buildHaltCommitNote(meta2, templates)).toContain('99%');
  });

  it('INCOMPLETE + !counts_trustworthy (or nulled counts) → UNQUANTIFIED, never a fraction', () => {
    const untrustworthy: HaltCommitMeta = {
      list_status: 'INCOMPLETE',
      computed: 100,
      total: 100,
      counts_trustworthy: false,
    };
    const nulled: HaltCommitMeta = {
      list_status: 'INCOMPLETE',
      computed: null,
      total: null,
      counts_trustworthy: false,
    };
    for (const m of [untrustworthy, nulled]) {
      const note = buildHaltCommitNote(m, templates);
      expect(note).toBe('Note-unquantified'); // disclosure present, not absent
      expect(note).not.toMatch(/\d+\/\d+/);
      expect(note).not.toMatch(/\d+%/);
    }
  });

  it('COMPLETE list → no note', () => {
    const meta: HaltCommitMeta = {
      list_status: 'COMPLETE',
      computed: 5,
      total: 5,
      counts_trustworthy: true,
    };
    expect(buildHaltCommitNote(meta, templates)).toBeNull();
  });
});

describe('composePdfReport', () => {
  it('produces a Blob and draws the note + both panels into PAGE content', () => {
    const { doc, calls } = makeFakeDoc();
    const blob = composePdfReport(
      [
        { canvas: canvas(), caption: 'left' },
        { canvas: canvas(), caption: 'right' },
      ],
      { note: 'Note 37/100 · 37%', scaleNote: null, captions: ['left', 'right'] },
      { create: () => doc },
    );
    expect(blob).toBeInstanceOf(Blob);

    const textCalls = calls.filter((c) => c.kind === 'text').map((c) => String(c.args[0]));
    expect(textCalls).toContain('Note 37/100 · 37%'); // note is page content, not metadata
    expect(textCalls).toContain('left');
    expect(textCalls).toContain('right');

    const imgs = calls.filter((c) => c.kind === 'addImage');
    expect(imgs).toHaveLength(2); // both panels rasterized
  });

  it('discloses the scale factor when the capture was scaled', () => {
    const { doc, calls } = makeFakeDoc();
    composePdfReport(
      [
        { canvas: canvas(), caption: 'left' },
        { canvas: canvas(), caption: 'right' },
      ],
      { note: null, scaleNote: 'scaled x2.00', captions: ['left', 'right'] },
      { create: () => doc },
    );
    const textCalls = calls.filter((c) => c.kind === 'text').map((c) => String(c.args[0]));
    expect(textCalls).toContain('scaled x2.00');
  });

  it('fail-closed: a null panel refuses (returns null) instead of emitting a single-panel PDF', () => {
    const { doc } = makeFakeDoc();
    const blob = composePdfReport(
      [
        { canvas: null, caption: 'left' },
        { canvas: canvas(), caption: 'right' },
      ],
      { note: 'Note', scaleNote: null, captions: ['left', 'right'] },
      { create: () => doc },
    );
    expect(blob).toBeNull();
  });

  it('legacy path (no `sections`) records ZERO addPage and 2 addImage — single existing page', () => {
    const { doc, calls } = makeFakeDoc();
    const blob = composePdfReport(
      [
        { canvas: canvas(), caption: 'left' },
        { canvas: canvas(), caption: 'right' },
      ],
      { note: null, scaleNote: null, captions: ['left', 'right'] },
      { create: () => doc },
    );
    expect(blob).toBeInstanceOf(Blob);
    expect(calls.filter(c => c.kind === 'addPage')).toHaveLength(0);
    expect(calls.filter(c => c.kind === 'addImage')).toHaveLength(2);
  });
});

function firstImgIndex(calls: { kind: string; args: unknown[] }[]): number {
  return calls.findIndex(c => c.kind === 'addImage');
}

describe('composePdfReport — sectioned composition', () => {
  it('★ REFUSE ON ABSENT: returns null and records NO output — no file, not a file missing a section', () => {
    const { doc, calls } = makeFakeDoc();
    const sections = { ...sectionFixture(), drivers: { ...sectionFixture().drivers, payload: { kind: 'absent' } as const } };
    const blob = composePdfReport(panels(), { sections, totalAreaLabel: 'Total area:', captions: ['left', 'right'] }, { create: () => doc });
    expect(blob).toBeNull();
    expect(calls.filter(c => c.kind === 'output')).toHaveLength(0);
  });

  it('STATED-EMPTY RENDERS (and is distinguishable from absent) — Blob + the exact text call', () => {
    const { doc, calls } = makeFakeDoc();
    const sections = { ...sectionFixture(), drivers: { ...sectionFixture().drivers, payload: { kind: 'stated-empty', statedEmptyText: 'No driver attribution available.' } as const, legendGroups: [] } };
    const blob = composePdfReport(panels(), { sections, totalAreaLabel: 'Total area:', captions: ['left', 'right'] }, { create: () => doc });
    expect(blob).toBeInstanceOf(Blob);
    const textCalls = calls.filter(c => c.kind === 'text').map(c => String(c.args[0]));
    expect(textCalls).toContain('No driver attribution available.');
  });

  it('SLICES RENDER A PIE: 3 addImage (pie + 2 panels) and every legend title/valueText in text calls', () => {
    const { doc, calls } = makeFakeDoc();
    const sections = sectionFixture();
    const rasterizePie = vi.fn(() => canvas());
    const blob = composePdfReport(
      panels(),
      { sections, totalAreaLabel: 'Total area:', captions: ['left', 'right'] },
      { create: () => doc, rasterizePie },
    );
    expect(blob).toBeInstanceOf(Blob);
    expect(rasterizePie).toHaveBeenCalledTimes(1);
    expect(calls.filter(c => c.kind === 'addImage')).toHaveLength(3); // pie + 2 panels
    const textCalls = calls.filter(c => c.kind === 'text').map(c => String(c.args[0]));
    expect(textCalls).toContain('Temp group');
    expect(textCalls.some(s => s.includes('5.00 ha (5% of total area)'))).toBe(true);
  });

  it('SECTION ORDER: details precede loss precede alerts on page 1; the panels follow, then drivers, then Data used', () => {
    const { doc, calls } = makeFakeDoc();
    const sections = sectionFixture();
    composePdfReport(panels(), { sections, totalAreaLabel: 'Total area:', captions: ['left', 'right'] }, {
      create: () => doc,
      rasterizePie: () => canvas(),
    });
    const detailsIdx = firstTextIndex(calls, 'Location details');
    const lossIdx = firstTextIndex(calls, 'Post-2020 Forest Loss');
    const driversIdx = firstTextIndex(calls, 'Drivers');
    const panelIdx = firstImgIndex(calls);
    expect(detailsIdx).toBeGreaterThanOrEqual(0);
    expect(detailsIdx).toBeLessThan(lossIdx);
    // page 1 carries the data sections up to the alerts; the map pair then opens page 2, and the drivers block
    // (pie, box and the whole grouped key) follows on page 3
    expect(lossIdx).toBeLessThan(panelIdx);
    expect(panelIdx).toBeLessThan(driversIdx);
  });

  it('PIE FAIL-CLOSED: default rasterizer returns null in jsdom, so a `slices` composition REFUSES', () => {
    const slices: PieSlice[] = [{ key: 'logging', label: 'Logging', value: 5, pct: 100, color: '#1a73e8', path: 'M' }];
    expect(rasterizeDriverPie(slices, 200)).toBeNull();

    const { doc, calls } = makeFakeDoc();
    const sections = sectionFixture(); // slices verdict, but NO injected rasterizer ⇒ default
    const blob = composePdfReport(panels(), { sections, totalAreaLabel: 'Total area:', captions: ['left', 'right'] }, { create: () => doc });
    expect(blob).toBeNull(); // refuse — never a drivers section claiming a pie it could not draw
    expect(calls.filter(c => c.kind === 'output')).toHaveLength(0);
  });
});

// ---- compose-layer diagnostic surface ------------------------------------
describe('rasterizeDriverPie — diagnostic surface', () => {
  it('canvas.getContext throws → returns null (contract unchanged) + one prefixed console.error with the bound error', () => {
    const slices: PieSlice[] = [{ key: 'logging', label: 'Logging', value: 5, pct: 100, color: '#1a73e8', path: 'M' }];

    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => {
      throw new Error('no 2d ctx');
    }) as typeof HTMLCanvasElement.prototype.getContext;
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const result = rasterizeDriverPie(slices, 200);
      // Contract unchanged: a missing 2D context fail-closes to null.
      expect(result).toBeNull();
      // The bound exception reached the console with the compose-layer prefix.
      const prefixed = consoleErrorSpy.mock.calls.filter(
        (c) => c[0] === 'pdfReport: rasterizeDriverPie getContext threw',
      );
      expect(prefixed).toHaveLength(1);
      const bound = prefixed[0][1] as Error;
      expect(bound.name).toBe('Error');
      expect(bound.message).toBe('no 2d ctx');
    } finally {
      HTMLCanvasElement.prototype.getContext = original;
      consoleErrorSpy.mockRestore();
    }
  });
});
// ---- the settings LEGEND block -------------------------------

const legendFixture = {
  heading: 'Layer settings used for these images',
  rows: [
    { label: 'JRC', color: '#6366f1', opacityPct: 40 },
    { label: 'SBTN', color: '#177e4e', opacityPct: 87 },
  ],
  lossYearsLine: 'Loss years: 2021–2023',
  alertRangeLine: 'Alert dates: 2024-02-01 → 2024-02-29',
  resolutionLine: null,
  subPixelPresenceNote: null,
};

describe('composePdfReport — settings legend', () => {
  it('draws the legend BLOCK BELOW the map pair — heading, per-row swatch+percent, ranges', () => {
    const { doc, calls } = makeFakeDoc();
    const blob = composePdfReport(
      panels(),
      { captions: ['left', 'right'], legend: legendFixture },
      { create: () => doc },
    );
    expect(blob).toBeInstanceOf(Blob);

    const textCalls = calls.filter((c) => c.kind === 'text').map((c) => String(c.args[0]));
    expect(textCalls).toContain('Layer settings used for these images');
    expect(textCalls.some((s) => s.includes('JRC — 40%'))).toBe(true);
    expect(textCalls.some((s) => s.includes('SBTN — 87%'))).toBe(true);
    expect(textCalls).toContain('Loss years: 2021–2023');
    expect(textCalls).toContain('Alert dates: 2024-02-01 → 2024-02-29');

    // A filled swatch of the layer's colour per row (the drivers-legend idiom).
    const fillColors = calls.filter((c) => c.kind === 'setFillColor').map((c) => String(c.args[0]));
    expect(fillColors).toContain('#6366f1');
    expect(fillColors).toContain('#177e4e');
    const rects = calls.filter((c) => c.kind === 'rect');
    expect(rects.length).toBeGreaterThanOrEqual(legendFixture.rows.length);

    // BELOW the pair: the legend heading's first y exceeds the caption bottom, and it is
    // drawn AFTER both panel images (a y-ordering claim on the draw calls).
    const captionYs = calls
      .filter((c) => c.kind === 'text' && ['left', 'right'].includes(String(c.args[0])))
      .map((c) => Number(c.args[2]));
    const maxCaptionY = Math.max(...captionYs);
    const headingCall = calls.find(
      (c) => c.kind === 'text' && String(c.args[0]) === 'Layer settings used for these images',
    )!;
    expect(Number(headingCall.args[2])).toBeGreaterThan(maxCaptionY);
    const lastImgIdx = calls.map((c) => c.kind).lastIndexOf('addImage');
    expect(calls.indexOf(headingCall)).toBeGreaterThan(lastImgIdx);
  });

  it('absent/null/empty legend ⇒ no legend block, composition still returns a Blob', () => {
    const absentVariants: any[] = [
      undefined,
      null,
      { heading: 'H', rows: [], lossYearsLine: null, alertRangeLine: null, subPixelPresenceNote: null },
    ];
    for (const legend of absentVariants) {
      const { doc, calls } = makeFakeDoc();
      const blob = composePdfReport(
        panels(),
        { captions: ['left', 'right'], legend },
        { create: () => doc },
      );
      expect(blob).toBeInstanceOf(Blob);
      const textCalls = calls.filter((c) => c.kind === 'text').map((c) => String(c.args[0]));
      expect(textCalls.some((s) => s.includes('Layer settings'))).toBe(false);
    }
  });

  it('the sub-pixel presence note is rendered ONLY when the snapshot flag was true', () => {
    // DISCLOSING state: the note is drawn into page content.
    const { doc, calls } = makeFakeDoc();
    composePdfReport(
      panels(),
      {
        captions: ['left', 'right'],
        legend: { ...legendFixture, subPixelPresenceNote: 'Sub-pixel presence — zoom in.' },
      },
      { create: () => doc },
    );
    const textCalls = calls.filter((c) => c.kind === 'text').map((c) => String(c.args[0]));
    expect(textCalls).toContain('Sub-pixel presence — zoom in.');

    // NON-disclosing state: `null` ⇒ the note is NOT rendered.
    const { doc: doc2, calls: calls2 } = makeFakeDoc();
    composePdfReport(
      panels(),
      {
        captions: ['left', 'right'],
        legend: { ...legendFixture, subPixelPresenceNote: null },
      },
      { create: () => doc2 },
    );
    const textCalls2 = calls2.filter((c) => c.kind === 'text').map((c) => String(c.args[0]));
    expect(textCalls2.some((s) => s.includes('Sub-pixel presence'))).toBe(false);
  });
});

describe('buildLegendSnapshot — value derivations', () => {
  const registry = buildLayerRegistry('post2020_w2_validated');

  it('rows are ONLY the visible pixel-window layers; vector layers never produce rows', () => {
    const state = {
      layers: registry, // includes pixel-* + parcels + selection
      visible: {
        'pixel-jrc': true,
        'pixel-sbtn': false,
        'pixel-alerts': true,
        'pixel-tcl': false,
        parcels: false,
        selection: false,
      },
      opacity: { 'pixel-jrc': 0.4, 'pixel-alerts': 0.9 },
      color: { 'pixel-jrc': '#A', 'pixel-alerts': '#B' },
      // The disclosure is a thunk (computed at export time); this rows test is not
      // about the disclosure, so a non-disclosing thunk keeps it inert.
      readSubPixelPresenceDisclosed: () => false,
    };
    const snap = buildLegendSnapshot(state as any, {
      lossYears: [2022, 2021, 2023],
      alertRange: { start: '2024-02-01', end: '2024-02-29' },
    });
    expect(snap).not.toBeNull();
    // No orphan rows: hidden pixel-window layers and ALL vector layers are excluded.
    // Rows read top-down like the map key: Alerts sits above JRC.
    expect(snap!.rows.map((r) => r.labelKey)).toEqual(['layer.pixelAlerts', 'layer.pixelJrc']);
    expect(snap!.rows.some((r) => r.labelKey === 'layer.parcels')).toBe(false);
    expect(snap!.rows.some((r) => r.labelKey === 'layer.selection')).toBe(false);
    // Colour + opacity mirror the snapshot state (the very values the picture used).
    expect(snap!.rows[1].color).toBe('#A');
    expect(snap!.rows[1].opacityPct).toBe(40);
    expect(snap!.rows[0].opacityPct).toBe(90);
    expect(snap!.lossYearsLine).toBe('2021–2023');
    expect(snap!.alertRangeLine).toBe('2024-02-01 -> 2024-02-29');
  });

  it('formatLossYears collapses contiguous runs; empty/undefined ⇒ null', () => {
    expect(formatLossYears([2022, 2021, 2023])).toBe('2021–2023');
    expect(formatLossYears([2021, 2023])).toBe('2021, 2023');
    expect(formatLossYears([])).toBeNull();
    expect(formatLossYears(undefined)).toBeNull();
  });

  it('formatAlertRange maps null ⇒ null, else start -> end (ASCII, the PDF font has no U+2192)', () => {
    expect(formatAlertRange(null)).toBeNull();
    expect(formatAlertRange({ start: '2024-02-01', end: '2024-02-29' })).toBe(
      '2024-02-01 -> 2024-02-29',
    );
  });

  it('legendOpacityPercent uses opacity ?? fillOpacity ?? 1 (NOT 0.7) and clamps to 0..100', () => {
    const jrc = registry.find((l) => l.id === 'pixel-jrc')!;
    expect(legendOpacityPercent(jrc, {})).toBe(100); // ?? 1 (matches the MapLayers seeder)
    expect(legendOpacityPercent(jrc, { 'pixel-jrc': 0.4 })).toBe(40);
    expect(legendOpacityPercent(jrc, { 'pixel-jrc': 1.5 })).toBe(100);
    expect(legendOpacityPercent(jrc, { 'pixel-jrc': -0.5 })).toBe(0);
  });

  it('legendSwatchColor is colour ?? hue (mirrors MapKey.selectedColorOf)', () => {
    const jrc = registry.find((l) => l.id === 'pixel-jrc')!;
    expect(legendSwatchColor(jrc, { 'pixel-jrc': '#FF0000' })).toBe('#FF0000');
    expect(legendSwatchColor(jrc, {})).toBe(jrc.hue);
  });

  it('buildLegendSnapshot returns null when handed no state at all (no MapLayers publish)', () => {
    expect(buildLegendSnapshot(null, {})).toBeNull();
  });

  it('the flag is TRUE from a disclosing state, FALSE from a non-disclosing one', () => {
    const baseState = {
      layers: registry.filter((l) => l.type === 'pixel-window'),
      visible: { 'pixel-jrc': true },
      opacity: { 'pixel-jrc': 0.4 },
      color: { 'pixel-jrc': '#6366f1' },
    };
    // The disclosure is a THUNK, not a boolean: computed at export time, read once.
    const disclosing = buildLegendSnapshot({ ...baseState, readSubPixelPresenceDisclosed: () => true } as any, {});
    expect(disclosing!.subPixelPresenceDisclosed).toBe(true);
    const nonDisclosing = buildLegendSnapshot({ ...baseState, readSubPixelPresenceDisclosed: () => false } as any, {});
    expect(nonDisclosing!.subPixelPresenceDisclosed).toBe(false);
  });

  it('the flag is captured at the SAME instant — mutating live state later leaves the snapshot unchanged', () => {
    const live = {
      layers: registry.filter((l) => l.type === 'pixel-window'),
      visible: { 'pixel-jrc': true },
      opacity: { 'pixel-jrc': 0.4 },
      color: { 'pixel-jrc': '#6366f1' },
      readSubPixelPresenceDisclosed: () => true,
    };
    const snap = buildLegendSnapshot(live as any, {});
    expect(snap!.subPixelPresenceDisclosed).toBe(true);
    // The live state's THUNK later changes (the user zooms in / raises opacity → disclosure
    // clears). The snapshot is UNCHANGED — it describes the view at the capture instant.
    live.readSubPixelPresenceDisclosed = () => false;
    expect(snap!.subPixelPresenceDisclosed).toBe(true);
    expect(snap!.rows.length).toBeGreaterThan(0);
  });
});

// ---- loss-table header/value column alignment --------
/**
 * Asserts WHERE text is drawn, not only which strings. The assertions are relational (x of a
 * header vs x of the value beneath it), so they hold under any margin / rowLabelW / page-size
 * change.
 */
describe('drawLossTable - every header shares an x with the values beneath it', () => {
  it('row-label header sits in the gutter with the row labels; each value header shares its column x', () => {
    const { doc, calls } = makeFakeDoc();
    const sections = sectionFixture();
    composePdfReport(
      panels(),
      { sections, totalAreaLabel: 'Total area:', captions: ['left', 'right'] },
      { create: () => doc, rasterizePie: () => canvas() },
    );
    const textCalls = calls.filter(c => c.kind === 'text');
    const xOf = (needle: string): number => {
      const hit = textCalls.find(c => String(c.args[0]) === needle);
      // A missing string is INSTRUMENT DRIFT, not a layout verdict - fail loudly and say which.
      if (!hit) throw new Error('no text call drew ' + needle + ' - fixture drift, not a layout result');
      return Number(hit.args[1]);
    };
    // 'Basemap' heads the ROW-LABEL column (the on-screen table emits it above the row <th>),
    // so it must share the gutter x with the row labels, not start in the first value column.
    expect(xOf('Basemap')).toBe(xOf('SBTN'));
    expect(xOf('SBTN')).toBe(xOf('JRC'));
    // 'All years' heads the FIRST VALUE column, so it must sit exactly above the first value.
    expect(xOf('All years')).toBe(xOf('10.00 (10%)'));
  });
});

// ══════════════════════════════════════════════════════════════════════════════════════════════════════════════
// The legend's resolution line, and the note beside it.
// ══════════════════════════════════════════════════════════════════════════════════════════════════════════════
describe('the export states the resolution of its map images', () => {
  it('the resolution line is drawn when present, and omitted when null', () => {
    const { doc, calls } = makeFakeDoc();
    composePdfReport(
      panels(),
      {
        captions: ['left', 'right'],
        legend: { ...legendFixture, resolutionLine: 'Max resolution, 1x' },
      },
      { create: () => doc },
    );
    const textCalls = calls.filter((c) => c.kind === 'text').map((c) => String(c.args[0]));
    expect(textCalls).toContain('Max resolution, 1x');

    const { doc: doc2, calls: calls2 } = makeFakeDoc();
    composePdfReport(
      panels(),
      {
        captions: ['left', 'right'],
        legend: { ...legendFixture, resolutionLine: null },
      },
      { create: () => doc2 },
    );
    const textCalls2 = calls2.filter((c) => c.kind === 'text').map((c) => String(c.args[0]));
    expect(textCalls2.some((s) => /resolution, \d+x/.test(s)), 'no resolution line is invented').toBe(false);
  });
});
