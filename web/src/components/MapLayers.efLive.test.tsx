// SPDX-License-Identifier: Apache-2.0
// Coarse eftcl year paint and the legend, live through cellReadout / MapLayers.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import L from 'leaflet';
import i18n from '../lib/i18n';
import MapLayers from './MapLayers';
import { cellReadout, decodeWireWords, type DecodedChunk } from '../lib/vizgridWire';
import { coarseCellPaint } from '../lib/compositeGrid';
import { GRID_LAYER_IDS, LAYER_HUE } from '../lib/layerRegistry';
import { efYearColor } from '../lib/efPalette';
import { setEfLookback } from '../lib/lossConfig';
import { efYearFromMeta } from './MapLayers.paint';
import { groupHiddenGridVisibility } from '../lib/mapGroups';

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



const coarse = (codes?: number[]): DecodedChunk => ({
  ...decodeWireWords(Uint16Array.from([5 | 8 | (50 << 4), 5 | 8 | (50 << 4), 5 | 8 | (50 << 4), 0]), 8),
  factor: 8, R: 1, C: 1, row0: 512, col0: 512, h: 2, w: 2,
  ...(codes ? { yearCodes: Uint8Array.from(codes) } : {}),
});
const vis = Object.fromEntries(GRID_LAYER_IDS.map((i) => [i, true]));
const hues = Object.fromEntries(GRID_LAYER_IDS.map((i) => [i, LAYER_HUE[i]])) as any;
const opacity = Object.fromEntries(GRID_LAYER_IDS.map((i) => [i, 1])) as any;
const efYear = { anchor: 'absolute' as const };
const paint = (ch: DecodedChunk, col: number, yr?: typeof efYear) => {
  const r = cellReadout({ eftcl: [ch] }, 8, 512, 512 + col, vis).layers.find((l) => l.layer === 'eftcl')!;
  return coarseCellPaint([{ layer: 'eftcl', state: r.state, drawn: r.drawn, highest: r.highestPresent, yearCode: r.yearCode }],
    { hues, opacity, factor: 8, s: 20, showDensity: false, ...(yr ? { efYear: yr } : {}) });
};

afterEach(() => setEfLookback(null));

describe('coarse year code', () => {
  it('cellReadout carries yearCode; two codes paint two palette colours; 0 paints nothing; null is the flat hue', () => {
    const ch = coarse([6, 25, 0, 0]);
    expect(paint(ch, 0, efYear)[0].color).toBe(efYearColor(2006));
    expect(paint(ch, 1, efYear)[0].color).toBe(efYearColor(2025));
    expect(cellReadout({ eftcl: [ch] }, 8, 512, 512, vis).layers.find((l) => l.layer === 'eftcl')!.yearCode).toBe(6);
    const none = coarse();
    expect(cellReadout({ eftcl: [none] }, 8, 512, 512, vis).layers.find((l) => l.layer === 'eftcl')!.yearCode).toBeNull();
    expect(paint(none, 0, efYear)[0].color).toBe(paint(none, 0)[0].color);
    expect(cellReadout({ tcl: [ch] }, 8, 512, 512, vis).layers.every((l) => l.yearCode === null)).toBe(true);
  });
  it('code 0 paints nothing through cellReadout', () => {
    const ch = coarse([6, 25, 0, 0]);
    const r = cellReadout({ eftcl: [ch] }, 8, 513, 512, vis).layers.find((l) => l.layer === 'eftcl')!;
    expect(r.yearCode).toBe(0);
    expect(coarseCellPaint([{ layer: 'eftcl', state: r.state, drawn: r.drawn, highest: r.highestPresent, yearCode: r.yearCode }],
      { hues, opacity, factor: 8, s: 20, showDensity: false, efYear })).toEqual([]);
  });
});

describe('omitted layers are not drawn', () => {
  it('the EF map hides every grid layer it omits: a served SBTN/JRC/TCL chunk paints no square under the EF square', () => {
    const hidden = groupHiddenGridVisibility('ef');
    expect(hidden).toEqual({ jrc: false, sbtn: false, alerts: false, tcl: false });
    // The paint's own rule: a layer absent from the record is drawn.
    const ch = coarse([6, 25, 0, 0]);
    const drawn = cellReadout({ sbtn: [coarse()], eftcl: [ch] }, 8, 512, 512, hidden).layers
      .filter((l) => l.drawn === 3 && ((hidden as Record<string, boolean>)[l.layer] ?? true))
      .map((l) => l.layer);
    expect(drawn).toEqual(['eftcl']);
  });
  it('the other map hides the EF layer and nothing else', () => {
    expect(groupHiddenGridVisibility('post2020_alerts')).toEqual({ eftcl: false });
  });
});

const POOL = Array.from({ length: 25 }, (_, i) => 2001 + i);
const mount = (props: Record<string, unknown>) => render(
  <I18nextProvider i18n={i18n}>
    <MapLayers surface="location" parityState="alerts_validated" {...(props as any)} />
  </I18nextProvider>,
);

describe('legend', () => {
  it('renders the year bar trimmed to the shown range; none without ef_lookback', () => {
    setEfLookback({ years: POOL, window_years: 20 });
    const shown = POOL.filter((y) => y >= 2010 && y <= 2025);
    const a = mount({ mapGroup: 'ef', efShownYears: shown, vizgrid: { factor: 8, chunks: {}, showDensity: false } });
    const sw = Array.from(a.container.querySelectorAll('[data-ef-year]')).map((e) => Number((e as HTMLElement).dataset.efYear));
    expect(sw).toEqual(shown);
    a.unmount();
    setEfLookback(null);
    const b = mount({ mapGroup: 'ef', efShownYears: shown, vizgrid: { factor: 8, chunks: {}, showDensity: false } });
    expect(b.container.querySelector('[data-ef-legend]')).toBeNull();
  });
});

describe('grid pane', () => {
  // The EF group omits pixel-jrc; the composite grid pane must still mount there, as it does for the default group.
  it.each([['ef'], [undefined]])('mounts the composite grid pane for group %s', (group) => {
    setEfLookback({ years: POOL, window_years: 20 });
    const a = mount({ ...(group ? { mapGroup: group } : {}), vizgrid: { factor: 8, chunks: {}, showDensity: false } });
    expect(a.container.querySelector('[data-pane="luc-composite-grid"]')).not.toBeNull();
  });
});

describe('anchor', () => {
  it('setEfLookback copies palette_anchor; absent or unknown is absolute', () => {
    setEfLookback({ years: [2024, 2025], window_years: 20, palette_anchor: 'latest' });
    expect(efYearFromMeta()).toEqual({ anchor: 'latest', latestYear: 2025, windowYears: 20 });
    setEfLookback({ years: [2024, 2025], window_years: 20 });
    expect(efYearFromMeta()!.anchor).toBe('absolute');
    setEfLookback({ years: [2024, 2025], window_years: 20, palette_anchor: 'bogus' });
    expect(efYearFromMeta()!.anchor).toBe('absolute');
  });
});
