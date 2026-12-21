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

describe('submitUpload source_crs', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => accepted,
    }));
  });

  it('writes source_crs and never declared_crs', async () => {
    const file = new File(['Plot,Lon,Lat\nA,7502932.204,6123509.076\n'], 'A2_SYN_3857.csv', { type: 'text/csv' });

    await submitUpload(file, 'n', 'c', undefined, null, 'EPSG:3857');

    const form = bodyOfCall(0);
    expect(form.get('source_crs')).toBe('EPSG:3857');
    expect(form.get('declared_crs')).toBeNull();
  });

  it('omits source_crs when unset, and trims when present', async () => {
    const file = new File(['Plot,Lon,Lat\nA,7502932.204,6123509.076\n'], 'A2_SYN_3857.csv', { type: 'text/csv' });

    await submitUpload(file, 'n', 'c', undefined, null);
    await submitUpload(file, 'n', 'c', undefined, null, '   ');
    await submitUpload(file, 'n', 'c', undefined, null, '  EPSG:3857  ');

    const form0 = bodyOfCall(0);
    const form1 = bodyOfCall(1);
    const form2 = bodyOfCall(2);

    expect(form0.has('source_crs')).toBe(false);
    expect(form1.has('source_crs')).toBe(false);
    expect(form2.get('source_crs')).toBe('EPSG:3857');
  });

  it('keeps five-arg key parity via subtraction', async () => {
    const file = new File(['Plot,Lon,Lat\nA,7502932.204,6123509.076\n'], 'A2_SYN_3857.csv', { type: 'text/csv' });

    await submitUpload(file, 'n', 'c', undefined, null, 'EPSG:3857');
    await submitUpload(file, 'n', 'c', undefined, null);

    const withSource = bodyOfCall(0);
    const baseline = bodyOfCall(1);

    expect(baseline.has('source_crs')).toBe(false);
    expect([...withSource.keys()].filter((key) => key !== 'source_crs')).toEqual([...baseline.keys()]);
  });
});
