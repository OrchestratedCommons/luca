// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import i18n from '../lib/i18n';
import MapKey from './MapKey';
import { MAP_KEY_TEMPLATE_KIND } from '../lib/mapKeyTemplate';
import { setActiveMapKeyTemplate } from '../lib/prefs';
import { DEFAULT_THEME_PACK } from '../lib/palette';
import { memoryConfigurationFolder } from '../test/mapConfigurationServer';
import { baseLayers, saveAsNewButton, addButton, fileInput, newNameInput, loadFile, saveNew } from './MapKey.template.testSupport';

// rleaflet mock, same surface as MapLayers.test.tsx.
vi.mock('../lib/rleaflet', () => ({
  useMapZoom: () => null,
  useDevicePixelRatio: () => 1,
  Pane: ({ name, style, children }: any) => (
    <div data-testid="pane" data-pane={name} data-zindex={style?.zIndex}>
      {children}
    </div>
  ),
  GeoJSON: () => <div data-testid="map-el" />,
  Circle: () => <div data-testid="map-el" data-role="alert-circle" />,
  Rectangle: () => <div data-testid="rectangle" />,
}));

const SEQ_KEY = 'lucanalytics.mapKeyTemplateSeq';
const t = (key: string) => i18n.t(key, { ns: 'map' }) as string;
const names = () => Array.from(document.querySelectorAll('.map-key-template-item-name')).map((n) => n.textContent);

const mount = (props: Record<string, unknown> = {}) =>
  render(
    <MapKey
      layers={baseLayers}
      visible={{ 'pixel-jrc': true, parcels: true }}
      opacity={{ 'pixel-jrc': 1 }}
      onToggle={() => {}}
      onOpacityChange={() => {}}
      onTemplateLoad={() => {}}
      {...props}
    />,
  );

const validFile = (name: string) =>
  JSON.stringify({
    kind: MAP_KEY_TEMPLATE_KIND,
    version: 1,
    name,
    savedAt: '2026-08-23T21:14:07.000Z',
    visible: {},
    opacity: {},
    showPixelBoundaries: true,
  });

describe('MapKey template bar', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('renders a template row as the LAST child of the body with the save and add controls from the catalog', () => {
    const { container } = mount();
    const body = container.querySelector('.map-key-body');
    expect(body).toBeTruthy();
    const children = Array.from(body!.children);
    expect(children[children.length - 1].classList.contains('map-key-template-row')).toBe(true);
    // The preview footnote block no longer sits above the row.
    expect(children.findIndex((c) => c.classList.contains('map-key-footnote'))).toBe(-1);

    expect(saveAsNewButton().textContent).toBe(t('key.template.saveAsNew'));
    expect(addButton().textContent).toBe(t('key.template.add'));
    expect(saveAsNewButton().textContent).not.toBe('key.template.saveAsNew');
    expect(addButton().textContent).not.toBe('key.template.add');
  });

  it('the first save writes mapkey_0001.mpky to the folder, and its content matches the live panel state', async () => {
    const liveVisible = { parcels: true, 'pixel-jrc': false };
    const liveOpacity = { 'pixel-jrc': 0.55 };
    mount({ visible: liveVisible, opacity: liveOpacity, showPixelBoundaries: false });

    const { name, doc } = await saveNew();
    expect(name).toBe('mapkey_0001.mpky');
    expect(memoryConfigurationFolder().files.get('mapkey_0001.mpky')).toEqual(doc);
    expect(doc.kind).toBe(MAP_KEY_TEMPLATE_KIND);
    expect(doc.version).toBe(1);
    expect(doc.name).toBe('mapkey_0001');
    expect(doc.visible).toEqual(liveVisible);
    expect(doc.opacity).toEqual(liveOpacity);
    expect(doc.showPixelBoundaries).toBe(false);
    expect(typeof doc.savedAt).toBe('string');
    await waitFor(() => expect(names()).toEqual(['mapkey_0001.mpky']));
  });

  // The save-time resolution ladder must treat an explicit null alertRange as a real "no range"
  // state (the user is currently viewing no alert filter), not as an absent field that falls
  // through to the persisted active record. Collapsing them would write a stale range the user is
  // not looking at into the saved .mpky: a missing value read as an absent instruction.
  it('RED: a save with explicit null alertRange does NOT write the stale persisted record range', async () => {
    // A persisted active record carries a range the user is NOT currently viewing.
    setActiveMapKeyTemplate({ name: 'stale.mpky', alertRange: { start: '2019-01-01', end: '2019-12-31' } });
    // The owning mount currently has NO alert range (extras.alertRange === null).
    mount({ extras: { alertRange: null } });
    const { doc } = await saveNew();
    // The saved file must NOT carry the stale record range — the user is viewing no range.
    expect('alertRange' in doc).toBe(false);
  });

  // The owning mount's imagery period and zoom reach the saved file; there is no persisted fallback.
  it('a save writes the mount-supplied imagery period and zoom', async () => {
    mount({ extras: { basemap: 'planet', imagery: { granularity: 'month', value: '2024-03' }, zoom: 12 } });
    const { doc } = await saveNew();
    expect(doc.imagery).toEqual({ granularity: 'month', value: '2024-03' });
    expect(doc.zoom).toBe(12);
  });

  it('the sequence advances across saves and survives reload via localStorage', async () => {
    const view = mount();
    expect((await saveNew()).doc.name).toBe('mapkey_0001');
    await waitFor(() => expect(localStorage.getItem(SEQ_KEY)).toBe('2'));
    view.unmount();

    // Remount (simulating reload): the next save is offered mapkey_0002.mpky.
    mount();
    expect((await saveNew()).name).toBe('mapkey_0002.mpky');
  });

  it('with localStorage throwing, save still writes mapkey_0001.mpky', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    mount();
    expect((await saveNew()).name).toBe('mapkey_0001.mpky');
    expect(memoryConfigurationFolder().files.has('mapkey_0001.mpky')).toBe(true);
  });

  it('NEGATIVE CONTROL: a failed save does NOT advance the sequence (number never burned) and says what failed', async () => {
    memoryConfigurationFolder().failWith = 503;
    mount();
    await saveNew();
    // The number was NOT burned.
    expect(localStorage.getItem(SEQ_KEY)).toBeNull();
    // The failure names the save, not a load. (The folder is down for the list too, which says so in its own alert.)
    expect((await screen.findByText(t('key.template.errorSave'))).getAttribute('role')).toBe('alert');

    // A subsequent SUCCESSFUL save still uses mapkey_0001.mpky (seq still 1), and the error is gone.
    memoryConfigurationFolder().failWith = null;
    fireEvent.click(screen.getByRole('button', { name: t('key.template.save') }));
    await waitFor(() => expect(names()).toEqual(['mapkey_0001.mpky']));
    await waitFor(() => expect(localStorage.getItem(SEQ_KEY)).toBe('2'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a failed save under a typed name leaves the sequence unchanged and surfaces the error', async () => {
    memoryConfigurationFolder().failWith = 503;
    mount();
    await saveNew('my-forest-config.mpky');
    expect(localStorage.getItem(SEQ_KEY)).toBeNull();
    expect((await screen.findByText(t('key.template.errorSave'))).getAttribute('role')).toBe('alert');
  });

  it('the offered name is the current default, and it can be saved as it is', () => {
    mount();
    fireEvent.click(saveAsNewButton());
    expect(newNameInput().value).toBe('mapkey_0001.mpky');
    expect((screen.getByRole('button', { name: t('key.template.save') }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a user-chosen name is the file name in the folder and the name inside the file', async () => {
    mount();
    const { name, doc } = await saveNew('my-forest-config');
    expect(name).toBe('my-forest-config.mpky');
    expect(doc.name).toBe('my-forest-config');
    expect(memoryConfigurationFolder().files.has('my-forest-config.mpky')).toBe(true);
  });

  it('rename-then-add round trip uses the ACTUAL saved file', async () => {
    const onTemplateLoad = vi.fn();
    const liveVisible = { 'pixel-jrc': false, parcels: true };
    const liveOpacity = { 'pixel-jrc': 0.55 };
    const liveColor = { parcels: '#ffd400' };
    const { container } = mount({
      visible: liveVisible, opacity: liveOpacity, showPixelBoundaries: true, color: liveColor,
      onShowPixelBoundariesChange: () => {}, onColorChange: () => {}, onTemplateLoad,
    });

    const { name, doc } = await saveNew('my-forest-config.mpky');
    expect(name).toBe('my-forest-config.mpky');

    // Feed the ACTUAL file, as it sits in the folder, back through the add path: not a hand-built fixture.
    const file = new File([JSON.stringify(doc)], name, { type: 'application/json' });
    fireEvent.change(fileInput(container), { target: { files: [file] } });

    await waitFor(() => expect(onTemplateLoad).toHaveBeenCalled());
    // A save writes the full current set, so basemap (always resolvable via getMapLayer) is carried in
    // the saved document and thus in the round-trip patch.
    expect(onTemplateLoad).toHaveBeenCalledWith({
      basemap: 'osm',
      visible: liveVisible,
      opacity: liveOpacity,
      showPixelBoundaries: true,
      color: liveColor,
      // A template saved without a pack loads with the default pack.
      theme: [...DEFAULT_THEME_PACK],
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([['B.mpky', 'B.mpky'], ['legacy.cfg', 'legacy.mpky']])('adding a valid file %s lists it as %s, selected and in use', async (given, listed) => {
    const onTemplateLoad = vi.fn();
    const { container } = mount({ onTemplateLoad });
    await loadFile(container, validFile('x'), given);
    await waitFor(() => expect(onTemplateLoad).toHaveBeenCalled());
    // The normalizer's .cfg -> .mpky rewrite, matching what a save writes.
    expect(names()).toEqual([listed]);
    expect(memoryConfigurationFolder().files.has(listed)).toBe(true);
    expect((screen.getByRole('radio', { name: new RegExp(listed.replace('.', '\\.')) }) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a MALFORMED file is not added and surfaces the inline error', async () => {
    const onTemplateLoad = vi.fn();
    const { container } = mount({ onTemplateLoad });
    await loadFile(container, 'not-json', 'broken.mpky');
    // findByRole waits for the async FileReader-driven load to commit the error state.
    expect((await screen.findByRole('alert')).textContent).toBe(t('key.template.errorNotJson'));
    expect(onTemplateLoad).not.toHaveBeenCalled();
    expect(memoryConfigurationFolder().files.size).toBe(0);
    expect(names()).toEqual([]);
  });

  it('a default-named save advances the sequence 1 -> 2', async () => {
    mount();
    await saveNew();
    await waitFor(() => expect(localStorage.getItem(SEQ_KEY)).toBe('2'));
  });

  it.each(['my-config.mpky', 'mapkey_0007.mpky'])('a renamed save (%s) does NOT advance the sequence (never burns a number)', async (name) => {
    mount();
    await saveNew(name);
    await waitFor(() => expect(names()).toEqual([name]));
    // Sequence unchanged (still at the fresh default of 1 => nothing stored).
    expect(localStorage.getItem(SEQ_KEY)).toBeNull();
  });

  it.each(['mapkey_0001.cfg', 'mapkey_0001'])('a name that normalizes to the default (%s) DOES advance', async (name) => {
    mount();
    await saveNew(name);
    await waitFor(() => expect(localStorage.getItem(SEQ_KEY)).toBe('2'));
  });

  it('an empty name DISABLES Save: nothing is sent, seq unchanged', () => {
    mount();
    fireEvent.click(saveAsNewButton());
    fireEvent.change(newNameInput(), { target: { value: '' } });
    const save = screen.getByRole('button', { name: t('key.template.save') }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(memoryConfigurationFolder().calls.filter((c) => c.method === 'POST')).toEqual([]);
    expect(localStorage.getItem(SEQ_KEY)).toBeNull();
  });

  it('a typed name does NOT persist across a reload', () => {
    const view = mount();
    fireEvent.click(saveAsNewButton());
    fireEvent.change(newNameInput(), { target: { value: 'my-forest-config.mpky' } });
    view.unmount();

    // Re-mount simulating reload: offered the current default again, NOT the user's last name.
    mount();
    fireEvent.click(saveAsNewButton());
    expect(newNameInput().value).toBe('mapkey_0001.mpky');
    expect(Object.keys(localStorage).some((k) => /template.?filename|filename/i.test(k))).toBe(false);
  });

  it('renders no template row when onTemplateLoad is absent (existing consumers unaffected)', () => {
    const { container } = mount({ onTemplateLoad: undefined });
    expect(container.querySelector('.map-key-template-row')).toBeNull();
  });
});
