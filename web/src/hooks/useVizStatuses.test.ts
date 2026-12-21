// SPDX-License-Identifier: Apache-2.0

import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api/endpoints', () => ({
  getListVizStatus: vi.fn(),
  postVizTag: vi.fn(),
  postVizRetry: vi.fn(),
  postVizCancel: vi.fn(),
}));

import {
  getListVizStatus,
  postVizCancel,
  postVizRetry,
  postVizTag,
} from '../api/endpoints';
import { useVizStatuses } from './useVizStatuses';

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('useVizStatuses', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'list-a', rows: [] } as any);
    vi.mocked(postVizTag).mockResolvedValue({ ok: true, viz_status: 'Requested', sort_rank: 3 } as any);
    vi.mocked(postVizRetry).mockResolvedValue({ ok: true, viz_status: 'Requested', sort_rank: 3 } as any);
    vi.mocked(postVizCancel).mockResolvedValue({ ok: true, viz_status: 'Idle', sort_rank: 2 } as any);
  });

  it('carries failure_reason, version_date and updated_at', async () => {
    // The cell renders the reason text from these three
    // fields, so the hook must carry them off the /viz-status read (a bare
    // viz_status/sort_rank map silently drops the reason and the row reads "Not requested").
    vi.mocked(getListVizStatus).mockResolvedValueOnce({
      list_id: 'list-a',
      rows: [
        {
          location_id: 1,
          viz_status: 'Idle',
          sort_rank: 2,
          failure_reason: 'version_unavailable:edition_not_current',
          version_date: '2025-03-04',
          updated_at: '2026-01-01T03:30:00Z',
        },
        { location_id: 2, viz_status: 'Idle', sort_rank: 2, failure_reason: 'cleared', updated_at: '2026-02-02T00:00:00Z' },
      ],
    } as any);

    const { result } = renderHook(() => useVizStatuses('list-a'));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.statuses[1].failure_reason).toBe('version_unavailable:edition_not_current');
    expect(result.current.statuses[1].version_date).toBe('2025-03-04');
    expect(result.current.statuses[1].updated_at).toBe('2026-01-01T03:30:00Z');
    expect(result.current.statuses[2].failure_reason).toBe('cleared');
    expect(result.current.statuses[2].updated_at).toBe('2026-02-02T00:00:00Z');
    expect(result.current.statuses[2].version_date).toBeUndefined();
  });

  it('fetched rows are mapped by location id', async () => {
    vi.mocked(getListVizStatus).mockResolvedValueOnce({
      list_id: 'list-a',
      rows: [
        { location_id: 1, viz_status: 'Idle', sort_rank: 2 },
        { location_id: 2, viz_status: 'Failed', sort_rank: 0, error_message: 'x' },
      ],
    } as any);

    const { result } = renderHook(() => useVizStatuses('list-a'));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.statuses[1]).toEqual({ viz_status: 'Idle', sort_rank: 2, error_message: undefined });
    expect(result.current.statuses[2]).toEqual({ viz_status: 'Failed', sort_rank: 0, error_message: 'x' });
  });

  it('a fetch error degrades to an empty map plus the error message instead of throwing (RED against the former hard-throw)', async () => {
    vi.mocked(getListVizStatus).mockRejectedValueOnce(new Error('network down'));

    const { result } = renderHook(() => useVizStatuses('list-a'));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.statuses).toEqual({});
    expect(result.current.error).toBe('network down');
  });

  it('tagging optimistically sets Requested and raises the sort rank', async () => {
    vi.mocked(getListVizStatus).mockResolvedValueOnce({
      list_id: 'list-a',
      rows: [{ location_id: 1, viz_status: 'Idle', sort_rank: 2 }],
    } as any);

    const { result } = renderHook(() => useVizStatuses('list-a'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.tag(1);
    });

    expect(result.current.statuses[1].viz_status).toBe('Requested');
    expect(result.current.statuses[1].sort_rank).toBe(3);
  });

  it('a failed tag rolls back the optimistic value and reports the error (RED against the former kept optimistic value)', async () => {
    vi.mocked(getListVizStatus).mockResolvedValueOnce({
      list_id: 'list-a',
      rows: [{ location_id: 1, viz_status: 'Idle', sort_rank: 2 }],
    } as any);
    vi.mocked(postVizTag).mockRejectedValueOnce(new Error('tag failed'));

    const { result } = renderHook(() => useVizStatuses('list-a'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.tag(1);
    });

    expect(result.current.statuses[1].viz_status).toBe('Idle');
    expect(result.current.statuses[1].sort_rank).toBe(2);
    expect(result.current.error).toBe('tag failed');
  });

  it('a second tag is ignored while one is in flight', async () => {
    vi.mocked(getListVizStatus).mockResolvedValueOnce({
      list_id: 'list-a',
      rows: [
        { location_id: 1, viz_status: 'Idle', sort_rank: 2 },
        { location_id: 2, viz_status: 'Idle', sort_rank: 2 },
      ],
    } as any);

    const pending = deferred<any>();
    vi.mocked(postVizTag).mockReturnValueOnce(pending.promise);

    const { result } = renderHook(() => useVizStatuses('list-a'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    void act(() => {
      void result.current.tag(1);
    });

    await waitFor(() => expect(result.current.actingId).toBe(1));

    await act(async () => {
      await result.current.tag(2);
    });

    expect(postVizTag).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 });
      await pending.promise;
    });
  });

  it('a tag response with ok false keeps the status and surfaces the message', async () => {
    vi.mocked(getListVizStatus).mockResolvedValueOnce({
      list_id: 'list-a',
      rows: [{ location_id: 1, viz_status: 'Idle', sort_rank: 2 }],
    } as any);
    vi.mocked(postVizTag).mockResolvedValueOnce({
      ok: false,
      viz_status: 'Idle',
      sort_rank: 2,
      message: 'blocked',
    } as any);

    const { result } = renderHook(() => useVizStatuses('list-a'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.tag(1);
    });

    expect(result.current.statuses[1].viz_status).toBe('Idle');
    expect(result.current.statuses[1].error_message).toBe('blocked');
  });

  it('a tag resolving after the list id changes does not write into the new list (RED against the former write into the new list)', async () => {
    vi.mocked(getListVizStatus).mockImplementation((id: string) => Promise.resolve(
      id === 'list-a'
        ? { list_id: id, rows: [{ location_id: 1, viz_status: 'Idle', sort_rank: 2 }] }
        : { list_id: id, rows: [{ location_id: 2, viz_status: 'Complete', sort_rank: 5 }] },
    ) as any);

    const pending = deferred<any>();
    vi.mocked(postVizTag).mockReturnValueOnce(pending.promise);

    const { result, rerender } = renderHook(({ listId }) => useVizStatuses(listId), {
      initialProps: { listId: 'list-a' },
    });

    await waitFor(() => expect(result.current.statuses[1]?.viz_status).toBe('Idle'));

    act(() => {
      void result.current.tag(1);
    });

    rerender({ listId: 'list-b' });

    await waitFor(() => expect(result.current.statuses[2]?.viz_status).toBe('Complete'));

    await act(async () => {
      pending.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 });
      await pending.promise;
    });

    expect(result.current.statuses[2]?.viz_status).toBe('Complete');
    expect(result.current.statuses[1]).toBeUndefined();
  });
});
