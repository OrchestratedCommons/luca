// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./client', () => ({
  BASE: '',
  ApiError: class ApiError extends Error {
    constructor(public status: number, msg: string) {
      super(msg);
    }
  },
  fetchJson: vi.fn(),
}));

import { submitUpload } from './endpoints';

const accepted = { job_id: 'j1', list_id: 'l1', state: 'queued' };

const bodyOfCall = (callIndex: number): FormData => {
  const call = vi.mocked(global.fetch).mock.calls[callIndex];
  expect(call).toBeTruthy();
  const init = call[1] as RequestInit;
  expect(init?.body).toBeInstanceOf(FormData);
  return init.body as FormData;
};

const file = () => new File(['Plot,Lon,Lat\nA,1,2\n'], 'a.csv', { type: 'text/csv' });

describe('submitUpload analyses_ef', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => accepted }));
  });

  it('writes analyses_ef="true" when the flag is true', async () => {
    await submitUpload(file(), 'n', 'c', undefined, null, undefined, undefined, true);
    expect(bodyOfCall(0).get('analyses_ef')).toBe('true');
  });

  it('writes no analyses_ef key when the flag is false or omitted', async () => {
    await submitUpload(file(), 'n', 'c', undefined, null, undefined, undefined, false);
    await submitUpload(file(), 'n', 'c', undefined, null);
    expect(bodyOfCall(0).has('analyses_ef')).toBe(false);
    expect(bodyOfCall(1).has('analyses_ef')).toBe(false);
  });
});
