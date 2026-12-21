// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import PdfReportButton from './PdfReportButton';
import type { ExportPermission } from '../types/results';
import type { ReadinessSources } from '../lib/captureWait';
import { buildLegendSnapshot } from '../lib/pdfLegend';
import { buildLayerRegistry } from '../lib/layerRegistry';

// Network + capture are browser/DOM-integration seams; mock them so the guard,
// note and fail-closed logic are exercised in jsdom without a real raster pipeline.
vi.mock('../api/endpoints', () => ({
  getExportPermission: vi.fn(),
  downloadPdfReport: vi.fn(),
}));
vi.mock('../lib/pdfCapture', () => ({
  captureReportPanels: vi.fn(),
  setZarrVeil: vi.fn(() => () => {}),
}));
// The real composePdfReport would call jsPDF with a raster canvas; stub it to return
// a Blob so the download path is exercisable. buildHaltCommitNote stays real.
vi.mock('../lib/pdfReport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/pdfReport')>();
  return {
    ...actual,
    composePdfReport: vi.fn(() => new Blob(['pdf'], { type: 'application/pdf' })),
  };
});

import { getExportPermission, downloadPdfReport } from '../api/endpoints';
import { composePdfReport } from '../lib/pdfReport';
import { captureReportPanels } from '../lib/pdfCapture';

// Capture console.error so the bound-exception assertion can inspect
// the layer-identifying prefix and the bound error, without polluting test output.
const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

const getExportPermissionMock = vi.mocked(getExportPermission);

function renderButton(props: Partial<React.ComponentProps<typeof PdfReportButton>> = {}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <PdfReportButton listId="demo-001" analysis="post2020" {...props} />
    </I18nextProvider>,
  );
}

function mkPerm(overrides: Partial<ExportPermission> = {}): ExportPermission {
  return {
    permitted: true,
    reason: null,
    list_status: 'INCOMPLETE',
    computed: 37,
    total: 100,
    counts_trustworthy: true,
    ...overrides,
  };
}

const canvas = (): HTMLCanvasElement => {
  const c = document.createElement('canvas');
  c.width = 10;
  c.height = 10;
  return c;
};

beforeEach(() => {
  vi.clearAllMocks();
  getExportPermissionMock.mockResolvedValue(mkPerm());
  vi.mocked(captureReportPanels).mockResolvedValue({
    left: canvas(),
    right: canvas(),
    scale: 1,
    legend: null,
  });
});

describe('PdfReportButton — diagnostic surface', () => {
  it('a thrown capture cause IS named in the rendered output', async () => {
    // The cause detail must appear: a bare `catch {` that discarded the exception would leave
    // 'boom-xyz' NOWHERE in the rendered output (only the category sentence). The cause detail
    // line carries name + message.
    vi.mocked(captureReportPanels).mockRejectedValue(new Error('boom-xyz'));
    renderButton();
    fireEvent.click(screen.getByTestId('pdf-report-button'));

    await waitFor(() => expect(screen.getByTestId('pdf-report-error-detail')).toBeTruthy());
    // The plain category sentence still leads (byte-unchanged).
    expect(screen.getByTestId('pdf-report-error').textContent).toBe(
      'PDF export failed — the export request did not complete. Please try again.',
    );
    // The cause now IS present in the rendered output.
    expect(screen.getByTestId('pdf-report-error-detail').textContent).toContain('boom-xyz');
    expect(screen.getByTestId('pdf-report-error-detail').textContent).toContain('Error');
    expect(composePdfReport).not.toHaveBeenCalled();
    expect(downloadPdfReport).not.toHaveBeenCalled();
  });

  it('throw → unchanged plain sentence + detail line (name+message) + one prefixed console.error with the bound error', async () => {
    vi.mocked(captureReportPanels).mockRejectedValue(new Error('boom-xyz'));
    renderButton();
    fireEvent.click(screen.getByTestId('pdf-report-button'));

    await waitFor(() => expect(screen.getByTestId('pdf-report-error-detail')).toBeTruthy());
    // Plain sentence unchanged.
    expect(screen.getByTestId('pdf-report-error').textContent).toBe(
      'PDF export failed — the export request did not complete. Please try again.',
    );
    // Detail line carries name + message (never a stack).
    const detail = screen.getByTestId('pdf-report-error-detail').textContent ?? '';
    expect(detail).toContain('Error');
    expect(detail).toContain('boom-xyz');
    // Exactly one console.error with the button-layer prefix, carrying the bound error.
    const prefixed = consoleErrorSpy.mock.calls.filter(
      (c) => c[0] === 'PdfReportButton: PDF export threw',
    );
    expect(prefixed).toHaveLength(1);
    expect(prefixed[0][1]).toBeInstanceOf(Error);
    expect((prefixed[0][1] as Error).message).toBe('boom-xyz');
  });
});

describe('PdfReportButton — finished-analysis gate', () => {
  it('not permitted → refusal copy, NO file, NO composition', async () => {
    getExportPermissionMock.mockResolvedValue(mkPerm({ permitted: false, reason: 'NOTHING_COMPUTED' }));
    renderButton();

    fireEvent.click(screen.getByTestId('pdf-report-button'));

    await waitFor(() => expect(screen.getByTestId('pdf-report-error')).toBeTruthy());
    expect(composePdfReport).not.toHaveBeenCalled();
    expect(downloadPdfReport).not.toHaveBeenCalled();
  });

  it('a location report asks for THAT location\'s verdict, and its refusal names the location', async () => {
    getExportPermissionMock.mockResolvedValue(mkPerm({ permitted: false, reason: 'LOCATION_NOT_FINISHED' }));
    renderButton({ locId: 7 });

    fireEvent.click(screen.getByTestId('pdf-report-button'));

    await waitFor(() => expect(screen.getByTestId('pdf-report-error')).toBeTruthy());
    expect(getExportPermissionMock).toHaveBeenCalledWith('demo-001', 'post2020', undefined, undefined, 7);
    expect(screen.getByTestId('pdf-report-error').textContent).toBe(
      i18n.t('completeness.exportNotFinished', { ns: 'common' }),
    );
    expect(composePdfReport).not.toHaveBeenCalled();
    expect(downloadPdfReport).not.toHaveBeenCalled();
  });

  it('incomplete-nothing-computed is refused without trusting any forged payload', async () => {
    // Permission is always server-sourced: the client never assembles from a forged
    // permitted state; a NOTHING_COMPUTED verdict produces no file.
    getExportPermissionMock.mockResolvedValue(
      mkPerm({ permitted: false, reason: 'NOTHING_COMPUTED', computed: 0, total: 5 }),
    );
    renderButton();
    fireEvent.click(screen.getByTestId('pdf-report-button'));
    await waitFor(() => expect(screen.getByTestId('pdf-report-error')).toBeTruthy());
    expect(composePdfReport).not.toHaveBeenCalled();
    expect(downloadPdfReport).not.toHaveBeenCalled();
  });
});

describe('PdfReportButton — permitted flow', () => {
  it('composes + downloads a .pdf when permitted and both panels captured', async () => {
    renderButton();
    fireEvent.click(screen.getByTestId('pdf-report-button'));

    await waitFor(() => expect(composePdfReport).toHaveBeenCalled());
    expect(composePdfReport).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ canvas: expect.any(HTMLCanvasElement) }),
        expect.objectContaining({ canvas: expect.any(HTMLCanvasElement) }),
      ]),
      expect.objectContaining({ note: expect.any(String) }),
      undefined,
    );
    expect(downloadPdfReport).toHaveBeenCalledWith(
      expect.stringMatching(/\.pdf$/),
      expect.any(Blob),
    );
  });

  it('the halt-commit note (37/100 + 37%) flows into the composition metadata', async () => {
    renderButton();
    fireEvent.click(screen.getByTestId('pdf-report-button'));

    await waitFor(() => expect(composePdfReport).toHaveBeenCalled());
    const meta = (composePdfReport as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(meta.note).toContain('37/100');
    expect(meta.note).toContain('37%');
  });

  it('untrustworthy counts → unquantified note, never a fraction', async () => {
    getExportPermissionMock.mockResolvedValue(
      mkPerm({ permitted: true, computed: 100, total: 100, counts_trustworthy: false }),
    );
    renderButton();
    fireEvent.click(screen.getByTestId('pdf-report-button'));

    await waitFor(() => expect(composePdfReport).toHaveBeenCalled());
    const meta = (composePdfReport as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(meta.note).toBeTruthy(); // never absent on an incomplete list
    expect(meta.note).not.toMatch(/\d+\/\d+/);
    expect(meta.note).not.toMatch(/\d+%/);
  });

  it('fail-closed: capture that cannot produce both panels → NO file, capture copy, export-refused copy ABSENT', async () => {
    vi.mocked(captureReportPanels).mockResolvedValue(null);
    renderButton();
    fireEvent.click(screen.getByTestId('pdf-report-button'));

    await waitFor(() => expect(screen.getByTestId('pdf-report-error')).toBeTruthy());
    expect(composePdfReport).not.toHaveBeenCalled();
    expect(downloadPdfReport).not.toHaveBeenCalled();
  });

  it('composition that returns null → compose copy, export-refused copy ABSENT, no file', async () => {
    // A report that cannot be assembled is NOT an analysis-state claim.
    vi.mocked(composePdfReport).mockReturnValue(null as unknown as Blob);
    renderButton();
    fireEvent.click(screen.getByTestId('pdf-report-button'));

    await waitFor(() => expect(screen.getByTestId('pdf-report-error')).toBeTruthy());
    expect(screen.getByTestId('pdf-report-error').textContent).toBe(
      'PDF export failed — the report could not be assembled.',
    );
    expect(
      screen.queryByText(
        'PDF export unavailable — no locations have been analyzed for this list yet.',
      ),
    ).toBeNull();
    expect(downloadPdfReport).not.toHaveBeenCalled();
    // Restore the happy-path implementation so later tests are not coupled to this override.
    vi.mocked(composePdfReport).mockImplementation(() => new Blob(['pdf'], { type: 'application/pdf' }));
  });

  it('a throwing getExportPermission → request copy, export-refused copy ABSENT, no file', async () => {
    getExportPermissionMock.mockRejectedValue(new Error('network down'));
    renderButton();
    fireEvent.click(screen.getByTestId('pdf-report-button'));

    await waitFor(() => expect(screen.getByTestId('pdf-report-error')).toBeTruthy());
    // A transport failure is NOT an unfinished-analysis refusal: it must not claim an analysis state.
    expect(screen.getByTestId('pdf-report-error').textContent).toBe(
      'PDF export failed — the export request did not complete. Please try again.',
    );
    expect(
      screen.queryByText(
        'PDF export unavailable — no locations have been analyzed for this list yet.',
      ),
    ).toBeNull();
    expect(composePdfReport).not.toHaveBeenCalled();
    expect(downloadPdfReport).not.toHaveBeenCalled();
  });
});

describe('PdfReportButton — mechanical form of the refusal split', () => {
  it('the refusal (refusedText) is emitted EXACTLY twice, each inside a !perm.permitted branch', () => {
    const src = readFileSync(join(process.cwd(), 'src/components/PdfReportButton.tsx'), 'utf-8');

    // Exactly two emit sites carry the refusal text (emitted through `fail('f1', …)`,
    // which also stamps the `data-refusal="f1"` discriminator on the node). The text is chosen
    // once, from the verdict's reason: the list refusal or the unfinished-location refusal.
    const emissions = src.match(/fail\('f1', refusedText\)/g) ?? [];
    expect(emissions).toHaveLength(2);
    expect(src.match(/t\('report\.exportRefused'\)/g) ?? []).toHaveLength(1); // no second copy of the message by another route
    expect(src.match(/refusedText =/g) ?? []).toHaveLength(1);

    // Each occurrence must be inside a `!perm.permitted` branch: the region preceding
    // each occurrence up to the nearest `if` must include the negated permission test.
    for (const occurrence of emissions) {
      const idx = src.indexOf(occurrence, 0);
      const prefix = src.slice(0, idx);
      const branch = prefix.slice(prefix.lastIndexOf('if'));
      expect(branch).toMatch(/!perm\.permitted/);
    }
  });
});


describe('PdfReportButton — readiness gate', () => {
  // The wait runs against the REAL captureWait/captureExit/captureReady (never
  // mocked); we control it through the readiness prop's readReadiness/subscribeReadiness
  // + an injected deterministic clock, with vi fake timers for deadline advancement.
  function makeReadiness(initial: ReadinessSources) {
    const subs = new Set<() => void>();
    const clock = { t: 1_000_000 };
    const state = { current: initial };
    return {
      state,
      clock,
      publish(next: ReadinessSources) {
        state.current = next;
        for (const cb of subs) cb();
      },
      prop: {
        readReadiness: () => state.current,
        subscribeReadiness: (cb: () => void) => {
          subs.add(cb);
          return () => { subs.delete(cb); };
        },
        now: () => clock.t,
        resolveBudgetMs: () => 10_000,
      } as React.ComponentProps<typeof PdfReportButton>['readiness'],
    };
  }

  const settledReader = () => ({
    snapshot: () => ({
      started: 4, pending: 0, errors: 0, discarded: 0, malformed: 0, afterLatch: 0, sealed: true, latch: null,
    }),
  });
  const READY_SOURCES: ReadinessSources = {
    tileLayerAbsence: 'NONE', basemap: 'RESOLVED', analysis: 'READY', reader: settledReader() as never,
  };
  const NOT_READY_SOURCES: ReadinessSources = {
    tileLayerAbsence: 'NONE', basemap: 'RESOLVED', analysis: 'PENDING', reader: null,
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  it('ready → the capture/compose/download proceed (gate opens)', async () => {
    const r = makeReadiness(READY_SOURCES);
    renderButton({ readiness: r.prop });
    fireEvent.click(screen.getByTestId('pdf-report-button'));
    await waitFor(() => expect(composePdfReport).toHaveBeenCalled());
    expect(downloadPdfReport).toHaveBeenCalled();
  });

  it('not ready at deadline → exportNotReady, NO capture/compose/download, export-refused copy ABSENT', async () => {
    vi.useFakeTimers();
    const r = makeReadiness(NOT_READY_SOURCES);
    renderButton({ readiness: r.prop });
    fireEvent.click(screen.getByTestId('pdf-report-button'));
    await vi.advanceTimersByTimeAsync(10_001);
    const node = screen.getByTestId('pdf-report-error');
    const err = node.textContent ?? '';
    // The refusal NAMES what is pending (no reader means no tile requested; analysis PENDING means
    // the map's analysis-layer render), and carries the readiness discriminator the e2e reads.
    expect(err).toContain('still waiting for');
    expect(err).toContain('basemap tiles to be requested');
    expect(err).toContain("the map's analysis layers to finish rendering");
    expect(node.getAttribute('data-refusal')).toBe('readiness');
    expect(captureReportPanels).not.toHaveBeenCalled();
    expect(composePdfReport).not.toHaveBeenCalled();
    expect(downloadPdfReport).not.toHaveBeenCalled();
    // This is NOT the unfinished-analysis refusal path.
    expect(screen.queryByText(/no locations have been analyzed/)).toBeNull();
  });

  it('tiles still pending at the deadline → the refusal reads "n of m loaded" from the refused record', async () => {
    vi.useFakeTimers();
    const pendingReader = {
      snapshot: () => ({ started: 9, pending: 3, errors: 0, discarded: 0, malformed: 0, afterLatch: 0, sealed: true, latch: null }),
    };
    const r = makeReadiness({ tileLayerAbsence: 'NONE', basemap: 'RESOLVED', analysis: 'READY', reader: pendingReader as never });
    renderButton({ readiness: r.prop });
    fireEvent.click(screen.getByTestId('pdf-report-button'));
    await vi.advanceTimersByTimeAsync(10_001);
    const node = screen.getByTestId('pdf-report-error');
    expect(node.textContent).toContain('basemap tiles loading (6 of 9 loaded)');
    expect(node.textContent).not.toContain('analysis layers'); // analysis READY - not named
    expect(node.getAttribute('data-refusal')).toBe('readiness');
    expect(captureReportPanels).not.toHaveBeenCalled();
  });

  it('with a messageSlot the refusal renders INSIDE the slot (below the buttons), not beside the button', async () => {
    vi.useFakeTimers();
    const slot = document.createElement('div');
    slot.setAttribute('data-testid', 'host-slot');
    document.body.appendChild(slot);
    try {
      const r = makeReadiness(NOT_READY_SOURCES);
      const { container } = renderButton({ readiness: r.prop, messageSlot: slot });
      fireEvent.click(screen.getByTestId('pdf-report-button'));
      await vi.advanceTimersByTimeAsync(10_001);
      const node = screen.getByTestId('pdf-report-error');
      expect(slot.contains(node)).toBe(true);
      expect(container.contains(node)).toBe(false);
      expect(node.getAttribute('role')).toBe('alert');
    } finally {
      slot.remove();
    }
  });

  it('the finished-analysis refusal carries data-refusal="f1", never "readiness"', async () => {
    getExportPermissionMock.mockResolvedValue(mkPerm({ permitted: false, list_status: 'INCOMPLETE', computed: 0, total: 0 }));
    renderButton();
    fireEvent.click(screen.getByTestId('pdf-report-button'));
    const node = await screen.findByTestId('pdf-report-error');
    expect(node.getAttribute('data-refusal')).toBe('f1');
    expect(node.textContent).toContain('no locations have been analyzed');
  });

  it('a publish AFTER the wait is entered settles READY on the published value (positive control)', async () => {
    vi.useFakeTimers();
    const r = makeReadiness(NOT_READY_SOURCES);
    renderButton({ readiness: r.prop });
    fireEvent.click(screen.getByTestId('pdf-report-button'));
    // Flush: the permission fetch resolves, the wait binds and evaluates ONCE (not ready).
    await vi.advanceTimersByTimeAsync(0);
    // A readiness change AFTER the wait is entered must reach it and settle GATED/READY.
    r.publish({ ...READY_SOURCES, reader: settledReader() as never });
    await vi.advanceTimersByTimeAsync(0);
    expect(captureReportPanels).toHaveBeenCalled();
    expect(composePdfReport).toHaveBeenCalled();
  });

  it('fast-fail: readiness prop ABSENT → today\'s flow byte-for-byte, no wait entered', async () => {
    // No readiness prop (e.g. no boundary map mounted): the guard is skipped entirely and
    // the existing capture path runs; the button must not invent a budget/wait.
    renderButton({});
    fireEvent.click(screen.getByTestId('pdf-report-button'));
    await waitFor(() => expect(composePdfReport).toHaveBeenCalled());
  });

  it('a non-finite clock REJECTS the wait → exportRequestFailed, not a hang and not exportNotReady', async () => {
    vi.useFakeTimers();
    let calls = 0;
    // Finite at t0, NaN on the first evaluation: assertFiniteClock throws, the wait THREW, and the export rejects.
    const prop: React.ComponentProps<typeof PdfReportButton>['readiness'] = {
      readReadiness: () => NOT_READY_SOURCES,
      subscribeReadiness: () => () => {},
      now: () => {
        calls += 1;
        // CALL 1 = the button's deadlineAt (finite); CALL 2 = the wait's t0 (finite);
        // CALL 3 = the first EVALUATION clock, NaN, so assertFiniteClock throws and the export REJECTS.
        return calls <= 2 ? 1_000_000 : Number.NaN;
      },
      resolveBudgetMs: () => 10_000,
    };
    renderButton({ readiness: prop });
    fireEvent.click(screen.getByTestId('pdf-report-button'));
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByTestId('pdf-report-error').textContent).toBe(
      'PDF export failed — the export request did not complete. Please try again.',
    );
    expect(screen.queryByText(/not ready/)).toBeNull();
    expect(captureReportPanels).not.toHaveBeenCalled();
    expect(composePdfReport).not.toHaveBeenCalled();
    expect(downloadPdfReport).not.toHaveBeenCalled();
  });

  it('unmount mid-wait → NO capture/compose/download (early return behind the liveness ref)', async () => {
    vi.useFakeTimers();
    const r = makeReadiness(NOT_READY_SOURCES);
    const { unmount } = renderButton({ readiness: r.prop });
    fireEvent.click(screen.getByTestId('pdf-report-button'));
    await vi.advanceTimersByTimeAsync(1);   // wait is now in flight
    unmount();                               // drawer closed mid-wait
    await vi.advanceTimersByTimeAsync(10_001); // settle the wait (deadline)
    expect(captureReportPanels).not.toHaveBeenCalled();
    expect(composePdfReport).not.toHaveBeenCalled();
    expect(downloadPdfReport).not.toHaveBeenCalled();
  });
});

describe('PdfReportButton — identity join', () => {
  it('★★★: the legend describes the CAPTURED state, not the post-capture state; readLegend called EXACTLY once', async () => {
    const registry = buildLayerRegistry('post2020_w2_validated');
    // Mutable holder — state A is what the capture sees.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let holder: any = {
      layers: registry,
      visible: { 'pixel-jrc': true, 'pixel-sbtn': false },
      opacity: { 'pixel-jrc': 0.4, 'pixel-sbtn': 0.9 },
      color: { 'pixel-jrc': '#A' },
      // The reader is a thunk (computed at export time, read once at build).
      readSubPixelPresenceDisclosed: () => true,
    };
    const readLegend = vi.fn(() => buildLegendSnapshot(holder, {}));

    // Injected capture double: invokes readLegend() ONCE, then the source is mutated to
    // state B AFTER the snapshot was taken and BEFORE composition runs.
    vi.mocked(captureReportPanels).mockImplementation(async (_node, opts) => {
      const legend = opts?.readLegend ? opts.readLegend() : null;
      holder = {
        ...holder,
        visible: { 'pixel-jrc': false, 'pixel-sbtn': true },
        opacity: { 'pixel-sbtn': 0.9 },
        color: { 'pixel-sbtn': '#B' },
      };
      return { left: canvas(), right: canvas(), scale: 1, legend };
    });

    renderButton({ readLegend });
    fireEvent.click(screen.getByTestId('pdf-report-button'));
    await waitFor(() => expect(composePdfReport).toHaveBeenCalled());

    const meta = (composePdfReport as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as any;
    // The legend still describes the CAPTURED snapshot (A): 40%, colour A, ONLY pixel-jrc.
    expect(meta.legend).not.toBeNull();
    expect(meta.legend.rows).toHaveLength(1);
    expect(meta.legend.rows[0].opacityPct).toBe(40);
    expect(meta.legend.rows[0].color).toBe('#A');
    // Load-bearing call-count assertion: a second read is the defect, and a value
    // assertion alone can pass by luck when the two states happen to disagree.
    expect(readLegend).toHaveBeenCalledTimes(1);
  });

  it('★ FAIL-CLOSED: a THROWING disclosure thunk refuses the export — exportRequestFailed, NO composition, NO download', async () => {
    // The disclosure thunk is called by buildLegendSnapshot inside readLegend inside
    // the capture. A throw must PROPAGATE (never a swallowed silent false, which would emit
    // a PDF missing a disclosure that was due) and surface as the button's
    // existing exportRequestFailed path, with NO Blob composed or downloaded.
    const readLegend = () =>
      buildLegendSnapshot(
        {
          layers: [] as never[],
          visible: {},
          opacity: {},
          color: {},
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          readSubPixelPresenceDisclosed: () => { throw new Error('thunk-boom'); },
        } as any,
        {},
      );
    vi.mocked(captureReportPanels).mockImplementation(async (_node, opts) => {
      opts?.readLegend?.(); // the snapshot build runs HERE, inside the capture (real flow)
      return { left: canvas(), right: canvas(), scale: 1, legend: null };
    });

    renderButton({ readLegend });
    fireEvent.click(screen.getByTestId('pdf-report-button'));
    await waitFor(() => expect(screen.getByTestId('pdf-report-error')).toBeTruthy());
    expect(screen.getByTestId('pdf-report-error').textContent).toBe(
      'PDF export failed — the export request did not complete. Please try again.',
    );
    // The throw happened BEFORE composition: no legend, no Blob, no download.
    expect(composePdfReport).not.toHaveBeenCalled();
    expect(downloadPdfReport).not.toHaveBeenCalled();
  });
});
