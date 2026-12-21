// SPDX-License-Identifier: Apache-2.0

import { useLayoutEffect } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MAP_CHIP_ORDER } from './mapChips/mapChipOrder';
import { getHealth, getLocationDetail, getLocationPreflight, getVizCells, postVizEnsure, postVizClear, getVizClearOverlap } from '../api/endpoints';
import { syntheticJobId, syntheticResponse } from '../test/vizgridCellsFixture';
import { fetchMapsLoaderConfig } from '../lib/googleMaps';
import { setMapLayer, getActiveMapKeyTemplate, setActiveMapKeyTemplate } from '../lib/prefs';
import { probeTileFailure } from '../lib/basemapProbe';
import i18n from '../lib/i18n';
import { MAP_KEY_TEMPLATE_KIND, MAP_KEY_TEMPLATE_VERSION, type MapKeyTemplateFile } from '../lib/mapKeyTemplate';
import { addSavedMapKeyTemplateForTest } from '../test/mapConfigurationServer';
import { MapView, TILE_A, TILE_B, TILE_A_VIEWPORT, leafletMockState, overlayClickRef, selectBandOverride, postLoc } from './MapView.testSupport';

vi.mock('../lib/renderBands', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/renderBands')>();
  return {
    ...actual,
    selectBand: (zoom: number, bands: any[], currentBandId: number | null, hysteresisZoom: number) =>
      selectBandOverride.impl ? selectBandOverride.impl() : actual.selectBand(zoom, bands, currentBandId, hysteresisZoom),
  };
});

vi.mock('../lib/rleaflet', () => {
  const mapApi = {
    fitBounds: vi.fn(),
    getZoom: () => leafletMockState.zoom,
    getCenter: () => leafletMockState.center,
    getBounds: () => ({
      getSouth: () => leafletMockState.bounds.south,
      getWest: () => leafletMockState.bounds.west,
      getNorth: () => leafletMockState.bounds.north,
      getEast: () => leafletMockState.bounds.east,
    }),
    whenReady: (cb: () => void) => cb(),
  };

  return {
    MapContainer: ({ center, zoom, children }: any) => (
      <div data-testid="map-container" data-center={JSON.stringify(center)} data-zoom={String(zoom)}>{children}</div>
    ),
    TileLayer: ({ eventHandlers }: any) => {
      useLayoutEffect(() => {
        if (leafletMockState.autofireTileloadOnNextHandlerCommit) {
          leafletMockState.autofireTileloadOnNextHandlerCommit = false;
          eventHandlers?.tileload?.({ coords: TILE_A });
        }
        if (leafletMockState.autofireTileerrorCoordsOnNextHandlerCommit) {
          leafletMockState.autofireTileerrorCoordsOnNextHandlerCommit = false;
          eventHandlers?.tileerror?.({ coords: TILE_A });
        }
        if (leafletMockState.onNextHandlerCommit) {
          const callback = leafletMockState.onNextHandlerCommit;
          leafletMockState.onNextHandlerCommit = undefined;
          callback();
        }
      }, [eventHandlers]);

      return (
        <div data-testid="tile-layer">
          <button data-testid="fire-tileerror" onClick={() => eventHandlers?.tileerror?.()}>tileerror</button>
          <button data-testid="fire-tileerror-coords" onClick={() => eventHandlers?.tileerror?.({ coords: TILE_A })}>tileerror-with-coords</button>
          <button data-testid="fire-tileerror-coords-b" onClick={() => eventHandlers?.tileerror?.({ coords: TILE_B })}>tileerror-with-coords-b</button>
          <button data-testid="fire-tileload" onClick={() => eventHandlers?.tileload?.({ coords: TILE_A })}>tileload</button>
          <button data-testid="fire-tileload-b" onClick={() => eventHandlers?.tileload?.({ coords: TILE_B })}>tileload-b</button>
          <button data-testid="fire-tileload-noevent" onClick={() => eventHandlers?.tileload?.()}>tileload-noevent</button>
        </div>
      );
    },
    Marker: () => <div data-testid="marker" />,
    Circle: ({ center }: any) => <div data-testid="circle" data-center={JSON.stringify(center)} />,
    GeoJSON: () => <div data-testid="geojson" />,
    Pane: ({ name, style, children }: any) => (
      <div data-testid="pane" data-pane={name} data-zindex={style?.zIndex}>{children}</div>
    ),
    Rectangle: ({ bounds, pathOptions }: any) => (
      <div
        data-testid="rectangle"
        data-bounds={JSON.stringify(bounds)}
        className={pathOptions?.className}
        data-fill={pathOptions?.fillColor}
      />
    ),
    useMap: () => mapApi,
    useMapZoom: () => leafletMockState.zoom,
    useDevicePixelRatio: () => 1,
    useMapEvents: (handlers: { zoomend?: () => void; click?: (e: any) => void }) => {
      leafletMockState.handlers = handlers;
      if (typeof handlers?.click === 'function') {
        overlayClickRef.fn = handlers.click;
      }
      return mapApi;
    },
  };
});

vi.mock('leaflet', () => ({
  icon: vi.fn(() => ({})),
  canvas: vi.fn((options?: any) => ({ options: options ?? {} })),
  DomEvent: {
    on: vi.fn(),
    off: vi.fn(),
    stopPropagation: vi.fn(),
  },
}));

vi.mock('../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(async () => ({ configured: false, key: null, message: null })),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));

vi.mock('../lib/basemapProbe', () => ({
  probeTileFailure: vi.fn(async () => 'error'),
  tileUrlForCoords: vi.fn((template: string, coords: { z: number; x: number; y: number }) => template
    .replace('{z}', String(coords.z))
    .replace('{x}', String(coords.x))
    .replace('{y}', String(coords.y))),
}));

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(),
    getLocationDetail: vi.fn(),
    getLocationPreflight: vi.fn(),
    getVizCells: vi.fn(),
    // Every location mount drives `useVizgridMap` (ensure + cells) and `useVizClear` (clear + clear-overlap),
    // so the whole vizgrid endpoint set is stubbed here. A missing stub falls through to the real import and
    // the hook's outcome then depends on the environment (jsdom has no server), which is what makes a test
    // pass or hang for the wrong reason.
    postVizEnsure: vi.fn(),
    postVizClear: vi.fn(),
    getVizClearOverlap: vi.fn(),
    getPolygonsOverlay: vi.fn(),
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  overlayClickRef.fn = null;
  leafletMockState.zoom = 12;
  leafletMockState.bounds = TILE_A_VIEWPORT;
  leafletMockState.center = { lat: 0, lng: 0 };
  leafletMockState.handlers = {};
  leafletMockState.autofireTileloadOnNextHandlerCommit = false;
  leafletMockState.autofireTileerrorCoordsOnNextHandlerCommit = false;
  leafletMockState.onNextHandlerCommit = undefined;
  setMapLayer('osm');
  vi.mocked(fetchMapsLoaderConfig).mockResolvedValue({ configured: false, key: null, message: null } as any);
  vi.mocked(probeTileFailure).mockResolvedValue('error');
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
  vi.mocked(getLocationPreflight).mockResolvedValue({
    est_bytes: 1,
    budget_bytes: 10,
    state: 'within',
    cell_count: 2,
    n_datasets: 4,
  });
  vi.mocked(getLocationDetail).mockResolvedValue({
    location_id: 7,
    // The grid request's window is the geometry, so the fixture carries a real polygon rather than an empty one.
    geometry_geojson: {
      type: 'Polygon',
      coordinates: [[[-74.2, 4.5], [-74.0, 4.5], [-74.0, 4.7], [-74.2, 4.7], [-74.2, 4.5]]],
    },
  } as any);
  vi.mocked(getVizCells).mockResolvedValue(syntheticResponse({
    // A well-formed served answer (every required field present, decoded-layer array empty), so the hook
    // settles in 'ready' deterministically instead of on whatever an unstubbed path did.
    requested_factor: 8,
    served_factor: 8,
    job_state: 'ready',
    layers: [],
  }));
  vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('ready'), job_state: 'ready' });
  // The Clear pair is stubbed with well-formed answers as well: nothing in this file invokes it today, so a
  // missing stub would only bite a later test, and then as a real-import fallthrough rather than a clear failure.
  vi.mocked(getVizClearOverlap).mockResolvedValue({ lists: [] });
  vi.mocked(postVizClear).mockResolvedValue({
    body: { outcome: 'cleared', freed_bytes: 0, kept_cells: 0, kept_lists: [], rows_cleared: 0, files_removed: 0 },
    code: null,
    freed_bytes: 0,
    files_removed: 0,
    rows_cleared: 0,
    overlap: [],
    message: null,
  });
});

describe('mounted chip tablist + sheet host', () => {
  it('renders the offered chips across all FOUR zones on the MapView surface', () => {
    const { container } = render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);
    const mapContainer = container.querySelector('.map-container')!;
    const zones = Array.from(mapContainer.querySelectorAll('.map-chip-zone'));
    // Four zones render: Style and Configuration are in the bottom-right corner, so BR has members; TL holds
    // the working controls and TR holds only Basemap & comparison. BL renders with no sheet chips (it carries
    // the analysis-layers toggle, the resolution chip and the zoom chip, which are slots rather than sheet ids).
    expect(zones).toHaveLength(4);
    // zone mapping: TL=[layers,time,datasets,clear], TR=[basemap], BR=[style,config], BL=[] (slots only).
    // The grid store is the only map path, so every chip this surface offers renders: all seven.
    expect(Array.from(mapContainer.querySelectorAll('[role="tab"]'))).toHaveLength(7);
    // aria-owns tablist container present
    expect(mapContainer.querySelector('[role="tablist"]')).not.toBeNull();
  });

  it('every zone renders its chips in MAP_CHIP_ORDER, so arrow keys follow the eye', async () => {
    // The unit test proves the function sorts. This proves the render calls it. A correct helper that nothing
    // invokes is the same defect as no helper.
    const { container, unmount } = render(
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />,
    );
    await waitFor(() => expect(container.querySelector('.map-overlay')).toBeTruthy());

    const zones = Array.from(container.querySelectorAll('.map-chip-zone'));
    expect(zones.length, 'zones must render or the sweep below is vacuous').toBeGreaterThan(0);

    let chipsSeen = 0;
    for (const zone of zones) {
      // The sheet id is read out of the tab's own DOM id (chipTabId: `${uid}-chiptab-${sheet}`), which is the
      // attribute that already exists; inventing a data- attribute for a test to read would be an observer that
      // reports on itself.
      const ids = Array.from(zone.querySelectorAll('[role="tab"]'))
        .map((el) => (el.getAttribute('id') ?? '').split('-chiptab-')[1] ?? '')
        .filter(Boolean);
      chipsSeen += ids.length;
      const ranks = ids.map((id) => (MAP_CHIP_ORDER as readonly string[]).indexOf(id));
      expect(ranks.every((r) => r >= 0), `every rendered tab must be a known chip; got ${ids.join(',')}`)
        .toBe(true);
      expect(
        ranks,
        `${zone.className}: DOM order ${ids.join(' -> ')} must ascend through MAP_CHIP_ORDER, or arrow-key focus moves against the visual order`,
      ).toEqual([...ranks].sort((x, y) => x - y));
    }
    // Denominator: a selector that matched nothing would pass every loop above in silence. The grid store
    // is the only map path, so this surface offers every member of the order.
    expect(chipsSeen, 'the sweep must have actually seen every chip this surface offers')
      .toBe(MAP_CHIP_ORDER.length);

    // The concrete regression: the top-left block, which holds four chips, must read layers -> time ->
    // datasets -> clear, ascending through MAP_CHIP_ORDER, or arrow-key focus moves against the visual
    // order. The assertion reads the top-left block only, witnessing that block's whole four-chip membership
    // (the sweep above witnesses the full order).
    const tl = container.querySelector('.map-chip-zone--tl') as HTMLElement;
    const tlIds = Array.from(tl.querySelectorAll('[role="tab"]'))
      .map((el) => (el.getAttribute('id') ?? '').split('-chiptab-')[1] ?? '');
    expect(tlIds, 'the packed TL block must read layers -> time -> datasets -> clear, matching the traversal ring')
      .toEqual(['layers', 'time', 'datasets', 'clear']);
    unmount();
  });

  it('the standalone chip toggles the real zarrOn state (map veil)', async () => {
    const { container, unmount } = render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);
    // The map-view control is the standalone chip in the BL zone (the in-sheet toggle is removed). It drives
    // the same zarrOn boolean and the same setZarrVeil writer over the surface's own .map-container.
    const chip = container.querySelector<HTMLButtonElement>('.map-chip-zone--bl .zarr-master-chip');
    expect(chip, 'the standalone chip must be present on the location surface').not.toBeNull();
    const before = chip!.getAttribute('aria-pressed');
    fireEvent.click(chip!);
    const after = chip!.getAttribute('aria-pressed');
    expect(after).not.toBe(before);
    // The flip drives the real zarrOn state: the veil follows on the surface's own .map-container (OFF means
    // luc-zarr-veiled present).
    const mapContainer = container.querySelector('.map-container');
    expect(mapContainer!.classList.contains('luc-zarr-veiled')).toBe(after === 'false');
    unmount();
  });

  it('basemap/time sheets host their real controls; with no geometry the key sheets state the absence, never a blank panel', async () => {
    render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);
    const note = i18n.t('sheet.notPopulated', { ns: 'map' });
    // basemap sheet: the real selector is present (inside the sheet a single-option selector is still an
    // honest statement of the active basemap, not a broken panel).
    // A synchronous click, not the awaiting helper. This fixture's 'no geometry' premise holds only while the detail
    // fetch is pending; awaiting would let the geometry land and the Style sheet then host real content.
    fireEvent.click(screen.getByRole('tab', { name: i18n.t('chips.basemap', { ns: 'map' }) }));
    let panel = screen.getByRole('tabpanel');
    expect(panel.querySelector('.basemap-selector')).toBeTruthy();
    expect(within(panel).queryByText(note)).toBeNull();
    fireEvent.click(screen.getByTestId('sheet-close'));
    // time sheet: the real bar (and with it the nested LossYearRangeSelector).
    fireEvent.click(screen.getByRole('tab', { name: i18n.t('chips.time', { ns: 'map' }) }));
    panel = screen.getByRole('tabpanel');
    expect(panel.querySelector('.map-time-filter-bar')).toBeTruthy();
    expect(within(panel).queryByText(note)).toBeNull();
    fireEvent.click(screen.getByTestId('sheet-close'));
    // Style and config host the key's sections, portaled by MapLayers. This fixture mounts no geometry, so
    // there is no MapLayers and no key: both sheets must state that, never render blank.
    for (const chip of ['style', 'config'] as const) {
      fireEvent.click(screen.getByRole('tab', { name: i18n.t(`chips.${chip}`, { ns: 'map' }) }));
      panel = screen.getByRole('tabpanel');
      expect(within(panel).getByText(note), `${chip}: a sheet with nothing to host says so`).toBeTruthy();
      expect(within(panel).queryByText(i18n.t('sheet.configNotPopulated', { ns: 'map' }))).toBeNull();
      fireEvent.click(screen.getByTestId('sheet-close'));
    }
    // There is no View chip to activate. The Live-zoom chip opens and closes its own panel; that is
    // asserted once, in the live-zoom tests, rather than half-asserted in two places.
  });
});

// The Map Key is retired on the Location dialog; its sections live in the chips. Every absence below is
// asserted only after a positive control proves MapLayers is mounted: a key that is absent because
// nothing rendered would pass an absence check and prove nothing.
describe('Map Key retired on the Location dialog; Layers / Style / Configuration host its sections', () => {
  async function mounted(onClose: () => void = () => {}) {
    const utils = render(<MapView listId="demo" location={postLoc} isOpen onClose={onClose} lossYears={[2018]} />);
    // The pixel-window key rows appear once the map has asked the store, so the mount is settled on that
    // request rather than on the static shell.
    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    const open = async (chip: 'layers' | 'style' | 'config') => {
      fireEvent.click(screen.getByRole('tab', { name: i18n.t(`chips.${chip}`, { ns: 'map' }) }));
      const panel = screen.getByRole('tabpanel');
      await waitFor(() => expect(panel.querySelector(`.map-key-sheet--${chip}`), `${chip} section portaled`).toBeTruthy());
      return panel;
    };
    return { ...utils, open };
  }

  it('POSITIVE CONTROL then ABSENCE: the Layers sheet holds the key rows, and no floating .map-key exists anywhere', async () => {
    const { container, open } = await mounted();
    const panel = await open('layers');
    // Positive control: the rows are real (MapLayers is mounted and its state drives them).
    expect(within(panel).getByLabelText('Toggle SBTN pixel window')).toBeTruthy();
    expect(within(panel).getByLabelText(i18n.t('key.showPixelBoundaries', { ns: 'map' }))).toBeTruthy();
    // The retirement itself.
    expect(container.querySelector('.map-key'), 'the floating Map Key must not render on the Location dialog').toBeNull();
    expect(document.querySelector('.map-key'), 'nor anywhere the portal could have put it').toBeNull();
    // The chip is renamed: the key is no longer part of its name.
    expect(i18n.t('chips.layers', { ns: 'map' })).toBe('Layers');
  });

  it('Style hosts the boundary/halo controls and NO confidence subkey with the grid on; Configuration hosts the saved-template bar', async () => {
    const { open } = await mounted();
    const style = await open('style');
    // With the grid on, the confidence rows render under the Alerts layer row in the Layers sheet, so the
    // Style sheet drops the hue & confidence subkey and keeps its own controls. The positive half the test's
    // name promises: Style really does host the boundary and halo control groups, so the absences below are
    // not a vanished key.
    expect(within(style).getByRole('group', { name: i18n.t('key.style.boundaryTitle', { ns: 'map' }) })).toBeTruthy();
    expect(within(style).getByRole('group', { name: i18n.t('key.style.haloTitle', { ns: 'map' }) })).toBeTruthy();
    expect(style.querySelector('.map-key-subkey')).toBeNull();
    expect(style.querySelector('.map-key-subkey-toggle'), 'no second disclosure inside a sheet').toBeNull();
    fireEvent.click(screen.getByTestId('sheet-close'));
    const config = await open('config');
    expect(within(config).getByText(i18n.t('key.template.title', { ns: 'map' }))).toBeTruthy();
  });

  it('POSITIVE CONTROL: the Alerts confidence rows render UNDER the Alerts row in the Layers sheet, and never in Style', async () => {
    // The Style absence above proves nothing on its own: a key that vanished entirely would pass it. This is
    // the positive control at the real MapView mount: the same node the floating key rendered, now under
    // the Alerts row.
    const { open } = await mounted();
    const layers = await open('layers');
    const block = layers.querySelector('.map-key-alerts-rows') as HTMLElement | null;
    expect(block, 'the Alerts confidence block must render in the Layers sheet with the grid on').not.toBeNull();
    expect(block!.previousElementSibling?.classList.contains('map-key-row'), 'DIRECTLY under the Alerts layer row')
      .toBe(true);
    expect(layers.querySelectorAll('.map-key-confidence-row').length, 'the tier rows are real rows').toBeGreaterThan(0);
    // The negative half, at the same mount: Style holds none of it.
    fireEvent.click(screen.getByTestId('sheet-close'));
    const style = await open('style');
    expect(style.querySelector('.map-key-alerts-rows')).toBeNull();
    expect(style.querySelectorAll('.map-key-confidence-row')).toHaveLength(0);
  });

  it('a toggle inside the Layers sheet does NOT close the sheet (rapid comparison stays one tap)', async () => {
    const { open } = await mounted();
    const panel = await open('layers');
    fireEvent.click(within(panel).getByLabelText('Toggle SBTN pixel window'));
    fireEvent.click(within(panel).getByLabelText('Toggle SBTN pixel window'));
    expect(screen.queryByRole('tabpanel'), 'the sheet must survive its own toggles').toBeTruthy();
  });

  it('ONE BL PANEL AT A TIME: opening Live zoom closes the sheet, and opening a sheet closes Live zoom', async () => {
    const { container, open } = await mounted();
    await open('layers');
    const chip = container.querySelector<HTMLButtonElement>('.map-live-zoom-chip');
    expect(chip, 'the Live-zoom chip must exist or this limb proves nothing').not.toBeNull();
    fireEvent.click(chip!);
    await waitFor(() => expect(container.querySelector('.map-live-zoom-panel')).toBeTruthy());
    expect(screen.queryByRole('tabpanel'), 'opening the live-zoom panel closes the sheet').toBeNull();
    await open('style');
    expect(container.querySelector('.map-live-zoom-panel'), 'opening a sheet closes the live-zoom panel').toBeNull();
    expect(chip!.getAttribute('aria-expanded')).toBe('false');
  });

  it('ESCAPE closes the open sheet; a handler that already prevented default keeps its Escape', async () => {
    const { open } = await mounted();
    await open('layers');
    const prevented = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    prevented.preventDefault();
    window.dispatchEvent(prevented);
    expect(screen.queryByRole('tabpanel'), 'a prevented Escape belongs to whoever prevented it').toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('tabpanel')).toBeNull());
  });

  it('the map overlay takes focus on open; ESCAPE with a sheet open closes the sheet only, the next one the overlay', async () => {
    const onClose = vi.fn();
    const { open, container } = await mounted(onClose);
    expect(container.querySelector('.map-overlay')!.contains(document.activeElement)).toBe(true);
    await open('layers');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('tabpanel')).toBeNull());
    await new Promise((r) => setTimeout(r, 5));
    expect(onClose, 'the press that closed the sheet does not also close the overlay').not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});

describe('the Configuration chip', () => {
  const templatePayload = (name: string): MapKeyTemplateFile => ({
    kind: MAP_KEY_TEMPLATE_KIND,
    version: MAP_KEY_TEMPLATE_VERSION,
    name,
    savedAt: '2026-10-01T00:00:00.000Z',
    visible: { parcels: true },
    opacity: { 'pixel-jrc': 0.5 },
    showPixelBoundaries: false,
    color: { parcels: '#c6ec6a' },
  });

  const configTab = (): HTMLButtonElement =>
    screen.getByRole('tab', { name: new RegExp(`^${i18n.t('chips.config', { ns: 'map' })}`) }) as HTMLButtonElement;

  /**
   * The chip's one composed accessible name: the bare name when no configuration is in use, else name · detail.
   */
  const configLabel = (detail?: string): string => detail != null
    ? i18n.t('chips.withDetail', {
        ns: 'map',
        name: i18n.t('chips.config', { ns: 'map' }),
        detail,
      })
    : i18n.t('chips.config', { ns: 'map' });

  it('reads "Configuration · <name>" after applying a saved configuration and after loading a .mpky file, at once and in the sheet title; bare with none or an unknown name', async () => {
    localStorage.clear();
    addSavedMapKeyTemplateForTest({ name: 'farm.mpky', payload: templatePayload('farm') });

    const view = render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);
    try {
      // (a) Nothing in use: the bare chip name, and the save and load controls are present.
      await waitFor(() => expect(configTab()).toBeTruthy());
      expect(configTab().getAttribute('aria-label')).toBe(configLabel());

      fireEvent.click(configTab());
      const panel = screen.getByRole('tabpanel');
      await waitFor(() => expect(within(panel).getByText(i18n.t('key.template.title', { ns: 'map' }))).toBeTruthy());
      expect(panel.querySelector('.map-key-template-save-new'), 'the Save control is reachable').toBeTruthy();
      expect(panel.querySelector('.map-key-template-load'), 'the Add control is reachable').toBeTruthy();

      // (b) Applying a saved configuration updates the chip AT ONCE — no reopen, no remount. Picking a row only
      // selects; the one "Use" button applies.
      fireEvent.click(within(panel).getByRole('radio', { name: /farm\.mpky/ }));
      const apply = within(panel).getByRole('button', { name: i18n.t('key.template.apply', { ns: 'map' }) });
      fireEvent.click(apply);
      await waitFor(() => expect(configTab().getAttribute('aria-label')).toBe(configLabel('farm.mpky')));
      // The same detail is on the sheet's own title.
      await waitFor(() => expect(panel.querySelector('.sheet-host__title-detail')?.textContent).toBe('farm.mpky'));

      // (c) An active pointer naming a configuration the registry no longer holds reads BARE: the chip never
      // asserts a configuration that is not there.
      setActiveMapKeyTemplate({ name: 'gone.mpky' });
      await waitFor(() => expect(configTab().getAttribute('aria-label')).toBe(configLabel()));

      // (d) Loading a .mpky file updates it too, through the same pointer.
      const file = new File([JSON.stringify(templatePayload('imported'))], 'imported.mpky', { type: 'application/json' });
      const fileInput = panel.querySelector('.map-key-template-file-input') as HTMLInputElement;
      fireEvent.change(fileInput, { target: { files: [file] } });
      await waitFor(() => expect(configTab().getAttribute('aria-label')).toBe(configLabel('imported.mpky')));
      expect(getActiveMapKeyTemplate()?.name).toBe('imported.mpky');
    } finally {
      view.unmount();
    }
  });
});
