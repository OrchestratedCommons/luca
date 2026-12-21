// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import BasemapSelector from './BasemapSelector';
import i18n from '../lib/i18n';

vi.mock('leaflet', () => ({ DomEvent: { on: vi.fn(), off: vi.fn(), stopPropagation: vi.fn() } }));

describe('BasemapSelector light option', () => {
  it('lists the light option under its translated label', () => {
    const es = i18n.cloneInstance({ lng: 'es' });
    render(
      <I18nextProvider i18n={es}>
        <BasemapSelector
          expanded
          options={[{ id: 'osm', label: 'OpenStreetMap' }, { id: 'light', label: 'Light' }]}
          activeLayer="light"
          onSelect={() => {}}
        />
      </I18nextProvider>,
    );
    expect(screen.getAllByText(es.t('map:selector.light')).length).toBeGreaterThan(0);
    expect(es.t('map:selector.light')).not.toBe('Light');
  });
});
