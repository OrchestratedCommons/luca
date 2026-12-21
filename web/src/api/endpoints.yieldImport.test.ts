// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./client', () => ({
  BASE: '',
  ApiError: class ApiError extends Error {},
  apiErrorFrom: vi.fn(),
  fetchJson: vi.fn(),
}));

import { fetchJson } from './client';
import { commitYieldImport, getRerunPreview, previewYieldImport } from './endpoints';

const file = () => new File(['name,yield\nA,1\n'], 'y.csv', { type: 'text/csv' });
const call = (i: number) => vi.mocked(global.fetch).mock.calls[i] as [string, RequestInit];

describe('yield import and add-analysis endpoints', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    vi.mocked(fetchJson).mockReset().mockResolvedValue({});
  });

  it('preview and commit post the same file and the chosen columns to their own routes', async () => {
    await previewYieldImport('L 1', file(), { yield_column: 'y', name_column: 'n' });
    await commitYieldImport('L 1', file());
    expect(call(0)[0]).toBe('/api/lists/L%201/yields/preview');
    expect(call(1)[0]).toBe('/api/lists/L%201/yields');
    const first = call(0)[1].body as FormData;
    expect([first.get('yield_column'), first.get('name_column')]).toEqual(['y', 'n']);
    expect((first.get('file') as File).name).toBe('y.csv');
    const second = call(1)[1].body as FormData;
    expect(second.has('yield_column') || second.has('name_column')).toBe(false);
  });

  it('the rerun preview asks add_analyses only when adding', async () => {
    await getRerunPreview('L1');
    await getRerunPreview('L1', ['ef']);
    expect(vi.mocked(fetchJson).mock.calls.map((c) => c[0])).toEqual([
      '/api/lists/L1/rerun/preview', '/api/lists/L1/rerun/preview?add_analyses=ef']);
  });
});
