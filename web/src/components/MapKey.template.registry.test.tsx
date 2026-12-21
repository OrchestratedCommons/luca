// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import i18n from '../lib/i18n';
import MapKey from './MapKey';
import { MAP_KEY_TEMPLATE_KIND, MAP_KEY_TEMPLATE_VERSION, type MapKeyTemplateFile } from '../lib/mapKeyTemplate';
import { getActiveMapKeyTemplate } from '../lib/prefs';
import { getSavedMapKeyTemplates } from '../lib/savedMapKeyTemplates';
import { addSavedMapKeyTemplateForTest } from '../test/mapConfigurationServer';
import { DEFAULT_THEME_PACK } from '../lib/palette';
import { baseLayers, saveAsNewButton, addButton, loadFile, saveNew } from './MapKey.template.testSupport';

// rleaflet mock, same surface as MapLayers.test.tsx.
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
  Circle: () => <div data-testid="map-el" data-role="alert-circle" />,
  Rectangle: ({ pathOptions }: any) => (
    <div
      data-testid="rectangle"
      data-stroke={String(pathOptions?.stroke)}
      data-opacity={String(pathOptions?.opacity)}
      data-fill-opacity={String(pathOptions?.fillOpacity)}
    />
  ),
}));

describe('saved-config registry + ONE-tap switch, ZERO UI relocation', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  const fullPayload = (): MapKeyTemplateFile => ({
    kind: MAP_KEY_TEMPLATE_KIND,
    version: MAP_KEY_TEMPLATE_VERSION,
    name: 'forest-config',
    savedAt: '2026-09-04T21:14:07.000Z',
    visible: { parcels: true, 'pixel-jrc': false },
    opacity: { 'pixel-jrc': 0.55 },
    showPixelBoundaries: true,
    color: { parcels: '#c6ec6a' },
    basemap: 'satellite',
    lossYears: [2021, 2022],
    alertRange: { start: '2021-01-01', end: '2022-12-31' },
  });

  it('a successful SAVE puts the config in the list (the same document as the file)', async () => {
    render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-jrc': true, parcels: true }}
        opacity={{ 'pixel-jrc': 1 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
        onTemplateLoad={() => {}}
      />,
    );
    // The document sent to the folder and the listed payload are the SAME.
    const dispatched = (await saveNew()).doc as Record<string, unknown>;
    const list = getSavedMapKeyTemplates();
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe('mapkey_0001.mpky');
    expect(list[0].payload.visible).toEqual(dispatched.visible);
    expect(list[0].payload.opacity).toEqual(dispatched.opacity);
    expect(list[0].payload.color).toEqual(dispatched.color);
    expect(list[0].payload.showPixelBoundaries).toBe(dispatched.showPixelBoundaries);
    expect(list[0].payload.basemap).toBe(dispatched.basemap);
  });

  it('a file LOAD registers the imported config (once-imported = one-tap re-switchable)', async () => {
    const onTemplateLoad = vi.fn();
    const { container } = render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-jrc': true, parcels: true }}
        opacity={{ 'pixel-jrc': 1 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
        onTemplateLoad={onTemplateLoad}
      />,
    );
    await loadFile(container, JSON.stringify(fullPayload()), 'forest-config.mpky');
    await waitFor(() => expect(onTemplateLoad).toHaveBeenCalled());
    expect(getSavedMapKeyTemplates().map((e) => e.name)).toEqual(['forest-config.mpky']);
  });

  it('ONE click on a saved config applies its full payload and sets the active pointer', async () => {
    // A saved config already in the registry (e.g. from a prior session).
    addSavedMapKeyTemplateForTest({ name: 'forest-config.mpky', payload: fullPayload() });
    const onTemplateLoad = vi.fn();
    const { container } = render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-jrc': true, parcels: true }}
        opacity={{ 'pixel-jrc': 1 }}
        showPixelBoundaries={false}
        onToggle={() => {}}
        onOpacityChange={() => {}}
        onTemplateLoad={onTemplateLoad}
      />,
    );

    // The list is rendered inside the map key bar.
    expect(container.querySelector('.map-key-template-list')).toBeTruthy();
    // ONE row, ONE "Use": pick the saved config, then apply it.
    fireEvent.click(screen.getByRole('radio', { name: /forest-config\.mpky/ }));
    const apply = screen.getByRole('button', { name: i18n.t('key.template.apply', { ns: 'map' }) });

    // ONE interaction — a single click applies the config.
    fireEvent.click(apply);
    expect(onTemplateLoad).toHaveBeenCalledTimes(1);
    expect(onTemplateLoad).toHaveBeenCalledWith({
      visible: { parcels: true, 'pixel-jrc': false },
      opacity: { 'pixel-jrc': 0.55 },
      color: { parcels: '#c6ec6a' },
      showPixelBoundaries: true,
      basemap: 'satellite',
      lossYears: [2021, 2022],
      alertRange: { start: '2021-01-01', end: '2022-12-31' },
      // A saved config without a pack applies the default pack.
      theme: [...DEFAULT_THEME_PACK],
    });
    // The active slot is now a POINTER to the selected config (sticky, global).
    expect(getActiveMapKeyTemplate()).toEqual({
      name: 'forest-config.mpky',
      basemap: 'satellite',
      lossYears: [2021, 2022],
      alertRange: { start: '2021-01-01', end: '2022-12-31' },
    });
    // The row is marked as the one in use.
    expect(container.querySelector('.map-key-template-item-in-use')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ZERO RELOCATION: the save/load bar stays where it lives (map key, TR) — nothing moved', () => {
    addSavedMapKeyTemplateForTest({ name: 'a.mpky', payload: fullPayload() });
    const { container } = render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-jrc': true, parcels: true }}
        opacity={{ 'pixel-jrc': 1 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
        onTemplateLoad={() => {}}
      />,
    );
    const body = container.querySelector('.map-key-body');
    const children = Array.from(body!.children);
    // The template bar (save/load + the management surface) is still the last child of
    // .map-key-body.
    expect(children[children.length - 1].classList.contains('map-key-template-row')).toBe(true);
    const row = children[children.length - 1];
    expect(saveAsNewButton()).toBeTruthy();
    expect(addButton()).toBeTruthy();
    // The list lives inside the same bar: not relocated to any other zone, with no switch affordance outside the bar.
    expect(row.querySelector('.map-key-template-list')).toBeTruthy();
  });

  it('no saved configs ⇒ no management surface is rendered (zero clutter on the common path)', () => {
    const { container } = render(
      <MapKey
        layers={baseLayers}
        visible={{ 'pixel-jrc': true, parcels: true }}
        opacity={{ 'pixel-jrc': 1 }}
        onToggle={() => {}}
        onOpacityChange={() => {}}
        onTemplateLoad={() => {}}
      />,
    );
    expect(container.querySelector('.map-key-template-list')).toBeNull();
    expect(saveAsNewButton()).toBeTruthy();
    expect(addButton()).toBeTruthy();
  });
});

describe('MapKey template bar i18n coverage', () => {
  it('every template key resolves for all five locales', () => {
    const keys = [
      'key.template.title',
      'key.template.save',
      'key.template.saveAsNew',
      'key.template.saveChanges',
      'key.template.newNameLabel',
      'key.template.add',
      'key.template.addAriaLabel',
      'key.template.download',
      'key.template.rename',
      'key.template.renameLabel',
      'key.template.replace',
      'key.template.replaceAsk',
      'key.template.addReplaceAsk',
      'key.template.deleteAsk',
      'key.template.cancel',
      'key.template.folderLabel',
      'key.template.folderCopy',
      'key.template.folderCopied',
      'key.template.inUse',
      'key.template.inUseChanged',
      'key.template.listEmpty',
      'key.template.errorList',
      'key.template.retry',
      'key.template.errorSave',
      'key.template.errorNameInvalid',
      'key.template.errorNameTaken',
      'key.template.errorRename',
      'key.template.errorDelete',
      'key.template.errorDownload',
      'key.template.savedAt',
      'key.template.loaded',
      'key.template.notForThisMap',
      'key.template.renamed',
      'key.template.deleted',
      'key.template.downloaded',
      'key.template.browserOnly',
      'key.template.browserMove',
      'key.template.browserMoved',
      'key.template.errorNotJson',
      'key.template.errorWrongKind',
      'key.template.errorWrongVersion',
      'key.template.errorVisible',
      'key.template.errorOpacity',
      'key.template.errorBoundaries',
      'key.template.errorGeneric',
      'key.template.apply',
      'key.template.delete',
    ];
    for (const lng of ['en', 'es', 'pt', 'fr', 'id']) {
      for (const key of keys) {
        const raw = i18n.getResource(lng, 'map', key);
        expect(typeof raw, `${lng}:${key} missing`).toBe('string');
        expect(String(raw).trim()).not.toBe('');
        expect(i18n.t(key, { ns: 'map', lng })).not.toBe(key);
      }
    }
  });

  it('non-en catalogs translate the template control copy', () => {
    for (const lng of ['es', 'pt', 'fr', 'id']) {
      expect(i18n.t('key.template.save', { ns: 'map', lng })).not.toBe(
        i18n.t('key.template.save', { ns: 'map', lng: 'en' }),
      );
    }
  });
});
