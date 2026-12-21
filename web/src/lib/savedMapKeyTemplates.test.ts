// SPDX-License-Identifier: Apache-2.0
//
// The saved-configuration list is the server's folder. This module holds the server's last answer and nothing else:
// every change goes to the server and the answer replaces what is held. Payloads are validated through the real
// parser (`parseTemplate`), so a file that would not load is not listed.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAP_KEY_TEMPLATE_KIND, MAP_KEY_TEMPLATE_VERSION, type MapKeyTemplateFile } from './mapKeyTemplate';
import {
  clearBrowserSavedMapKeyTemplates,
  deleteMapConfiguration,
  getBrowserSavedMapKeyTemplates,
  getMapConfigurationStoreSnapshot,
  getSavedMapKeyTemplate,
  getSavedMapKeyTemplates,
  getSavedMapKeyTemplatesSnapshot,
  refreshSavedMapKeyTemplates,
  renameMapConfiguration,
  saveMapConfiguration,
  subscribeSavedMapKeyTemplates,
} from './savedMapKeyTemplates';
import { installFakeConfigurationServer, type FakeConfigurationServer } from '../test/mapConfigurationServer';

const BROWSER_KEY = 'lucanalytics.savedMapKeyTemplates';

const payload = (overrides: object = {}): MapKeyTemplateFile => ({
  kind: MAP_KEY_TEMPLATE_KIND,
  version: MAP_KEY_TEMPLATE_VERSION,
  name: 'my-config',
  visible: { parcels: true, 'pixel-jrc': false },
  opacity: { 'pixel-jrc': 0.55 },
  showPixelBoundaries: true,
  color: { parcels: '#c6ec6a' },
  ...overrides,
} as unknown as MapKeyTemplateFile);

let server: FakeConfigurationServer;
beforeEach(() => {
  server = installFakeConfigurationServer();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the list is the folder', () => {
  it('holds nothing before the server is asked, and the first subscriber asks', async () => {
    server.files.set('a.mpky', payload({ name: 'a' }));
    expect(getSavedMapKeyTemplates()).toEqual([]);
    expect(getMapConfigurationStoreSnapshot().status).toBe('idle');
    const listener = vi.fn();
    const unsubscribe = subscribeSavedMapKeyTemplates(listener);
    await vi.waitFor(() => expect(getMapConfigurationStoreSnapshot().status).toBe('ready'));
    expect(getSavedMapKeyTemplates().map((e) => e.name)).toEqual(['a.mpky']);
    expect(getMapConfigurationStoreSnapshot().folder).toBe('/mnt/c/LocalFiles/LUC-Analytics-configs');
    expect(getMapConfigurationStoreSnapshot().folderWindows).toBe('C:\\LocalFiles\\LUC-Analytics-configs');
    expect(listener).toHaveBeenCalled();
    unsubscribe();
  });

  it('a file put in or taken out of the folder by hand shows after a refresh', async () => {
    await refreshSavedMapKeyTemplates();
    server.files.set('by-hand.mpky', payload({ name: 'hand' }));
    await refreshSavedMapKeyTemplates();
    expect(getSavedMapKeyTemplate('by-hand.mpky')).not.toBeNull();
    server.files.delete('by-hand.mpky');
    await refreshSavedMapKeyTemplates();
    expect(getSavedMapKeyTemplate('by-hand.mpky')).toBeNull();
  });

  it('a file that would not load as a configuration is not listed', async () => {
    server.files.set('good.mpky', payload());
    server.files.set('future.mpky', { ...payload(), version: MAP_KEY_TEMPLATE_VERSION + 1 });
    server.files.set('bad.mpky', { ...payload(), visible: 'nope' });
    await refreshSavedMapKeyTemplates();
    expect(getSavedMapKeyTemplates().map((e) => e.name)).toEqual(['good.mpky']);
  });

  it('the snapshot keeps its identity until the list changes', async () => {
    await refreshSavedMapKeyTemplates();
    const first = getSavedMapKeyTemplatesSnapshot();
    expect(getSavedMapKeyTemplatesSnapshot()).toBe(first);
    await saveMapConfiguration({ name: 'a.mpky', payload: payload() }, { overwrite: false });
    expect(getSavedMapKeyTemplatesSnapshot()).not.toBe(first);
  });

  it('an unreachable server keeps the held list and says so', async () => {
    server.files.set('a.mpky', payload());
    await refreshSavedMapKeyTemplates();
    server.failWith = 503;
    expect(await refreshSavedMapKeyTemplates()).toBe(false);
    expect(getMapConfigurationStoreSnapshot().status).toBe('unreachable');
    expect(getSavedMapKeyTemplates().map((e) => e.name)).toEqual(['a.mpky']);
    server.failWith = null;
    expect(await refreshSavedMapKeyTemplates()).toBe(true);
    expect(getMapConfigurationStoreSnapshot().status).toBe('ready');
  });
});

describe('changes go to the server', () => {
  it('save writes the file and nothing in browser storage', async () => {
    expect(await saveMapConfiguration({ name: 'a.mpky', payload: payload({ name: 'a' }) }, { overwrite: false })).toBe('saved');
    expect(server.files.get('a.mpky')).toEqual(payload({ name: 'a' }));
    expect(getSavedMapKeyTemplate('a.mpky')?.payload.name).toBe('a');
    expect(localStorage.getItem(BROWSER_KEY)).toBeNull();
  });

  it('an existing name is refused unless overwrite is set', async () => {
    await saveMapConfiguration({ name: 'a.mpky', payload: payload({ name: 'first' }) }, { overwrite: false });
    expect(await saveMapConfiguration({ name: 'a.mpky', payload: payload({ name: 'second' }) }, { overwrite: false })).toBe('name-taken');
    expect((server.files.get('a.mpky') as MapKeyTemplateFile).name).toBe('first');
    expect(await saveMapConfiguration({ name: 'a.mpky', payload: payload({ name: 'second' }) }, { overwrite: true })).toBe('saved');
    expect(getSavedMapKeyTemplate('a.mpky')?.payload.name).toBe('second');
  });

  it('a payload that would not load is never sent', async () => {
    const bad = { ...payload(), opacity: { x: 7 } } as MapKeyTemplateFile;
    expect(await saveMapConfiguration({ name: 'bad.mpky', payload: bad }, { overwrite: false })).toBe('failed');
    expect(server.calls).toEqual([]);
  });

  it('a failed save reports failure and leaves the held list alone', async () => {
    await saveMapConfiguration({ name: 'a.mpky', payload: payload() }, { overwrite: false });
    server.failWith = 503;
    expect(await saveMapConfiguration({ name: 'b.mpky', payload: payload() }, { overwrite: false })).toBe('failed');
    expect(getSavedMapKeyTemplates().map((e) => e.name)).toEqual(['a.mpky']);
  });

  it('rename and delete change the folder', async () => {
    await saveMapConfiguration({ name: 'a.mpky', payload: payload() }, { overwrite: false });
    await saveMapConfiguration({ name: 'b.mpky', payload: payload() }, { overwrite: false });
    expect(await renameMapConfiguration('a.mpky', 'b.mpky')).toBe('name-taken');
    expect(await renameMapConfiguration('a.mpky', 'c.mpky')).toBe('renamed');
    expect(Array.from(server.files.keys()).sort()).toEqual(['b.mpky', 'c.mpky']);
    expect(await deleteMapConfiguration('b.mpky')).toBe('deleted');
    expect(getSavedMapKeyTemplates().map((e) => e.name)).toEqual(['c.mpky']);
    expect(await deleteMapConfiguration('b.mpky')).toBe('failed');
  });
});

describe("what an older version left in this browser's storage", () => {
  it('is read, never written, and can be forgotten', () => {
    expect(getBrowserSavedMapKeyTemplates()).toEqual([]);
    localStorage.setItem(BROWSER_KEY, JSON.stringify([{ name: 'old.mpky', payload: payload() }, { name: 'bad.mpky', payload: { kind: 'x' } }]));
    expect(getBrowserSavedMapKeyTemplates().map((e) => e.name)).toEqual(['old.mpky']);
    localStorage.setItem(BROWSER_KEY, '{not json');
    expect(getBrowserSavedMapKeyTemplates()).toEqual([]);
    clearBrowserSavedMapKeyTemplates();
    expect(localStorage.getItem(BROWSER_KEY)).toBeNull();
  });
});
