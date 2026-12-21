// SPDX-License-Identifier: Apache-2.0
//
// Map UX items that live on the Datasets panel, the Layers key and the basemap date entry. One file beside the
// components' own suites so the four small presentation changes are checked together; the colours are read from the
// one CSS declaration rather than restated here.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n, { supportedLngs } from '../lib/i18n';
import MapKey, { type MapKeyVizgrid } from './MapKey';
import MapLayers from './MapLayers';
import TemporalBasemapPicker from './TemporalBasemapPicker';
import { SheetHost } from './sheetHost';
import type { MapLayer } from '../lib/layerRegistry';
import { syntheticLayer } from '../test/vizgridCellsFixture';

// jsdom has no map; the key's legend rows do not need one. The mock mirrors the one in
// MapKey.vizgrid.test.tsx so MapLayers renders here without Leaflet.
vi.mock('../lib/rleaflet', () => ({
  useMapZoom: () => null,
  useDevicePixelRatio: () => 1,
  Pane: ({ name, style, children }: any) => (
    <div data-testid="pane" data-pane={name} data-zindex={style?.zIndex}>
      {children}
    </div>
  ),
  GeoJSON: () => <div data-testid="map-el" />,
  Circle: () => <div data-testid="map-el" />,
  Rectangle: () => <div data-testid="rectangle" />,
}));

const __dirname = dirname(fileURLToPath(import.meta.url));

const layers: MapLayer[] = [
  {
    id: 'pixel-tcl',
    labelKey: 'layer.pixelTcl',
    type: 'pixel-window',
    hue: '#ff1db4',
    visible: true,
    z: 12,
    source: { kind: 'api', value: '/api/tcl' },
    validated: true,
    fillOpacity: 0.7,
  },
  {
    id: 'pixel-alerts',
    labelKey: 'layer.pixelAlerts',
    type: 'pixel-window',
    hue: '#c92a6d',
    visible: true,
    z: 14,
    source: { kind: 'api', value: '/api/alerts' },
    validated: true,
    fillOpacity: 0.8,
  },
];

const visible = { 'pixel-tcl': true, 'pixel-alerts': true };
const opacity = { 'pixel-tcl': 0.7, 'pixel-alerts': 0.8 };

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'map', ...opts });

function renderKey(extra: Record<string, unknown> = {}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <MapKey
        layers={layers}
        visible={visible}
        opacity={opacity}
        onToggle={() => {}}
        onOpacityChange={() => {}}
        {...(extra as any)}
      />
    </I18nextProvider>,
  );
}

function renderPicker(props: Record<string, unknown> = {}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <TemporalBasemapPicker
        temporal
        range={null}
        value={null}
        onChange={() => {}}
        nowProvider={() => new Date('2026-08-15T00:00:00Z')}
        floorYm="2016-01"
        {...(props as any)}
      />
    </I18nextProvider>,
  );
}

beforeEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe('the Datasets panel reads "Dataset versions"', () => {
  it('the sheet title and the chip name are "Dataset versions" in English and translated elsewhere', () => {
    expect(i18n.t('chips.datasets', { ns: 'map', lng: 'en' })).toBe('Dataset versions');
    for (const lng of supportedLngs.filter((l) => l !== 'en')) {
      const value = i18n.t('chips.datasets', { ns: 'map', lng });
      expect(value.trim(), `${lng} is missing a translation`).not.toBe('');
      expect(value, `${lng} is byte-identical to English`).not.toBe('Dataset versions');
    }

    // A sheet's title IS its chip's name (sheetHost.tsx SHEET_TITLE_KEY reads chips.datasets),
    // so this one render checks both the panel title and the accessible name the chip carries.
    render(
      <I18nextProvider i18n={i18n}>
        <SheetHost activeSheet="datasets" panelId="ux-rev1-panel" onSheetChange={() => {}}>
          <div />
        </SheetHost>
      </I18nextProvider>,
    );
    const panel = screen.getByRole('tabpanel');
    expect(within(panel).getByText('Dataset versions')).toBeTruthy();
  });
});

describe('the "Last data included" row is removed from the Layers key', () => {
  it('no last-data row renders from a response that carries the wire field, and the dead plumbing is gone', () => {
    // The wire still carries `last_data_included` (the PDF reads it). This asserts only that the
    // key no longer renders it: MapLayers is given a response whose alerts layer has the field.
    render(
      <I18nextProvider i18n={i18n}>
        <MapLayers
          surface="location"
          parityState="alerts_validated"
          vizgrid={{
            factor: 8,
            chunks: {},
            layers: [syntheticLayer({ id: 'alerts', last_data_included: '2026-03-14', density_exact: false })],
            view: null,
          }}
        />
      </I18nextProvider>,
    );
    expect(screen.queryByText(/Last data included/)).toBeNull();
    cleanup();

    // The retired field and its one i18n string cannot come back unnoticed.
    const value: MapKeyVizgrid = { factor: 8, densityNote: null, wholeViewMapped: false };
    expect(Object.keys(value).sort()).toEqual(['densityNote', 'factor', 'wholeViewMapped']);
    for (const lng of supportedLngs) {
      expect(i18n.exists('vizgrid.lastDataIncluded', { ns: 'map', lng }), `${lng} still carries the dead key`).toBe(false);
    }
  });
});

describe('the Square size legend row shows a multi-layer example', () => {
  it('the mark is a larger cell with a centred smaller cell, from the layer tokens, aria-hidden', () => {
    renderKey({ vizgridKey: { factor: 8, densityNote: null, wholeViewMapped: false } });

    const label = screen.getByText(t('vizgrid.key.squareSize'));
    const row = label.closest('.map-key-legend-row') as HTMLElement;
    expect(row, 'the square-size row must render at a coarse factor').toBeTruthy();
    const mark = row.querySelector('.map-key-legend-mark--square') as HTMLElement;
    expect(mark).toBeTruthy();
    // The label carries the meaning; the mark must not be announced a second time.
    expect(mark.getAttribute('aria-hidden')).toBe('true');
    const inner = mark.querySelector('.map-key-legend-mark-inner') as HTMLElement;
    expect(inner, 'the centred inner cell must be a real element').toBeTruthy();

    // Colours and size are read from the ONE CSS declaration, not restated here.
    const css = readFileSync(resolve(__dirname, '../styles/MapLayers.css'), 'utf-8');
    const outer = css.match(/\.map-key-legend-mark--square\s*\{([\s\S]*?)\}/)![1];
    const innerBlock = css.match(/\.map-key-legend-mark--square \.map-key-legend-mark-inner\s*\{([\s\S]*?)\}/)![1];
    expect(outer).toMatch(/background:\s*var\(--luc-data-jrc\)/);
    expect(outer).toMatch(/width:\s*1[456]px/);
    expect(outer).toMatch(/height:\s*1[456]px/);
    expect(innerBlock).toMatch(/background:\s*var\(--luc-data-tcl\)/);
    // The retired single-dot gradient cannot come back unnoticed.
    expect(css).not.toMatch(/radial-gradient\(circle at center, var\(--luc-data-alert-density\)/);
  });
});

describe('the Imagery-as-of entry shows the dot form', () => {
  it('placeholder, field, readout and aria-valuetext are dot form while onChange keeps YYYY-MM', () => {
    const onChange = vi.fn();
    renderPicker({ value: '2020-06', onChange });

    const entry = screen.getByTestId('temporal-basemap-entry') as HTMLInputElement;
    expect(i18n.t('picker.entryPlaceholder', { ns: 'map', lng: 'en' })).toBe('YYYY.MM');
    expect(entry.getAttribute('placeholder')).toBe(t('picker.entryPlaceholder'));
    expect(entry.value).toBe('2020.06');
    expect(screen.getByTestId('temporal-basemap-current').textContent).toBe('2020.06');
    expect(screen.getByTestId('temporal-basemap-slider').getAttribute('aria-valuetext')).toBe('2020.06');

    // A dot-typed month is accepted; the value handed to onChange is still the wire's YYYY-MM.
    fireEvent.change(entry, { target: { value: '2025.04' } });
    fireEvent.keyDown(entry, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('2025-04');
    expect(screen.queryByTestId('temporal-basemap-entry-error')).toBeNull();

    // A hyphen-typed month is still accepted, and the value handed out is the same YYYY-MM.
    const after = screen.getByTestId('temporal-basemap-entry') as HTMLInputElement;
    fireEvent.change(after, { target: { value: '2019-02' } });
    fireEvent.keyDown(after, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith('2019-02');
  });

  it('the day input carries the dot-form hint and keeps its "Imagery as of" name', () => {
    renderPicker({ granularity: 'day', value: '2026-05-01' });

    expect(i18n.t('picker.dayHint', { ns: 'map', lng: 'en' })).toBe('YYYY.MM.DD');
    expect(screen.getByText(t('picker.dayHint'))).toBeTruthy();

    const input = screen.getByLabelText(t('picker.asOfLabel')) as HTMLInputElement;
    expect(input.classList.contains('temporal-picker-day-input')).toBe(true);
    expect(input.getAttribute('aria-describedby')).toBe('temporal-basemap-asof-hint');
  });
});
