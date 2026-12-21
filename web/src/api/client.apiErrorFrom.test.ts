// SPDX-License-Identifier: Apache-2.0

// One reader of an error response body: a coded refusal keeps its code and message, a validation list reads as
// text, and nothing becomes "[object Object]".

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiErrorFrom, fetchJson } from './client';

const respond = (status: number, body: unknown) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, statusText: 'Status text' });

afterEach(() => vi.unstubAllGlobals());

describe('apiErrorFrom', () => {
  it('reads every refusal shape the server sends', async () => {
    const coded = await apiErrorFrom(respond(503, { detail: { code: 'UPLOADS_DISABLED', message: 'Uploads are disabled' } }));
    expect([coded.status, coded.code, coded.message]).toEqual([503, 'UPLOADS_DISABLED', 'Uploads are disabled']);
    const text = await apiErrorFrom(respond(404, { detail: 'List not found' }));
    expect([text.code, text.message]).toEqual(['HTTP_404', 'List not found']);
    const list = await apiErrorFrom(respond(422, { detail: [{ msg: 'field required' }, { msg: 'too long' }] }));
    expect(list.message).toBe('field required; too long');
    const topLevel = await apiErrorFrom(respond(400, { code: 'BAD_EXPORT', message: 'Taxonomy message', detail: {} }));
    expect(topLevel.message).toBe('Taxonomy message');
    const plain = await apiErrorFrom(respond(500, 'not json'), 'Export failed (500)');
    expect(plain.message).toBe('Export failed (500)');
  });

  it('gives no detail for an empty object detail or no detail at all', async () => {
    const empty = await apiErrorFrom(respond(400, { code: 'BAD_EXPORT', message: 'Taxonomy message', detail: {} }));
    expect(empty.detail).toBeUndefined();
    const absent = await apiErrorFrom(respond(400, { code: 'BAD_EXPORT', message: 'Taxonomy message' }));
    expect(absent.detail).toBeUndefined();
  });

  it('keeps a non-empty object detail unchanged (list-check refusal cause and used_list_from)', async () => {
    const err = await apiErrorFrom(respond(409, {
      detail: { code: 'RERUN_LIST_CHECK_FAILED', cause: 'list changed', used_list_from: '2026-01-01' },
    }));
    expect(err.code).toBe('RERUN_LIST_CHECK_FAILED');
    expect(err.detail).toEqual({ code: 'RERUN_LIST_CHECK_FAILED', cause: 'list changed', used_list_from: '2026-01-01' });
  });
});

describe('fetchJson', () => {
  it('rejects a coded refusal with its code and message, never "[object Object]"', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respond(409, { detail: { code: 'RERUN_ALREADY_RUNNING', message: 'A run is in flight' } })));
    const err = await fetchJson<unknown>('/api/x').then(() => null, (e: ApiError) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err?.code).toBe('RERUN_ALREADY_RUNNING');
    expect(err?.message).toBe('A run is in flight');
  });
});
