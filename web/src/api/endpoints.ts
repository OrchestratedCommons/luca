// SPDX-License-Identifier: Apache-2.0
//
// The main API surface: lists and their results, location detail and edits, uploads and their jobs, run again,
// the map grid reads, and the CSV and PDF exports. Errors reject as ApiError (client.ts); the upload routes reject
// with the UploadError shape their {code, message, detail} refusals carry.

import i18n from "i18next";
import { fetchJson, BASE, ApiError, apiErrorFrom } from "./client";
import { csvFormatParam } from "../lib/csvFormat";
import type { VizCellsResponse, VizEnsureResponse } from "../lib/vizgridWire";
import type {
  Health,
  ListMeta,
  RerunPreview,
  RerunAccepted,
  YieldImportPreview,
  YieldImportCommitted,
  Post2020Response,
  AlertsResponse,
  EfResponse,
  EfRow,
  LocationDetail,
  AppMeta,
  MapsLoaderConfig,
  BasemapCapabilitiesResponse,
  UploadResult,
  UploadError,
  UploadJobAccepted,
  UploadJobStatus,
  FieldMapProposal,
  PolygonsOverlayResponse,
  PreflightResponse,
  VizStatusResponse,
  VizStatusMutationResult,
  VizStatusListResponse,
  SizingSpec,
  SizeReadback,
  RunSetup,
  RerunListCheckCost,
  ExportPermission,
} from "../types/results";

export {
  getProviderSettings,
  putProviderCredential,
  probeProviderCredential,
  getSourceSettings,
  getCredentialSettings,
  deleteStoredCredential,
  putCredentialSource,
  putCredentialNames,
  resetCredentialNames,
  removeStoredCredential,
  getMemorySettings,
  putMemorySettings,
  getLocalData,
  deleteLocalData,
  putLocalDataMaxSize,
  putSourceSetting,
  probeSourceSetting,
  getFsList,
  getDownloadPreflight,
  getSourceSize,
  startSourceDownload,
  getSourceDownload,
  sourceDownloadAction,
  getSourceUpdates,
  getUpdatePlan,
  postUpdateAll,
  checkS3Credential,
  putS3Credential,
  readUpstreamManifest,
  selectSourceVersion,
  adoptSourceFolder,
  getDatasetProfiles,
  saveDatasetProfile,
  renameDatasetProfile,
  deleteDatasetProfile,
  resolveDatasetProfile,
  applyDatasetProfile,
} from "./endpointsSettings";
export {
  type VizClearOutcome,
  postVizClear,
  getVizClearOverlap,
  getMapData,
  getMapDataDamaged,
  putMapDataLimit,
  getMapDataOverlap,
  postMapDataClearLists,
  postMapDataClearAll,
  postMapDataClearEarlierFormat,
  postMapDataClearDamaged,
} from "./endpointsMapData";

export const getHealth = () => fetchJson<Health>("/api/health");
export const getMeta = () => fetchJson<AppMeta>("/api/meta");
export const getMapsLoaderConfig = () => fetchJson<MapsLoaderConfig>("/api/maps/loader-config");
export const getBasemapCapabilities = () => fetchJson<BasemapCapabilitiesResponse>("/api/basemap/capabilities");

/** The runtime capture-readiness budget, served by the backend so it can be changed by a file
 *  edit and reload with no rebuild. Fetched relative to the app origin (no build-time base). */
export interface CaptureReadinessConfig {
  budgetMs: number;
}
export const getCaptureReadinessConfig = () =>
  fetchJson<CaptureReadinessConfig>('/api/capture-readiness-config.json');
export const basemapTileUrl = (provider: string, opts?: { ym?: string }) => {
  const base = `/api/basemap/${encodeURIComponent(provider)}/tiles/{z}/{x}/{y}`;
  return opts?.ym ? `${base}?ym=${encodeURIComponent(opts.ym)}` : base;
};
export const getLists  = () => fetchJson<ListMeta[]>("/api/lists");
export const getPost2020 = (id: string) => fetchJson<Post2020Response>(`/api/lists/${id}/results/post2020`);
export const getEf = (id: string, year?: number, locationId?: number) => {
  const qs = new URLSearchParams();
  if (year != null) qs.set('year', String(year));
  if (locationId != null) qs.set('location_id', String(locationId));
  const query = qs.toString();
  return fetchJson<EfResponse>(`/api/lists/${id}/results/ef${query ? `?${query}` : ''}`);
};

/** One location's emission factor row for every processed year (newest first): one call for `years_processed`,
 *  then one call per year, each limited to the location. A year with no row for the location is left out. */
export async function getEfLocationYears(id: string, locationId: number): Promise<{ year: number; row: EfRow }[]> {
  const first = await getEf(id, undefined, locationId);
  const out: { year: number; row: EfRow }[] = [];
  // No yield stored yet: the server lists no processed year but still answers for its default year, so the row
  // shows its own state ("Yield needed") instead of the report finding nothing.
  if (first.years_processed.length === 0) {
    const row = first.rows.find((r) => r.location_id === locationId);
    return row ? [{ year: first.year, row }] : out;
  }
  for (const year of first.years_processed) {
    const response = year === first.year ? first : await getEf(id, year, locationId);
    const row = response.rows.find((r) => r.location_id === locationId);
    if (row) out.push({ year, row });
  }
  return out;
}
/** Add or correct one location's yield for a reporting year; the response is the updated row. */
export const patchEfYield = (id: string, loc: number, body: { year: number; yield_kg_ha: number }) =>
  fetchJson<EfRow>(`/api/lists/${id}/locations/${loc}/ef-yield`,
    { method: "PATCH", body: JSON.stringify(body) });
export const getAlerts = (id: string, start?: string, end?: string) => {
  const qs =
    start && end
      ? `?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`
      : "";
  return fetchJson<AlertsResponse>(`/api/lists/${id}/results/alerts${qs}`);
};
export const getPolygonsOverlay = (id: string) =>
  fetchJson<PolygonsOverlayResponse>(`/api/lists/${encodeURIComponent(id)}/overlays/polygons`);

type DateRange = { start: string; end: string };

export const getLocationDetail = (id: string, loc: number, range?: DateRange) => {
  const qs =
    range
      ? `?start=${encodeURIComponent(range.start)}&end=${encodeURIComponent(range.end)}`
      : "";
  return fetchJson<LocationDetail>(`/api/lists/${id}/locations/${loc}/detail${qs}`);
};
export const getLocationVizStatus = (id: string, loc: number) =>
  fetchJson<VizStatusResponse>(
    `/api/lists/${encodeURIComponent(id)}/locations/${loc}/viz-status`,
  );
export const getListVizStatus = (id: string) =>
  fetchJson<VizStatusListResponse>(
    `/api/lists/${encodeURIComponent(id)}/viz-status`,
  );
export const postVizTag = (id: string, loc: number) =>
  fetchJson<VizStatusMutationResult>(
    `/api/lists/${encodeURIComponent(id)}/locations/${loc}/viz-tag`,
    { method: 'POST' },
  );
export const postVizCancel = (id: string, loc: number) =>
  fetchJson<VizStatusMutationResult>(
    `/api/lists/${encodeURIComponent(id)}/locations/${loc}/viz-cancel`,
    { method: 'POST' },
  );
export const postVizRetry = (id: string, loc: number) =>
  fetchJson<VizStatusMutationResult>(
    `/api/lists/${encodeURIComponent(id)}/locations/${loc}/viz-retry`,
    { method: 'POST' },
  );
export const getLocationPreflight = (id: string, loc: number) =>
  fetchJson<PreflightResponse>(`/api/lists/${encodeURIComponent(id)}/locations/${loc}/preflight`);
// ── The two global-grid routes. They use the same `fetchJson` layer as every other endpoint
// (never a second fetch layer), and the query idioms are the legacy grid route's: repeated
// `tcl_years`, a rounded zoom, a skip of an absent value. `conf` is never sent: no confidence
// control exists.

export interface VizCellsQuery {
  factor: number;
  zoom: number;
  /** [west, south, east, north] in degrees, sent as `w,s,e,n`. */
  bbox: [number, number, number, number];
  /** The client's device pixel ratio. With it the server admits a candidate when its cell is at
   *  least one device pixel (`SUB_PIXEL_PITCH_DEVICE_PX / dpr` CSS px); without it the 2 CSS px
   *  floor applies unchanged, so a legacy caller is unaffected. No caller sends it yet, so the
   *  server always takes the legacy floor and this field adds no behaviour on its own. */
  dpr?: number;
  tcl_years?: number[];
  /** The EF look-back layer's years (an explicit list); present only on the EF tab's map. */
  ef_tcl_years?: number[];
  alert_start?: string;
  alert_end?: string;
  job?: string;
}

/** POST `/api/lists/{id}/locations/{loc}/viz/ensure?factor=` — start or join the on-demand
 *  calculation of the Location's footprint B. */
export const postVizEnsure = (
  listId: string,
  locationId: number,
  factor: number,
  opts?: { signal?: AbortSignal; efLookback?: boolean },
) =>
  fetchJson<VizEnsureResponse>(
    `/api/lists/${encodeURIComponent(listId)}/locations/${locationId}/viz/ensure?factor=${encodeURIComponent(String(factor))}${opts?.efLookback ? '&ef_lookback=1' : ''}`,
    { method: 'POST', ...(opts?.signal ? { signal: opts.signal } : {}) },
  );

/** GET `/api/lists/{id}/viz/cells?...` — every store chunk meeting the bbox, as the u16 wire. */
export const getVizCells = (
  listId: string,
  q: VizCellsQuery,
  opts?: { signal?: AbortSignal },
) => {
  const qs = new URLSearchParams();
  qs.set('factor', String(q.factor));
  qs.set('zoom', String(q.zoom));
  qs.set('bbox', q.bbox.join(','));
  for (const y of q.tcl_years ?? []) qs.append('tcl_years', String(y));
  for (const y of q.ef_tcl_years ?? []) qs.append('ef_tcl_years', String(y));
  if (q.alert_start) qs.set('alert_start', q.alert_start);
  if (q.alert_end) qs.set('alert_end', q.alert_end);
  if (q.dpr != null) qs.set('dpr', String(q.dpr));
  if (q.job) qs.set('job', q.job);
  return fetchJson<VizCellsResponse>(
    `/api/lists/${encodeURIComponent(listId)}/viz/cells?${qs.toString()}`,
    opts?.signal ? { signal: opts.signal } : undefined,
  );
};

export const getListPreflight = (id: string) =>
  fetchJson<PreflightResponse>(`/api/lists/${encodeURIComponent(id)}/preflight`);

export interface MutationResult { ok: boolean; message?: string | null; }

export const renameList = (id: string, name: string) =>
  fetchJson<ListMeta>(`/api/lists/${id}`,
    { method: "PATCH", body: JSON.stringify({ name }) });

export const deleteList = (id: string) =>
  fetchJson<MutationResult>(`/api/lists/${id}`, { method: "DELETE" });

// "Run again with current data": the preview (what changed, what is billed, the new name, the measured
// estimate) and the start. The copy is named "<name> 2"/" 3" (never a locale date), so `date_label`
// is optional and ignored; `mode` chooses update-in-place or copy.
// `addAnalyses=['ef']` previews ADDING emissions factors (the cost of the ef pass only).
export const getRerunPreview = (id: string, addAnalyses?: 'ef'[], switchToLatest?: boolean) => {
  const query: string[] = [];
  if (addAnalyses && addAnalyses.length) query.push(...addAnalyses.map((a) => `add_analyses=${a}`));
  if (switchToLatest) query.push('switch_to_latest=true');
  return fetchJson<RerunPreview>(`/api/lists/${encodeURIComponent(id)}/rerun/preview${query.length ? `?${query.join('&')}` : ''}`);
};

export async function startRerun(id: string, body: { acknowledge_cost: boolean; date_label?: string; mode?: 'in_place' | 'copy'; carry_viz_tags?: boolean; add_analyses?: 'ef'[]; use_list_from?: string; switch_to_latest?: boolean }): Promise<RerunAccepted> {
  const res = await fetch(`${BASE}/api/lists/${encodeURIComponent(id)}/rerun`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!res.ok) throw await apiErrorFrom(res);
  return res.json() as Promise<RerunAccepted>;
}

// Yield reimport for an existing list: the preview (counts, rows, why a commit would be refused) and the commit
// (all or nothing). The same file and the same chosen columns go to both.
const yieldImportForm = (file: File, cols?: { yield_column?: string; name_column?: string }) => {
  const form = new FormData();
  form.append('file', file);
  if (cols?.yield_column) form.append('yield_column', cols.yield_column);
  if (cols?.name_column) form.append('name_column', cols.name_column);
  return form;
};

export async function previewYieldImport(id: string, file: File, cols?: { yield_column?: string; name_column?: string }): Promise<YieldImportPreview> {
  const res = await fetch(`${BASE}/api/lists/${encodeURIComponent(id)}/yields/preview`, { method: 'POST', body: yieldImportForm(file, cols) });
  if (!res.ok) throw await apiErrorFrom(res);
  return res.json() as Promise<YieldImportPreview>;
}

export async function commitYieldImport(id: string, file: File, cols?: { yield_column?: string; name_column?: string }): Promise<YieldImportCommitted> {
  const res = await fetch(`${BASE}/api/lists/${encodeURIComponent(id)}/yields`, { method: 'POST', body: yieldImportForm(file, cols) });
  if (!res.ok) throw await apiErrorFrom(res);
  return res.json() as Promise<YieldImportCommitted>;
}

export const updateLocation = (id: string, loc: number,
                               body: { name?: string; annotation?: string }) =>
  fetchJson<LocationDetail>(`/api/lists/${id}/locations/${loc}`,
    { method: "PATCH", body: JSON.stringify(body) });

export const getExportUrl = (
  id: string,
  analysis: "post2020" | "alerts" | "ef",
  start?: string,
  end?: string,
  year?: number,
) => {
  const qs = new URLSearchParams({ analysis });
  if (start && end) {
    qs.set("start", start);
    qs.set("end", end);
  }
  if (year != null) qs.set("year", String(year));
  // The user's CSV dialect (lib/csvFormat.ts): only a non-default one is sent, so a decimal-point browser keeps the
  // exact URL earlier releases built.
  const format = csvFormatParam();
  if (format) qs.set("csv_format", format);
  return `/api/lists/${id}/export?${qs.toString()}`;
};
/** The import review's error CSV. The server builds it through the same export module as every list CSV
 *  (app/results/export.py): UTF-8 BOM, RFC 4180 quoting, the formula guard, a localized header and a
 *  stable error-code column. */
export const getUploadErrorsExportUrl = (jobId: string) => {
  const qs = new URLSearchParams({ lang: i18n.language || 'en' });
  const format = csvFormatParam();
  if (format) qs.set('csv_format', format);
  return `/api/uploads/${encodeURIComponent(jobId)}/errors.csv?${qs.toString()}`;
};

export const getLocationExportUrl = (id: string, loc: number, range?: DateRange) => {
  const qs = new URLSearchParams();
  if (range) {
    qs.set("start", range.start);
    qs.set("end", range.end);
  }
  const format = csvFormatParam();
  if (format) qs.set("csv_format", format);
  const query = qs.toString();
  return `/api/lists/${id}/locations/${loc}/export${query ? `?${query}` : ""}`;
};

function normalizeUploadError(res: Response, body: any): UploadError {
  const normalized = (body && typeof body === 'object') ? body : {};
  if (typeof normalized.code === 'string') {
    // The upload routes put the refusal's fields (cause, used_list_from) beside code/message at the top level.
    const extra = Object.fromEntries(
      Object.entries(normalized).filter(([k]) => k !== 'code' && k !== 'message' && k !== 'detail'),
    );
    return {
      status: res.status,
      code: normalized.code,
      message: String(normalized.message ?? ''),
      detail: {
        ...((normalized.detail && typeof normalized.detail === 'object') ? normalized.detail : {}),
        ...extra,
      },
    };
  }

  const structuredDetail = (normalized.detail && typeof normalized.detail === 'object')
    ? normalized.detail as Record<string, unknown>
    : null;

  if (structuredDetail && typeof structuredDetail.code === 'string') {
    return {
      status: res.status,
      code: structuredDetail.code,
      message: typeof structuredDetail.message === 'string'
        ? structuredDetail.message
        : res.statusText,
      detail: structuredDetail,
    };
  }

  return {
    status: res.status,
    code: `HTTP_${res.status}`,
    message: typeof normalized.detail === 'string' ? normalized.detail : res.statusText,
    detail: {},
  };
}

// Multipart upload. Raw fetch (not fetchJson): FormData must let the browser set the multipart
// boundary, and taxonomy errors use a {code,message,detail} body that fetchJson would flatten
// to [object Object].
export async function uploadList(
  file: File,
  listName?: string,
  commodity?: string,
): Promise<UploadResult> {
  const form = new FormData();
  form.append('file', file);
  if (listName && listName.trim()) form.append('list_name', listName.trim());
  if (commodity && commodity.trim()) form.append('commodity', commodity.trim());

  const res = await fetch(`${BASE}/api/lists`, { method: 'POST', body: form });
  if (!res.ok) {
    let body: any = {};
    try { body = await res.json(); } catch { /* noop */ }
    throw normalizeUploadError(res, body);
  }
  return (await res.json()) as UploadResult;
}

/**
 * Ask the backend what its single resolver proposes for this file's header.
 * Stateless: no job is created. Returns the proposal the mapping step renders.
 */
export async function inspectUpload(file: File): Promise<FieldMapProposal> {
  const form = new FormData();
  form.append('file', file);

  const res = await fetch(`${BASE}/api/uploads/inspect`, { method: 'POST', body: form });
  if (!res.ok) {
    let body: any = {};
    try { body = await res.json(); } catch { /* noop */ }
    throw normalizeUploadError(res, body);
  }
  return (await res.json()) as FieldMapProposal;
}

export async function submitUpload(
  file: File,
  listName?: string,
  commodity?: string,
  // The sizing argument keeps position 4; the manual field map is appended after it.
  // Both are optional and both are omitted from the form when unset.
  sizing?: SizingSpec,
  fieldMap?: Record<string, string> | null,
  sourceCrs?: string | null,
  geometrySource?: string | null,
  analysesEf?: boolean,
  useListFrom?: string | null,
  acknowledgeCost?: boolean,
): Promise<UploadJobAccepted> {
  const form = new FormData();
  form.append('file', file);
  if (listName && listName.trim()) form.append('list_name', listName.trim());
  if (commodity && commodity.trim()) form.append('commodity', commodity.trim());
  if (fieldMap && Object.keys(fieldMap).length > 0) {
    form.append('field_map_json', JSON.stringify(fieldMap));
  }
  // Fields are omitted entirely when unused, so an upload without sizing sends the
  // same request as before sizing existed.
  if (sizing && (sizing.size_source !== 'none' || sizing.buffer_enabled)) {
    form.append('size_source', sizing.size_source);
    if (sizing.size_value.trim()) form.append('size_value', sizing.size_value.trim());
    if (sizing.size_column.trim()) form.append('size_column', sizing.size_column.trim());
    if (sizing.size_unit) form.append('size_unit', sizing.size_unit);
    form.append('buffer_enabled', String(sizing.buffer_enabled));
    if (sizing.buffer_enabled) {
      if (sizing.buffer_value.trim()) form.append('buffer_value', sizing.buffer_value.trim());
      if (sizing.buffer_unit) form.append('buffer_unit', sizing.buffer_unit);
    }
  }
  if (sourceCrs && sourceCrs.trim()) form.append('source_crs', sourceCrs.trim());
  if (geometrySource && geometrySource.trim()) form.append('geometry_source', geometrySource.trim());
  // Opt-in: the field is absent unless the emissions factors box is ticked.
  if (analysesEf) form.append('analyses_ef', 'true');
  if (useListFrom) form.append('use_list_from', useListFrom);
  if (acknowledgeCost) form.append('acknowledge_cost', 'true');

  const res = await fetch(`${BASE}/api/uploads`, { method: 'POST', body: form });
  if (!res.ok) {
    let body: any = {};
    try { body = await res.json(); } catch { /* noop */ }
    throw normalizeUploadError(res, body);
  }
  return (await res.json()) as UploadJobAccepted;
}

/**
 * The readback has one owner, and it is the backend.
 * There is deliberately no client-side fallback: if this call fails the UI shows an
 * unavailable state and NO number, because a locally-derived number would be a second
 * owner of the formula.
 */
export const getSizeReadback = (params: {
  size_value?: string;
  size_unit?: string;
  buffer_value?: string;
  buffer_unit?: string;
}) => {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).trim() !== '') qs.set(k, String(v).trim());
  }
  return fetchJson<SizeReadback>(`/api/geometry/size-readback?${qs.toString()}`);
};

export interface UploadReadiness {
  ready: boolean;
  code?: string | null;
  dataset?: string | null;
  /** The last successful WRI list read (never a request from this page). */
  list_checked_at?: string | null;
  setup?: RunSetup | null;
  /** True when a new list under the applied setup will read WRI's list at start. */
  will_read_list?: boolean;
  /** The most that reading WRI's list can cost, present only when it will be read. */
  list_check_cost?: RerunListCheckCost | null;
}

export const getUploadReadiness = () =>
  fetchJson<UploadReadiness>('/api/uploads/readiness');

export const getUploadJobStatus = (jobId: string) =>
  fetchJson<UploadJobStatus>(`/api/uploads/${encodeURIComponent(jobId)}`);

export const commitUpload = (jobId: string) =>
  fetchJson<UploadResult>(`/api/uploads/${encodeURIComponent(jobId)}/commit`, { method: 'POST' });

export const discardUpload = (jobId: string) =>
  fetchJson<{ state: string }>(`/api/uploads/${encodeURIComponent(jobId)}`, { method: 'DELETE' });

export const haltUpload = (jobId: string) =>
  fetchJson<{ state: string }>(`/api/uploads/${encodeURIComponent(jobId)}/halt`, { method: 'POST' });

// Type guard for the plain-object throw (no instanceof — it's not an Error subclass).
export function isUploadError(e: unknown): e is UploadError {
  return typeof e === "object" && e !== null
    && "status" in e && "code" in e && "message" in e;
}

/**
 * Fetch a CSV export and trigger a client-side download via an object URL.
 * On API error, resolves the error body and throws an ApiError so callers can surface it
 * in-app instead of navigating the browser to the raw JSON. URL is intentionally
 * origin-relative (getExportUrl returns "/api/..."), matching the plain <a href> behavior;
 * do NOT prepend BASE.
 */
export async function downloadCsv(url: string, filename: string): Promise<void> {
  await downloadCsvFile(url, filename);
  // Every CSV export carries its "Data used" sidecar: one row per source dataset with its date stamp,
  // local or S3, profile and currency at run time (the same statement as the PDF block). The export
  // bytes themselves are unchanged (consumers keep a rectangular CSV).
  const sidecar = dataUsedSidecarUrl(url);
  if (sidecar === null) return;
  try {
    await downloadCsvFile(sidecar, filename.replace(/\.csv$/i, '') + '.data-used.csv');
  } catch (err) {
    throw new ApiError(err instanceof ApiError ? err.status : 0, 'data-used sidecar failed', 'DATA_USED_SIDECAR_FAILED');
  }
}

/** The sidecar URL for a list or location CSV export URL; null for a URL that is not a list export. */
export function dataUsedSidecarUrl(url: string): string | null {
  const m = /^\/api\/lists\/([^/?]+)\/(?:export|locations\/([^/?]+)\/export)(?:\?(.*))?$/.exec(url);
  if (!m) return null;
  // the sidecar follows the scope AND the dialect of its export: a semicolon export gets a semicolon sidecar, so a
  // reader that parsed one file can parse the other the same way
  const params = new URLSearchParams(m[3] ?? '');
  const format = params.get('csv_format');
  const formatQuery = format ? `&csv_format=${encodeURIComponent(format)}` : '';
  if (m[2] !== undefined) return `/api/lists/${m[1]}/export/data-used?loc_id=${m[2]}${formatQuery}`;
  const requested = params.get('analysis');
  const analysis = requested === 'alerts' || requested === 'ef' ? requested : 'post2020';
  const year = analysis === 'ef' && params.get('year') ? `&year=${encodeURIComponent(params.get('year')!)}` : '';
  return `/api/lists/${m[1]}/export/data-used?analysis=${analysis}${year}${formatQuery}`;
}

async function downloadCsvFile(url: string, filename: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw await apiErrorFrom(res, i18n.t("common:completeness.exportFailedStatus", { status: res.status }));
  const blob = await res.blob();
  const href = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    URL.revokeObjectURL(href);
  }
}

export function exportErrorMessage(
  err: unknown,
  t: (key: string, opts?: Record<string, unknown>) => string,
): string {
  if (err instanceof ApiError && err.code === 'EXPORT_NOT_FINISHED') {
    return t('completeness.exportNotFinished', { ns: 'common' });
  }
  if (err instanceof ApiError && err.code === 'EXPORT_NOTHING_COMPUTED') {
    return t('completeness.exportNothingComputed', { ns: 'common' });
  }
  if (err instanceof ApiError && err.code === 'EXPORT_LIST_INCOMPLETE') {
    return t('completeness.exportListIncomplete', { ns: 'common' });
  }
  if (err instanceof ApiError && err.code === 'DATA_USED_SIDECAR_FAILED') {
    return t('completeness.dataUsedSidecarFailed', { ns: 'common' });
  }
  return err instanceof Error ? err.message : t('completeness.exportFailed', { ns: 'common' });
}

/**
 * Fetch the export permission (no exports until the analysis has finished) for a
 * (list_id, analysis, window[, locId]) tuple. The verdict is joined to the PDF by the same tuple
 * used to build it, so a permission for one tuple must never be reused for another. With
 * `locId` the verdict is that location's (its analysis finished); without it, the whole list's
 * (the list COMPLETE).
 */
export function getExportPermission(
  id: string,
  analysis: 'post2020' | 'alerts' | 'ef',
  start?: string,
  end?: string,
  locId?: number,
): Promise<ExportPermission> {
  const qs = new URLSearchParams({ analysis });
  if (start && end) {
    qs.set('start', start);
    qs.set('end', end);
  }
  if (locId !== undefined) qs.set('loc_id', String(locId));
  return fetchJson<ExportPermission>(`/api/lists/${id}/export/permission?${qs.toString()}`);
}

/**
 * Download a PDF report Blob. The caller MUST have already re-checked the
 * server-sourced permission immediately before assembly (a forged permitted
 * payload still produces no file, because the button re-checks `permitted`).
 */
export function downloadPdfReport(filename: string, blob: Blob): void {
  const href = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    URL.revokeObjectURL(href);
  }
}
