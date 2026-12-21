// SPDX-License-Identifier: Apache-2.0
//
// Settings "Local data": refusal rows, the delete confirm and its warnings, per-id outcomes, the max-size
// save, select-all and the 500 cap, and the page states.
//
// Shared fixture: seven rows over the three kinds, one in use, one first-cached, one undated, one manual
// edition outside the app roots. cache_used_bytes = A+B+C+D = 15.4 GB (the only kind the limit governs);
// other_bytes = E+F+G = 156.1 GB. The three endpoints are mocked.
//
// The "First saved <date>" line formats `first_cached` in the RUNNER's local zone (fmtDay pins UTC; the
// first-saved path does not), so this file pins the zone instead of depending on the machine's. The pin
// is vi.hoisted (as in ResultsShell.processingTime.test.tsx): it runs ahead of every module import, so no module or test
// can construct a Date before the zone is fixed. It is this file's own pin, not a global one in vitest.config.ts.
vi.hoisted(() => { process.env.TZ = 'UTC'; });

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import SettingsLocalData from './SettingsLocalData';
import { ApiError } from '../api/client';
import { A, B, C, D, E, F, G, ALL, FIXTURE, giB, entry, withEntries, mount } from './SettingsLocalData.testSupport';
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

// ── disabled refusal rows ───────────────────────────────────────────────────────────

describe('disabled refusal rows', () => {
  it('disables the refused checkboxes, shows the plain-words reason, and names every checkbox', async () => {
    await mount();

    const boxB = screen.getByTestId(`local-check-${B.id}`) as HTMLInputElement;
    const boxE = screen.getByTestId(`local-check-${E.id}`) as HTMLInputElement;
    const boxF = screen.getByTestId(`local-check-${F.id}`) as HTMLInputElement;
    expect(boxB.disabled && boxE.disabled && boxF.disabled).toBe(true);
    for (const box of [boxB, boxE, boxF]) expect(box.disabled).toBe(true);

    expect(screen.getByTestId(`local-reason-${B.id}`).textContent).toBe('A job is reading it right now. Try again when the job ends.');
    expect(screen.getByTestId(`local-reason-${E.id}`).textContent).toBe(
      'This is the copy the dataset uses now. To delete it, choose another version in Dataset sources first.',
    );
    expect(screen.getByTestId(`local-reason-${F.id}`).textContent).toBe(
      "Stored outside the app's folders, so the app will not delete it.",
    );
    expect(boxB.getAttribute('aria-describedby')).toBe(screen.getByTestId(`local-reason-${B.id}`).id);

    for (const enabled of [A, C, D, G]) {
      expect((screen.getByTestId(`local-check-${enabled.id}`) as HTMLInputElement).disabled).toBe(false);
    }

    // every checkbox's accessible name carries name, date and kind
    const name = (el: HTMLElement) => (el.getAttribute('aria-labelledby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
    expect(name(boxB)).toBe('Disturbance alerts First saved 2026-10-02 Saved automatically');
    expect(name(screen.getByTestId(`local-check-${A.id}`))).toBe('Tree-cover loss year 2025-03-01 Saved automatically');
  });
});

// ── the confirm shows count, total size and the conditional warnings ────────────────

describe('confirm states total', () => {
  it('shows count and total, lists both rows, warns about current and permanent, and Cancel sends nothing', async () => {
    await mount();
    fireEvent.click(screen.getByTestId(`local-check-${A.id}`));
    fireEvent.click(screen.getByTestId(`local-check-${G.id}`));
    fireEvent.click(screen.getByTestId('local-delete-selected'));

    const dialog = await screen.findByTestId('local-delete-dialog');
    expect(within(dialog).getByTestId('local-confirm-summary').textContent).toBe('Copies to delete: 2. Total size: 52.3 GB.');
    expect(within(dialog).getByTestId(`local-confirm-item-${A.id}`).textContent).toContain('Tree-cover loss year, 2025-03-01, Saved automatically, 12.3 GB');
    expect(within(dialog).getByTestId(`local-confirm-item-${G.id}`).textContent).toContain('SBTN natural forests, 2024-11-20, Full download, 40 GB');
    expect(within(dialog).getByTestId('local-delete-warn-current')).toBeTruthy();
    expect(within(dialog).getByTestId('local-delete-warn-permanent')).toBeTruthy();
    expect(within(dialog).queryByTestId('local-delete-warn-pixel-area')).toBeNull();

    fireEvent.click(within(dialog).getByTestId('local-confirm-cancel'));
    expect(screen.queryByTestId('local-delete-dialog')).toBeNull();
    expect(deleteLocalData).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('local-delete-selected')));
  });

  it('Esc cancels and sends nothing', async () => {
    await mount();
    fireEvent.click(screen.getByTestId(`local-check-${A.id}`));
    fireEvent.click(screen.getByTestId('local-delete-selected'));
    const dialog = await screen.findByTestId('local-delete-dialog');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByTestId('local-delete-dialog')).toBeNull();
    expect(deleteLocalData).not.toHaveBeenCalled();
  });
});

// ── the pixel_area warning ──────────────────────────────────────────────────────────

describe('pixel_area warning', () => {
  it('appears only when a pixel_area row is ticked', async () => {
    await mount();
    fireEvent.click(screen.getByTestId(`local-check-${C.id}`));
    fireEvent.click(screen.getByTestId('local-delete-selected'));
    const dialog = await screen.findByTestId('local-delete-dialog');
    expect(within(dialog).getByTestId('local-delete-warn-pixel-area').textContent).toContain('Pixel area (cell size) is selected.');
    fireEvent.click(within(dialog).getByTestId('local-confirm-cancel'));

    fireEvent.click(screen.getByTestId(`local-check-${C.id}`));
    fireEvent.click(screen.getByTestId(`local-check-${A.id}`));
    fireEvent.click(screen.getByTestId(`local-check-${G.id}`));
    fireEvent.click(screen.getByTestId('local-delete-selected'));
    const dialog2 = await screen.findByTestId('local-delete-dialog');
    expect(within(dialog2).queryByTestId('local-delete-warn-pixel-area')).toBeNull();
  });
});

// ── per-id outcomes ─────────────────────────────────────────────────────────────────

describe('per-id outcomes', () => {
  it('posts the ticked ids in display order and shows one outcome per id', async () => {
    vi.mocked(deleteLocalData).mockResolvedValue({
      deleted: [A.id, G.id],
      refused: { [C.id]: 'delete_failed', [D.id]: 'unknown_id' },
    } as never);
    await mount();
    for (const r of [A, C, D, G]) fireEvent.click(screen.getByTestId(`local-check-${r.id}`));
    fireEvent.click(screen.getByTestId('local-delete-selected'));
    const dialog = await screen.findByTestId('local-delete-dialog');
    expect(within(dialog).getByTestId('local-confirm-summary').textContent).toBe('Copies to delete: 4. Total size: 53.1 GB.');
    expect(within(dialog).getByTestId('local-delete-warn-pixel-area')).toBeTruthy();
    expect(within(dialog).getByTestId('local-delete-warn-current')).toBeTruthy();
    expect(within(dialog).getByTestId('local-delete-warn-permanent')).toBeTruthy();
    fireEvent.click(within(dialog).getByTestId('local-confirm-delete'));

    await waitFor(() => expect(deleteLocalData).toHaveBeenCalledWith([C.id, G.id, D.id, A.id]));

    const results = await screen.findByTestId('local-results');
    expect(within(results).getByTestId('local-results-summary').textContent).toBe('Deleted: 2 of 4.');
    const items = Array.from(results.querySelectorAll('[data-outcome]')) as HTMLElement[];
    expect(items.map((el) => el.dataset.outcome)).toEqual(['delete_failed', 'deleted', 'unknown_id', 'deleted']);
    expect(items[2].textContent).toContain('Already removed.');
    expect(items[0].textContent).toContain('Only part of it was deleted.');
    expect(items[3].textContent).toContain('Tree-cover loss year, 2025-03-01, Saved automatically, 12.3 GB: Deleted.');

    // the list reloads and focus moves to the results heading
    await waitFor(() => expect(getLocalData).toHaveBeenCalledTimes(2));
    expect(document.activeElement).toBe(screen.getByTestId('local-results-heading'));
  });

  it.each([
    ['in_use', 'A job is reading it right now. Try again when the job ends.'],
    ['selected_source', 'This is the copy the dataset uses now. To delete it, choose another version in Dataset sources first.'],
    ['outside_app_roots', "Stored outside the app's folders, so the app will not delete it."],
    ['unknown_id', 'Already removed.'],
    ['delete_failed', 'Only part of it was deleted. The app will not use what is left. Try deleting it again.'],
    ['a_token_from_the_future', 'Not deleted. The app said: a_token_from_the_future'],
  ])('renders the %s outcome in plain words', async (token, expected) => {
    vi.mocked(deleteLocalData).mockResolvedValue({ deleted: [], refused: { [A.id]: token } } as never);
    await mount();
    fireEvent.click(screen.getByTestId(`local-check-${A.id}`));
    fireEvent.click(screen.getByTestId('local-delete-selected'));
    fireEvent.click(within(await screen.findByTestId('local-delete-dialog')).getByTestId('local-confirm-delete'));
    const item = await screen.findByTestId(`local-result-${A.id}`);
    expect(item.dataset.outcome).toBe(token);
    expect(item.textContent).toContain(expected);
  });

  it('reports an id with no answer as no_answer, never as deleted', async () => {
    vi.mocked(deleteLocalData).mockResolvedValue({ deleted: [], refused: {} } as never);
    await mount();
    fireEvent.click(screen.getByTestId(`local-check-${A.id}`));
    fireEvent.click(screen.getByTestId('local-delete-selected'));
    fireEvent.click(within(await screen.findByTestId('local-delete-dialog')).getByTestId('local-confirm-delete'));
    const item = await screen.findByTestId(`local-result-${A.id}`);
    expect(item.dataset.outcome).toBe('no_answer');
    expect(item.textContent).toContain('No answer for this layer. Refresh the list to check.');
    expect(within(screen.getByTestId('local-results')).getByTestId('local-results-summary').textContent).toBe('Deleted: 0 of 1.');
  });

  it('a refused POST shows the request-failed line and reloads', async () => {
    vi.mocked(deleteLocalData).mockRejectedValue(new ApiError(500, 'boom'));
    await mount();
    fireEvent.click(screen.getByTestId(`local-check-${A.id}`));
    fireEvent.click(screen.getByTestId('local-delete-selected'));
    fireEvent.click(within(await screen.findByTestId('local-delete-dialog')).getByTestId('local-confirm-delete'));
    const alert = await screen.findByTestId('local-delete-failed');
    expect(alert.textContent).toContain('The delete did not finish.');
    await waitFor(() => expect(getLocalData).toHaveBeenCalledTimes(2));
  });
});

// ── a failed reload replaces ONLY the table, never the delete results ───────────────────────────
// The results block, if any, stays; the table area becomes the reload-failed alert with Retry.

describe('outcomes survive a failed reload', () => {
  it('keeps the results block and every per-id outcome when the follow-up GET rejects', async () => {
    vi.mocked(deleteLocalData).mockResolvedValue({
      deleted: [A.id],
      refused: { [C.id]: 'delete_failed' },
    } as never);
    await mount();
    // the reload that follows the delete is the second GET, and it fails
    vi.mocked(getLocalData).mockRejectedValueOnce(new Error('reload failed'));
    fireEvent.click(screen.getByTestId(`local-check-${A.id}`));
    fireEvent.click(screen.getByTestId(`local-check-${C.id}`));
    fireEvent.click(screen.getByTestId('local-delete-selected'));
    fireEvent.click(within(await screen.findByTestId('local-delete-dialog')).getByTestId('local-confirm-delete'));

    // the per-id outcomes of the irreversible delete stay on screen
    const results = await screen.findByTestId('local-results');
    expect(within(results).getByTestId('local-results-summary').textContent).toBe('Deleted: 1 of 2.');
    expect(screen.getByTestId(`local-result-${A.id}`).dataset.outcome).toBe('deleted');
    expect(screen.getByTestId(`local-result-${C.id}`).dataset.outcome).toBe('delete_failed');

    // only the table area became the reload-failed alert
    const alert = await screen.findByTestId('local-reload-error');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(screen.queryByTestId('local-data-table')).toBeNull();

    // focus stayed on the results heading rather than being lost with the block
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('local-results-heading')));
  });

  it('keeps the delete alert and its focus when the follow-up GET also rejects', async () => {
    vi.mocked(deleteLocalData).mockRejectedValue(new ApiError(500, 'boom'));
    await mount();
    vi.mocked(getLocalData).mockRejectedValueOnce(new Error('reload failed'));
    fireEvent.click(screen.getByTestId(`local-check-${A.id}`));
    fireEvent.click(screen.getByTestId('local-delete-selected'));
    fireEvent.click(within(await screen.findByTestId('local-delete-dialog')).getByTestId('local-confirm-delete'));

    const alert = await screen.findByTestId('local-delete-failed');
    expect(alert.textContent).toContain('The delete did not finish.');
    await waitFor(() => expect(document.activeElement).toBe(alert));
    // the reload-failed alert replaced the table, not the delete alert
    expect(await screen.findByTestId('local-reload-error')).toBeTruthy();
    expect(screen.queryByTestId('local-data-table')).toBeNull();
  });
});

// ── max size save, and the busy rule ────────────────────────────────────────────────

describe('max size save', () => {
  it('shows the summary, saves 20 GB, and disables every data control while the PUT is pending', async () => {
    let release!: (value: LocalDataResponse) => void;
    vi.mocked(putLocalDataMaxSize).mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    await mount();

    expect(screen.getByTestId('local-summary-used').textContent).toBe('Automatic cache: 15.4 GB of 50 GB');
    expect(screen.getByTestId('local-summary-other').textContent).toBe(
      'Full downloads and your own copies: 156.1 GB. They do not count toward the limit.',
    );

    fireEvent.change(screen.getByTestId('local-max-input'), { target: { value: '20' } });
    fireEvent.click(screen.getByTestId('local-save-limit'));
    await waitFor(() => expect(putLocalDataMaxSize).toHaveBeenCalledWith(20));

    // the busy rule: nothing that changes or re-reads data stays live
    for (const id of ['local-max-input', 'local-save-limit', 'local-delete-selected', 'local-refresh', 'local-select-all-tcl_year']) {
      expect((screen.getByTestId(id) as HTMLInputElement).disabled, id).toBe(true);
    }
    for (const r of [A, C, D, G]) expect((screen.getByTestId(`local-check-${r.id}`) as HTMLInputElement).disabled).toBe(true);

    release({ ...withEntries(ALL), max_gb: 20, max_gb_source: 'overlay' });
    await screen.findByTestId('local-saved');
    expect(screen.getByTestId('local-saved').textContent).toBe('Saved. The limit is now 20 GB.');
    expect(screen.getByTestId('local-summary-used').textContent).toContain('of 20 GB');
    expect(screen.getByTestId('local-max-note').textContent).toContain('The value saved here is in use.');
  });

  it('a 422 keeps the old limit and the typed text, and shows the refusal', async () => {
    await mount();
    fireEvent.change(screen.getByTestId('local-max-input'), { target: { value: '20' } });
    vi.mocked(putLocalDataMaxSize).mockResolvedValue({ ...withEntries(ALL), max_gb: 20, max_gb_source: 'overlay' } as never);
    fireEvent.click(screen.getByTestId('local-save-limit'));
    await screen.findByTestId('local-saved');

    vi.mocked(putLocalDataMaxSize).mockRejectedValue(new ApiError(422, 'max_gb: value_out_of_range'));
    fireEvent.change(screen.getByTestId('local-max-input'), { target: { value: '9000' } });
    fireEvent.click(screen.getByTestId('local-save-limit'));
    const alert = await screen.findByTestId('local-save-error');
    expect(alert.textContent).toBe('Enter a limit from 1 to 10,000 GB.');
    expect(screen.getByTestId('local-summary-used').textContent).toContain('of 20 GB');
    expect((screen.getByTestId('local-max-input') as HTMLInputElement).value).toBe('9000');
  });
});

// ── the inline mirror of the route's bounds ────────────────────────────────────────────────

describe('limit inline mirror', () => {
  it.each([
    ['', 'Enter the limit as a number of GB, like 50.'],
    ['x', 'Enter the limit as a number of GB, like 50.'],
    ['0', 'Enter a limit from 1 to 10,000 GB.'],
    ['10001', 'Enter a limit from 1 to 10,000 GB.'],
  ])('refuses %s before any request', async (value, expected) => {
    await mount();
    fireEvent.change(screen.getByTestId('local-max-input'), { target: { value } });
    expect((screen.getByTestId('local-save-limit') as HTMLButtonElement).disabled).toBe(true);
    const alert = screen.getByTestId('local-max-refused');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toBe(expected);
    expect(putLocalDataMaxSize).not.toHaveBeenCalled();
  });
});

// ── saving a lower limit never removes layers silently ─────────────────────────────────────

describe('no silent removal', () => {
  it('warns before the save and reports what the enforce pass removed', async () => {
    const afterSave = withEntries(ALL.filter((e) => e.id !== D.id));
    vi.mocked(putLocalDataMaxSize).mockResolvedValue({ ...afterSave, max_gb: 10, max_gb_source: 'overlay', over_limit: true } as never);
    await mount();

    fireEvent.change(screen.getByTestId('local-max-input'), { target: { value: '10' } });
    expect(screen.getByTestId('local-lower-warning').textContent).toContain('This is less than the 15.4 GB saved now.');

    fireEvent.click(screen.getByTestId('local-save-limit'));
    const removed = await screen.findByTestId('local-removed-by-save');
    expect(removed.textContent).toBe('Older saved layers deleted to fit the new limit: 1 (0.5 MB).');
    // 15.4 GB still used (the reloaded payload), limit 10 GB → over by 5.4 GB
    expect(screen.getByTestId('local-over-limit').textContent).toContain('Over the limit by 5.4 GB.');
  });
});

// ── select all and the 500 cap ─────────────────────────────────────────────────────────────

describe('select all and cap', () => {
  it('ticks exactly the deletable rows and becomes indeterminate when one is unticked', async () => {
    const T2 = entry({ id: 'edition:tcl_year:v2', dataset: 'tcl_year', kind: 'download', size_bytes: giB(1), version_date: '2024-01-01', date_source: 'registry' });
    await mount(withEntries([A, F, T2, G]));
    fireEvent.click(screen.getByTestId('local-select-all-tcl_year'));
    for (const r of [A, T2]) expect((screen.getByTestId(`local-check-${r.id}`) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByTestId(`local-check-${F.id}`) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByTestId(`local-check-${G.id}`) as HTMLInputElement).checked).toBe(false);
    expect(screen.getByTestId('local-selection').textContent).toBe('Selected: 2 (13.3 GB)');

    fireEvent.click(screen.getByTestId(`local-check-${A.id}`));
    await waitFor(() => expect((screen.getByTestId('local-select-all-tcl_year') as HTMLInputElement).indeterminate).toBe(true));
  });

  it('refuses more than 500 selected rows before any request', async () => {
    const many = (dataset: string, n: number) => Array.from({ length: n }, (_, i) =>
      entry({ id: `shared:${dataset}:m${i}`, dataset, kind: 'shared', size_bytes: 10, version_date: '2025-01-01' }),
    );
    await mount(withEntries([...many('tcl_year', 250), ...many('jrc_area', 251)]));
    fireEvent.click(screen.getByTestId('local-select-all-tcl_year'));
    expect(screen.queryByTestId('local-ids-refused')).toBeNull();
    fireEvent.click(screen.getByTestId('local-select-all-jrc_area'));
    expect(screen.getByTestId('local-ids-refused').textContent).toBe('Select at most 500 layers at a time.');
    expect((screen.getByTestId('local-delete-selected') as HTMLButtonElement).disabled).toBe(true);
  });
});

// ── the states ────────────────────────────────────────────────────────────────────────────

describe('states', () => {
  it('a pending GET shows only the loading line — no figure, no input, no table', async () => {
    vi.mocked(getLocalData).mockImplementation(() => new Promise(() => {}));
    render(<SettingsLocalData />);
    await screen.findByTestId('local-loading');
    expect(screen.queryByTestId('local-max-input')).toBeNull();
    expect(screen.queryByTestId('local-data-table')).toBeNull();
    expect(screen.queryByTestId('local-summary-used')).toBeNull();
  });

  it('a rejected GET shows the load error and Retry re-reads', async () => {
    vi.mocked(getLocalData).mockRejectedValueOnce(new Error('nope')).mockResolvedValue(FIXTURE as never);
    render(<SettingsLocalData />);
    const alert = await screen.findByTestId('local-load-error');
    expect(alert.getAttribute('role')).toBe('alert');
    fireEvent.click(screen.getByTestId('local-retry'));
    await screen.findByTestId('local-data-table');
    expect(getLocalData).toHaveBeenCalledTimes(2);
  });

  it('an empty payload shows the empty line, no Delete and no select-all', async () => {
    vi.mocked(getLocalData).mockResolvedValue(withEntries([]) as never);
    render(<SettingsLocalData />);
    await screen.findByTestId('local-empty');
    expect(screen.queryByTestId('local-data-table')).toBeNull();
    expect(screen.queryByTestId('local-delete-selected')).toBeNull();
    expect(screen.queryByTestId('local-select-all')).toBeNull();
    expect(screen.getByTestId('local-summary-used').textContent).toBe('Automatic cache: 0 MB of 50 GB');
  });
});
