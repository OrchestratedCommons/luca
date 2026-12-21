// SPDX-License-Identifier: Apache-2.0

// The `/grid` path is gone and the global-grid painting is driven by the optional prop. jsdom has no 2D
// context, so this suite asserts the STRUCTURE (the vizgrid cell layer is mounted, no `/grid` Rectangle); the
// pixel assertions live in the browser lane (vizgrid.browser.test.tsx).

import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import L from 'leaflet';
import i18n from '../lib/i18n';
import MapLayers from './MapLayers';
import { confidenceSwatchColor, nativeTexels } from '../lib/compositeGrid';
import { decodeWireWords, type DecodedChunk } from '../lib/vizgridWire';
import { syntheticLayer } from '../test/vizgridCellsFixture';

// `nativeTexels` is the ONE native compositing path, so the test can SPY on it:
// MapLayers must paint the native window through it. The factory keeps every other
// export real (the mocked function still runs the real implementation).
vi.mock('../lib/compositeGrid', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/compositeGrid')>();
  return { ...actual, nativeTexels: vi.fn(actual.nativeTexels) };
});

vi.mock('../lib/rleaflet', () => ({
  useMapZoom: () => null,
  useDevicePixelRatio: () => 1,
  Pane: ({ name, style, children }: any) => (
    <div data-testid="pane" data-pane={name} data-zindex={style?.zIndex}>
      {children}
    </div>
  ),
  GeoJSON: ({ style, pathOptions, renderer }: any) => {
    const resolvedStyle = style ?? pathOptions;
    return (
      <div
        data-testid="map-el"
        data-style={JSON.stringify(resolvedStyle)}
        data-has-renderer={renderer ? 'yes' : 'no'}
      />
    );
  },
  Circle: ({ center, renderer }: any) => (
    <div data-testid="map-el" data-role="alert-circle" data-center={JSON.stringify(center)} data-has-renderer={renderer ? 'yes' : 'no'} />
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


function nativeChunk(): DecodedChunk {
  // native 2x2: state 5 + bit 3, neutral, absent, partial
  const dec = decodeWireWords(Uint16Array.from([5 | 8, 2, 0, 1]), 1);
  return { ...dec, factor: 1, R: 1, C: 1, row0: 512, col0: 512, h: 2, w: 2 };
}

function coarseChunk(): DecodedChunk {
  // coarse 2x2 at f8: state 5 + bit 3, state 5, neutral, absent
  const dec = decodeWireWords(Uint16Array.from([5 | 8 | (50 << 4), 5 | (50 << 4), 2 | (100 << 4), 0]), 8);
  return { ...dec, factor: 8, R: 1, C: 1, row0: 512, col0: 512, h: 2, w: 2 };
}

function renderMapLayers(props: Record<string, unknown>) {
  return render(
    <I18nextProvider i18n={i18n}>
      <MapLayers surface="location" parityState="alerts_validated" {...(props as any)} />
    </I18nextProvider>,
  );
}

describe('the vizgrid prop is the ONLY paint path', () => {
  it('the prop paints the composite cells and no legacy /grid Rectangle is drawn', () => {
    // The grid store is the only map path, so the legacy `/grid` Rectangle paint is
    // gone: the prop is the paint, and the cells carry its own class.
    renderMapLayers({
      vizgrid: { factor: 1, chunks: { alerts: [nativeChunk()] }, showDensity: false },
    });
    expect(document.querySelectorAll('.map-vizgrid-cell').length).toBeGreaterThan(0);
    expect(document.querySelectorAll('.map-composite-cell').length).toBe(0);

    // `confidenceSwatchColor` without the optional argument returns the unmodified values.
    expect(confidenceSwatchColor('#a3134f', 0.5)).toBe('#b54272');
  });
});

describe('native paint routes through nativeTexels', () => {
  it('MapLayers paints the native window through nativeTexels', () => {
    const spy = vi.mocked(nativeTexels);

    // Factor 1: the window's native pixels are computed by `nativeTexels`, so the
    // function under test is the one that renders.
    spy.mockClear();
    const chunk = nativeChunk();
    const a = renderMapLayers({ vizgrid: { factor: 1, chunks: { alerts: [chunk] }, showDensity: false } });
    expect(spy).toHaveBeenCalled();
    expect(spy.mock.calls[0][0]).toEqual({ alerts: chunk });
    expect(spy.mock.calls[0][1]).toEqual({ h: 2, w: 2 });
    a.unmount();

    // a coarse tier never reaches the native path
    spy.mockClear();
    const b = renderMapLayers({ vizgrid: { factor: 8, chunks: { alerts: [coarseChunk()] }, showDensity: false } });
    expect(spy).not.toHaveBeenCalled();
    b.unmount();
  });
});

// The Datasets sheet's rows.
//
// A "Datasets" chip expands to show each dataset in use on its own line with a date stamp only (no time stamp,
// because no dataset has multiple versions on the same day). The rows are derived by MapLayers (the ONE holder of
// the served response) and portalled into the sheet the chip opened, so the test renders the REAL MapLayers with
// the same `keySheet` prop the surfaces pass.

describe('the Datasets sheet', () => {
  function renderDatasetsSheet(props: Record<string, unknown>): { host: HTMLElement; unmount: () => void } {
    // The sheet host is the node the surface's renderSheet hands to MapLayers (a portal target).
    const host = document.createElement('div');
    document.body.appendChild(host);
    const view = renderMapLayers({
      vizgrid: {
        factor: 8,
        chunks: {},
        layers: [
          syntheticLayer({ id: 'alerts', version_date: '2026-06-30T00:00:00Z', chunks: [] }),
          syntheticLayer({ id: 'tcl', version_date: '2025-06-01T12:34:56Z', chunks: [] }),
          syntheticLayer({ id: 'jrc', version_date: null, chunks: [] }),
        ],
      },
      keySheet: { section: 'datasets', node: host },
      ...props,
    });
    return { host, unmount: () => { view.unmount(); host.remove(); } };
  }

  it('lists one line per served grid layer, in map key order, with a DATE STAMP ONLY and "date not recorded" for a layer with no date', () => {
    const { host, unmount } = renderDatasetsSheet({});
    try {
      const text = host.textContent ?? '';
      // One line per layer of the response, in map key order, top first (TCL before Alerts before JRC).
      expect(text).toContain('JRC: date not recorded');
      expect(text).toContain('TCL: 2025-06-01');
      expect(text).toContain('Alerts: 2026-06-30');
      expect(text.indexOf('TCL:')).toBeLessThan(text.indexOf('Alerts:'));
      expect(text.indexOf('Alerts:')).toBeLessThan(text.indexOf('JRC:'));
      // NO time stamp: the wire's `version_date` is a timestamp, and the sheet shows the day.
      expect(text).not.toContain('T00:00:00');
      expect(text).not.toContain('12:34:56');
      expect(text).not.toContain('2025-06-01T');
      // The layer with no date is NAMED, never dropped silently.
      expect(text).not.toContain('undefined');
      expect(host.querySelectorAll('.map-key-datasets-row')).toHaveLength(3);
    } finally {
      unmount();
    }
  });

  it('lists every layer of the response whether or not its visibility toggle is on', () => {
    // Every grid layer is HIDDEN here. The rows are a fact about the data versions in use, not about what is
    // painted: a list naming visible layers only would be wrong.
    const hidden = {
      'pixel-sbtn': false, 'pixel-jrc': false, 'pixel-tcl': false, 'pixel-alerts': false,
    };

    // Positive control first: with the same visibility map, the Layers sheet really does render those toggles
    // unchecked. Without it, "the hidden layers are still listed" would be an assertion about a premise nobody
    // established, the classic absence check against a state that never existed.
    const controlHost = document.createElement('div');
    document.body.appendChild(controlHost);
    const control = renderMapLayers({
      vizgrid: { factor: 8, chunks: {}, layers: [] },
      initialLayerVisibility: hidden,
      keySheet: { section: 'layers', node: controlHost },
    });
    try {
      // The four GRID layers' toggles only. `.map-key-toggle` is the shared class of the Show-density row (checked
      // by design) and of the Parcels/Selection rows (which this fixture does not hide), so a bare class sweep
      // would fail for the wrong reason.
      const gridToggleLabels = ['pixelJrc', 'pixelSbtn', 'pixelAlerts', 'pixelTcl']
        .map((key) => i18n.t(`key.toggleLayer`, { ns: 'map', label: i18n.t(`layer.${key}`, { ns: 'map' }) }));
      const toggles = Array.from(controlHost.querySelectorAll<HTMLInputElement>('.map-key-toggle'))
        .filter((t) => gridToggleLabels.includes(t.getAttribute('aria-label') ?? ''));
      expect(toggles.length, 'the Layers sheet must render all four grid layer toggles').toBe(4);
      expect(toggles.every((t) => !t.checked), 'every grid layer toggle is OFF in this fixture').toBe(true);
    } finally {
      control.unmount();
      controlHost.remove();
    }

    const { host, unmount } = renderDatasetsSheet({ initialLayerVisibility: hidden });
    try {
      const text = host.textContent ?? '';
      expect(text).toContain('JRC: date not recorded');
      expect(text).toContain('TCL: 2025-06-01');
      expect(text).toContain('Alerts: 2026-06-30');
    } finally {
      unmount();
    }
  });

  it('a `latest_unrecorded` layer gets its own line and the explanation is shown ONCE', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const view = renderMapLayers({
      vizgrid: {
        factor: 8,
        chunks: {},
        layers: [
          syntheticLayer({ id: 'sbtn', version_date: '2025-06-01', disclosure: 'pinned', chunks: [] }),
          syntheticLayer({ id: 'jrc', version_date: null, disclosure: 'pinned', chunks: [] }),
          syntheticLayer({ id: 'tcl', disclosure: 'latest_unrecorded', chunks: [] }),
          syntheticLayer({ id: 'alerts', version_date: '2026-06-30', disclosure: 'latest_unrecorded', chunks: [] }),
        ],
      },
      keySheet: { section: 'datasets', node: host },
    });
    try {
      const rows = Array.from(host.querySelectorAll('.map-key-datasets-row')).map((el) => el.textContent);
      expect(rows).toEqual([
        'TCL: latest data, version not recorded',
        'Alerts: latest data, version not recorded',
        'SBTN: 2025-06-01',
        'JRC: date not recorded',
      ]);
      // The explanation is shown ONCE even though TWO layers are latest (not once per line).
      expect(host.querySelectorAll('.map-key-datasets-info')).toHaveLength(1);
      expect(host.querySelector('.map-key-datasets-info')?.textContent)
        .toBe(i18n.t('vizgrid.latestInfo', { ns: 'map' }));
    } finally {
      view.unmount();
      host.remove();
    }
  });

  it('a response with no layers renders the section note, never a blank sheet', () => {
    const { host, unmount } = renderDatasetsSheet({
      vizgrid: { factor: 8, chunks: {}, layers: [] },
    });
    try {
      expect(host.querySelector('.sheet-host__note')).toBeTruthy();
    } finally {
      unmount();
    }
  });
});
