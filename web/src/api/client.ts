// SPDX-License-Identifier: Apache-2.0
//
// The HTTP base of the web client: the same-origin base path, the error type every API call rejects with, the
// one reader of an error response body, and the JSON fetch most endpoints use. The upload routes (endpoints.ts)
// and the map-data clear routes (endpointsMapData.ts) read their refusals into their own result shapes.

export const BASE = "";  // same-origin in prod; Vite proxy handles /api in dev
export class ApiError extends Error {
  public code: string;
  /** The refusal's object detail when the server sent one (the fields beside `code` and `message`). */
  public detail?: Record<string, unknown>;

  constructor(public status: number, msg: string, code?: string, detail?: Record<string, unknown>) {
    super(msg);
    this.code = code ?? `HTTP_${status}`;
    this.detail = detail;
  }
}

/** The ApiError for a failed response. The server's refusal shapes: `{detail: "text"}`, `{detail: {code, message}}`,
 *  a validation list `{detail: [{msg}, ...]}`, or a top-level `{message}` (beside an empty or code-only detail);
 *  anything else (or a non-JSON body) keeps `fallback`.
 *  The message is always text, never "[object Object]". */
export async function apiErrorFrom(res: Response, fallback: string = res.statusText): Promise<ApiError> {
  let message = fallback;
  let code: string | undefined;
  let fields: Record<string, unknown> | undefined;
  try {
    const body = await res.json();
    const detail = body?.detail;
    if (detail && typeof detail === 'object' && !Array.isArray(detail) && Object.keys(detail).length > 0) {
      fields = detail as Record<string, unknown>;
    }
    if (Array.isArray(detail)) {
      message = detail
        .map((d) => (d && typeof d === 'object' && 'msg' in d ? String((d as { msg: unknown }).msg) : String(d)))
        .join('; ');
    } else if (typeof detail === 'string') {
      message = detail;
    } else {
      if (detail && typeof detail === 'object' && typeof detail.code === 'string') code = detail.code;
      if (detail && typeof detail === 'object' && typeof detail.message === 'string') message = detail.message;
      else if (typeof body?.message === 'string') message = body.message;
    }
  } catch { /* non-JSON error body: keep the fallback */ }
  return new ApiError(res.status, message, code, fields);
}

export async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  const opts: RequestInit = { ...init };
  if (init?.body !== undefined && !init.headers) {
    opts.headers = { 'Content-Type': 'application/json' };
  }
  const res = await fetch(`${BASE}${path}`, opts);
  if (!res.ok) throw await apiErrorFrom(res);
  return res.json() as Promise<T>;
}