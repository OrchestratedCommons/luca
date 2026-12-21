// SPDX-License-Identifier: Apache-2.0
//
// Map data on disk: the stored grid inventory and its damaged entries, the overlap check before a clear, and the
// clear routes, whose refusals are returned as outcomes rather than thrown (see below).

import { fetchJson, BASE } from "./client";
import type {
  MapDataDamagedResponse,
  MapDataResponse,
  VizClearListsRequest,
  VizClearRequest,
  VizClearResponse,
  VizListRef,
  VizOverlapResponse,
} from "../types/results";

// ── The Clear routes (`app/api/routers/maps.py` / `settings.py`) ───
//
// One function per route, and the two reads go through the same `fetchJson` layer as every other
// endpoint. The five clear posts return a discriminated `VizClearOutcome` instead of throwing:
// `maps._viz_clear_refusal` puts the numbers a partial `clear_failed` already removed beside
// `detail.code`, and an error thrown by `fetchJson` carries only the code and the message, so
// through it a client cannot tell a partial clear from an empty one and would show "Nothing was
// removed" after files were removed. These five read the whole detail and keep what the refusal
// carries. A transport failure still rejects, so a network error stays distinguishable from a
// refusal.

export interface VizClearOutcome {
  /** the 200 body, or null when the route refused. */
  body: VizClearResponse | null;
  /** the refusal's `detail.code` (`clear_failed`, `usage_unknown`, `overlap_changed`, ...), else null. */
  code: string | null;
  /** What the refusal already removed; never report these as "Nothing was removed".
   *  `null` when the refusal carries an explicit `freed_bytes: null`: the space freed could
   *  not be measured, which is not the same as freeing nothing. A missing key still reads 0. */
  freed_bytes: number | null;
  files_removed: number;
  rows_cleared: number;
  /** an `overlap_changed` refusal's CURRENT overlap (`detail.lists`), for the consent re-warning. */
  overlap: VizListRef[];
  /** the refusal's `detail.message`, else null. */
  message: string | null;
}

const intOrZero = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : 0;

/** An explicit `null` is "unknown", a missing key is 0. `intOrZero` alone would collapse
 *  the first into the second and let a refusal claim nothing was freed after files were removed. */
const freedOrUnknown = (value: unknown): number | null => (value === null ? null : intOrZero(value));

const vizListRefs = (value: unknown): VizListRef[] =>
  Array.isArray(value)
    ? value
        .filter((item) => item != null && typeof item === 'object')
        .map((item) => ({
          list_id: String((item as { list_id?: unknown }).list_id ?? ''),
          name: String((item as { name?: unknown }).name ?? ''),
        }))
    : [];

async function vizClearRequest(path: string, init: RequestInit): Promise<VizClearOutcome> {
  const res = await fetch(`${BASE}${path}`, init);
  if (res.ok) {
    return {
      body: (await res.json()) as VizClearResponse,
      code: null,
      freed_bytes: 0,
      files_removed: 0,
      rows_cleared: 0,
      overlap: [],
      message: null,
    };
  }
  let code: string | null = null;
  let message: string | null = null;
  let freed_bytes: number | null = 0;
  let files_removed = 0;
  let rows_cleared = 0;
  let overlap: VizListRef[] = [];
  try {
    const detail = (await res.json()).detail;
    if (detail && typeof detail === 'object') {
      code = typeof detail.code === 'string' ? detail.code : null;
      message = typeof detail.message === 'string' ? detail.message : null;
      freed_bytes = freedOrUnknown(detail.freed_bytes);
      files_removed = intOrZero(detail.files_removed);
      rows_cleared = intOrZero(detail.rows_cleared);
      overlap = vizListRefs(detail.lists);
    } else if (typeof detail === 'string') {
      message = detail;
    }
  } catch { /* a non-JSON error body: the status alone is the carrier */ }
  return { body: null, code, freed_bytes, files_removed, rows_cleared, overlap, message };
}

const postJson = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** POST `/api/lists/{id}/locations/{loc}/viz-clear` — Clear, or Hard clear with consent. */
export const postVizClear = (listId: string, locationId: number, body: VizClearRequest) =>
  vizClearRequest(
    `/api/lists/${encodeURIComponent(listId)}/locations/${locationId}/viz-clear`,
    postJson(body),
  );

/** GET `/api/lists/{id}/locations/{loc}/viz-clear/overlap` — the Hard clear's consent preview. */
export const getVizClearOverlap = (listId: string, locationId: number) =>
  fetchJson<VizOverlapResponse>(
    `/api/lists/${encodeURIComponent(listId)}/locations/${locationId}/viz-clear/overlap`,
  );

/** GET `/api/settings/map-data` — the Map visualizations card's payload. */
export const getMapData = () => fetchJson<MapDataResponse>('/api/settings/map-data');

/** GET `/api/settings/map-data/damaged` — the card's second request, so the card never waits
 *  on the store's decode walk. */
export const getMapDataDamaged = () =>
  fetchJson<MapDataDamagedResponse>('/api/settings/map-data/damaged');

/** PUT `/api/settings/map-data/limit` — the live limit; answers the reloaded payload. */
export const putMapDataLimit = (max_gb: number) =>
  fetchJson<MapDataResponse>('/api/settings/map-data/limit', {
    method: 'PUT',
    body: JSON.stringify({ max_gb }),
  });

/** GET `/api/settings/map-data/overlap?list_ids=` — the Lists variant's consent preview. */
export const getMapDataOverlap = (listIds: string[]) =>
  fetchJson<VizOverlapResponse>(
    `/api/settings/map-data/overlap?list_ids=${encodeURIComponent(listIds.join(','))}`,
  );

/** POST `/api/settings/map-data/clear-lists` — Clear/Hard clear the selected Lists as one set. */
export const postMapDataClearLists = (body: VizClearListsRequest) =>
  vizClearRequest('/api/settings/map-data/clear-lists', postJson(body));

/** POST `/api/settings/map-data/clear-all` — the app-wide clear. */
export const postMapDataClearAll = () =>
  vizClearRequest('/api/settings/map-data/clear-all', { method: 'POST' });

/** POST `/api/settings/map-data/clear-earlier-format` — the earlier-format clear. */
export const postMapDataClearEarlierFormat = () =>
  vizClearRequest('/api/settings/map-data/clear-earlier-format', { method: 'POST' });

/** POST `/api/settings/map-data/clear-damaged` — the damaged-file clear. */
export const postMapDataClearDamaged = () =>
  vizClearRequest('/api/settings/map-data/clear-damaged', { method: 'POST' });
