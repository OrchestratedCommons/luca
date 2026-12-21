// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('./client', () => ({
  BASE: '',
  ApiError: class ApiError extends Error {
    constructor(public status: number, msg: string) {
      super(msg);
    }
  },
  fetchJson: vi.fn(),
}));

import { fetchJson } from './client';
import {
  getLocationVizStatus,
  getListVizStatus,
  postVizTag,
  postVizCancel,
  postVizRetry,
  getLocationDetail,
  getLocationExportUrl,
  getVizCells,
} from './endpoints';

describe('viz-status API endpoints', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls GET viz-status with encoded list id', async () => {
    vi.mocked(fetchJson).mockResolvedValueOnce({} as never);

    await getLocationVizStatus('demo list/1', 42);

    expect(fetchJson).toHaveBeenCalledWith(
      '/api/lists/demo%20list%2F1/locations/42/viz-status',
    );
  });

  it('calls GET viz-status list', async () => {
    vi.mocked(fetchJson).mockResolvedValueOnce({} as never);

    await getListVizStatus('demo list/1');

    expect(fetchJson).toHaveBeenCalledWith(
      '/api/lists/demo%20list%2F1/viz-status',
    );
  });

  it('calls POST viz-tag', async () => {
    vi.mocked(fetchJson).mockResolvedValueOnce({} as never);

    await postVizTag('demo-001', 1);

    expect(fetchJson).toHaveBeenCalledWith(
      '/api/lists/demo-001/locations/1/viz-tag',
      { method: 'POST' },
    );
  });

  it('calls POST viz-cancel', async () => {
    vi.mocked(fetchJson).mockResolvedValueOnce({} as never);

    await postVizCancel('demo-001', 2);

    expect(fetchJson).toHaveBeenCalledWith(
      '/api/lists/demo-001/locations/2/viz-cancel',
      { method: 'POST' },
    );
  });

  it('calls POST viz-retry', async () => {
    vi.mocked(fetchJson).mockResolvedValueOnce({} as never);

    await postVizRetry('demo-001', 3);

    expect(fetchJson).toHaveBeenCalledWith(
      '/api/lists/demo-001/locations/3/viz-retry',
      { method: 'POST' },
    );
  });

  it('builds scoped location detail URL when range is supplied', async () => {
    vi.mocked(fetchJson).mockResolvedValueOnce({} as never);

    await getLocationDetail('demo-001', 7, { start: '2026-02-01', end: '2026-05-31' });

    expect(fetchJson).toHaveBeenCalledWith(
      '/api/lists/demo-001/locations/7/detail?start=2026-02-01&end=2026-05-31',
    );
  });

  it('preserves legacy location detail URL when range is omitted', async () => {
    vi.mocked(fetchJson).mockResolvedValueOnce({} as never);

    await getLocationDetail('demo-001', 7);

    expect(fetchJson).toHaveBeenCalledWith('/api/lists/demo-001/locations/7/detail');
  });

  it('builds scoped location export URL only when range is supplied', () => {
    expect(getLocationExportUrl('demo-001', 7)).toBe('/api/lists/demo-001/locations/7/export');
    expect(getLocationExportUrl('demo-001', 7, { start: '2026-02-01', end: '2026-05-31' })).toBe(
      '/api/lists/demo-001/locations/7/export?start=2026-02-01&end=2026-05-31',
    );
  });
});

// The client's ratio reaches the wire.
//
// The client's ratio decides which candidates the server may admit, and the query string is built
// in one place. A suite that inspects only the object handed to a MOCKED `getVizCells`
// cannot show that `dpr` survives serialization, so the assertion is made through the real URL builder.
describe('the cells query carries the client ratio', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('getVizCells serializes `dpr`, and omits it for a caller that sends no ratio', async () => {
    vi.mocked(fetchJson).mockResolvedValueOnce({} as never);
    await getVizCells('demo', { factor: 1, zoom: 14, bbox: [-74.2, 4.5, -74.0, 4.7], dpr: 2 });
    expect(vi.mocked(fetchJson).mock.calls[0][0]).toBe(
      '/api/lists/demo/viz/cells?factor=1&zoom=14&bbox=-74.2%2C4.5%2C-74%2C4.7&dpr=2',
    );

    // Negative control: a ratio that is not sent is not invented: the legacy caller's URL has no `dpr` member.
    vi.mocked(fetchJson).mockResolvedValueOnce({} as never);
    await getVizCells('demo', { factor: 1, zoom: 14, bbox: [-74.2, 4.5, -74.0, 4.7] });
    const legacyUrl = vi.mocked(fetchJson).mock.calls[1][0] as string;
    expect(legacyUrl).not.toContain('dpr');
  });
});
