// SPDX-License-Identifier: Apache-2.0
//
// The saved-configuration list belongs only inside the Configuration panel: one row per file with its whole name;
// picking a row only selects; one Use applies the selection through the one lifted path (applySavedTemplate).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import i18n from '../lib/i18n';
import MapKey from './MapKey';
import type { MapLayer } from '../lib/layerRegistry';
import { getSavedMapKeyTemplates } from '../lib/savedMapKeyTemplates';
import { addSavedMapKeyTemplateForTest } from '../test/mapConfigurationServer';
import { getActiveMapKeyTemplate, setActiveMapKeyTemplate } from '../lib/prefs';
import { MAP_KEY_TEMPLATE_KIND } from '../lib/mapKeyTemplate';

vi.mock('../lib/rleaflet', () => ({
  useMapZoom: () => null,
  useDevicePixelRatio: () => 1,
  Pane: ({ name, children }: any) => <div data-testid="pane" data-pane={name}>{children}</div>,
  GeoJSON: () => <div data-testid="map-el" />,
  Circle: () => <div data-testid="map-el" />,
  Rectangle: () => <div data-testid="rectangle" />,
}));

const baseLayers: MapLayer[] = [
  { id: 'pixel-jrc', labelKey: 'layer.pixelJrc', type: 'pixel-window', hue: '#6366f1', visible: true, z: 12, source: { kind: 'api', value: '/api/x' }, validated: true, fillOpacity: 1.0 },
  { id: 'parcels', labelKey: 'layer.parcels', type: 'vector', hue: '#c6ec6a', visible: true, z: 20, source: { kind: 'api', value: '/api/y' }, validated: false },
];

function payload(visiblePixel: boolean) {
  return {
    kind: MAP_KEY_TEMPLATE_KIND, version: 1,
    visible: { 'pixel-jrc': visiblePixel, parcels: true }, opacity: { 'pixel-jrc': 0.55 }, color: { parcels: '#c6ec6a' }, showPixelBoundaries: false,
  } as never;
}

const mount = (onTemplateLoad: () => void = () => {}) =>
  render(
    <MapKey layers={baseLayers} visible={{ 'pixel-jrc': true, parcels: true }} opacity={{ 'pixel-jrc': 1 }} onToggle={() => {}} onOpacityChange={() => {}} onTemplateLoad={onTemplateLoad} section="config" />,
  );
const rowNames = (container: HTMLElement) => Array.from(container.querySelectorAll('.map-key-template-item-name')).map((n) => n.textContent);
const row = (name: string) => screen.getByRole('radio', { name: new RegExp(name.replace('.', '\\.')) }) as HTMLInputElement;

beforeEach(() => {
  localStorage.clear();
});

describe('the saved-configuration list lives inside the Configuration panel', () => {
  it('the panel section (MapKey section=config) carries one row per saved configuration and one Use button', () => {
    addSavedMapKeyTemplateForTest({ name: 'mapkey_0004.mpky', payload: payload(true) });
    addSavedMapKeyTemplateForTest({ name: 'mapkey_0005.mpky', payload: payload(false) });
    const onTemplateLoad = vi.fn();
    const { container } = mount(onTemplateLoad);
    expect(container.querySelector('select'), 'no drop-down: every name is shown whole').toBeNull();
    expect(screen.getByRole('radiogroup').getAttribute('aria-label')).toBe(i18n.t('key.template.title', { ns: 'map' }));
    expect(rowNames(container)).toEqual(getSavedMapKeyTemplates().map((e) => e.name));

    // SELECTING does not apply: picking a row only moves the selection.
    fireEvent.click(row('mapkey_0005.mpky'));
    expect(onTemplateLoad).not.toHaveBeenCalled();
    expect(getActiveMapKeyTemplate()).toBeNull();

    // ONE "Use" applies the selection through the lifted path and writes the active pointer.
    const use = within(container as HTMLElement).getByRole('button', { name: i18n.t('key.template.apply', { ns: 'map' }) });
    fireEvent.click(use);
    expect(onTemplateLoad).toHaveBeenCalledTimes(1);
    expect(onTemplateLoad.mock.calls[0][0]).toMatchObject({ visible: { 'pixel-jrc': false, parcels: true } });
    expect(getActiveMapKeyTemplate()?.name).toBe('mapkey_0005.mpky');
    expect(row('mapkey_0005.mpky').checked).toBe(true);
    expect((row('mapkey_0005.mpky').closest('label') as HTMLElement).querySelector('.map-key-template-item-in-use'), 'the row is marked as the one in use').toBeTruthy();
  });

  it('the configuration in use starts selected and is marked, and each name appears exactly once in the list', () => {
    addSavedMapKeyTemplateForTest({ name: 'mapkey_0004.mpky', payload: payload(true) });
    addSavedMapKeyTemplateForTest({ name: 'mapkey_0005.mpky', payload: payload(false) });
    setActiveMapKeyTemplate({ name: 'mapkey_0004.mpky' });
    const { container } = mount();
    expect(row('mapkey_0004.mpky').checked).toBe(true);
    const list = screen.getByTestId('map-key-template-list');
    expect((list.textContent ?? '').split('mapkey_0004.mpky').length - 1).toBe(1);
    expect(container.querySelectorAll('.map-key-template-item-in-use').length).toBe(1);
  });

  it('an active pointer naming a config no longer in the folder selects no row, never a different config', () => {
    addSavedMapKeyTemplateForTest({ name: 'mapkey_0004.mpky', payload: payload(true) });
    addSavedMapKeyTemplateForTest({ name: 'mapkey_0005.mpky', payload: payload(false) });
    setActiveMapKeyTemplate({ name: 'gone.mpky' });
    const { container } = mount();
    expect(Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]')).some((r) => r.checked)).toBe(false);
    expect(container.querySelectorAll('.map-key-template-item-in-use').length).toBe(0);
    expect((within(container as HTMLElement).getByRole('button', { name: i18n.t('key.template.apply', { ns: 'map' }) }) as HTMLButtonElement).disabled).toBe(true);
    expect(getActiveMapKeyTemplate()?.name, 'the pointer is left as it was').toBe('gone.mpky');
  });

  it('with nothing saved the section shows no list (zero clutter on the common path)', () => {
    const { container } = mount();
    expect(container.querySelector('.map-key-template-list')).toBeNull();
    expect(screen.queryByTestId('map-subject-strip-switch')).toBeNull();
  });
});
