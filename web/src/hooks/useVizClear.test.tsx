// SPDX-License-Identifier: Apache-2.0
//
// The hook's clear state belongs to one Location.
//
// `useVizClear` is called by `MapView` across Location switches, so its state must be scoped to the Location it is
// called with. Otherwise Location A's done sentence could render on Location B's map, and a Hard clear consent opened
// for A could be confirmed after the switch, posting `hard: true` to B with A's acknowledged List ids. That is a
// destructive request against the wrong Location, which is why the reset is not cosmetic.
//
// The hook is driven through `renderHook` with the real i18n instance, and the two clear routes are mocked at the
// module boundary, as in every clear test. The drawer's clear behaviour is covered through the drawer
// (`LocationDetailDrawer.clear.test.tsx`); this file covers only what a Location change must clear.
//
// The reset only covers state, not requests already in flight. `openHardClear` and `clear` capture Location A's id
// and write their result when the promise resolves, so each must check that the Location is still A: otherwise the
// overlap for A resolving after the switch would reopen the consent on B naming A's Lists, a confirm would post
// `hard: true` to B carrying A's acknowledged ids, and a `clear()` still pending for A would write A's done sentence
// onto B. The two in-flight tests hold a request open across a rerender to a new id (a deferred promise, so the
// resolution really lands after the switch) and assert the result is dropped, not merely delayed.

import type { ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';

import i18n from '../lib/i18n';
import { useVizClear } from './useVizClear';
import { getVizClearOverlap, postVizClear } from '../api/endpoints';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return { ...actual, getVizClearOverlap: vi.fn(), postVizClear: vi.fn() };
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <I18nextProvider i18n={i18n}>{children}</I18nextProvider>
);

const cleared = () => ({
  body: {
    outcome: 'cleared' as const,
    freed_bytes: 1_234_567,
    kept_cells: 0,
    kept_lists: [],
    rows_cleared: 1,
    files_removed: 0,
  },
  code: null,
  freed_bytes: 0,
  files_removed: 0,
  rows_cleared: 0,
  overlap: [],
  message: null,
});

const renderClear = (locationId: number) =>
  renderHook(({ id }: { id: number }) => useVizClear('demo', id), {
    wrapper,
    initialProps: { id: locationId },
  });

/** A promise whose resolution the test chooses; the only way to make a request resolve after a Location switch. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('useVizClear — the clear state belongs to ONE Location', () => {
  it('a done sentence earned on Location A is NOT shown after the switch to Location B', async () => {
    vi.mocked(postVizClear).mockResolvedValue(cleared() as never);
    const { result, rerender } = renderClear(7);

    await act(async () => { await result.current.clear(false, []); });
    expect(result.current.notice, 'the clear really did produce a sentence to be stale').not.toBe('');
    expect(vi.mocked(postVizClear).mock.calls[0].slice(0, 2)).toEqual(['demo', 7]);

    rerender({ id: 8 });
    expect(result.current.notice, "Location A's outcome must not follow the user to Location B").toBe('');
  });

  it('a Hard clear consent opened for A is GONE after the switch, and a stale confirm posts NOTHING to B', async () => {
    vi.mocked(getVizClearOverlap).mockResolvedValue({
      lists: [{ list_id: 'list-y', name: 'Q3 sites' }],
    } as never);
    vi.mocked(postVizClear).mockResolvedValue(cleared() as never);
    const { result, rerender } = renderClear(7);

    await act(async () => { await result.current.openHardClear(); });
    expect(result.current.warnOpen, 'the consent dialog is open for Location 7').toBe(true);
    expect(result.current.warnLists).toHaveLength(1);

    rerender({ id: 8 });
    expect(result.current.warnOpen, "A's consent must not still be open on B").toBe(false);
    expect(result.current.warnLists, "A's acknowledged Lists must not survive the switch").toEqual([]);

    // A confirm that still lands (a stale handler, a click already in flight) must not send `hard: true` to
    // Location 8 carrying Location 7's ids. With the consent closed it sends nothing at all.
    await act(async () => { result.current.confirmWarn(); });
    expect(postVizClear, 'a closed consent must never post a Hard clear').not.toHaveBeenCalled();
  });

  it('★ an overlap read still pending for A opens NO consent on B and posts nothing there', async () => {
    const overlap = deferred<{ lists: { list_id: string; name: string }[] }>();
    vi.mocked(getVizClearOverlap).mockReturnValue(overlap.promise as never);
    vi.mocked(postVizClear).mockResolvedValue(cleared() as never);
    const { result, rerender } = renderClear(7);

    // Hard clear is clicked on Location 7; the overlap read is still in flight when the user switches to 8.
    let pending!: Promise<void>;
    act(() => { pending = result.current.openHardClear(); });
    expect(vi.mocked(getVizClearOverlap).mock.calls[0].slice(0, 2), 'the read really was for A').toEqual(['demo', 7]);

    rerender({ id: 8 });
    await act(async () => {
      overlap.resolve({ lists: [{ list_id: 'list-y', name: 'Q3 sites' }] });
      await pending;
    });

    expect(result.current.warnOpen, "A's overlap must not open a consent on B").toBe(false);
    expect(result.current.warnLists, "A's Lists must not be named on B").toEqual([]);

    // The stale confirm that lands after the resolution must not post `hard: true` to B with A's ids.
    await act(async () => { result.current.confirmWarn(); });
    expect(postVizClear, 'a stale overlap must never become a Hard clear on B').not.toHaveBeenCalled();
  });

  it('★ a clear() still pending for A writes NO sentence on B', async () => {
    const request = deferred<ReturnType<typeof cleared>>();
    vi.mocked(postVizClear).mockReturnValue(request.promise as never);
    const { result, rerender } = renderClear(7);

    let pending!: Promise<void>;
    act(() => { pending = result.current.clear(false, []); });
    expect(vi.mocked(postVizClear).mock.calls[0].slice(0, 2), 'the clear really was for A').toEqual(['demo', 7]);

    rerender({ id: 8 });
    await act(async () => {
      request.resolve(cleared());
      await pending;
    });

    expect(result.current.notice, "A's outcome must not be written onto B").toBe('');
    expect(result.current.busy, 'the in-flight fact itself is about the wire, not the Location').toBe(false);
  });

  it('POSITIVE CONTROL: on ONE Location the consent still opens and its confirm still sends the acknowledged ids', async () => {
    vi.mocked(getVizClearOverlap).mockResolvedValue({
      lists: [{ list_id: 'list-y', name: 'Q3 sites' }],
    } as never);
    vi.mocked(postVizClear).mockResolvedValue(cleared() as never);
    const { result } = renderClear(7);

    await act(async () => { await result.current.openHardClear(); });
    await act(async () => { result.current.confirmWarn(); });

    expect(vi.mocked(postVizClear).mock.calls[0].slice(0, 3)).toEqual([
      'demo',
      7,
      { hard: true, acknowledged: ['list-y'] },
    ]);
  });
});
