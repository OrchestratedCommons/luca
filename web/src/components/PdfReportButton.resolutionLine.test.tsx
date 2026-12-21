// SPDX-License-Identifier: Apache-2.0

// What the exported PDF says its map images are.
//
// A USER-CHOSEN Auto at a zoom where the drawn cells are NATIVE must say the images ARE native cells; it may never
// call them merged (a PDF printing 'Auto resolution, 1x (merged cells)' would be a false statement about native
// cells). A merged view states the merged factor; the FORCED state carries its reason; and only an UNMERGED MAX
// view says "Max resolution".
//
// This suite drives the REAL composition: the button reads the capture snapshot (the same join
// `MapLayers` publishes), resolves the line from the `map` catalog and hands it to `composePdfReport`.
// The four states are injected as the snapshot's structured claim, exactly the object MapLayers
// builds, so the assertion is on the string a reader of the PDF sees.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import PdfReportButton from './PdfReportButton';
import { buildLegendSnapshot, type PdfResolutionLine } from '../lib/pdfLegend';
import type { ExportPermission } from '../types/results';

vi.mock('../api/endpoints', () => ({
  getExportPermission: vi.fn(),
  downloadPdfReport: vi.fn(),
}));
vi.mock('../lib/pdfCapture', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/pdfCapture')>();
  return { ...actual, captureReportPanels: vi.fn(), setZarrVeil: vi.fn(() => () => {}) };
});
vi.mock('../lib/pdfReport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/pdfReport')>();
  return {
    ...actual,
    composePdfReport: vi.fn(() => new Blob(['pdf'], { type: 'application/pdf' })),
  };
});

import { getExportPermission } from '../api/endpoints';
import { composePdfReport } from '../lib/pdfReport';
import { captureReportPanels } from '../lib/pdfCapture';

const canvas = (): HTMLCanvasElement => {
  const c = document.createElement('canvas');
  c.width = 10;
  c.height = 10;
  return c;
};

function mkPerm(): ExportPermission {
  return {
    permitted: true,
    reason: null,
    list_status: 'INCOMPLETE',
    computed: 37,
    total: 100,
    counts_trustworthy: true,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getExportPermission).mockResolvedValue(mkPerm());
});

/** Render the button, click it, and return the `meta` block the compose step was handed. */
async function composedMeta(resolution: PdfResolutionLine): Promise<{
  legend: { resolutionLine: string | null } | null;
  rightPanelNote?: string | null;
}> {
  // The live map-key state the capture reads, with the drawn cells' resolution claim on it: the same
  // thunk MapLayers publishes (`readResolutionAtCapture`).
  const holder = {
    layers: [] as never[],
    visible: {},
    opacity: {},
    color: {},
    readSubPixelPresenceDisclosed: () => false,
    readResolutionAtCapture: () => resolution,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  const readLegend = () => buildLegendSnapshot(holder, {});

  vi.mocked(captureReportPanels).mockImplementation(async (_node, opts) => {
    const legend = opts?.readLegend ? opts.readLegend() : null;
    return { left: canvas(), right: canvas(), scale: 1, legend };
  });

  render(
    <I18nextProvider i18n={i18n}>
      <PdfReportButton listId="demo-001" analysis="post2020" readLegend={readLegend} />
    </I18nextProvider>,
  );
  fireEvent.click(screen.getByTestId('pdf-report-button'));
  await waitFor(() => expect(composePdfReport).toHaveBeenCalled());

  return (composePdfReport as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as {
    legend: { resolutionLine: string | null } | null;
    rightPanelNote?: string | null;
  };
}

/** Render the button, click it, and return the resolution line the compose step was handed. */
async function composedResolutionLine(resolution: PdfResolutionLine): Promise<string> {
  const meta = await composedMeta(resolution);
  return meta.legend?.resolutionLine ?? '';
}

/**
 * The coarse-summary note the compose step was handed.
 */
async function composedRightPanelNote(resolution: PdfResolutionLine): Promise<string | null> {
  const meta = await composedMeta(resolution);
  return meta.rightPanelNote ?? null;
}

describe('the PDF resolution line never calls native cells merged', () => {
  it('a USER-CHOSEN Auto whose drawn cells are NATIVE states native cells, and never "merged"', async () => {
    const line = await composedResolutionLine({ kind: 'auto', ratio: 1, merged: false, reason: null });
    expect(line, 'the images are native, and the line says so').toContain('(native cells)');
    expect(line, 'the resolution is stated').toContain('Auto resolution, 1x');
    expect(line, 'the F2 falsehood: native cells are NEVER called merged').not.toContain('(merged cells)');
    // The mode is the user's (Auto), so the line may not claim Max resolution for the images.
    expect(line, 'only an unmerged MAX view says Max resolution').not.toMatch(/Max resolution, \d+x/);
  });

  it('a MERGED Auto view states the merged factor and no reason', async () => {
    const line = await composedResolutionLine({ kind: 'auto', ratio: 16, merged: true, reason: null });
    expect(line, 'the merged factor is stated').toContain('Auto resolution, 16x');
    expect(line, 'a merged view is not called native').not.toContain('(native cells)');
    expect(line, 'nothing was forced on the reader, so no reason is stated').not.toContain('Zoom in for Max resolution');
    expect(line).not.toMatch(/Max resolution, \d+x/);
  });

  it('a FORCED Auto carries the reason the screen shows (sub-pixel)', async () => {
    const line = await composedResolutionLine({ kind: 'auto', ratio: 8, merged: true, reason: 'sub_pixel' });
    expect(line, 'the merged factor is stated').toContain('Auto resolution, 8x');
    expect(line, 'the forced reason travels with the line').toContain(
      'Native cells are smaller than a screen pixel at this zoom.',
    );
    expect(line, 'a merged view is not called native').not.toContain('(native cells)');
    expect(line).not.toMatch(/Max resolution, \d+x/);
  });

  it('a FORCED Auto from the envelope carries ITS reason, not the sub-pixel one', async () => {
    const line = await composedResolutionLine({ kind: 'auto', ratio: 8, merged: true, reason: 'envelope' });
    expect(line).toContain('Auto resolution, 8x');
    expect(line, 'the envelope reason names the size of the view').toContain(
      'Native cells cannot be drawn for a view this large.',
    );
    expect(line, 'the sub-pixel statement is not substituted').not.toContain('smaller than a screen pixel');
    expect(line).not.toMatch(/Max resolution, \d+x/);
  });

  it('an UNMERGED Max view says Max resolution with the served factor', async () => {
    const line = await composedResolutionLine({ kind: 'max', ratio: 1, merged: false, reason: null });
    expect(line).toBe('Max resolution, 1x');
  });
});

// The coarse-summary explanation under the RIGHT-hand image. Its predicate is the SAME `merged` field the
// resolution line is built from, so the two cases below are the two sides of that ONE claim.
describe('the coarse-summary note follows the resolution claim', () => {
  it('a MERGED (coarse) view carries the note for the right-hand image', async () => {
    const note = await composedRightPanelNote({ kind: 'auto', ratio: 8, merged: true, reason: null });
    expect(note, 'the images are a summary, so the reader is told what a cell means').toBeTruthy();
    expect(note).toContain('summary of many source pixels');
  });

  it('a NATIVE Max view carries NO note', async () => {
    expect(await composedRightPanelNote({ kind: 'max', ratio: 1, merged: false, reason: null })).toBeNull();
  });

  it('a chosen Auto whose cells are NATIVE carries NO note either', async () => {
    expect(await composedRightPanelNote({ kind: 'auto', ratio: 1, merged: false, reason: null })).toBeNull();
  });

  // A MERGED capture is not necessarily one whose squares encode DENSITY. With "Show density" OFF (or on the
  // legacy `/grid` path) the positive cell is filled to its true bounds (presence only), so a note that
  // unconditionally says square SIZE shows the share of pixels misdescribes the image. The capture snapshot
  // carries no density-display state (threading it would change the MapLayers/drawer snapshot contract), so the
  // note is WORDED to be true in every merged mode. This is the density-off merged case: the note must state the
  // presence fact that a full cell encodes, and must guard the share claim on a square actually being DRAWN inside
  // the cell.
  it('a MERGED view stays truthful when the density display is OFF (presence mode)', async () => {
    const note = await composedRightPanelNote({ kind: 'auto', ratio: 8, merged: true, reason: null });
    expect(note, 'a merged view still gets its explanation').toBeTruthy();
    expect(note, 'a filled cell states PRESENCE — what density-off draws').toContain('present');
    expect(
      note,
      'the share claim is guarded on a square being drawn, so it is vacuous in presence mode',
    ).toMatch(/square drawn inside a cell/);
  });
});
