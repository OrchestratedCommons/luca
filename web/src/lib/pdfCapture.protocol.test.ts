// SPDX-License-Identifier: Apache-2.0
//
// The CALL-PROTOCOL contract. This file tests the call protocol of `captureMapPanel` /
// `captureReportPanels` / `setZarrVeil`: ordering, restoration, and return shape. It MOCKS
// the rasteriser (html2canvas) and therefore must never be cited as proof of what appears in
// an image. It carries NO assertion about what the raster contains.
//
// Image-content checks live in `pdfCapture.render.browser.test.ts` (real html2canvas, real map
// mount, pixels read via getImageData). This file is jsdom and must not be mistaken for it.
//
// Covered: map-key restored to its pre-call value (including when html2canvas throws),
// setZarrVeil restore-to-prior in both directions, captureReportPanels returns null if either
// panel fails and still restores the veil, readLegend called exactly once.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import html2canvas from 'html2canvas';
import { captureMapPanel, captureReportPanels, setZarrVeil, DEFAULT_STRIP_SET, ZARR_VEIL_CLASS } from './pdfCapture';
import type { StripEntry } from './pdfCapture';

vi.mock('html2canvas', () => ({ default: vi.fn() }));

const html2canvasMock = vi.mocked(html2canvas);

/** The veil rule, loaded the way a real stylesheet would be (jsdom applies it). */
function loadVeilRule(): void {
  const style = document.createElement('style');
  style.textContent = '.map-container.luc-zarr-veiled .luc-composite-grid { display: none; }';
  document.head.appendChild(style);
}

/** A jsdom fixture capture root containing the panes the call protocol touches. */
function makeRoot(): HTMLElement {
  const root = document.createElement('div');
  root.className = 'map-container';
  const key = document.createElement('div');
  key.className = 'map-key';
  const zarr = document.createElement('div');
  zarr.className = 'luc-composite-grid';
  root.appendChild(key);
  root.appendChild(zarr);
  document.body.appendChild(root);
  return root;
}

function fakeCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 10;
  c.height = 10;
  return c;
}

let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  html2canvasMock.mockResolvedValue(fakeCanvas() as unknown as HTMLCanvasElement);
  consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  document.body.innerHTML = '';
  consoleErrorSpy.mockRestore();
});

describe('setZarrVeil — the single primitive (class toggle + restore-to-prior)', () => {
  it('adds the veil class and the returned closure removes it', () => {
    const root = makeRoot();
    expect(root.classList.contains(ZARR_VEIL_CLASS)).toBe(false);

    const restore = setZarrVeil(root, true);
    expect(root.classList.contains(ZARR_VEIL_CLASS)).toBe(true);

    restore();
    expect(root.classList.contains(ZARR_VEIL_CLASS)).toBe(false);
  });

  it('restore-to-prior: closing an already-veiled root leaves it VEILED (never restore-to-visible)', () => {
    const root = makeRoot();
    setZarrVeil(root, true); // user's prior state is veiled

    const restore = setZarrVeil(root, true); // export re-applies the veil (idempotent)
    expect(root.classList.contains(ZARR_VEIL_CLASS)).toBe(true);

    restore();
    expect(root.classList.contains(ZARR_VEIL_CLASS)).toBe(true); // prior was veiled
  });

  it('restore-to-prior: closing an unveiled root leaves it unveiled', () => {
    const root = makeRoot();
    setZarrVeil(root, false); // prior is unveiled

    const restore = setZarrVeil(root, false);
    restore();
    expect(root.classList.contains(ZARR_VEIL_CLASS)).toBe(false);
  });

  it('setZarrVeil(null, true) returns a callable no-op and never throws', () => {
    const restore = setZarrVeil(null, true);
    expect(typeof restore).toBe('function');
    expect(() => restore()).not.toThrow();
  });

  it('mechanism control: under a veiled root the pane is display:none; unveiled it is not', () => {
    // NOTE: this asserts the CLASS→computed-display veil MECHANISM, not image content.
    loadVeilRule();
    const root = makeRoot();
    const pane = root.querySelector<HTMLElement>('.luc-composite-grid')!;

    setZarrVeil(root, true);
    expect(getComputedStyle(pane).display).toBe('none');

    setZarrVeil(root, false);
    expect(getComputedStyle(pane).display).not.toBe('none');
  });
});

describe('the shipped strip set is immutable (frozen, READ-ONLY enforced)', () => {
  it('array-level mutation (push/splice) throws — a caller cannot corrupt every future capture', () => {
    expect(() => (DEFAULT_STRIP_SET as unknown as { push: (e: unknown) => void }).push({ selector: '.x', always: true })).toThrow(TypeError);
    expect(() => (DEFAULT_STRIP_SET as unknown as { splice: (s: number, d: number) => void }).splice(0, 1)).toThrow(TypeError);
    // The shipped set still has its five entries, unharmed.
    expect(DEFAULT_STRIP_SET.map((e) => e.selector)).toEqual(['.map-key', '.luc-composite-grid, .leaflet-pane.luc-composite-grid, .leaflet-luc-composite-grid-pane', '.map-rail', '.map-chip-zone', '.sheet-host']);
  });

  it('entry-level mutation throws too — the entries themselves are frozen', () => {
    expect(Object.isFrozen(DEFAULT_STRIP_SET)).toBe(true);
    for (const entry of DEFAULT_STRIP_SET) {
      expect(Object.isFrozen(entry), `entry ${entry.selector} must be frozen`).toBe(true);
    }
  });

  it('the shipped set always passes entry-point validation (frozen, valid shape)', async () => {
    const root = makeRoot();
    await expect(captureMapPanel(root, { stripSet: DEFAULT_STRIP_SET })).resolves.not.toBeNull();
  });
});

// The caller-supplied `opts.stripSet` is VALIDATED at the entry point.
// A malformed override must FAIL LOUDLY (data-integrity family) rather than quietly produce
// a plausible-looking wrong artifact. These call the real captureMapPanel path.
describe('opts.stripSet is validated at the entry point', () => {
  it('a valid caller-supplied strip set is accepted and USED (its selector is hidden at raster time)', async () => {
    const root = makeRoot();
    const key = root.querySelector<HTMLElement>('.map-key')!;
    key.style.display = 'inline';
    html2canvasMock.mockImplementation(async (node: HTMLElement) => {
      expect(node.querySelector<HTMLElement>('.map-key')!.style.display).toBe('none');
      return fakeCanvas();
    });

    const res = await captureMapPanel(root, {
      hideZarr: false,
      stripSet: [{ selector: '.map-key', always: true }],
    });
    expect(res).not.toBeNull();
    expect(key.style.display).toBe('inline'); // restored
  });

  it('a non-array override is REJECTED with a descriptive TypeError (fail loud, not silent-wrong)', async () => {
    const root = makeRoot();
    await expect(
      captureMapPanel(root, { stripSet: 'not-an-array' as unknown as readonly StripEntry[] }),
    ).rejects.toThrow(TypeError);
    await expect(
      captureMapPanel(root, { stripSet: 'not-an-array' as unknown as readonly StripEntry[] }),
    ).rejects.toThrow(/must be an array/);
  });

  it('an entry missing a selector is REJECTED (a wrong/empty selector hides nothing and misleads)', async () => {
    const root = makeRoot();
    await expect(
      captureMapPanel(root, { stripSet: [{ always: true } as unknown as StripEntry] }),
    ).rejects.toThrow(/stripSet\[0\]/);
  });

  it('an entry with a non-boolean always is REJECTED (a truthy string would mis-hide a pane)', async () => {
    const root = makeRoot();
    await expect(
      captureMapPanel(root, { stripSet: [{ selector: '.map-key', always: 'yes' } as unknown as StripEntry] }),
    ).rejects.toThrow(/stripSet\[0\]/);
  });

  it('a validation failure leaves the shipped DEFAULT_STRIP_SET intact and untouched', async () => {
    const root = makeRoot();
    const before = DEFAULT_STRIP_SET.map((e) => e.selector);
    await expect(
      captureMapPanel(root, { stripSet: [{ selector: '.map-key', always: 'bad' } as unknown as StripEntry] }),
    ).rejects.toThrow(TypeError);
    expect(DEFAULT_STRIP_SET.map((e) => e.selector)).toEqual(before);
    expect(Object.isFrozen(DEFAULT_STRIP_SET)).toBe(true);
  });
});

describe('captureMapPanel — hide/restore call protocol', () => {
  it('LEFT panel: map-key and zarr pane are display:none at raster time, both restored in finally', async () => {
    const root = makeRoot();
    const key = root.querySelector<HTMLElement>('.map-key')!;
    const zarr = root.querySelector<HTMLElement>('.luc-composite-grid')!;
    key.style.display = 'inline';
    zarr.style.display = 'grid';
    html2canvasMock.mockImplementation(async (node: HTMLElement) => {
      const k = node.querySelector<HTMLElement>('.map-key')!;
      const z = node.querySelector<HTMLElement>('.luc-composite-grid')!;
      expect(k.style.display).toBe('none');
      expect(z.style.display).toBe('none');
      return fakeCanvas();
    });

    const res = await captureMapPanel(root, { hideZarr: true });
    expect(res).not.toBeNull();
    // Restored in finally, to their PRE-CALL values.
    expect(key.style.display).toBe('inline');
    expect(zarr.style.display).toBe('grid');
  });

  it('RIGHT panel: map-key hidden, zarr pane stays visible at raster time, both restored', async () => {
    const root = makeRoot();
    const key = root.querySelector<HTMLElement>('.map-key')!;
    const zarr = root.querySelector<HTMLElement>('.luc-composite-grid')!;
    key.style.display = 'block';
    zarr.style.display = 'block';
    html2canvasMock.mockImplementation(async (node: HTMLElement) => {
      const k = node.querySelector<HTMLElement>('.map-key')!;
      const z = node.querySelector<HTMLElement>('.luc-composite-grid')!;
      expect(k.style.display).toBe('none');
      expect(z.style.display).toBe('block');
      return fakeCanvas();
    });

    const res = await captureMapPanel(root, { hideZarr: false });
    expect(res).not.toBeNull();
    expect(key.style.display).toBe('block');
    expect(zarr.style.display).toBe('block');
  });

  it('restored in finally even when html2canvas throws (contract preserved)', async () => {
    const root = makeRoot();
    const key = root.querySelector<HTMLElement>('.map-key')!;
    const zarr = root.querySelector<HTMLElement>('.luc-composite-grid')!;
    key.style.display = 'block';
    zarr.style.display = 'block';
    html2canvasMock.mockRejectedValue(new Error('boom'));

    const res = await captureMapPanel(root, { hideZarr: true });
    expect(res).toBeNull(); // fail-closed, contract unchanged
    expect(key.style.display).toBe('block'); // restored despite the throw
    expect(zarr.style.display).toBe('block');
  });

  it('diagnostic: a rejected capture returns null, restores the hidden pane, and the bound error reaches console', async () => {
    const root = makeRoot();
    const pane = root.querySelector<HTMLElement>('.luc-composite-grid')!;
    pane.style.display = 'grid';
    html2canvasMock.mockRejectedValue(new Error('raster boom'));

    const result = await captureMapPanel(root, { hideZarr: true });
    expect(result).toBeNull();
    expect(pane.style.display).toBe('grid'); // restored by finally

    const prefixed = consoleErrorSpy.mock.calls.filter((c: unknown[]) => c[0] === 'pdfCapture: captureMapPanel threw');
    expect(prefixed).toHaveLength(1);
    const bound = prefixed[0][1] as Error;
    expect(bound.name).toBe('Error');
    expect(bound.message).toBe('raster boom');
  });
});

describe('captureReportPanels — pair call protocol (ordering, fail-closed, readLegend-once)', () => {
  it('the pair is SERIALIZED: the recorded hidden states are [true, false] — veil differs across the pair', async () => {
    // Protocol (ordering) claim only: the LEFT rasterises under hideZarr, the RIGHT under
    // show. NOT a rendering claim.
    loadVeilRule();
    const recorded: boolean[] = [];
    html2canvasMock.mockImplementation(async (node: HTMLElement) => {
      const pane = node.querySelector<HTMLElement>('.luc-composite-grid');
      // Record HIDDEN state: true = the pane is display:none at this raster instant.
      recorded.push(!!pane && getComputedStyle(pane).display === 'none');
      return fakeCanvas();
    });

    const result = await captureReportPanels(makeRoot());
    expect(result).not.toBeNull();
    expect(recorded).toEqual([true, false]);
  });

  it('returns null if either panel fails AND still restores the user veil (restore-to-prior)', async () => {
    const root = makeRoot();
    setZarrVeil(root, true); // user's live toggle is OFF ⇒ veil class applied
    html2canvasMock.mockRejectedValueOnce(new Error('capture boom'));

    const result = await captureReportPanels(root);
    expect(result).toBeNull(); // fail-closed — a pair with one bad panel REFUSES
    expect(root.classList.contains(ZARR_VEIL_CLASS)).toBe(true); // prior veil restored
  });

  it('a capture that THROWS out of captureReportPanels still restores the toggle veil', async () => {
    const root = makeRoot();
    setZarrVeil(root, true);
    // getBoundingClientRect is read OUTSIDE captureMapPanel's internal try, so a throw
    // here propagates out of captureReportPanels — the finally must still restore.
    root.getBoundingClientRect = () => {
      throw new Error('capture threw out of captureMapPanel');
    };

    await expect(captureReportPanels(root)).rejects.toThrow('capture threw');
    expect(root.classList.contains(ZARR_VEIL_CLASS)).toBe(true);
  });

  it('map-key restored to its pre-call value after a successful export', async () => {
    const root = makeRoot();
    const key = root.querySelector<HTMLElement>('.map-key')!;
    key.style.display = 'grid';
    const result = await captureReportPanels(root, { readLegend: () => null });
    expect(result).not.toBeNull();
    expect(key.style.display).toBe('grid'); // restored, never left 'none'
  });

  it('map-key restored to its pre-call value even when a panel throw REFUSES the pair', async () => {
    const root = makeRoot();
    const key = root.querySelector<HTMLElement>('.map-key')!;
    key.style.display = 'inline';
    html2canvasMock
      .mockImplementationOnce(async () => fakeCanvas())
      .mockRejectedValueOnce(new Error('boom'));

    const result = await captureReportPanels(root, { readLegend: () => null });
    expect(result).toBeNull();
    expect(key.style.display).toBe('inline'); // restored despite the throw
  });

  it('readLegend is called EXACTLY ONCE, before either raster; not called for a null root', async () => {
    const readLegend = vi.fn(() => null);
    await captureReportPanels(makeRoot(), { readLegend });
    expect(readLegend).toHaveBeenCalledTimes(1);

    const readLegendNull = vi.fn(() => null);
    await captureReportPanels(null, { readLegend: readLegendNull });
    expect(readLegendNull).toHaveBeenCalledTimes(0);
  });

  it('return artefact shape: a successful pair yields left/right canvases, a scale, and the legend', async () => {
    const legend = { some: 'snapshot' } as never;
    const result = await captureReportPanels(makeRoot(), { readLegend: () => legend });
    expect(result).not.toBeNull();
    expect(result!.left).toBeDefined();
    expect(result!.right).toBeDefined();
    expect(typeof result!.scale).toBe('number');
    expect(result!.legend).toBe(legend);
  });
});
