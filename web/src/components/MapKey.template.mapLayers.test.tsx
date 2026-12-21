// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import i18n from '../lib/i18n';
import MapLayers from './MapLayers';
import { MAP_KEY_TEMPLATE_KIND } from '../lib/mapKeyTemplate';
import { saveAsNewButton, addButton, loadFile, toggleName, sliderName } from './MapKey.template.testSupport';

// rleaflet mock, same surface as MapLayers.test.tsx.
vi.mock('../lib/rleaflet', () => ({
  useMapZoom: () => null,
  useDevicePixelRatio: () => 1,
  Pane: ({ name, style, children }: any) => (
    <div data-testid="pane" data-pane={name} data-zindex={style?.zIndex}>
      {children}
    </div>
  ),
  GeoJSON: ({ style, pathOptions, className, renderer }: any) => {
    const resolvedStyle = style ?? pathOptions;
    const styleClassName = resolvedStyle?.className ?? className;
    const role = styleClassName?.includes('map-selection-halo')
      ? 'selection'
      : styleClassName?.includes('map-aoi-boundary')
        ? 'aoi-boundary'
        : 'geojson';
    return (
      <div
        data-testid="map-el"
        data-role={role}
        data-style={JSON.stringify(resolvedStyle)}
        data-has-renderer={renderer ? 'yes' : 'no'}
      />
    );
  },
  Circle: () => <div data-testid="map-el" data-role="alert-circle" />,
  Rectangle: ({ pathOptions }: any) => (
    <div
      data-testid="rectangle"
      data-stroke={String(pathOptions?.stroke)}
      data-opacity={String(pathOptions?.opacity)}
      data-fill-opacity={String(pathOptions?.fillOpacity)}
    />
  ),
}));

describe('MapKey template load via MapLayers (live application)', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  const snapshotState = (container: HTMLElement): string => {
    const parts: string[] = [];
    for (const box of Array.from(container.querySelectorAll('.map-key-toggle')) as HTMLInputElement[]) {
      parts.push(`${box.getAttribute('aria-label')}=${box.checked}`);
    }
    for (const slider of Array.from(container.querySelectorAll('.map-key-opacity')) as HTMLInputElement[]) {
      parts.push(`${slider.getAttribute('aria-label')}=${slider.value}`);
    }
    return parts.sort().join('|');
  };

  // One decoded coarse cell, POSITIVE on both layers: the paint plan's smallest non-empty input.
  const COARSE_POSITIVE_CHUNK = {
    factor: 8, R: 0, C: 0, row0: 0, col0: 0, h: 1, w: 1,
    state: Uint8Array.from([3]),
    highest: Uint8Array.from([0]),
    coverage: Uint8Array.from([100]),
    known: Uint8Array.from([1]),
    drawn: Uint8Array.from([3]),
  };

  const renderLayers = () =>
    render(
      <MapLayers
        surface="location"
        parityState="alerts_validated"
        geometry={{ type: 'Polygon', coordinates: [] }}
        // The grid store is the only map path, so the key's pixel-window rows (which this suite's
        // template patches address) are offered exactly when the grid prop is present. The one coarse
        // positive cell is what makes the paint plan non-empty, so the boundary-stroke check has
        // something to read.
        vizgrid={{ factor: 8, chunks: { jrc: [COARSE_POSITIVE_CHUNK], sbtn: [COARSE_POSITIVE_CHUNK] } }}
      />,
    );

  const boundaryBox = () =>
    screen.getByRole('checkbox', { name: i18n.t('key.showPixelBoundaries', { ns: 'map' }) }) as HTMLInputElement;

  it('the bar renders as the last child of .map-key-body inside MapLayers', () => {
    const { container } = renderLayers();
    const body = container.querySelector('.map-key-body');
    const children = Array.from(body!.children);
    expect(children[children.length - 1].classList.contains('map-key-template-row')).toBe(true);
    expect(saveAsNewButton()).toBeTruthy();
    expect(addButton()).toBeTruthy();
  });

  it('the load path admits ANY filename (positive control)', async () => {
    const { container } = renderLayers();
    const validJson = JSON.stringify({
      kind: MAP_KEY_TEMPLATE_KIND,
      version: 1,
      name: 'mapkey_0001',
      savedAt: '2026-08-23T21:14:07.000Z',
      visible: { 'pixel-jrc': false },
      opacity: {},
      showPixelBoundaries: true,
    });

    // A valid-content template presented under a non-.mpky name, and again with
    // no extension, loads successfully with no error. This is what converts
    // "there is no filename gate" from an observation into an executed
    // assertion: a future filename check on the load path turns this RED.
    for (const name of ['arbitrary-name.txt', 'no-extension']) {
      await loadFile(container, validJson, name);
      await waitFor(() => {
        expect(boundaryBox().checked).toBe(true);
      });
      expect(screen.queryByRole('alert')).toBeNull();
      // Reset for the next variant.
      await loadFile(
        container,
        JSON.stringify({ ...JSON.parse(validJson), showPixelBoundaries: false }),
        name,
      );
      // Different settings under a name already in the folder: the panel asks before replacing the file.
      fireEvent.click(await screen.findByRole('button', { name: i18n.t('key.template.replace', { ns: 'map' }) }));
      await waitFor(() => {
        expect(boundaryBox().checked).toBe(false);
      });
      expect(screen.queryByRole('alert')).toBeNull();
    }
  });

  it('LEGACY CONTROL: a legacy .cfg-named template file imports successfully and applies its patch', async () => {
    const { container } = renderLayers();
    const before = snapshotState(container);

    // A file carrying a VALID template under the legacy `.cfg` name MUST still
    // import (the picker `accept` is a hint, not a gate; the load path is
    // filename-blind). This is the control that proves "accepts both" — every
    // file already saved on a user's disk as `.cfg` keeps working, and does
    // not silently orphan.
    await loadFile(
      container,
      JSON.stringify({
        kind: MAP_KEY_TEMPLATE_KIND,
        version: 1,
        name: 'mapkey_0001',
        savedAt: '2026-08-23T21:14:07.000Z',
        visible: { 'pixel-jrc': false, 'pixel-sbtn': true },
        opacity: { 'pixel-sbtn': 0.3 },
        showPixelBoundaries: true,
      }),
      'mapkey_0001.cfg',
    );

    // The patch is APPLIED (asserted, not incidental): boundaries flip on and
    // the loaded visibility reaches the live toggles.
    await waitFor(() => {
      expect(boundaryBox().checked).toBe(true);
    });
    expect((screen.getByRole('checkbox', { name: toggleName('layer.pixelSbtn') }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('checkbox', { name: toggleName('layer.pixelJrc') }) as HTMLInputElement).checked).toBe(false);
    // No rejection surfaced.
    expect(screen.queryByRole('alert')).toBeNull();
    // The legacy file changed live state (positive control on the import).
    expect(snapshotState(container)).not.toBe(before);
  });

  it('loading a valid template applies visibility, opacity and boundaries to the live map', async () => {
    const { container } = renderLayers();

    await loadFile(
      container,
      JSON.stringify({
        kind: MAP_KEY_TEMPLATE_KIND,
        version: 1,
        name: 'mapkey_0001',
        savedAt: '2026-08-23T21:14:07.000Z',
        visible: { 'pixel-jrc': false, 'pixel-sbtn': true, 'pixel-alerts': false, 'pixel-tcl': false, parcels: false },
        opacity: { 'pixel-jrc': 0.55, 'pixel-sbtn': 0.25, 'pixel-alerts': 0.8, 'pixel-tcl': 0.4 },
        showPixelBoundaries: true,
      }),
    );

    await waitFor(() => {
      expect((screen.getByRole('checkbox', { name: toggleName('layer.pixelJrc') }) as HTMLInputElement).checked).toBe(false);
    });

    expect((screen.getByRole('checkbox', { name: toggleName('layer.pixelJrc') }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole('checkbox', { name: toggleName('layer.pixelSbtn') }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('checkbox', { name: toggleName('layer.parcels') }) as HTMLInputElement).checked).toBe(false);

    expect((screen.getByRole('slider', { name: sliderName('layer.pixelJrc') }) as HTMLInputElement).value).toBe('55');
    expect((screen.getByRole('slider', { name: sliderName('layer.pixelSbtn') }) as HTMLInputElement).value).toBe('25');

    expect(boundaryBox().checked).toBe(true);
    // The grid paint plan emits a fill-only rectangle per positive layer plus the boundary-stroked
    // cell, so the property the template's `showPixelBoundaries` controls is that a stroked cell is
    // painted at all.
    const rects = screen.getAllByTestId('rectangle');
    expect(rects.length).toBeGreaterThan(0);
    expect(rects.some((rect) => rect.getAttribute('data-stroke') === 'true'), 'a boundary-stroked cell must be painted').toBe(true);
  });

  it('loaded opacity and boundaries persist to localStorage like manual edits', async () => {
    const { container } = renderLayers();

    await loadFile(
      container,
      JSON.stringify({
        kind: MAP_KEY_TEMPLATE_KIND,
        version: 1,
        name: 'mapkey_0001',
        savedAt: '2026-08-23T21:14:07.000Z',
        visible: {},
        opacity: { 'pixel-sbtn': 0.3 },
        showPixelBoundaries: true,
      }),
    );

    await waitFor(() => {
      const persistedOpacities = JSON.parse(localStorage.getItem('lucanalytics.layerOpacity') ?? '{}');
      expect(persistedOpacities['pixel-sbtn']).toBe(0.3);
      expect(localStorage.getItem('lucanalytics.showPixelBoundaries')).toBe('true');
    });
  });

  it.each([
    ['not JSON', '{oops'],
    ['wrong kind', JSON.stringify({ kind: 'nope', version: 1, visible: {}, opacity: {}, showPixelBoundaries: false })],
    ['version 2', JSON.stringify({ kind: MAP_KEY_TEMPLATE_KIND, version: 2, visible: {}, opacity: {}, showPixelBoundaries: false })],
    ['opacity 1.7', JSON.stringify({ kind: MAP_KEY_TEMPLATE_KIND, version: 1, visible: {}, opacity: { 'pixel-jrc': 1.7 }, showPixelBoundaries: false })],
    ['opacity "x"', JSON.stringify({ kind: MAP_KEY_TEMPLATE_KIND, version: 1, visible: {}, opacity: { 'pixel-jrc': 'x' }, showPixelBoundaries: false })],
    ['visible non-boolean', JSON.stringify({ kind: MAP_KEY_TEMPLATE_KIND, version: 1, visible: { 'pixel-jrc': 'yes' }, opacity: {}, showPixelBoundaries: false })],
  ])('loading a malformed file (%s) applies nothing and shows an inline error', async (_label, json) => {
    const { container } = renderLayers();
    const before = snapshotState(container);

    await loadFile(container, json);

    // The inline error renders — the rejection is not silently absorbed.
    const alert = await screen.findByRole('alert');
    expect(alert).toBeTruthy();
    expect(alert.textContent?.trim().length).toBeGreaterThan(0);

    // State is byte-identical to pre-load: nothing was applied.
    expect(snapshotState(container)).toBe(before);
    expect(boundaryBox().checked).toBe(false);
  });

  it('a template referencing an unknown layer applies known ids and ignores the unknown one without error', async () => {
    const { container } = renderLayers();
    const before = snapshotState(container);
    const toggleCountBefore = container.querySelectorAll('.map-key-toggle').length;
    const sbtnBefore = (screen.getByRole('checkbox', { name: toggleName('layer.pixelSbtn') }) as HTMLInputElement).checked;

    await loadFile(
      container,
      JSON.stringify({
        kind: MAP_KEY_TEMPLATE_KIND,
        version: 1,
        name: 'mapkey_0001',
        savedAt: '2026-08-23T21:14:07.000Z',
        visible: { 'pixel-sbtn': !sbtnBefore, 'ghost-layer': false },
        opacity: {},
        showPixelBoundaries: true,
      }),
    );

    await waitFor(() => {
      expect((screen.getByRole('checkbox', { name: toggleName('layer.pixelSbtn') }) as HTMLInputElement).checked).toBe(!sbtnBefore);
    });

    // Unknown id ignored: no extra toggle appeared, and no error is shown.
    expect(container.querySelectorAll('.map-key-toggle').length).toBe(toggleCountBefore);
    expect(screen.queryByRole('alert')).toBeNull();
    // The rest of the live state is untouched (only sbtn + boundaries changed).
    const after = snapshotState(container).split('|');
    const beforeParts = before.split('|');
    expect(after).not.toEqual(beforeParts); // boundaries row isn't in the toggle/slider snapshot; sbtn changed
  });

  it('a template omitting a live layer id leaves that layer unchanged', async () => {
    const { container } = renderLayers();
    const tclBefore = (screen.getByRole('checkbox', { name: toggleName('layer.pixelTcl') }) as HTMLInputElement).checked;
    const jrcSliderBefore = (screen.getByRole('slider', { name: sliderName('layer.pixelJrc') }) as HTMLInputElement).value;

    await loadFile(
      container,
      JSON.stringify({
        kind: MAP_KEY_TEMPLATE_KIND,
        version: 1,
        name: 'mapkey_0001',
        savedAt: '2026-08-23T21:14:07.000Z',
        // Only sbtn visible present; tcl and jrc opacity absent -> keep current.
        visible: { 'pixel-sbtn': !tclBefore },
        opacity: { 'pixel-sbtn': 0.3 },
        showPixelBoundaries: false,
      }),
    );

    await waitFor(() => {
      expect((screen.getByRole('slider', { name: sliderName('layer.pixelSbtn') }) as HTMLInputElement).value).toBe('30');
    });

    expect((screen.getByRole('checkbox', { name: toggleName('layer.pixelTcl') }) as HTMLInputElement).checked).toBe(tclBefore);
    expect((screen.getByRole('slider', { name: sliderName('layer.pixelJrc') }) as HTMLInputElement).value).toBe(jrcSliderBefore);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
