// SPDX-License-Identifier: Apache-2.0
//
// The loss years a saved configuration set, and the panel saying so.
//
// Operator report (2026-10-30 14:03 PT): only the alert dates were labelled "(from mapkey_0001.mpky)" although a
// configuration saves the selected years too (`serializeTemplateFile` writes `lossYears`). The years now mirror the
// alert-range pattern exactly: the panel names the configuration while its years are on screen, offers "Use list
// default" to get back to the list's own set WITHOUT touching the saved configuration, and a hand-picked year set
// drops the label. The collapsed summary tags the years part " · config" on the same condition.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  getHealth, getLocationDetail, getLocationPreflight, getVizCells, postVizEnsure, postVizClear, getVizClearOverlap,
} from '../api/endpoints';
import { syntheticJobId, syntheticResponse } from '../test/vizgridCellsFixture';
import { fetchMapsLoaderConfig } from '../lib/googleMaps';
import { probeTileFailure } from '../lib/basemapProbe';
import i18n from '../lib/i18n';
import MapTimeFilterBar from './MapTimeFilterBar';
import { resolveTemporalSeed } from './MapView.hooks';
import { getActiveMapKeyTemplate, setActiveMapKeyTemplate, setMapLayer } from '../lib/prefs';
import { setLossYears } from '../lib/lossConfig';
import { MapView, TILE_A_VIEWPORT, leafletMockState, postLoc } from './MapView.testSupport';

// AC-2 clicks the reset control the MAP wires up, so it mounts the real MapView; the mocks below are the ones a
// location-surface mount needs (no network, no Leaflet, a settled preflight and a served grid answer).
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

vi.mock('../lib/rleaflet', () => ({
  MapContainer: ({ children }: any) => <div data-testid="map-container">{children}</div>,
  TileLayer: () => <div data-testid="tile-layer" />,
  Marker: () => <div data-testid="marker" />,
  Circle: () => <div data-testid="circle" />,
  GeoJSON: () => <div data-testid="geojson" />,
  Pane: ({ children }: any) => <div data-testid="pane">{children}</div>,
  Rectangle: () => <div data-testid="rectangle" />,
  useMap: () => mapApi,
  useMapZoom: () => leafletMockState.zoom,
  useDevicePixelRatio: () => 1,
  useMapEvents: () => mapApi,
}));

vi.mock('leaflet', () => ({
  icon: vi.fn(() => ({})),
  canvas: vi.fn((options?: any) => ({ options: options ?? {} })),
  DomEvent: { on: vi.fn(), off: vi.fn(), stopPropagation: vi.fn() },
}));

vi.mock('../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(async () => ({ configured: false, key: null, message: null })),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));

vi.mock('../lib/basemapProbe', () => ({
  probeTileFailure: vi.fn(async () => 'error'),
  tileUrlForCoords: vi.fn((template: string) => template),
}));

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(),
    getLocationDetail: vi.fn(),
    getLocationPreflight: vi.fn(),
    getVizCells: vi.fn(),
    postVizEnsure: vi.fn(),
    postVizClear: vi.fn(),
    getVizClearOverlap: vi.fn(),
    getPolygonsOverlay: vi.fn(),
  };
});

const LIST_YEARS = [2019, 2020, 2021];
const CONFIG_YEARS = [2022, 2023];
const CONFIG = 'mapkey_0001.mpky';

const yearsLabel = (name: string) => i18n.t('filters.lossYearsFrom', { ns: 'map', name });
const plainYearsLabel = () => i18n.t('filters.lossYears', { ns: 'map' });
const resetButton = () => document.querySelector<HTMLButtonElement>('.map-time-filter-years-default');
const yearsResetByRole = () => screen.queryByRole('button', { name: i18n.t('chip.useListDefaultYearsAria', { ns: 'map' }) });

/** The panel as the map renders it, from a seed — one place, so the props cannot drift between the cases. */
function renderPanel(
  seed: ReturnType<typeof resolveTemporalSeed>,
  onUseListDefaultYears: () => void = () => {},
) {
  return render(
    <MapTimeFilterBar
      lossYears={seed.effectiveSeedYears}
      onLossYearsChange={() => {}}
      lossYearsSourceName={seed.seedYearsFromConfig}
      onUseListDefaultYears={onUseListDefaultYears}
      alertsWindow={null}
      alertRange={seed.effectiveSeedRange}
      onAlertRangeChange={() => {}}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  // The year pool the selector offers, so a contiguous set reads as a range in the summary.
  setLossYears([2018, 2019, 2020, 2021, 2022, 2023]);
  // A MapView mount needs a settled preflight (a `beyond` one hides the panel), a served grid answer and no network.
  leafletMockState.zoom = 12;
  leafletMockState.bounds = TILE_A_VIEWPORT;
  leafletMockState.center = { lat: 0, lng: 0 };
  leafletMockState.handlers = {};
  setMapLayer('osm');
  vi.mocked(fetchMapsLoaderConfig).mockResolvedValue({ configured: false, key: null, message: null } as any);
  vi.mocked(probeTileFailure).mockResolvedValue('error');
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
  vi.mocked(getLocationPreflight).mockResolvedValue({
    est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 2, n_datasets: 4,
  } as any);
  vi.mocked(getLocationDetail).mockResolvedValue({
    location_id: postLoc.location_id,
    geometry_geojson: {
      type: 'Polygon',
      coordinates: [[[-74.2, 4.5], [-74.0, 4.5], [-74.0, 4.7], [-74.2, 4.7], [-74.2, 4.5]]],
    },
  } as any);
  vi.mocked(getVizCells).mockResolvedValue(syntheticResponse({
    requested_factor: 8, served_factor: 8, job_state: 'ready', layers: [],
  }) as any);
  vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('ready'), job_state: 'ready' } as any);
  vi.mocked(getVizClearOverlap).mockResolvedValue({ lists: [] } as any);
  vi.mocked(postVizClear).mockResolvedValue({
    body: { outcome: 'cleared', freed_bytes: 0, kept_cells: 0, kept_lists: [], rows_cleared: 0, files_removed: 0 },
    code: null, freed_bytes: 0, files_removed: 0, rows_cleared: 0, overlap: [], message: null,
  } as any);
});

describe('the loss years and their source', () => {
  it('AC-1 a configuration carrying lossYears is named in the group label, with a way back to the list default', () => {
    setActiveMapKeyTemplate({ name: CONFIG, lossYears: CONFIG_YEARS });

    const seed = resolveTemporalSeed(LIST_YEARS, null, null);
    expect(seed.effectiveSeedYears).toEqual(CONFIG_YEARS);
    expect(seed.seedYearsFromConfig).toBe(CONFIG);

    renderPanel(seed);

    expect(screen.getByText(yearsLabel(CONFIG))).toBeTruthy();
    expect(screen.queryByText(plainYearsLabel()), 'the unqualified label must not also render').toBeNull();
    const reset = resetButton();
    expect(reset, 'the way back to the list default is offered').not.toBeNull();
    expect(reset!.textContent).toBe(i18n.t('chip.useListDefault', { ns: 'map' }));
    // The visible words are shared with the alerts control, so the accessible name is the years' own.
    expect(reset!.getAttribute('aria-label')).toBe(i18n.t('chip.useListDefaultYearsAria', { ns: 'map' }));
    expect(reset!.getAttribute('title')).toBe(i18n.t('chip.useListDefaultYearsTitle', { ns: 'map' }));
  });

  it('AC-2 "Use list default" hands back the list\'s own years and the label drops with the flag', () => {
    // The list's own seed: no configuration carrying years, so `resolveTemporalSeed` falls back to the prop.
    const listSeed = resolveTemporalSeed(LIST_YEARS, null, null);
    expect(listSeed.effectiveSeedYears).toEqual(LIST_YEARS);
    expect(listSeed.seedYearsFromConfig).toBeNull();

    setActiveMapKeyTemplate({ name: CONFIG, lossYears: CONFIG_YEARS });
    const configRecord = getActiveMapKeyTemplate();

    // The REAL wiring: the map holds the state and supplies the handler, so this is the control an operator clicks
    // — not a stub handler with the resulting state written by hand.
    const { container } = render(
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} lossYears={LIST_YEARS} />,
    );
    fireEvent.click(screen.getByRole('tab', { name: i18n.t('chips.time', { ns: 'map' }) }));
    expect(screen.getByText(yearsLabel(CONFIG)), 'the configuration\'s years are on screen first').toBeTruthy();

    fireEvent.click(yearsResetByRole()!);

    // The list's years are restored and the label is dropped.
    expect(screen.queryByText(yearsLabel(CONFIG))).toBeNull();
    expect(screen.getByText(plainYearsLabel())).toBeTruthy();
    expect(yearsResetByRole(), 'the way back is no longer offered').toBeNull();
    // The years on screen really are the list's own set, not the configuration's.
    fireEvent.click(screen.getByRole('button', { name: i18n.t('filters.collapse', { ns: 'map' }) }));
    expect(container.querySelector('.map-time-filter-summary')?.textContent).toContain('Loss years 2019–2021');
    // The saved configuration is untouched: still active, still carrying its own years.
    expect(getActiveMapKeyTemplate()).toEqual(configRecord);
    expect(getActiveMapKeyTemplate()?.lossYears).toEqual(CONFIG_YEARS);
  });

  it('AC-7 the years reset and the alert-dates reset are two buttons with two accessible names', () => {
    // Both dimensions come from one configuration, so both reset controls are on screen at once.
    setActiveMapKeyTemplate({
      name: CONFIG, lossYears: CONFIG_YEARS, alertRange: { start: '2022-01-01', end: '2022-12-31' },
    });
    const seed = resolveTemporalSeed(LIST_YEARS, { start: '2021-01-01', end: '2021-12-31' }, null);

    render(
      <MapTimeFilterBar
        lossYears={seed.effectiveSeedYears}
        onLossYearsChange={() => {}}
        lossYearsSourceName={seed.seedYearsFromConfig}
        onUseListDefaultYears={() => {}}
        alertsWindow={null}
        alertRange={seed.effectiveSeedRange}
        onAlertRangeChange={() => {}}
        alertRangeSourceName={seed.seedRangeFromConfig}
        onUseListDefault={() => {}}
      />,
    );

    const yearsAria = i18n.t('chip.useListDefaultYearsAria', { ns: 'map' });
    const alertsAria = i18n.t('chip.useListDefaultAlertsAria', { ns: 'map' });
    expect(yearsAria).not.toBe(alertsAria);
    // Each control answers to its own name, and only to it: no button answers to the shared visible words alone.
    expect(screen.getByRole('button', { name: yearsAria })).toBeTruthy();
    expect(screen.getByRole('button', { name: alertsAria })).toBeTruthy();
    expect(screen.queryByRole('button', { name: i18n.t('chip.useListDefault', { ns: 'map' }) })).toBeNull();
    // The visible text is unchanged: the operator still reads "Use list default" on both.
    expect(document.querySelector('.map-time-filter-years-default')?.textContent)
      .toBe(i18n.t('chip.useListDefault', { ns: 'map' }));
  });

  it('AC-3 a hand-picked year set drops the label', () => {
    setActiveMapKeyTemplate({ name: CONFIG, lossYears: CONFIG_YEARS });
    const seed = resolveTemporalSeed(LIST_YEARS, null, null);

    const { rerender } = renderPanel(seed);
    expect(screen.getByText(yearsLabel(CONFIG))).toBeTruthy();

    // The user picks years by hand: the map clears the flag, so the panel is handed no source name.
    rerender(
      <MapTimeFilterBar
        lossYears={[2019, 2020]}
        onLossYearsChange={() => {}}
        lossYearsSourceName={null}
        onUseListDefaultYears={() => {}}
        alertsWindow={null}
        alertRange={seed.effectiveSeedRange}
        onAlertRangeChange={() => {}}
      />,
    );
    expect(screen.queryByText(yearsLabel(CONFIG))).toBeNull();
    expect(screen.getByText(plainYearsLabel())).toBeTruthy();
    expect(resetButton()).toBeNull();
  });

  it('AC-4 a configuration WITHOUT lossYears claims no source for the years', () => {
    // The record is active and carries a range, but says nothing about years.
    setActiveMapKeyTemplate({ name: CONFIG, alertRange: { start: '2026-03-01', end: '2026-04-30' } });

    const seed = resolveTemporalSeed(LIST_YEARS, null, null);
    expect(seed.effectiveSeedYears).toEqual(LIST_YEARS);
    expect(seed.seedYearsFromConfig).toBeNull();

    renderPanel(seed);
    expect(screen.queryByText(yearsLabel(CONFIG))).toBeNull();
    expect(screen.getByText(plainYearsLabel())).toBeTruthy();
    expect(resetButton()).toBeNull();
  });

  it('AC-5 the collapsed summary tags the years part " · config" only when its years come from a configuration', () => {
    const configTag = ` · ${i18n.t('filters.configTag', { ns: 'map' })}`;
    const { container, rerender } = render(
      <MapTimeFilterBar
        lossYears={CONFIG_YEARS}
        onLossYearsChange={() => {}}
        lossYearsSourceName={CONFIG}
        onUseListDefaultYears={() => {}}
        alertsWindow={null}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: i18n.t('filters.collapse', { ns: 'map' }) }));
    const parts = () => Array.from(container.querySelectorAll('.map-time-filter-summary > span'));

    // Years from the configuration, alerts not: only the years part carries the tag.
    expect(parts()[0].textContent).toContain(configTag);
    expect(parts()[1].textContent).not.toContain(configTag);

    // Years the list's own: no tag on that part.
    rerender(
      <MapTimeFilterBar
        lossYears={LIST_YEARS}
        onLossYearsChange={() => {}}
        lossYearsSourceName={null}
        onUseListDefaultYears={() => {}}
        alertsWindow={null}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />,
    );
    expect(parts()[0].textContent).not.toContain(configTag);
    expect(parts()[0].textContent).toContain('Loss years 2019–2021');

    // Both from the configuration: each part keeps its own tag.
    rerender(
      <MapTimeFilterBar
        lossYears={CONFIG_YEARS}
        onLossYearsChange={() => {}}
        lossYearsSourceName={CONFIG}
        onUseListDefaultYears={() => {}}
        alertsWindow={null}
        alertRange={{ start: '2026-03-01', end: '2026-04-30' }}
        onAlertRangeChange={() => {}}
        alertRangeSourceName={CONFIG}
      />,
    );
    expect(parts()[0].textContent).toContain(configTag);
    expect(parts()[1].textContent).toContain(configTag);
  });
});
