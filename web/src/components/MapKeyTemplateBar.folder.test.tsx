// SPDX-License-Identifier: Apache-2.0
//
// The Configuration panel over a folder on the server: the list is the folder, a save writes there with no file window
// and no browser pop-up, the saved configuration becomes the one in use, and a failure says what failed.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import i18n from '../lib/i18n';
import MapKey from './MapKey';
import { baseLayers } from './MapKey.template.testSupport';
import { getActiveMapKeyTemplate, setActiveMapKeyTemplate, setLayerVisibility } from '../lib/prefs';
import { MAP_KEY_TEMPLATE_KIND, MAP_KEY_TEMPLATE_VERSION, type MapKeyTemplateFile } from '../lib/mapKeyTemplate';
import * as templateFile from '../lib/mapKeyTemplate';
import { installFakeConfigurationServer, type FakeConfigurationServer } from '../test/mapConfigurationServer';

vi.mock('../lib/rleaflet', () => ({
  useMapZoom: () => null,
  useDevicePixelRatio: () => 1,
  Pane: ({ children }: any) => <div>{children}</div>,
  GeoJSON: () => <div />,
  Circle: () => <div />,
  Rectangle: () => <div />,
}));

const PARITY = 'post2020_w2_validated';
const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(`key.template.${key}`, { ns: 'map', ...opts }) as string;
const file = (name: string, extra: object = {}): MapKeyTemplateFile => ({
  kind: MAP_KEY_TEMPLATE_KIND, version: MAP_KEY_TEMPLATE_VERSION, name,
  visible: { 'pixel-jrc': true, parcels: true }, opacity: { 'pixel-jrc': 1 }, showPixelBoundaries: false, color: {},
  ...extra,
} as unknown as MapKeyTemplateFile);
const both = (name: string): MapKeyTemplateFile =>
  file(name, { covers: ['post2020_alerts', 'ef'], sections: { ef: { visible: {}, opacity: {} } } });

const tree = (group: 'post2020_alerts' | 'ef' = 'post2020_alerts', onTemplateLoad = () => {}) => (
  <MapKey layers={baseLayers} visible={{ 'pixel-jrc': true, parcels: true }} opacity={{ 'pixel-jrc': 1 }}
    onToggle={() => {}} onOpacityChange={() => {}} onTemplateLoad={onTemplateLoad} section="config" parityState={PARITY} group={group} />
);
const names = () => Array.from(document.querySelectorAll('.map-key-template-item-name')).map((n) => n.textContent);
const button = (label: string) => screen.getByRole('button', { name: label });
const listed = async (count: number) => waitFor(() => expect(names()).toHaveLength(count));

let server: FakeConfigurationServer;
beforeEach(() => {
  server = installFakeConfigurationServer();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the list is the folder', () => {
  it('shows every file in the folder with its whole name, and names the folder', async () => {
    const long = 'mapkey_0001_post-alerts_ef_a-rather-long-descriptive-name.mpky';
    server.files.set(long, both('long'));
    server.files.set('soy.mpky', both('soy'));
    render(tree());
    await listed(2);
    expect(names().sort()).toEqual([long, 'soy.mpky']);
    expect(screen.getByTestId('map-key-template-folder').textContent).toBe('C:\\LocalFiles\\LUC-Analytics-configs');
    expect(document.querySelector('.map-key-template-item')?.getAttribute('title')).toMatch(/^C:\\LocalFiles\\LUC-Analytics-configs\\.+\.mpky$/);
    // no drop-down, and no "groups to save" choice
    expect(document.querySelector('select')).toBeNull();
    expect(document.querySelector('input[type="checkbox"].map-key-template-save-group, .map-key-template-save-groups')).toBeNull();
  });

  it('an empty folder says so; an unreachable one says so and can be retried', async () => {
    server.failWith = 503;
    render(tree());
    await screen.findByText(t('errorList'));
    server.failWith = null;
    fireEvent.click(button(t('retry')));
    await screen.findByText(t('listEmpty'));
    expect(screen.queryByText(t('errorList'))).toBeNull();
  });
});

describe('save', () => {
  it('Save as new writes the file on the server, lists it, and makes it the one in use, with no pop-up or download', async () => {
    const confirm = vi.spyOn(window, 'confirm');
    const download = vi.spyOn(templateFile, 'downloadBlob');
    render(tree());
    await screen.findByText(t('listEmpty'));
    fireEvent.click(button(t('saveAsNew')));
    const input = screen.getByLabelText(t('newNameLabel')) as HTMLInputElement;
    expect(input.value).toMatch(/^mapkey_\d{4}.*\.mpky$/);
    fireEvent.change(input, { target: { value: 'soy-2026' } });
    fireEvent.click(button(t('save')));
    await listed(1);
    expect(names()).toEqual(['soy-2026.mpky']);
    const saved = server.files.get('soy-2026.mpky') as MapKeyTemplateFile;
    expect(saved.kind).toBe(MAP_KEY_TEMPLATE_KIND);
    // every configuration holds every map group
    expect(saved.covers).toEqual(['post2020_alerts', 'ef']);
    expect(getActiveMapKeyTemplate('post2020_alerts')?.name).toBe('soy-2026.mpky');
    expect(getActiveMapKeyTemplate('ef')?.name).toBe('soy-2026.mpky');
    expect(screen.getByText(t('inUse'))).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('soy-2026.mpky');
    expect(confirm).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
    expect(screen.queryByTestId('map-key-template-ask')).toBeNull();
  });

  it('a name already in the folder is asked about inside the panel, however long the answer takes', async () => {
    server.files.set('soy.mpky', both('old'));
    const confirm = vi.spyOn(window, 'confirm');
    render(tree());
    await listed(1);
    fireEvent.click(button(t('saveAsNew')));
    fireEvent.change(screen.getByLabelText(t('newNameLabel')), { target: { value: 'soy.mpky' } });
    fireEvent.click(button(t('save')));
    await screen.findByText(t('replaceAsk', { name: 'soy.mpky' }));
    expect((server.files.get('soy.mpky') as MapKeyTemplateFile).name).toBe('old');
    // the answer is an ordinary button: nothing here depends on how recently the user clicked
    fireEvent.click(button(t('replace')));
    await waitFor(() => expect((server.files.get('soy.mpky') as MapKeyTemplateFile).name).toBe('soy'));
    expect(getActiveMapKeyTemplate('post2020_alerts')?.name).toBe('soy.mpky');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('Cancel on the replace question writes nothing', async () => {
    server.files.set('soy.mpky', both('old'));
    render(tree());
    await listed(1);
    fireEvent.click(button(t('saveAsNew')));
    fireEvent.change(screen.getByLabelText(t('newNameLabel')), { target: { value: 'soy' } });
    fireEvent.click(button(t('save')));
    await screen.findByText(t('replaceAsk', { name: 'soy.mpky' }));
    fireEvent.click(button(t('cancel')));
    expect(screen.queryByTestId('map-key-template-ask')).toBeNull();
    expect((server.files.get('soy.mpky') as MapKeyTemplateFile).name).toBe('old');
  });

  it('Save to the configuration in use replaces its file in one click', async () => {
    server.files.set('cfg.mpky', both('cfg'));
    setActiveMapKeyTemplate({ name: 'cfg.mpky' }, 'post2020_alerts');
    render(tree());
    await listed(1);
    act(() => setLayerVisibility('parcels', false, 'post2020_alerts'));
    await screen.findByText(t('inUseChanged'));
    const before = server.calls.length;
    fireEvent.click(button(t('saveChanges', { name: 'cfg.mpky' })));
    await waitFor(() => expect(server.calls.length).toBe(before + 1));
    expect(server.calls[before].body).toMatchObject({ name: 'cfg.mpky', overwrite: true });
  });

  it('a failed save says "Could not save", and the next good save clears it', async () => {
    render(tree());
    await screen.findByText(t('listEmpty'));
    server.failWith = 503;
    fireEvent.click(button(t('saveAsNew')));
    fireEvent.change(screen.getByLabelText(t('newNameLabel')), { target: { value: 'a' } });
    fireEvent.click(button(t('save')));
    expect((await screen.findByRole('alert')).textContent).toBe(t('errorSave'));
    expect(screen.queryByText(t('errorGeneric'))).toBeNull();
    server.failWith = null;
    fireEvent.click(button(t('save')));
    await listed(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a name that cannot be a file name is refused before anything is sent', async () => {
    render(tree());
    await screen.findByText(t('listEmpty'));
    const before = server.calls.length;
    fireEvent.click(button(t('saveAsNew')));
    fireEvent.change(screen.getByLabelText(t('newNameLabel')), { target: { value: '   ' } });
    expect((button(t('save')) as HTMLButtonElement).disabled).toBe(true);
    expect(server.calls.length).toBe(before);
  });
});

describe('use, rename, delete', () => {
  it('Use applies the selected configuration and marks it in use', async () => {
    server.files.set('a.mpky', both('a'));
    server.files.set('b.mpky', both('b'));
    const onLoad = vi.fn();
    render(tree('post2020_alerts', onLoad));
    await listed(2);
    fireEvent.click(screen.getByRole('radio', { name: /b\.mpky/ }));
    fireEvent.click(button(t('apply')));
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(getActiveMapKeyTemplate('post2020_alerts')?.name).toBe('b.mpky');
  });

  it('Use on a file with no settings for this map says so and leaves this map alone', async () => {
    server.files.set('post-only.mpky', file('post-only'));
    const onLoad = vi.fn();
    render(tree('ef', onLoad));
    await listed(1);
    fireEvent.click(screen.getByRole('radio', { name: /post-only\.mpky/ }));
    fireEvent.click(button(t('apply')));
    expect(onLoad).not.toHaveBeenCalled();
    expect(getActiveMapKeyTemplate('ef')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('post-only.mpky');
    expect(screen.getByRole('status').textContent).not.toBe(t('loaded', { name: 'post-only.mpky', groups: '' }));
  });

  it('Rename moves the file and the configuration stays in use under its new name', async () => {
    server.files.set('a.mpky', both('a'));
    setActiveMapKeyTemplate({ name: 'a.mpky' }, 'post2020_alerts');
    render(tree());
    await listed(1);
    fireEvent.click(button(t('rename')));
    fireEvent.change(screen.getByLabelText(t('renameLabel', { name: 'a.mpky' })), { target: { value: 'better' } });
    fireEvent.click(within('map-key-template-ask', t('rename')));
    await waitFor(() => expect(names()).toEqual(['better.mpky']));
    expect(Array.from(server.files.keys())).toEqual(['better.mpky']);
    expect(getActiveMapKeyTemplate('post2020_alerts')?.name).toBe('better.mpky');
  });

  it('Delete names the file path, asks inside the panel, removes the file and clears the pointer', async () => {
    server.files.set('a.mpky', both('a'));
    setActiveMapKeyTemplate({ name: 'a.mpky' }, 'post2020_alerts');
    setActiveMapKeyTemplate({ name: 'a.mpky' }, 'ef');
    const confirm = vi.spyOn(window, 'confirm');
    render(tree());
    await listed(1);
    fireEvent.click(button(t('delete')));
    await screen.findByText(t('deleteAsk', { path: 'C:\\LocalFiles\\LUC-Analytics-configs\\a.mpky' }));
    expect(server.files.has('a.mpky')).toBe(true);
    fireEvent.click(within('map-key-template-ask', t('delete')));
    await screen.findByText(t('listEmpty'));
    expect(server.files.size).toBe(0);
    expect(getActiveMapKeyTemplate('post2020_alerts')).toBeNull();
    expect(getActiveMapKeyTemplate('ef')).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe('files to and from this computer', () => {
  const choose = (name: string, content: unknown) => {
    const input = screen.getByLabelText(t('addAriaLabel')) as HTMLInputElement;
    const picked = new File([typeof content === 'string' ? content : JSON.stringify(content)], name, { type: 'application/json' });
    fireEvent.change(input, { target: { files: [picked] } });
  };

  it('Add from this computer puts the file in the folder, lists it and uses it', async () => {
    const onLoad = vi.fn();
    render(tree('post2020_alerts', onLoad));
    await screen.findByText(t('listEmpty'));
    choose('from-colleague.mpky', both('colleague'));
    await listed(1);
    expect(names()).toEqual(['from-colleague.mpky']);
    expect((server.files.get('from-colleague.mpky') as MapKeyTemplateFile).name).toBe('colleague');
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(getActiveMapKeyTemplate('post2020_alerts')?.name).toBe('from-colleague.mpky');
  });

  it('a file that is not a configuration is refused with the reason and nothing is written', async () => {
    render(tree());
    await screen.findByText(t('listEmpty'));
    choose('notes.mpky', '{not json');
    expect((await screen.findByRole('alert')).textContent).toBe(t('errorNotJson'));
    expect(server.files.size).toBe(0);
  });

  it('a name already in the folder with other settings is asked about before it is replaced', async () => {
    server.files.set('soy.mpky', both('mine'));
    render(tree());
    await listed(1);
    choose('soy.mpky', both('theirs'));
    await screen.findByText(t('addReplaceAsk', { name: 'soy.mpky' }));
    expect((server.files.get('soy.mpky') as MapKeyTemplateFile).name).toBe('mine');
    fireEvent.click(button(t('replace')));
    await waitFor(() => expect((server.files.get('soy.mpky') as MapKeyTemplateFile).name).toBe('theirs'));
  });

  it('Download a copy hands this device the selected file as it is in the folder', async () => {
    server.files.set('soy.mpky', both('soy'));
    const download = vi.spyOn(templateFile, 'downloadBlob').mockReturnValue(true);
    render(tree());
    await listed(1);
    fireEvent.click(screen.getByRole('radio', { name: /soy\.mpky/ }));
    fireEvent.click(button(t('download')));
    expect(download).toHaveBeenCalledTimes(1);
    expect(download.mock.calls[0][0]).toBe('soy.mpky');
    expect(JSON.parse(download.mock.calls[0][1] as string).name).toBe('soy');
  });
});

describe("configurations an older version kept in this browser", () => {
  it('are offered once, moved into the folder (a clashing name gets a number), then forgotten', async () => {
    server.files.set('soy.mpky', both('folder'));
    localStorage.setItem('lucanalytics.savedMapKeyTemplates', JSON.stringify([
      { name: 'soy.mpky', payload: both('browser') },
      { name: 'palm.mpky', payload: both('palm') },
    ]));
    render(tree());
    await listed(1);
    screen.getByText(t('browserOnly', { count: 2 }));
    fireEvent.click(button(t('browserMove')));
    await listed(3);
    expect(Array.from(server.files.keys()).sort()).toEqual(['palm.mpky', 'soy-2.mpky', 'soy.mpky']);
    expect((server.files.get('soy.mpky') as MapKeyTemplateFile).name).toBe('folder');
    expect((server.files.get('soy-2.mpky') as MapKeyTemplateFile).name).toBe('browser');
    expect(localStorage.getItem('lucanalytics.savedMapKeyTemplates')).toBeNull();
    expect(screen.queryByText(t('browserOnly', { count: 2 }))).toBeNull();
  });
});

/** The button with this label inside the element with this test id (the panel can show the same word twice). */
function within(testId: string, label: string): HTMLElement {
  const found = Array.from(screen.getByTestId(testId).querySelectorAll('button')).find((b) => b.textContent === label);
  if (!found) throw new Error(`no "${label}" button in ${testId}`);
  return found;
}
