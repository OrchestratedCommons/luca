// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import MapKey from './MapKey';
import i18n from '../lib/i18n';
import { confidenceSwatchColor } from '../lib/compositeGrid';
import type { MapLayer } from '../lib/layerRegistry';
import { baseLayers } from './MapKey.testSupport';

describe('MapKey', () => {
  it('renders confidence sub-key collapsed by default and toggles open', () => {
    const { container } = render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
        opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    expect(screen.getByText(i18n.t('key.confidenceSubkeyTitle', { ns: 'map' }))).toBeTruthy();

    const subkeyToggle = container.querySelector('.map-key-subkey-toggle') as HTMLButtonElement;
    expect(subkeyToggle).toBeTruthy();
    expect(subkeyToggle.textContent).toBe('›');
    expect(subkeyToggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.map-key-subkey-body')).toBeNull();

    fireEvent.click(subkeyToggle);

    expect(subkeyToggle.textContent).toBe('▾');
    expect(subkeyToggle.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelectorAll('.map-key-confidence-row')).toHaveLength(2);
    expect(screen.getByText(i18n.t('key.confidenceHighest', { ns: 'map' }))).toBeTruthy();
    expect(screen.getByText(i18n.t('key.confidenceHigh', { ns: 'map' }))).toBeTruthy();
  });

  it('renders confidence labels from locale catalogs (es)', () => {
    const esI18n = i18n.cloneInstance({ lng: 'es' });

    const { container } = render(
      <I18nextProvider i18n={esI18n}>
        <MapKey
          layers={baseLayers}
          visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
          opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
          onToggle={() => {}}
          onOpacityChange={() => {}}
        />
      </I18nextProvider>,
    );

    fireEvent.click(container.querySelector('.map-key-subkey-toggle') as HTMLButtonElement);
    expect(screen.getByText('Confianza máxima')).toBeTruthy();
    expect(screen.getByText('Confianza alta')).toBeTruthy();
  });

  it('confidence disclosure is visible without expanding sub-key', () => {
    render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
        opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    expect(document.querySelector('.map-key-subkey-body')).toBeNull();
    expect(screen.getByText(i18n.t('key.confidenceDisclosure', { ns: 'map' }))).toBeTruthy();
  });

  it('disclosure includes the basemap-composite sentence', () => {
    expect(i18n.t('key.confidenceDisclosure', { ns: 'map' })).toContain('basemap beneath');
  });

  it.each([
    ['en', 'basemap'],
    ['es', 'mapa base'],
    ['fr', 'fond de carte'],
    ['id', 'peta dasar'],
    ['pt', 'mapa base'],
  ] as const)('locale %s keeps the basemap clause', (lng, phrase) => {
    const txt = i18n.t('key.confidenceDisclosure', { ns: 'map', lng }).toLowerCase();
    expect(txt).toContain(phrase);
  });

  it.each(['en', 'es', 'fr', 'id', 'pt'])('disclosure renders in %s locale', (lng) => {
    const localeI18n = i18n.cloneInstance({ lng });
    render(
      <I18nextProvider i18n={localeI18n}>
        <MapKey
          layers={baseLayers}
          visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
          opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
          onToggle={() => {}}
          onOpacityChange={() => {}}
        />
      </I18nextProvider>,
    );

    expect(screen.getByText(i18n.t('key.confidenceDisclosure', { ns: 'map', lng }))).toBeTruthy();
  });

  it('omits confidence sub-key when alerts layer is absent', () => {
    const layersWithoutAlerts = baseLayers.filter((layer) => layer.id !== 'pixel-alerts');
    const { container } = render(
      <MapKey
        layers={layersWithoutAlerts}
        visible={{ 'pixel-sbtn': true, parcels: true, selection: true }}
        opacity={{ 'pixel-sbtn': 0.7 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    expect(container.querySelector('.map-key-subkey')).toBeNull();
    expect(container.querySelector('.map-key-subkey-toggle')).toBeNull();
  });

  it('confidence swatch changes when alerts opacity changes', () => {
    const { container, rerender } = render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
        opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    fireEvent.click(container.querySelector('.map-key-subkey-toggle') as HTMLButtonElement);
    const styleAt80 = container.querySelectorAll('.map-key-confidence-swatch')[0].getAttribute('style');

    rerender(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
        opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.3 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    if (!container.querySelector('.map-key-subkey-body')) {
      fireEvent.click(container.querySelector('.map-key-subkey-toggle') as HTMLButtonElement);
    }
    const styleAt30 = container.querySelectorAll('.map-key-confidence-swatch')[0].getAttribute('style');
    expect(styleAt80).not.toBe(styleAt30);
  });

  it('negative control: a buggy fixed-alpha swatch ignores slider changes', () => {
    const buggyFixedAlphaSwatch = (_liveAlpha: number) => confidenceSwatchColor('#a3134f', 1.0, 0.8);

    expect(buggyFixedAlphaSwatch(0.8)).toBe(buggyFixedAlphaSwatch(0.3));
    expect(confidenceSwatchColor('#a3134f', 1.0, 0.8)).not.toBe(confidenceSwatchColor('#a3134f', 1.0, 0.3));
  });

  it('confidence swatch pins remain byte-identical on white legend backdrop', () => {
    expect(confidenceSwatchColor('#a3134f', 1.0, 1)).toBe('#a3134f');
    expect(confidenceSwatchColor('#a3134f', 0.6, 0.4)).toBe('#e2b3c7');
  });

  it('renders confidence swatches for both levels with slider-aware colors', () => {
    const { container } = render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
        opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    fireEvent.click(container.querySelector('.map-key-subkey-toggle') as HTMLButtonElement);
    const swatches = container.querySelectorAll('.map-key-confidence-swatch');

    expect(swatches).toHaveLength(2);

    const firstStyle = swatches[0].getAttribute('style')?.toLowerCase() ?? '';
    const secondStyle = swatches[1].getAttribute('style')?.toLowerCase() ?? '';

    expect(firstStyle.includes('#b54272') || firstStyle.includes('181, 66, 114')).toBe(true);
    expect(secondStyle.includes('#c4688e') || secondStyle.includes('196, 104, 142')).toBe(true);
  });

  it('keeps coherent disclosure semantics: aria-expanded always, aria-controls only while open', () => {
    const { container } = render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
        opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    const collapseButton = container.querySelector('.map-key-collapse-btn') as HTMLButtonElement;
    const subkeyToggle = container.querySelector('.map-key-subkey-toggle') as HTMLButtonElement;

    expect(collapseButton.tagName).toBe('BUTTON');
    expect(collapseButton.getAttribute('type')).toBe('button');
    expect(subkeyToggle.tagName).toBe('BUTTON');
    expect(subkeyToggle.getAttribute('type')).toBe('button');

    expect(collapseButton.getAttribute('aria-expanded')).toBe('true');
    expect(collapseButton.getAttribute('aria-controls')).toBeTruthy();
    expect(document.getElementById(collapseButton.getAttribute('aria-controls') as string)).toBeTruthy();

    expect(subkeyToggle.getAttribute('aria-expanded')).toBe('false');
    expect(subkeyToggle.hasAttribute('aria-controls')).toBe(false);

    fireEvent.click(subkeyToggle);

    const subkeyControls = subkeyToggle.getAttribute('aria-controls');
    expect(subkeyToggle.getAttribute('aria-expanded')).toBe('true');
    expect(subkeyControls).toBeTruthy();
    expect(document.getElementById(subkeyControls as string)).toBeTruthy();

    fireEvent.click(subkeyToggle);

    expect(subkeyToggle.getAttribute('aria-expanded')).toBe('false');
    expect(subkeyToggle.hasAttribute('aria-controls')).toBe(false);

    fireEvent.click(collapseButton);

    expect(collapseButton.getAttribute('aria-expanded')).toBe('false');
    expect(collapseButton.hasAttribute('aria-controls')).toBe(false);
  });

  it('keeps ids unique and selector-safe across two MapKey instances', () => {
    const secondLayers: MapLayer[] = [
      {
        id: 'pixel-jrc',
        labelKey: 'layer.pixelJrc',
        type: 'pixel-window',
        hue: '#6366f1',
        visible: true,
        z: 12,
        source: { kind: 'api', value: '/api/a' },
        validated: true,
        fillOpacity: 0.7,
      },
      {
        ...baseLayers[2],
      },
    ];

    const { container } = render(
      <div>
        <MapKey
          layers={baseLayers}
          visible={{ 'pixel-sbtn': true, parcels: true, 'pixel-alerts': true, selection: true }}
          opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
          onToggle={() => {}}
          onOpacityChange={() => {}}
        />
        <MapKey
          layers={secondLayers}
          visible={{ 'pixel-jrc': true, 'pixel-alerts': true }}
          opacity={{ 'pixel-jrc': 0.7, 'pixel-alerts': 0.8 }}
          onToggle={() => {}}
          onOpacityChange={() => {}}
        />
      </div>,
    );

    const subkeyToggles = container.querySelectorAll('.map-key-subkey-toggle');
    fireEvent.click(subkeyToggles[0]);
    fireEvent.click(subkeyToggles[1]);

    const allIds = Array.from(container.querySelectorAll('[id]')).map((el) => el.id);
    expect(new Set(allIds).size).toBe(allIds.length);
    expect(allIds.every((id) => !id.includes(':'))).toBe(true);

    const controls = Array.from(container.querySelectorAll('.map-key-collapse-btn, .map-key-subkey-toggle'))
      .map((button) => button.getAttribute('aria-controls'))
      .filter((value): value is string => !!value);

    expect(controls.length).toBeGreaterThan(0);
    for (const id of controls) {
      expect(id.includes(':')).toBe(false);
      expect(document.getElementById(id)).toBeTruthy();
      expect(container.querySelector(`#${id}`)).toBeTruthy();
    }

  });

  it('no mark, no footnote and no legacy badge, even with unvalidated rows', () => {
    const layers: MapLayer[] = [
      { ...baseLayers[0], validated: false },
      { ...baseLayers[2], validated: false },
    ];
    const { container } = render(
      <MapKey
        layers={layers}
        visible={{ 'pixel-sbtn': true, 'pixel-alerts': true }}
        opacity={{ 'pixel-sbtn': 0.7, 'pixel-alerts': 0.8 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
      />,
    );

    expect(container.querySelectorAll('.map-key-row')).toHaveLength(2);
    expect(container.querySelector('.map-key-preview-badge')).toBeNull();
    expect(container.querySelector('.map-key-preview-mark')).toBeNull();
    expect(container.querySelector('.map-key-footnote')).toBeNull();
  });
});
