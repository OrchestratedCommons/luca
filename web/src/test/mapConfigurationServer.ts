// SPDX-License-Identifier: Apache-2.0
//
// TEST SUPPORT: a stand-in for `/api/map-configurations` (app/api/routers/map_configurations.py). It holds the folder
// in memory and answers the four routes the way the server does: every success is the whole folder, newest first; a
// refusal carries the server's code and status.
//
// Two ways in:
//  - `installMemoryConfigurationFolder` (test/setup.ts installs one before every test) answers the store directly, so
//    a test that only needs "a folder exists" does nothing at all;
//  - `installFakeConfigurationServer` answers `fetch`, so the store's real request path is the thing under test.

import { vi } from 'vitest';
import { ApiError } from '../api/client';
import { setMapConfigurationTransportForTest, setSavedMapKeyTemplatesForTest } from '../lib/savedMapKeyTemplates';

export interface FakeConfigurationServer {
  /** The folder: file name -> payload. Tests may put files in or take them out "by hand". */
  files: Map<string, unknown>;
  /** Every request made, in order. */
  calls: Array<{ method: string; path: string; body: any }>;
  /** When set, every request fails with this status (a server that cannot write, or is down). */
  failWith: number | null;
  folder: string;
  folderWindows: string | null;
}

interface Answer {
  status: number;
  body: any;
}

const NAME = /^[^\\/:*?"<>|.][^\\/:*?"<>|]*\.mpky$/;

function makeServer(folder: string, folderWindows: string | null) {
  const server: FakeConfigurationServer = { files: new Map(), calls: [], failWith: null, folder, folderWindows };
  let clock = Date.parse('2026-11-16T10:00:00Z');
  const stamps = new Map<string, string>();
  const stamp = (name: string) => {
    clock += 60_000;
    stamps.set(name, new Date(clock).toISOString());
  };
  const refuse = (status: number, code: string): Answer => ({ status, body: { detail: { code, message: code } } });
  const list = (): Answer => ({
    status: 200,
    body: {
      folder: server.folder,
      folder_windows: server.folderWindows,
      items: Array.from(server.files.entries())
        .map(([name, payload]) => ({ name, saved_at: stamps.get(name) ?? '2026-11-16T09:00:00.000Z', payload }))
        .sort((a, b) => b.saved_at.localeCompare(a.saved_at)),
    },
  });
  const handle = (method: string, path: string, body: any): Answer => {
    server.calls.push({ method, path, body });
    if (server.failWith !== null) return refuse(server.failWith, 'folder_unavailable');
    if (method === 'GET') return list();
    if (path.endsWith('/rename')) {
      if (!server.files.has(body.name)) return refuse(404, 'not_found');
      if (!NAME.test(body.new_name)) return refuse(422, 'name_invalid');
      if (server.files.has(body.new_name)) return refuse(409, 'name_taken');
      server.files.set(body.new_name, server.files.get(body.name));
      server.files.delete(body.name);
      stamp(body.new_name);
      return list();
    }
    if (path.endsWith('/delete')) {
      if (!server.files.delete(body.name)) return refuse(404, 'not_found');
      return list();
    }
    if (!NAME.test(body.name)) return refuse(422, 'name_invalid');
    if (server.files.has(body.name) && !body.overwrite) return refuse(409, 'name_taken');
    server.files.set(body.name, body.payload);
    stamp(body.name);
    return list();
  };
  return { server, handle, stamp, list };
}

let memory: ReturnType<typeof makeServer> | null = null;

/** A folder that answers the store directly (no `fetch`). test/setup.ts installs a fresh, empty one before every test. */
export function installMemoryConfigurationFolder(): FakeConfigurationServer {
  const made = makeServer('/srv/map-configurations', null);
  memory = made;
  setMapConfigurationTransportForTest(async (path, init) => {
    const answer = made.handle((init?.method ?? 'GET').toUpperCase(), path, init?.body ? JSON.parse(String(init.body)) : undefined);
    if (answer.status !== 200) throw new ApiError(answer.status, answer.body.detail.message, answer.body.detail.code);
    return answer.body;
  });
  return made.server;
}

/** The memory folder of the running test. */
export function memoryConfigurationFolder(): FakeConfigurationServer {
  if (memory === null) throw new Error('no memory configuration folder is installed');
  return memory.server;
}

/** Put one configuration file in the memory folder and have the list show it at once, as a page that has already read
 *  the folder would. A payload that would not load is in the folder but not in the list, as with the real one. */
export function addSavedMapKeyTemplateForTest(entry: { name: string; payload: unknown }): void {
  if (memory === null) throw new Error('no memory configuration folder is installed');
  memory.server.files.set(entry.name, entry.payload);
  memory.stamp(entry.name);
  const body = memory.list().body;
  setSavedMapKeyTemplatesForTest(body.items, { folder: body.folder, folderWindows: body.folder_windows });
}

/** Answer `fetch` as the server would, with the store on its real request path. Requests to any other path fail as a
 *  network error would. */
export function installFakeConfigurationServer(
  folder = '/mnt/c/LocalFiles/LUC-Analytics-configs',
  folderWindows: string | null = 'C:\\LocalFiles\\LUC-Analytics-configs',
): FakeConfigurationServer {
  const made = makeServer(folder, folderWindows);
  setMapConfigurationTransportForTest(null);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^https?:\/\/[^/]+/, '');
    if (!path.startsWith('/api/map-configurations')) throw new TypeError('network');
    const answer = made.handle((init?.method ?? 'GET').toUpperCase(), path, init?.body ? JSON.parse(String(init.body)) : undefined);
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  }));
  return made.server;
}
