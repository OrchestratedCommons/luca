// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import BasemapSelector from './BasemapSelector';
import i18n from '../lib/i18n';

vi.mock('leaflet', () => ({
  DomEvent: {
    on: vi.fn(),
    off: vi.fn(),
    stopPropagation: vi.fn(),
  },
}));

describe('BasemapSelector', () => {
  const options = [
    { id: 'osm' as const, label: 'OpenStreetMap' },
    { id: 'google' as const, label: 'Google Maps' },
    { id: 'google-satellite' as const, label: 'Google Satellite' },
  ];

  it('is collapsed by default', () => {
    render(<BasemapSelector options={options} activeLayer="osm" onSelect={() => {}} />);

    const toggle = screen.getByRole('button', { name: /Expand basemap menu/i });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: /Google Maps/i })).toBeNull();
  });

  // Locks the allowlist rationale: the provider-registry
  // English default `Satellite` IS translated (by the consumer, via
  // map.selector.satellite), while the four brand proper nouns are NOT. This is
  // a lock on existing behaviour, and it fails if someone "helpfully" translates the
  // brands or drops the satellite extraction, either of which would invalidate the
  // allowlist entries.
  it('under es, `satellite` renders Satélite while brand names render unchanged', () => {
    const esI18n = i18n.cloneInstance({ lng: 'es' });
    const allOptions = [
      { id: 'osm' as const, label: 'OpenStreetMap' },
      { id: 'satellite' as const, label: 'Satellite' },
      { id: 'google' as const, label: 'Google Maps' },
      { id: 'google-satellite' as const, label: 'Google Satellite' },
      { id: 'planet' as const, label: 'Planet' },
    ];

    render(
      <I18nextProvider i18n={esI18n}>
        <BasemapSelector options={allOptions} activeLayer="osm" onSelect={() => {}} />
      </I18nextProvider>,
    );
    // The toggle label is localized, so under es it is the es string.
    fireEvent.click(screen.getByRole('button', { name: i18n.t('selector.expandMenu', { ns: 'map', lng: 'es' }) }));

    const rendered = Array.from(document.querySelectorAll('.basemap-selector-option')).map(
      (el) => el.textContent,
    );

    // The registry English default is translated by the consumer.
    expect(i18n.t('selector.satellite', { ns: 'map', lng: 'es' })).toBe('Satélite');
    expect(rendered).toContain('Satélite');
    expect(rendered).not.toContain('Satellite');

    // Brand proper nouns are never translated. This is why they are allowlisted
    // rather than extracted (translating them would fork the server contract).
    for (const brand of ['OpenStreetMap', 'Google Maps', 'Google Satellite', 'Planet']) {
      expect(rendered, `brand must render unchanged under es: ${brand}`).toContain(brand);
    }
  });

  it('renders extracted basemap group label via i18n', () => {
    render(<BasemapSelector options={options} activeLayer="osm" onSelect={() => {}} />);

    expect(screen.getByRole('group', { name: i18n.t('selector.ariaLabel', { ns: 'map' }) })).toBeTruthy();
  });

  it('opens and renders options as native button role elements', () => {
    render(<BasemapSelector options={options} activeLayer="osm" onSelect={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: /Expand basemap menu/i }));

    expect(screen.getByRole('button', { name: /Google Maps/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /OpenStreetMap/i })).toBeTruthy();
  });

  it('selects provider and collapses menu', () => {
    const onSelect = vi.fn();
    render(<BasemapSelector options={options} activeLayer="osm" onSelect={onSelect} />);

    fireEvent.click(screen.getByRole('button', { name: /Expand basemap menu/i }));
    fireEvent.click(screen.getByRole('button', { name: /Google Maps/i }));

    expect(onSelect).toHaveBeenCalledWith('google');
    expect(screen.queryByRole('button', { name: /Google Maps/i })).toBeNull();
  });

  it('marks active option with pressed state + active class', () => {
    render(<BasemapSelector options={options} activeLayer="google" onSelect={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: /Expand basemap menu/i }));
    const active = screen.getByRole('button', { name: /Google Maps/i });

    expect(active.getAttribute('aria-pressed')).toBe('true');
    expect(active.className).toContain('is-active');
  });

  it('renders cost-guard disabled state and blocks selection', () => {
    const onSelect = vi.fn();
    render(
      <BasemapSelector
        options={[
          { id: 'osm', label: 'OpenStreetMap' },
          { id: 'planet', label: 'Planet', disabledReason: 'budget' },
        ]}
        activeLayer="osm"
        onSelect={onSelect}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Expand basemap menu/i }));
    const planet = screen.getByRole('button', { name: /Planet/i });

    expect((planet as HTMLButtonElement).disabled).toBe(true);
    expect(planet.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText(/Tile budget reached for Planet — see Settings/i)).toBeTruthy();

    fireEvent.click(planet);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('uses disclosure glyph parity (› closed, ▾ open)', () => {
    render(<BasemapSelector options={options} activeLayer="osm" onSelect={() => {}} />);

    const toggle = screen.getByRole('button', { name: /Expand basemap menu/i });
    expect(toggle.textContent).toBe('›');

    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: /Collapse basemap menu/i }).textContent).toBe('▾');
  });

  it('renders translated satellite label + interpolation output in es and keeps brands literal', () => {
    const esI18n = i18n.cloneInstance({ lng: 'es' });

    render(
      <I18nextProvider i18n={esI18n}>
        <BasemapSelector
          options={[
            { id: 'osm', label: 'OpenStreetMap' },
            { id: 'satellite', label: 'Satellite', disabledReason: 'budget' },
            { id: 'google', label: 'Google Maps' },
          ]}
          activeLayer="osm"
          onSelect={() => {}}
        />
      </I18nextProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: i18n.t('selector.expandMenu', { ns: 'map', lng: 'es' }) }));

    const satelliteLabel = i18n.t('selector.satellite', { ns: 'map', lng: 'es' });
    expect(screen.getByText(satelliteLabel)).toBeTruthy();

    const tileBudget = i18n.t('selector.tileBudget', {
      ns: 'map',
      lng: 'es',
      name: satelliteLabel,
    });
    expect(screen.getByText(tileBudget)).toBeTruthy();

    expect(screen.getAllByText('OpenStreetMap').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Google Maps').length).toBeGreaterThanOrEqual(1);
  });

  // Inside the Basemap & comparison sheet the provider list renders EXPANDED; a disclosure
  // inside a chip panel would put every provider two taps away.
  it('expanded renders every provider with no disclosure toggle, and choosing one keeps the list open', () => {
    const onSelect = vi.fn();
    const { container } = render(<BasemapSelector expanded options={options} activeLayer="osm" onSelect={onSelect} />);
    expect(container.querySelector('.basemap-selector-toggle'), 'no disclosure toggle when expanded').toBeNull();
    for (const o of options) expect(screen.getByRole('button', { name: o.label }), o.label).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Google Maps' }));
    expect(onSelect).toHaveBeenCalledWith('google');
    expect(screen.getByRole('button', { name: 'OpenStreetMap' }), 'the list stays open after a choice').toBeTruthy();
  });

  it('the collapsed toggle label is localized (es), not hardcoded English', () => {
    const en = i18n.t('selector.expandMenu', { ns: 'map', lng: 'en' });
    const es = i18n.t('selector.expandMenu', { ns: 'map', lng: 'es' });
    expect(en).toBe('Expand basemap menu');
    expect(es, 'the es label must be a translation, not the English string').not.toBe(en);
    expect(es).not.toBe('selector.expandMenu');
    const esI18n = i18n.cloneInstance({ lng: 'es' });
    render(
      <I18nextProvider i18n={esI18n}>
        <BasemapSelector options={options} activeLayer="osm" onSelect={() => {}} />
      </I18nextProvider>,
    );
    expect(screen.getByRole('button', { name: es })).toBeTruthy();
  });

  describe('occlusion and stacking checks with MapKey', () => {
    it('has open-menu styles in MapView.css with z-index above 900 and opens down/left (right: 0, left: auto) to avoid occlusion by top-right key box', () => {
      const cssPath = resolve(__dirname, '../styles/MapView.css');
      const cssContent = readFileSync(cssPath, 'utf8');

      // Regex to capture the entire .basemap-selector-menu rules block
      const menuRuleMatch = cssContent.match(/\.basemap-selector-menu\s*\{([^}]+)\}/);
      expect(menuRuleMatch).toBeTruthy();
      const rules = menuRuleMatch![1];

      // Assert z-index > 900 (specifically 950)
      const zIndexMatch = rules.match(/z-index\s*:\s*(\d+)/);
      expect(zIndexMatch).toBeTruthy();
      const zIndexValue = parseInt(zIndexMatch![1], 10);
      expect(zIndexValue).toBeGreaterThan(900);

      // Assert that it positions to right: 0 and left: auto (opens down/left)
      expect(rules).toMatch(/right\s*:\s*0/);
      expect(rules).toMatch(/left\s*:\s*auto/);
      expect(rules).toMatch(/transform-origin\s*:\s*top\s+right/);
    });

    it('has key box styles in MapLayers.css with z-index 900', () => {
      const cssPath = resolve(__dirname, '../styles/MapLayers.css');
      const cssContent = readFileSync(cssPath, 'utf8');

      const keyRuleMatch = cssContent.match(/\.map-key\s*\{([^}]+)\}/);
      expect(keyRuleMatch).toBeTruthy();
      const rules = keyRuleMatch![1];

      const zIndexMatch = rules.match(/z-index\s*:\s*(\d+)/);
      expect(zIndexMatch).toBeTruthy();
      const zIndexValue = parseInt(zIndexMatch![1], 10);
      expect(zIndexValue).toBe(900);
    });
  });
});
