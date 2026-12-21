// SPDX-License-Identifier: Apache-2.0
//
// Settings "Local data": a failed reload after a delete, select-all while busy, an unconfirmed save, and
// unmeasured sizes.
vi.hoisted(() => { process.env.TZ = 'UTC'; });

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';

import { ApiError } from '../api/client';
import { A, ALL, FIXTURE, giB, entry, groupsOf, withEntries, mount } from './SettingsLocalData.testSupport';
import type { VersionedLocalDataResponse as LocalDataResponse } from '../types/versionHome';

vi.mock('../api/endpoints', () => ({
  getLocalData: vi.fn(),
  deleteLocalData: vi.fn(),
  putLocalDataMaxSize: vi.fn(),
  getMapData: vi.fn(() => Promise.reject(new Error('unmocked getMapData'))),
  getMapDataDamaged: vi.fn(() => Promise.reject(new Error('unmocked getMapDataDamaged'))),
  getLists: vi.fn(() => Promise.reject(new Error('unmocked getLists'))),
}));

import { deleteLocalData, getLocalData, putLocalDataMaxSize } from '../api/endpoints';

beforeEach(() => {
  vi.resetAllMocks();
});

// ── a failed reload after a delete leaves no stale selection ────────────────────────
// The page must never keep a tick on a row the reload could not confirm: Delete selected must be disabled, for
// BOTH delete outcomes. (A failed reload after Refresh or after a save keeps today's behaviour — out of scope.)

describe('failed reload after a delete', () => {
  const failReloadAndDelete = async (rejectDelete: boolean) => {
    if (rejectDelete) vi.mocked(deleteLocalData).mockRejectedValue(new ApiError(500, 'boom'));
    else vi.mocked(deleteLocalData).mockResolvedValue({ deleted: [A.id], refused: {} } as never);
    await mount();
    vi.mocked(getLocalData).mockRejectedValueOnce(new Error('reload failed'));
    fireEvent.click(screen.getByTestId(`local-check-${A.id}`));
    fireEvent.click(screen.getByTestId('local-delete-selected'));
    fireEvent.click(within(await screen.findByTestId('local-delete-dialog')).getByTestId('local-confirm-delete'));
    await screen.findByTestId('local-reload-error');
    expect(screen.getByTestId('local-selection').textContent).toBe('None selected.');
    expect((screen.getByTestId('local-delete-selected') as HTMLButtonElement).disabled).toBe(true);
  };

  it('clears the ticks and disables Delete selected when the follow-up GET rejects', async () => {
    await failReloadAndDelete(false); // the delete resolved, only the reload failed
    cleanup();
    vi.resetAllMocks();
    await failReloadAndDelete(true); // the delete rejected AND the reload failed
  });
});

// ── select-all is steady while a request is pending ─────────────────────────────────

describe('select-all while busy', () => {
  it('keeps select-all checked while a request is pending', async () => {
    await mount();
    fireEvent.click(screen.getByTestId('local-select-all-tcl_year'));
    expect((screen.getByTestId('local-select-all-tcl_year') as HTMLInputElement).checked).toBe(true);

    let release!: (value: LocalDataResponse) => void;
    vi.mocked(getLocalData).mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    fireEvent.click(screen.getByTestId('local-refresh'));
    await screen.findByTestId('local-reloading');

    const box = screen.getByTestId('local-select-all-tcl_year') as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(true);

    release(withEntries(ALL));
    await waitFor(() => expect(screen.queryByTestId('local-reloading')).toBeNull());
    expect((screen.getByTestId('local-select-all-tcl_year') as HTMLInputElement).checked).toBe(true);
  });
});

// ── a 4xx save other than 422 is UNCONFIRMED, not a refusal ─────────────────────────
// 400/401/403 are deliberately treated the same as 404/409/413: the PUT did not answer, so the page re-reads
// the stored value and says only that the save was unconfirmed. A 422 keeps today's refusal text.

describe('unconfirmed save', () => {
  it.each([404, 409, 413])('a non-422 4xx save is unconfirmed and reloads (%i)', async (status) => {
    await mount();
    vi.mocked(putLocalDataMaxSize).mockRejectedValue(new ApiError(status, 'nope'));
    fireEvent.change(screen.getByTestId('local-max-input'), { target: { value: '20' } });
    fireEvent.click(screen.getByTestId('local-save-limit'));
    await screen.findByTestId('local-save-unconfirmed');
    expect(screen.queryByTestId('local-save-error')).toBeNull();
    expect(screen.queryByTestId('local-saved')).toBeNull();
    await waitFor(() => expect(getLocalData).toHaveBeenCalledTimes(2));
  });
});

// ── the 422 ids_* delete mapping and the unconfirmed-save path ───────

describe('coverage of two existing paths', () => {
  it.each([
    ['ids_empty', 'Select at least one layer.'],
    ['ids_too_many', 'Select at most 500 layers at a time.'],
    ['ids_duplicate', 'A layer was listed twice. Refresh the list and try again.'],
  ])('a 422 ids_* delete shows the matching refusal (%s)', async (token, expected) => {
    vi.mocked(deleteLocalData).mockRejectedValue(new ApiError(422, token));
    await mount();
    fireEvent.click(screen.getByTestId(`local-check-${A.id}`));
    fireEvent.click(screen.getByTestId('local-delete-selected'));
    fireEvent.click(within(await screen.findByTestId('local-delete-dialog')).getByTestId('local-confirm-delete'));
    const alert = await screen.findByTestId('local-delete-failed');
    expect(alert.textContent).toBe(expected);
    expect(alert.textContent).not.toContain('The delete did not finish.');
  });

  it('a 5xx or network save failure is unconfirmed and reloads', async () => {
    await mount();
    vi.mocked(putLocalDataMaxSize).mockRejectedValue(new ApiError(500, 'boom'));
    fireEvent.change(screen.getByTestId('local-max-input'), { target: { value: '20' } });
    fireEvent.click(screen.getByTestId('local-save-limit'));
    await screen.findByTestId('local-save-unconfirmed');
    expect(screen.queryByTestId('local-save-error')).toBeNull();
    await waitFor(() => expect(getLocalData).toHaveBeenCalledTimes(2));

    cleanup();
    vi.resetAllMocks();
    await mount();
    vi.mocked(putLocalDataMaxSize).mockRejectedValue(new Error('network down'));
    fireEvent.change(screen.getByTestId('local-max-input'), { target: { value: '20' } });
    fireEvent.click(screen.getByTestId('local-save-limit'));
    await screen.findByTestId('local-save-unconfirmed');
    expect(screen.queryByTestId('local-save-error')).toBeNull();
    await waitFor(() => expect(getLocalData).toHaveBeenCalledTimes(2));
  });
});

// ── an unmeasured size reads as words, never as a figure ────────────────
// The wire says `size_bytes: null` for a copy that was not fully measured, every total is null when any of its
// parts is, and `over_limit` is a tri-state the page READS. Nothing here may print a partial figure as if whole.

describe('unmeasured sizes', () => {
  const NULLED = entry({
    id: 'shared:tcl_year:i9', dataset: 'tcl_year', kind: 'shared', size_bytes: null,
    version_date: '2025-03-01', date_source: 'registry', path: '/zstore/tcl_year/i9',
  });
  const MEASURED = entry({
    id: 'shared:tcl_year:i1', dataset: 'tcl_year', kind: 'shared', size_bytes: giB(12.3),
    version_date: '2025-03-01', date_source: 'registry', path: '/zstore/tcl_year/i1',
  });
  const OTHER = entry({
    id: 'edition:sbtn_area:vd', dataset: 'sbtn_area', kind: 'download', size_bytes: giB(40),
    version_date: '2024-11-20', date_source: 'registry', path: '/data/downloads/sbtn_area_copy',
  });

  const unknownPayload = (over: Partial<LocalDataResponse> = {}): LocalDataResponse => ({
    lists_state: 'ok',
    datasets: groupsOf([MEASURED, NULLED, OTHER]),
    entries: [MEASURED, NULLED, OTHER],
    cache_used_bytes: null,
    other_bytes: null,
    over_limit: null,
    max_gb: 50,
    max_gb_source: 'default',
    ...over,
  });

  it('a null size shows the words and its note, with no digit in the Size cell', async () => {
    await mount(unknownPayload());
    const cell = screen.getByTestId(`local-size-${NULLED.id}`);
    expect(cell.textContent).toBe('Not fully measured');
    expect(/[0-9]/.test(cell.textContent ?? '')).toBe(false);
    expect(screen.getByTestId(`local-size-note-${NULLED.id}`).textContent).toBe(
      'Some files could not be read, so no size is shown.',
    );
    expect(screen.queryByTestId(`local-size-note-${MEASURED.id}`)).toBeNull();
    expect(screen.getByTestId(`local-size-${MEASURED.id}`).textContent).toBe('12.3 GB');
  });

  it('every line that sums a null part says so', async () => {
    vi.mocked(deleteLocalData).mockResolvedValue({ deleted: [NULLED.id], refused: {} } as never);
    await mount(unknownPayload());
    expect(screen.getByTestId('local-summary-used').textContent).toBe(
      'Automatic cache: not fully measured (some files could not be read). Limit: 50 GB',
    );
    expect(screen.getByTestId('local-summary-other').textContent).toBe(
      'Full downloads and your own copies: not fully measured (some files could not be read). They do not count toward the limit.',
    );

    fireEvent.click(screen.getByTestId(`local-check-${NULLED.id}`));
    expect(screen.getByTestId('local-selection').textContent).toBe('Selected: 1 (total not fully measured)');

    fireEvent.click(screen.getByTestId('local-delete-selected'));
    const dialog = await screen.findByTestId('local-delete-dialog');
    expect(within(dialog).getByTestId('local-confirm-summary').textContent).toBe(
      'Copies to delete: 1. Total size: not fully measured.',
    );
    expect(within(dialog).getByTestId(`local-confirm-item-${NULLED.id}`).textContent).toContain('Not fully measured');
    fireEvent.click(within(dialog).getByTestId('local-confirm-cancel'));

    // the PUT answer no longer carries the null-sized copy: the removed-by-save line names no size
    vi.mocked(putLocalDataMaxSize).mockResolvedValue(unknownPayload({ entries: [MEASURED, OTHER], datasets: groupsOf([MEASURED, OTHER]) }) as never);
    fireEvent.change(screen.getByTestId('local-max-input'), { target: { value: '10' } });
    fireEvent.click(screen.getByTestId('local-save-limit'));
    const removed = await screen.findByTestId('local-removed-by-save');
    expect(removed.textContent).toBe('Older saved layers deleted to fit the new limit: 1.');
  });

  it('reads the over-limit tri-state from the wire, never computes it', async () => {
    await mount({ ...FIXTURE, cache_used_bytes: giB(15.4), over_limit: true, max_gb: 10 });
    expect(screen.getByTestId('local-over-limit').textContent).toContain('Over the limit by 5.4 GB.');
    cleanup();

    await mount(unknownPayload({ over_limit: true }));
    expect(screen.getByTestId('local-over-limit').textContent).toBe(
      'Over the limit. The app deletes old saved layers when a job ends. If it stays over, the rest is protected: delete layers below or raise the limit.',
    );
    cleanup();

    await mount(unknownPayload({ over_limit: null }));
    expect(screen.getByTestId('local-over-limit').textContent).toBe(
      'The app cannot tell whether the limit is exceeded, because some files could not be read.',
    );
    cleanup();

    await mount(unknownPayload({ over_limit: false }));
    expect(screen.queryByTestId('local-over-limit')).toBeNull();
  });

  it('a lower typed limit with an unknown use says the comparison cannot be made', async () => {
    await mount(unknownPayload());
    fireEvent.change(screen.getByTestId('local-max-input'), { target: { value: '10' } });
    expect(screen.getByTestId('local-lower-warning').textContent).toBe(
      'If this is less than what is saved now, saving deletes older saved layers right away, if it can, to fit the new limit.',
    );
  });

  it('lists unknown', async () => {
    await mount({ ...FIXTURE, lists_state: 'unknown' });
    expect(screen.getByTestId('local-lists-unknown').textContent).toBe(
      'The app could not read which Lists were run on each version. Refresh the list to try again.',
    );
    expect(screen.getByTestId('local-lists-unknown').getAttribute('role')).toBe('status');
    expect(screen.getAllByText('Which Lists were run on it could not be read.').length).toBeGreaterThan(0);
    expect(screen.queryByText(/No List is recorded/)).toBeNull();
  });
});
