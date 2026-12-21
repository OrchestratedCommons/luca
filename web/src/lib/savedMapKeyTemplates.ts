// SPDX-License-Identifier: Apache-2.0
//
// The saved-configuration list. The list IS a folder on the app server: one `.mpky` file per configuration
// (`/api/map-configurations`, app/core/mapconfigs.py). This module holds the last answer the server gave and nothing
// else; every change goes to the server, and the server's answer (the folder, re-read) replaces what is held here.
// There is no copy in the browser that could disagree with the folder.
//
// The ACTIVE slot stays a POINTER (`lucanalytics.activeMapKeyTemplate`, prefs.ts) to a configuration by name.
//
// Validation REUSES the persistence layer (`parseTemplate` from mapKeyTemplate.ts): there is no second parser here.
// A file in the folder that would not load as a configuration is not listed.
//
// Before the folder, the list was kept in this browser's storage. `getBrowserSavedMapKeyTemplates` reads what an
// older version left there so the panel can offer to move it into the folder; nothing writes that key any more.

import { ApiError, fetchJson } from '../api/client';
import { parseTemplate, type MapKeyTemplateFile } from './mapKeyTemplate';

export interface SavedMapKeyTemplate {
  /** The file name in the folder: `name.mpky` (same convention as `ActiveMapKeyTemplate.name`). */
  name: string;
  /** The full `.mpky` payload: the same content as the file. */
  payload: MapKeyTemplateFile;
  /** When the file was last written (ISO, UTC), as the server reads it from the file. */
  savedAt?: string;
}

/** Where the list comes from, as the server names it. `status` says whether the held list is a server answer. */
export interface MapConfigurationStore {
  status: 'idle' | 'loading' | 'ready' | 'unreachable';
  /** The folder on the server. */
  folder: string | null;
  /** The same folder as a Windows path, when the server can tell. */
  folderWindows: string | null;
}

interface ServerList {
  folder: string;
  folder_windows?: string | null;
  items: Array<{ name: unknown; saved_at?: unknown; payload: unknown }>;
}

const API = '/api/map-configurations';
const BROWSER_LIST_KEY = 'lucanalytics.savedMapKeyTemplates';

// --- THE LIST IS AN OBSERVABLE ---------------------------------------------------------------------------------------
// Two mounts each holding their own copy would drift apart inside one interaction (the map's chip and the panel are
// visible together), so both read ONE snapshot through `useSyncExternalStore`. The array and the store record are
// replaced, never mutated: a snapshot's identity changes exactly when its content does.
type Listener = () => void;
const listeners = new Set<Listener>();
let items: SavedMapKeyTemplate[] = [];
let store: MapConfigurationStore = { status: 'idle', folder: null, folderWindows: null };
let inFlight: Promise<boolean> | null = null;
// How a request reaches the server. Production never changes it; a test may stand a folder in for the server.
type Transport = (path: string, init?: RequestInit) => Promise<ServerList>;
const serverTransport: Transport = (path, init) => fetchJson<ServerList>(path, init);
let transport: Transport = serverTransport;

function emit(): void {
  for (const listener of Array.from(listeners)) listener();
}

function validEntryFromUnknown(value: unknown): SavedMapKeyTemplate | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  if (typeof rec.name !== 'string' || rec.name.length === 0) return null;
  if (!rec.payload || typeof rec.payload !== 'object' || Array.isArray(rec.payload)) return null;
  // Validate the payload through the REAL parser, never a second validator.
  const check = parseTemplate(JSON.stringify(rec.payload));
  if (!check.ok) return null;
  const savedAt = typeof rec.saved_at === 'string' ? rec.saved_at : typeof rec.savedAt === 'string' ? rec.savedAt : undefined;
  return { name: rec.name, payload: check.template, ...(savedAt ? { savedAt } : {}) };
}

/** A server answer replaces what is held. The one place the list changes in production. */
function take(answer: ServerList): void {
  const next: SavedMapKeyTemplate[] = [];
  for (const item of Array.isArray(answer.items) ? answer.items : []) {
    const entry = validEntryFromUnknown(item);
    if (entry !== null) next.push(entry);
  }
  items = next;
  store = { status: 'ready', folder: answer.folder ?? null, folderWindows: answer.folder_windows ?? null };
  emit();
}

/** Subscribe to list and store changes. The first subscriber asks the server for the list. */
export function subscribeSavedMapKeyTemplates(listener: Listener): () => void {
  listeners.add(listener);
  if (store.status === 'idle') void refreshSavedMapKeyTemplates();
  return () => {
    listeners.delete(listener);
  };
}

/** `getSnapshot` for `useSyncExternalStore`: the same array until the list changes. */
export function getSavedMapKeyTemplatesSnapshot(): SavedMapKeyTemplate[] {
  return items;
}

export function getMapConfigurationStoreSnapshot(): MapConfigurationStore {
  return store;
}

/** The saved configurations, newest first, as last read from the folder. */
export function getSavedMapKeyTemplates(): SavedMapKeyTemplate[] {
  return items;
}

export function getSavedMapKeyTemplate(name: string): SavedMapKeyTemplate | null {
  return items.find((entry) => entry.name === name) ?? null;
}

/** Read the folder again. True when the server answered. A failure keeps the held list and marks it unreachable. */
export function refreshSavedMapKeyTemplates(): Promise<boolean> {
  if (inFlight !== null) return inFlight;
  if (store.status !== 'ready') {
    store = { ...store, status: 'loading' };
    emit();
  }
  inFlight = transport(API)
    .then((answer) => {
      take(answer);
      return true;
    })
    .catch(() => {
      store = { ...store, status: 'unreachable' };
      emit();
      return false;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

export type SaveOutcome = 'saved' | 'name-taken' | 'name-invalid' | 'failed';

async function change(path: string, body: unknown): Promise<'ok' | 'name-taken' | 'name-invalid' | 'failed'> {
  try {
    take(await transport(path, { method: 'POST', body: JSON.stringify(body) }));
    return 'ok';
  } catch (error) {
    if (error instanceof ApiError && error.code === 'name_taken') return 'name-taken';
    if (error instanceof ApiError && error.code === 'name_invalid') return 'name-invalid';
    // The file may be gone (deleted in the folder by hand): show what the folder holds now.
    if (error instanceof ApiError && error.code === 'not_found') void refreshSavedMapKeyTemplates();
    return 'failed';
  }
}

/** Write one configuration file in the folder. An existing name is replaced only when `overwrite` is set. */
export async function saveMapConfiguration(
  entry: { name: string; payload: MapKeyTemplateFile },
  opts: { overwrite: boolean },
): Promise<SaveOutcome> {
  if (validEntryFromUnknown(entry) === null) return 'failed';
  const outcome = await change(API, { name: entry.name, payload: entry.payload, overwrite: opts.overwrite });
  return outcome === 'ok' ? 'saved' : outcome;
}

export async function renameMapConfiguration(name: string, newName: string): Promise<'renamed' | 'name-taken' | 'name-invalid' | 'failed'> {
  const outcome = await change(`${API}/rename`, { name, new_name: newName });
  return outcome === 'ok' ? 'renamed' : outcome;
}

/** Delete that one file from the folder. */
export async function deleteMapConfiguration(name: string): Promise<'deleted' | 'failed'> {
  return (await change(`${API}/delete`, { name })) === 'ok' ? 'deleted' : 'failed';
}

// --- WHAT AN OLDER VERSION LEFT IN THIS BROWSER ------------------------------------------------------------------------

/** The list an older version kept in this browser's storage. Absent or corrupt is []. Never throws. */
export function getBrowserSavedMapKeyTemplates(): SavedMapKeyTemplate[] {
  try {
    const raw = localStorage.getItem(BROWSER_LIST_KEY);
    if (raw == null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: SavedMapKeyTemplate[] = [];
    for (const item of parsed) {
      const entry = validEntryFromUnknown(item);
      if (entry !== null) out.push(entry);
    }
    return out;
  } catch {
    return [];
  }
}

/** Forget the browser's old list, once everything in it is in the folder. Never throws. */
export function clearBrowserSavedMapKeyTemplates(): void {
  try {
    localStorage.removeItem(BROWSER_LIST_KEY);
  } catch {
    /* nothing to forget */
  }
}

// --- TESTS -----------------------------------------------------------------------------------------------------------

/** TEST ONLY: hold this list as though the server had answered with it. */
export function setSavedMapKeyTemplatesForTest(
  entries: Array<{ name: string; payload: unknown; saved_at?: string }>,
  folder: { folder: string; folderWindows?: string | null } = { folder: '/srv/map-configurations' },
): void {
  take({ folder: folder.folder, folder_windows: folder.folderWindows ?? null, items: entries });
}

/** TEST ONLY: answer requests with this instead of the server (null = the server again). */
export function setMapConfigurationTransportForTest(next: Transport | null): void {
  transport = next ?? serverTransport;
}

/** TEST ONLY: back to the state of a page that has not asked the server yet. */
export function resetSavedMapKeyTemplatesForTest(): void {
  items = [];
  store = { status: 'idle', folder: null, folderWindows: null };
  inFlight = null;
  emit();
}
