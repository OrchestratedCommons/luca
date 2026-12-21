// SPDX-License-Identifier: Apache-2.0

// Single-source code→human-readable message map for upload error codes.
// Keys mirror app/ingest/contract.py IngestError.code values (taxonomy), plus
// FE-synthesized NETWORK_ERROR and HTTP_<status> fallback handling.

import i18n from './i18n';
import { ApiError } from '../api/client';

export const UPLOAD_TAXONOMY_CODES = [
  'UNSUPPORTED_FORMAT',
  'FILE_TOO_LARGE',
  'XLSX_TOO_WIDE',
  'TOO_MANY_LOCATIONS',
  'EMPTY_LIST',
  'CORRUPT_ARCHIVE',
  'CSV_MISSING_COLUMNS',
  'FIELD_MAP_INVALID',
  'NO_VALID_GEOMETRY',
  'GEOMETRY_SOURCE_AMBIGUOUS',
  'MALFORMED_KML',
  // AOI geometry-production taxonomy (app/ingest/contract.py).
  'POINT_SIZE_REQUIRED',
  'SIZE_UNIT_REQUIRED',
  'SIZE_COLUMN_NOT_FOUND',
  'SIZE_VALUE_INVALID',
  // Source-CRS declaration taxonomy (app/ingest/contract.py).
  'SOURCE_CRS_REQUIRED',
  'SOURCE_CRS_INVALID',
  'SHAPEFILE_PRJ_MISSING',
  // Intentionally mirrors backend IngestError base code; keep in taxonomy set.
  'INGEST_ERROR',
] as const;

export const UPLOAD_RUNTIME_CODES = [
  'DATASETS_UNAVAILABLE',
  'GEOMETRY_TOO_SMALL',
  'DATASETS_MISSING',
  'DATASETS_KEY_MISSING',
  'SOURCE_CRS_UNREADABLE',
  'SOURCE_AREA_CRS',
  'INTERRUPTED',
  'EXPIRED',
  'DISCARDED',
  'INTERNAL',
  'THREAD_START_FAILED',
  'COMMIT_FAILED',
  // The server config refuses every list-creating request (ingest.upload_enabled is false).
  'UPLOADS_DISABLED',
] as const;

export const UPLOAD_CLIENT_CODES = ['NETWORK_ERROR'] as const;

/**
 * The per-record error codes an import can put on the review screen. Enumerated from the import path:
 *   GEOMETRY_INVALID        app/ingest/contract_runstore.py:110 (parse phase, no more specific code)
 *   POINT_SIZE_REQUIRED     app/ingest/contract_geometry.py:196,228
 *   SIZE_VALUE_INVALID      app/ingest/contract_geometry.py:207,211,231,234,239
 *   GEOMETRY_NOT_AREA       app/results/queries.py:ERROR_TYPE_CODE_MAP (UnsupportedGeometryError)
 *   GEOMETRY_SELF_INTERSECTION app/core/engine.py:geometry_problems (ring crossing, 1005)
 *   GEOMETRY_PINCHED        app/core/engine.py:geometry_problems (ring pinch, 1006)
 *   GEOMETRY_SPIKE          app/core/engine.py:geometry_problems (zero-width spike, 1007)
 *   GEOMETRY_PARTS_SHARE_EDGE app/core/engine.py:geometry_problems (parts share an edge, 1008)
 *   GEOMETRY_PARTS_OVERLAP  app/core/engine.py:geometry_problems (parts overlap, 1009)
 *   GEOMETRY_HOLE_CROSSING  app/core/engine.py:geometry_problems (hole crosses or shares an edge, 1010)
 *   GEOMETRY_HOLE_OUTSIDE   app/core/engine.py:geometry_problems (hole outside or inside another, 1011)
 *   GEOMETRY_HOLES_SPLIT    app/core/engine.py:geometry_problems (holes cut the shape apart, 1012)
 *   GEOMETRY_TOO_SMALL      app/core/engine.py:PlotTooSmallError (smaller than one data pixel, 1013)
 *   ANALYSIS_ERROR          app/ingest/contract_runstore.py:124 (analysis phase)
 * The last nine are also the codes app/results/queries.py:_project_error_fields emits for a finished
 * list's rows, so the same catalog serves the results table and the import review.
 */
export const RECORD_ERROR_CODES = [
  'GEOMETRY_INVALID',
  'POINT_SIZE_REQUIRED',
  'SIZE_VALUE_INVALID',
  'GEOMETRY_NOT_AREA',
  'GEOMETRY_SELF_INTERSECTION',
  'GEOMETRY_PINCHED',
  'GEOMETRY_SPIKE',
  'GEOMETRY_PARTS_SHARE_EDGE',
  'GEOMETRY_PARTS_OVERLAP',
  'GEOMETRY_HOLE_CROSSING',
  'GEOMETRY_HOLE_OUTSIDE',
  'GEOMETRY_HOLES_SPLIT',
  'ANALYSIS_ERROR',
  'DATASETS_UNAVAILABLE',
  'GEOMETRY_TOO_SMALL',
  'EF_LOSS_LAYER_MISSING',
  'INTERNAL',
  'LEGACY_UNCODED',
] as const;

export interface RecordErrorParams {
  /** 1-based row number shown in the Order column. */
  row?: number;
  name?: string;
  field?: string;
  value?: string | number;
}

/**
 * A record's explanation in the UI language, rendered from its error CODE through the `upload` catalog
 * (`records.<CODE>`). The row number (and the name where the catalog uses it) is interpolated, so a
 * translated sentence still points at the row the reader is looking at. An unknown code, or a known
 * code whose server text exists, falls back to the server's English text — never to a blank cell.
 */
export function getRecordErrorExplanation(
  code: string | string[] | null | undefined,
  serverText: string | null | undefined,
  params: RecordErrorParams = {},
  numbers?: (number | null | undefined)[] | null,
): string {
  // A record can carry several issues. List every code in order, each localized and led by its own
  // standard number; a row without a code list is the single code it has always been, unchanged.
  if (Array.isArray(code) && code.length > 1) {
    return code
      .map((one, index) => withErrorNumber(
        numbers?.[index],
        getRecordErrorExplanation(one, undefined, params),
      ))
      .join('; ');
  }
  const single = Array.isArray(code) ? code[0] : code;
  const normalized = String(single ?? '').trim().toUpperCase();
  const key = `records.${normalized}`;
  if (normalized && i18n.exists(key, { ns: 'upload' })) {
    return withErrorNumber(numbers?.[0], i18n.t(key, { ns: 'upload', ...params }));
  }
  const fallback = String(serverText ?? '').trim();
  return withErrorNumber(numbers?.[0], fallback || String(single ?? ''));
}

/**
 * A record's explanation led by its standard error number: `1001 - <text>`, the form the CSV exports and the
 * user guide's "Error codes" section use, so the screen, the file and the help page agree. The number is
 * the server's (`RecordReportItem.error_number`, from app/results/queries.py:ERROR_CODES): the browser keeps
 * no number table of its own. No number, or no text, leaves the text unchanged.
 */
export function withErrorNumber(
  number: number | null | undefined,
  text: string | null | undefined,
): string {
  const body = String(text ?? '');
  return number == null || !body ? body : `${number} - ${body}`;
}

type UploadErrorCopyField = 'title' | 'body' | 'action';

const catalogKey = (code: string, field: UploadErrorCopyField): string => `errors.${code}.${field}`;

const isTaxonomyOrClientCode = (code: string): boolean =>
  (UPLOAD_TAXONOMY_CODES as readonly string[]).includes(code) ||
  (UPLOAD_CLIENT_CODES as readonly string[]).includes(code);

const isRuntimeCode = (code: string): boolean =>
  (UPLOAD_RUNTIME_CODES as readonly string[]).includes(code);

const resolveCatalogCode = (normalizedCode: string): string => {
  if (isTaxonomyOrClientCode(normalizedCode) || isRuntimeCode(normalizedCode)) return normalizedCode;
  if (HTTP_5XX_CODE.test(normalizedCode)) return '_fallback5xx';
  if (HTTP_4XX_CODE.test(normalizedCode)) return '_fallback4xx';
  return '_fallback5xx';
};

// Build a record whose values re-resolve against the current language on each
// read. enumerable:true is load-bearing — Object.keys(UPLOAD_ERROR_MESSAGES)
// must still return exactly the taxonomy+client codes.
function makeLiveMessageMap<T extends readonly string[]>(codes: T): Record<T[number], string> {
  const map = {} as Record<string, string>;
  for (const code of codes) {
    Object.defineProperty(map, code, {
      enumerable: true,
      get: () => i18n.t(catalogKey(code, 'body'), { ns: 'upload' }),
    });
  }
  return map as Record<T[number], string>;
}

// Public taxonomy + client record. Keys frozen (test-locked); values live.
export const UPLOAD_ERROR_MESSAGES = makeLiveMessageMap([
  ...UPLOAD_TAXONOMY_CODES,
  ...UPLOAD_CLIENT_CODES,
] as const);

// PRIVATE: keep module-local (not exported).
const UPLOAD_RUNTIME_MESSAGES = makeLiveMessageMap(UPLOAD_RUNTIME_CODES);

// NOTE: these two exported constants are resolved ONCE at module load, in EN
// (i18n is synchronously EN-initialized here). getUploadErrorMessage() re-resolves
// fallbacks live at call time, so the UI honors runtime language changes. These
// constants are EN-frozen and exist only for test imports. Do NOT expect live
// localization from these two identifiers.
export const UPLOAD_ERROR_FALLBACK: string = i18n.t('errors._fallback5xx.body', { ns: 'upload' });
export const UPLOAD_ERROR_CLIENT_FALLBACK: string = i18n.t('errors._fallback4xx.body', { ns: 'upload' });

const HTTP_5XX_CODE = /^HTTP_5\d\d$/;
const HTTP_4XX_CODE = /^HTTP_4\d\d$/;

/**
 * Map an upload error `code` to friendly, user-facing copy.
 * - Known taxonomy/client code → mapped message.
 * - HTTP_5xx (gateway/timeout/server, incl. 524) → generic server fallback.
 * - HTTP_4xx (non-taxonomy request errors) → generic request fallback.
 * - Unknown code → generic server fallback.
 *
 * Guard: code is normalized to uppercase to tolerate cross-language casing drift.
 */
export function getUploadErrorCopy(code: string): { title: string; body: string; action: string } {
  const normalizedCode = String(code ?? '').trim().toUpperCase();
  const catalogCode = resolveCatalogCode(normalizedCode);
  return {
    title: i18n.t(catalogKey(catalogCode, 'title'), { ns: 'upload' }),
    body: i18n.t(catalogKey(catalogCode, 'body'), { ns: 'upload' }),
    action: i18n.t(catalogKey(catalogCode, 'action'), { ns: 'upload' }),
  };
}

export function getUploadErrorMessage(code: string): string {
  const normalizedCode = String(code ?? '').trim().toUpperCase();

  if (isTaxonomyOrClientCode(normalizedCode)) {
    return UPLOAD_ERROR_MESSAGES[normalizedCode as keyof typeof UPLOAD_ERROR_MESSAGES];
  }

  if (isRuntimeCode(normalizedCode)) {
    return UPLOAD_RUNTIME_MESSAGES[normalizedCode as keyof typeof UPLOAD_RUNTIME_MESSAGES];
  }

  if (HTTP_5XX_CODE.test(normalizedCode)) return i18n.t('errors._fallback5xx.body', { ns: 'upload' });
  if (HTTP_4XX_CODE.test(normalizedCode)) return i18n.t('errors._fallback4xx.body', { ns: 'upload' });
  return i18n.t('errors._fallback5xx.body', { ns: 'upload' });
}

/** True for the 503 every list-creating route returns while uploads are disabled in the server config. The
 *  code arrives top-level (upload routes, normalized), in `detail.code`, or on an ApiError (rerun). */
export function isUploadsDisabledError(err: unknown): boolean {
  if (err instanceof ApiError) return err.status === 503 && err.code === 'UPLOADS_DISABLED';
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { status?: unknown; code?: unknown; detail?: { code?: unknown } | null };
  return e.status === 503 && (e.code === 'UPLOADS_DISABLED' || e.detail?.code === 'UPLOADS_DISABLED');
}
