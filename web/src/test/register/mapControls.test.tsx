// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import MapLayers from '../../components/MapLayers';

vi.mock('../../lib/rleaflet', () => ({
  useMapZoom: () => null,
  useDevicePixelRatio: () => 1,
  Pane: ({ children }: any) => <div data-testid="pane">{children}</div>,
  GeoJSON: () => <div data-testid="geojson" />,
  Circle: () => <div data-testid="circle" />,
  Rectangle: ({ pathOptions }: any) => <div data-testid="rectangle" className={pathOptions?.className} data-fill={pathOptions?.fillColor} />,
}));

describe('register map controls', () => {
  it('S6a: CSS golden asserts top-right .map-key and retired .map-layers-controls', () => {
    const css = readFileSync(join(process.cwd(), 'src/styles/MapLayers.css'), 'utf-8');

    expect(css).toMatch(/\.map-key\s*\{[\s\S]*right\s*:/);
    expect(css).not.toMatch(/\.map-layers-controls\s*\{/);

    const { container } = render(
      <MapLayers
        surface="location"
        parityState="post2020_w2_validated"
        geometry={{ type: 'Polygon', coordinates: [] }}
        location={{ location_id: 9, sbtn_loss_ha: 1 } as any}
        // The grid store is the only map path, so the key's pixel-window rows are
        // offered exactly when the grid prop is present. One coarse positive cell makes the paint plan non-empty.
        vizgrid={{ factor: 8, chunks: { sbtn: [COARSE_POSITIVE_CHUNK] } }}
      />,
    );

    expect(container.querySelector('.map-key')).toBeTruthy();
    expect(container.querySelector('.map-layers-controls')).toBeNull();
  });

  // One decoded coarse cell, POSITIVE: the paint plan's smallest non-empty input.
  const COARSE_POSITIVE_CHUNK = {
    factor: 8, R: 0, C: 0, row0: 0, col0: 0, h: 1, w: 1,
    state: Uint8Array.from([3]),
    highest: Uint8Array.from([0]),
    coverage: Uint8Array.from([100]),
    known: Uint8Array.from([1]),
    drawn: Uint8Array.from([3]),
  };

  it('S6b/S7: merged key row keeps line on toggle-off while overlay is removed', () => {
    render(
      <MapLayers
        surface="location"
        parityState="post2020_w2_validated"
        geometry={{ type: 'Polygon', coordinates: [] }}
        location={{ location_id: 9, sbtn_loss_ha: 1 } as any}
        // The grid store is the only map path, so the key's pixel-window rows are
        // offered exactly when the grid prop is present. One coarse positive cell makes the paint plan non-empty.
        vizgrid={{ factor: 8, chunks: { sbtn: [COARSE_POSITIVE_CHUNK] } }}
      />,
    );

    expect(screen.getByLabelText('Toggle SBTN pixel window')).toBeTruthy();
    expect(screen.getByLabelText('SBTN pixel window intensity')).toBeTruthy();
    expect(screen.getByTestId('rectangle')).toBeTruthy();

    const row = screen.getByText('SBTN pixel window').closest('.map-key-row');
    expect(row).toBeTruthy();
    const childClasses = Array.from((row as HTMLElement).children).map((el) => el.className);
    expect(childClasses).toEqual(['map-key-toggle', 'map-key-swatch', 'map-key-label', 'map-key-opacity-row']);

    fireEvent.click(screen.getByLabelText('Toggle SBTN pixel window'));

    expect(screen.getByText('SBTN pixel window').closest('.map-key-row')).toBeTruthy();
    expect(screen.queryByTestId('rectangle')).toBeNull();
  });
});
