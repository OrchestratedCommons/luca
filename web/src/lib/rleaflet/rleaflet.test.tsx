// SPDX-License-Identifier: Apache-2.0

import './testSvgShim';

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, render, waitFor } from '@testing-library/react';
import * as L from 'leaflet';
import { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import * as barrel from './index';
import {
  Circle,
  GeoJSON,
  MapContainer,
  Marker,
  Pane,
  Rectangle,
  TileLayer,
  useDevicePixelRatio,
  useMap,
  useMapEvents,
  useMapZoom,
} from './index';
import { rectangleOptions } from './layers';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

const POLYGON_GEOJSON = {
  type: 'Feature',
  properties: {},
  geometry: {
    type: 'Polygon',
    coordinates: [[[10, 10], [10, 20], [20, 20], [20, 10], [10, 10]]],
  },
} as const;

function findLayer<TLayer extends L.Layer>(
  map: L.Map,
  predicate: (layer: L.Layer) => layer is TLayer,
): TLayer {
  let found: TLayer | null = null;

  map.eachLayer((layer) => {
    if (found) return;
    if (predicate(layer)) {
      found = layer;
    }
  });

  if (!found) {
    throw new Error('Expected layer was not found on map.');
  }

  return found;
}

function MapCapture({ onMap }: { onMap: (map: L.Map) => void }) {
  const map = useMap();

  useEffect(() => {
    onMap(map);
  }, [map, onMap]);

  return null;
}

function FitBoundsProbe({
  bounds,
  onCenter,
  onMap,
}: {
  bounds: L.LatLngBoundsExpression;
  onCenter: (center: L.LatLng) => void;
  onMap: (map: L.Map) => void;
}) {
  const map = useMap();

  useEffect(() => {
    onMap(map);

    const container = map.getContainer();
    Object.defineProperty(container, 'clientWidth', {
      configurable: true,
      get: () => 1024,
    });
    Object.defineProperty(container, 'clientHeight', {
      configurable: true,
      get: () => 768,
    });

    map.fitBounds(bounds, { animate: false });
    onCenter(map.getCenter());
  }, [map, bounds, onCenter, onMap]);

  return null;
}

function ZoomEventsProbe({
  onMap,
  onZoom,
}: {
  onMap: (map: L.Map) => void;
  onZoom: (zoom: number) => void;
}) {
  const map = useMapEvents({
    zoomend: () => onZoom(map.getZoom()),
  });

  useEffect(() => {
    onMap(map);
  }, [map, onMap]);

  return null;
}

function PaneReadyProbe({
  paneName,
  onReady,
}: {
  paneName: string;
  onReady: (ready: boolean) => void;
}) {
  const map = useMap();

  useEffect(() => {
    onReady(Boolean(map.getPane(paneName)));
  }, [map, paneName, onReady]);

  return null;
}

function LayerLifecycleHarness({
  showLayers,
  url,
  onMap,
}: {
  showLayers: boolean;
  url: string;
  onMap: (map: L.Map) => void;
}) {
  return (
    <MapContainer center={[0, 0]} zoom={3} maxZoom={18} style={{ height: '600px', width: '600px' }}>
      <MapCapture onMap={onMap} />
      {showLayers ? (
        <>
          <TileLayer
            url={url}
            attribution="unit-test"
            maxNativeZoom={17}
            maxZoom={18}
          />
          <Marker position={[12, 13]} />
          <Circle
            center={[12, 13]}
            radius={500}
            fillColor="#00f"
            fillOpacity={0.2}
            color="#00f"
            weight={1}
          />
          <GeoJSON
            data={POLYGON_GEOJSON}
            style={{ color: '#0f0', weight: 2, opacity: 0.8, fill: false }}
          />
          <Rectangle
            bounds={[[11, 11], [19, 19]]}
            pathOptions={{ color: '#f00', weight: 1, opacity: 0.6, fill: false }}
          />
        </>
      ) : null}
    </MapContainer>
  );
}

function PaneLifecycleHarness({
  showPane,
  onMap,
  onPaneReady,
}: {
  showPane: boolean;
  onMap: (map: L.Map) => void;
  onPaneReady: (ready: boolean) => void;
}) {
  return (
    <MapContainer center={[0, 0]} zoom={4} style={{ height: '500px', width: '500px' }}>
      <MapCapture onMap={onMap} />
      {showPane ? (
        <Pane name="luc-composite-grid" style={{ zIndex: 422 }}>
          <PaneReadyProbe paneName="luc-composite-grid" onReady={onPaneReady} />
          <Rectangle
            bounds={[[1, 1], [2, 2]]}
            pathOptions={{ color: '#ff0', weight: 2, opacity: 0.7, fill: false }}
          />
        </Pane>
      ) : null}
    </MapContainer>
  );
}

describe('rleaflet bindings (clean-room)', () => {
  it('mounts/removes all supported layers and mutates TileLayer URL in place', async () => {
    expect(L.Browser.svg).toBe(true);

    const onMap = vi.fn<(map: L.Map) => void>();
    const { rerender } = render(
      <LayerLifecycleHarness showLayers={true} url="https://tiles.example.com/a/{z}/{x}/{y}.png" onMap={onMap} />,
    );

    await waitFor(() => {
      expect(onMap).toHaveBeenCalled();
    });

    const map = onMap.mock.calls.at(-1)?.[0];
    expect(map).toBeDefined();

    const activeMap = map as L.Map;
    const tileLayerBefore = findLayer(activeMap, (layer): layer is L.TileLayer => layer instanceof L.TileLayer);
    const markerLayer = findLayer(activeMap, (layer): layer is L.Marker => layer instanceof L.Marker);
    const circleLayer = findLayer(activeMap, (layer): layer is L.Circle => layer instanceof L.Circle);
    const geoJsonLayer = findLayer(activeMap, (layer): layer is L.GeoJSON => layer instanceof L.GeoJSON);
    const rectangleLayer = findLayer(activeMap, (layer): layer is L.Rectangle => layer instanceof L.Rectangle);

    expect(activeMap.hasLayer(tileLayerBefore)).toBe(true);
    expect(activeMap.hasLayer(markerLayer)).toBe(true);
    expect(activeMap.hasLayer(circleLayer)).toBe(true);
    expect(activeMap.hasLayer(geoJsonLayer)).toBe(true);
    expect(activeMap.hasLayer(rectangleLayer)).toBe(true);

    const mapBeforeUrlChange = activeMap;

    rerender(
      <LayerLifecycleHarness showLayers={true} url="https://tiles.example.com/b/{z}/{x}/{y}.png" onMap={onMap} />,
    );

    await waitFor(() => {
      const tileLayerAfter = findLayer(activeMap, (layer): layer is L.TileLayer => layer instanceof L.TileLayer);
      expect(tileLayerAfter).toBe(tileLayerBefore);
      expect((tileLayerAfter as L.TileLayer & { _url: string })._url).toContain('/b/');
    });

    const mapAfterUrlChange = onMap.mock.calls.at(-1)?.[0];
    expect(mapAfterUrlChange).toBe(mapBeforeUrlChange);

    rerender(
      <LayerLifecycleHarness showLayers={false} url="https://tiles.example.com/b/{z}/{x}/{y}.png" onMap={onMap} />,
    );

    await waitFor(() => {
      expect(activeMap.getContainer().isConnected).toBe(true);
      expect(activeMap.hasLayer(tileLayerBefore)).toBe(false);
      expect(activeMap.hasLayer(markerLayer)).toBe(false);
      expect(activeMap.hasLayer(circleLayer)).toBe(false);
      expect(activeMap.hasLayer(geoJsonLayer)).toBe(false);
      expect(activeMap.hasLayer(rectangleLayer)).toBe(false);
    });
  });

  it('assigns pane and z-index on a live map', async () => {
    expect(L.Browser.svg).toBe(true);

    const onMap = vi.fn<(map: L.Map) => void>();

    render(
      <MapContainer center={[0, 0]} zoom={2} style={{ height: '400px', width: '400px' }}>
        <MapCapture onMap={onMap} />
        <Pane name="luc-composite-grid" style={{ zIndex: 422 }}>
          <Rectangle
            bounds={[[10, 10], [20, 20]]}
            pathOptions={{ color: '#08f', weight: 1, opacity: 0.8, fill: false }}
          />
        </Pane>
      </MapContainer>,
    );

    await waitFor(() => {
      expect(onMap).toHaveBeenCalled();
    });

    const map = onMap.mock.calls.at(-1)?.[0] as L.Map;
    const rectangle = findLayer(map, (layer): layer is L.Rectangle => layer instanceof L.Rectangle);
    const pane = map.getPane('luc-composite-grid');

    expect(rectangle.options.pane).toBe('luc-composite-grid');
    expect(pane).toBeTruthy();
    expect(pane?.style.zIndex).toBe('422');
  });

  it('forwards top-level renderer and ignores nested pathOptions.renderer', () => {
    const renderer = L.svg();

    const topLevel = rectangleOptions({
      bounds: [[0, 0], [1, 1]],
      renderer,
      pathOptions: { color: '#f00', weight: 2 },
    });

    expect(topLevel.renderer).toBe(renderer);

    const nested = rectangleOptions({
      bounds: [[0, 0], [1, 1]],
      pathOptions: {
        color: '#0f0',
        weight: 1,
        renderer,
      },
    });

    expect(nested.renderer).toBeUndefined();
  });

  it('mounts with undefined center/zoom, fits bounds, and useMapEvents returns the map', async () => {
    const onCenter = vi.fn<(center: L.LatLng) => void>();
    const onMapFromFitBounds = vi.fn<(map: L.Map) => void>();
    const onMapFromEvents = vi.fn<(map: L.Map) => void>();
    const onZoom = vi.fn<(zoom: number) => void>();

    expect(() => {
      render(
        <MapContainer center={undefined} zoom={undefined} style={{ height: '450px', width: '450px' }}>
          <TileLayer
            url="https://tiles.example.com/base/{z}/{x}/{y}.png"
            attribution="unit-test"
            maxNativeZoom={17}
            maxZoom={18}
          />
          <FitBoundsProbe
            bounds={[[10, 10], [20, 20]]}
            onCenter={onCenter}
            onMap={onMapFromFitBounds}
          />
          <ZoomEventsProbe onMap={onMapFromEvents} onZoom={onZoom} />
        </MapContainer>,
      );
    }).not.toThrow();

    await waitFor(() => {
      expect(onCenter).toHaveBeenCalled();
      expect(onMapFromFitBounds).toHaveBeenCalled();
      expect(onMapFromEvents).toHaveBeenCalled();
    });

    const fittedCenter = onCenter.mock.calls.at(-1)?.[0] as L.LatLng;
    expect(Math.abs(fittedCenter.lat - 15.0587)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(fittedCenter.lng - 15)).toBeLessThanOrEqual(0.01);

    const mapFromFitBounds = onMapFromFitBounds.mock.calls.at(-1)?.[0] as L.Map;
    const mapFromEvents = onMapFromEvents.mock.calls.at(-1)?.[0] as L.Map;
    expect(mapFromEvents).toBe(mapFromFitBounds);

    act(() => {
      mapFromEvents.setZoom(7);
    });

    await waitFor(() => {
      expect(onZoom).toHaveBeenCalledWith(7);
    });
  });

  it('pane unmount/remount retains the pane node and keeps exactly one pane div', async () => {
    const onMap = vi.fn<(map: L.Map) => void>();
    const paneReadyChecks: boolean[] = [];

    const { rerender } = render(
      <PaneLifecycleHarness
        showPane={true}
        onMap={onMap}
        onPaneReady={(ready) => {
          paneReadyChecks.push(ready);
        }}
      />,
    );

    await waitFor(() => {
      expect(onMap).toHaveBeenCalled();
      expect(paneReadyChecks.length).toBeGreaterThan(0);
    });

    expect(paneReadyChecks).toContain(true);
    expect(paneReadyChecks).not.toContain(false);

    const map = onMap.mock.calls.at(-1)?.[0] as L.Map;
    const paneBefore = map.getPane('luc-composite-grid');
    expect(paneBefore).toBeTruthy();
    expect(document.contains(paneBefore as Node)).toBe(true);

    const mapPane = map.getPane('mapPane');
    expect(mapPane?.querySelectorAll('.leaflet-luc-composite-grid-pane').length).toBe(1);

    const rectangleBefore = findLayer(map, (layer): layer is L.Rectangle => layer instanceof L.Rectangle);
    const rectangleElementBefore = rectangleBefore.getElement();
    expect(rectangleElementBefore).toBeTruthy();
    expect(document.contains(rectangleElementBefore as Node)).toBe(true);

    rerender(
      <PaneLifecycleHarness
        showPane={false}
        onMap={onMap}
        onPaneReady={(ready) => {
          paneReadyChecks.push(ready);
        }}
      />,
    );

    await waitFor(() => {
      expect(map.hasLayer(rectangleBefore)).toBe(false);
    });

    rerender(
      <PaneLifecycleHarness
        showPane={true}
        onMap={onMap}
        onPaneReady={(ready) => {
          paneReadyChecks.push(ready);
        }}
      />,
    );

    await waitFor(() => {
      const paneAfterWait = map.getPane('luc-composite-grid');
      expect(paneAfterWait).toBeTruthy();
      expect(mapPane?.querySelectorAll('.leaflet-luc-composite-grid-pane').length).toBe(1);
    });

    const paneAfter = map.getPane('luc-composite-grid');
    expect(paneAfter).toBe(paneBefore);
    expect(document.contains(paneAfter as Node)).toBe(true);

    const rectangleAfter = findLayer(map, (layer): layer is L.Rectangle => layer instanceof L.Rectangle);
    const rectangleElementAfter = rectangleAfter.getElement();
    expect(rectangleElementAfter).toBeTruthy();
    expect(document.contains(rectangleElementAfter as Node)).toBe(true);
    expect(map.getPane('luc-composite-grid')).toBe(paneAfter);
  });

  it('barrel exports exactly the 11 public runtime symbols', () => {
    expect(Object.keys(barrel).sort()).toEqual(
      [
        'Circle',
        'GeoJSON',
        'MapContainer',
        'Marker',
        'Pane',
        'Rectangle',
        'TileLayer',
        'useDevicePixelRatio',
        'useMap',
        'useMapEvents',
        'useMapZoom',
      ].sort(),
    );
  });

  // The non-throwing zoom accessor. `useMapZoom` returns null outside a <MapContainer> (the jsdom
  // register suite mounts MapLayers without a map) and never throws; `useDevicePixelRatio` returns
  // a number.
  it('useMapZoom returns null and useDevicePixelRatio a number outside a <MapContainer>', () => {
    let zoomResult: number | null = -1;
    let dprResult = -1;
    function NoMapProbe() {
      zoomResult = useMapZoom();
      dprResult = useDevicePixelRatio();
      return null;
    }

    expect(() => render(<NoMapProbe />)).not.toThrow();
    expect(zoomResult).toBeNull();
    expect(typeof dprResult).toBe('number');
  });

  it('testSvgShim is referenced only by rleaflet.test.tsx', () => {
    const scopedFiles = readdirSync(moduleDir)
      .filter((entry) => entry.endsWith('.ts') || entry.endsWith('.tsx'))
      .filter((entry) => entry !== 'testSvgShim.ts' && entry !== 'rleaflet.test.tsx');

    const offenders = scopedFiles.filter((entry) => {
      const text = readFileSync(path.join(moduleDir, entry), 'utf8');
      return text.includes('testSvgShim');
    });

    expect(offenders).toEqual([]);
  });
});
