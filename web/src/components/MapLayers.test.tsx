// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import L from 'leaflet';
import i18n from '../lib/i18n';
import MapLayers from './MapLayers';
import { findByBackground } from '../test/paletteNormalize';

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
  Circle: ({ center, renderer }: any) => (
    <div
      data-testid="map-el"
      data-role="alert-circle"
      data-center={JSON.stringify(center)}
      data-has-renderer={renderer ? 'yes' : 'no'}
    />
  ),
  Rectangle: ({ bounds, pathOptions, renderer }: any) => (
    <div
      data-testid="rectangle"
      className={pathOptions?.className}
      data-bounds={JSON.stringify(bounds)}
      data-stroke={String(pathOptions?.stroke)}
      data-color={pathOptions?.color}
      data-fill={pathOptions?.fillColor}
      data-weight={String(pathOptions?.weight)}
      data-opacity={String(pathOptions?.opacity)}
      data-fill-opacity={String(pathOptions?.fillOpacity)}
      data-renderer-pane={renderer?.options?.pane ?? ''}
      data-renderer-kind={renderer instanceof L.Canvas ? 'canvas' : renderer ? 'other' : 'none'}
    />
  ),
}));



describe('MapLayers', () => {
  it.each(['es', 'pt', 'fr', 'id'])('downsampled notice is translated for %s', (lng) => {
    expect(i18n.t('surface.downsampled', { ns: 'map', lng })).not.toBe(
      i18n.t('surface.downsampled', { ns: 'map', lng: 'en' }),
    );
  });

});

describe('MapLayers boundary + selection colors', () => {
  const boundaryEls = () =>
    screen
      .getAllByTestId('map-el')
      .filter((el) => el.getAttribute('data-role') === 'aoi-boundary');
  const selectionEls = () =>
    screen
      .getAllByTestId('map-el')
      .filter((el) => el.getAttribute('data-role') === 'selection');
  const parseStyle = (el: Element) => JSON.parse(el.getAttribute('data-style') as string);

  it('exactly ONE aoi-boundary per polygon, no halo, default parcel color', () => {
    render(
      <MapLayers
        surface="location"
        parityState="alerts_validated"
        geometry={{ type: 'Polygon', coordinates: [] }}
      />,
    );

    const boundaries = boundaryEls();
    expect(boundaries).toHaveLength(1);
    for (const el of boundaries) {
      expect(el.className).not.toContain('map-aoi-boundary-halo');
      const style = parseStyle(el);
      expect(style.color).toBe('#c6ec6a'); // default parcel hue
      expect(style.weight).toBe(2);
    }
  });

  it('list surface: one aoi-boundary per polygon (halo removed, was 2N)', () => {
    render(
      <MapLayers
        surface="list"
        parityState="alerts_validated"
        features={[
          { location_id: 1, geometry_geojson: { type: 'Polygon', coordinates: [] } },
          { location_id: 2, geometry_geojson: { type: 'Polygon', coordinates: [] } },
          { location_id: 3, geometry_geojson: { type: 'Polygon', coordinates: [] } },
        ] as any}
      />,
    );

    const boundaries = boundaryEls();
    expect(boundaries).toHaveLength(3);
    for (const el of boundaries) {
      expect(el.className).not.toContain('map-aoi-boundary-halo');
    }
  });

  // The pop-up palette is retired; colour, width and opacity are set in the Style controls (StrokeStyleControls).
  it('a FREE boundary colour and a width from the Style controls restyle every boundary (color=H, weight=W)', () => {
    localStorage.clear();
    render(
      <MapLayers
        surface="location"
        parityState="alerts_validated"
        geometry={{ type: 'Polygon', coordinates: [] }}
        selectedLocationId={42}
      />,
    );

    fireEvent.change(screen.getByLabelText('Boundary line color'), { target: { value: '#1f7a5a' } });
    expect(boundaryEls().length, 'positive control: boundaries are drawn').toBeGreaterThan(0);
    for (const el of boundaryEls()) {
      const style = parseStyle(el);
      expect(style.color).toBe('#1f7a5a');
      expect(style.weight).toBe(2);
    }

    const boundary = screen.getByRole('group', { name: 'Boundary line' });
    fireEvent.change(within(boundary).getByRole('combobox', { name: 'Width' }), { target: { value: '3' } });
    for (const el of boundaryEls()) expect(parseStyle(el).weight).toBe(3);
    localStorage.clear();
  });

  it('NEG-CTRL: the quick-pick matcher is colour-sensitive — a hue outside the pack finds no pick', () => {
    localStorage.clear();
    render(
      <MapLayers
        surface="location"
        parityState="alerts_validated"
        geometry={{ type: 'Polygon', coordinates: [] }}
        selectedLocationId={42}
      />,
    );

    const options = within(screen.getByRole('group', { name: 'Boundary line' })).getAllByRole('button', { name: /^Use quick pick/ });
    expect(options).toHaveLength(8);

    // A real palette member resolves...
    expect(findByBackground(options, '#c6ec6a')).toBeTruthy();
    // ...but a non-palette hue resolves to nothing. If this ever matched, the
    // finder would be unable to go red on a wrong colour and could never
    // actually restart/verify a recolor.
    expect(findByBackground(options, '#123456')).toBeUndefined();
  });

  it('selection halo KEPT with class + preset class', () => {
    render(
      <MapLayers
        surface="location"
        parityState="alerts_validated"
        geometry={{ type: 'Polygon', coordinates: [] }}
        selectedLocationId={42}
      />,
    );

    const sel = selectionEls();
    expect(sel).toHaveLength(1);
    const style = parseStyle(sel[0]);
    expect(style.className).toContain('map-selection-halo');
    expect(style.className).toContain('map-selection-halo--option-a');
  });

  it('the selection halo follows a quick pick and the opacity control (stroke + glow agree)', () => {
    localStorage.clear();
    render(
      <MapLayers
        surface="location"
        parityState="alerts_validated"
        geometry={{ type: 'Polygon', coordinates: [] }}
        selectedLocationId={42}
      />,
    );

    const halo = screen.getByRole('group', { name: 'Selection halo' });
    const target = findByBackground(within(halo).getAllByRole('button', { name: /^Use quick pick/ }), '#f97316');
    expect(target).toBeTruthy();
    fireEvent.click(target as HTMLElement);
    fireEvent.change(within(halo).getByRole('combobox', { name: 'Opacity' }), { target: { value: '0.6' } });

    const sel = selectionEls();
    expect(sel).toHaveLength(1);
    const style = parseStyle(sel[0]);
    expect(style.color).toBe('#f97316');
    expect(style['--luc-halo-color']).toBe('#f97316');
    expect(style.opacity).toBe(0.6);
    expect(style.className).toContain('map-selection-halo');
    localStorage.clear();
  });

  it('NEG-CTRL: loading a template PERSISTS visible + color (no vanish on reload)', async () => {
    render(
      <MapLayers
        surface="list"
        parityState="alerts_validated"
        features={[{ location_id: 1, geometry_geojson: { type: 'Polygon', coordinates: [] } }] as any}
      />,
    );

    const key = document.querySelector('.map-key');
    expect(key).toBeTruthy();
    const input = key!.querySelector('.map-key-template-file-input') as HTMLInputElement;
    expect(input).toBeTruthy();

    const file = new File(
      [
        JSON.stringify({
          kind: 'lucanalytics.mapkey.template',
          version: 1,
          name: 'mapkey_0001',
          savedAt: '2026-08-23T00:00:00.000Z',
          visible: { parcels: false },
          opacity: {},
          showPixelBoundaries: true,
          color: { parcels: '#ffd400' },
        }),
      ],
      'mapkey_0001.cfg',
      { type: 'application/json' },
    );
    fireEvent.change(input, { target: { files: [file] } });

    // The loaded visibility and color MUST be persisted to the same prefs as
    // manual edits, otherwise they vanish on reload. This assertion goes RED
    // if only opacity and pixel-boundaries are persisted.
    await waitFor(() => {
      expect(JSON.parse(localStorage.getItem('lucanalytics.layerVisible') ?? '{}')).toEqual({
        parcels: false,
      });
      expect(JSON.parse(localStorage.getItem('lucanalytics.layerColor') ?? '{}')).toEqual({
        parcels: '#ffd400',
      });
      expect(localStorage.getItem('lucanalytics.showPixelBoundaries')).toBe('true');
    });
  });
});
