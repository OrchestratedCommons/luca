// SPDX-License-Identifier: Apache-2.0

// "Import yields": pick a file -> the server preview (counts, row lists, refusals) -> commit. A preview with a refusal
// disables the commit; the chosen columns reach both calls; a committed import reports what it wrote.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import i18n from '../lib/i18n';
import { ApiError } from '../api/client';
import type { FieldMapProposal, YieldImportPreview } from '../types/results';

vi.mock('../api/endpoints', () => ({ inspectUpload: vi.fn(), previewYieldImport: vi.fn(), commitYieldImport: vi.fn() }));

import { commitYieldImport, inspectUpload, previewYieldImport } from '../api/endpoints';
import ImportYieldsDialog from './ImportYieldsDialog';

const proposal: FieldMapProposal = {
  format: 'csv', supported: true, header: ['plot', 'yield', 'notes'], geometry_source: null, notes: [],
  sample_rows: [['A', '1500', 'x']], size_suggestion: null, size_entry_enabled: false,
  targets: [
    { target: 'location_name', column: 'plot', method: 'synonym', sample_values: ['A'], suggested_column: 'plot', required: false, group: null },
    { target: 'crop_yield', column: 'yield', method: 'exact', sample_values: ['1500'], suggested_column: 'yield', required: false, group: null },
    { target: 'latitude', column: null, method: 'none', sample_values: [], suggested_column: null, required: true, group: 'geometry' },
  ],
};

const ok: YieldImportPreview = {
  list_id: 'L1', matched: 3, unmatched: [], invalid: [], unfinished: [], out_of_window: [], new_years: [2024],
  replaced: 1, rows: [], refusals: [], can_commit: true,
};

const pick = async () => {
  const input = (await screen.findByTestId('import-yields-file')) as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(['plot,yield\nA,1500\n'], 'y.csv', { type: 'text/csv' })] } });
};

describe('ImportYieldsDialog', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
    vi.mocked(inspectUpload).mockResolvedValue(proposal);
  });

  it('shows the localized copy for a typed unreadable-file refusal', async () => {
    vi.mocked(previewYieldImport).mockRejectedValue(new ApiError(422, 'raw server text', 'YIELD_IMPORT_UNREADABLE'));
    render(<ImportYieldsDialog listId="L1" listName="Brazil" onClose={() => {}} />);
    await pick();
    const err = await screen.findByTestId('import-yields-error');
    expect(err.textContent).toContain('cannot be read as a CSV');
    expect(err.textContent).not.toContain('raw server text');
  });

  it('previews the chosen file, then commits it and reports what was written', async () => {
    vi.mocked(previewYieldImport).mockResolvedValue(ok);
    vi.mocked(commitYieldImport).mockResolvedValue({ list_id: 'L1', written: 4, replaced: 1, new_years: [2024] });
    const onImported = vi.fn();
    render(<ImportYieldsDialog listId="L1" listName="Brazil" onClose={() => {}} onImported={onImported} />);
    await pick();
    expect((await screen.findByTestId('import-yields-counts')).textContent).toContain('3 rows matched; 1 stored yields would be replaced.');
    expect(screen.getByTestId('import-yields-counts').textContent).toContain('New years: 2024.');
    // only the two yield-file targets are offered on the field map
    expect(screen.queryByText(/latitude/i)).toBeNull();
    const commit = screen.getByTestId('import-yields-commit') as HTMLButtonElement;
    expect(commit.disabled).toBe(false);
    fireEvent.click(commit);
    expect((await screen.findByTestId('import-yields-done')).textContent).toContain('4 yields saved (1 replaced).');
    expect(vi.mocked(commitYieldImport).mock.calls[0][0]).toBe('L1');
    expect(onImported).toHaveBeenCalledWith({ list_id: 'L1', written: 4, replaced: 1, new_years: [2024] });
  });

  it('a refused preview lists why and disables the commit', async () => {
    vi.mocked(previewYieldImport).mockResolvedValue({
      ...ok, can_commit: false, unmatched: [{ row: 2, value: 'NOPE' }], out_of_window: [{ year: 2010, column: 'yield_2010' }],
      invalid: [{ row: 3, location_id: 1, year: 2025, column: 'yield', value: '-1', reason: 'invalid' }],
      unfinished: [{ row: 4, location_id: 3 }],
      refusals: [{ code: 'YIELD_IMPORT_UNMATCHED_ROWS', message: 'raw server text' }],
    });
    render(<ImportYieldsDialog listId="L1" listName="Brazil" onClose={() => {}} />);
    await pick();
    expect((await screen.findByTestId('import-yields-unmatched')).textContent).toContain('2');
    expect(screen.getByTestId('import-yields-invalid').textContent).toContain('3');
    expect(screen.getByTestId('import-yields-unfinished').textContent).toContain('4');
    expect(screen.getByTestId('import-yields-out-of-window').textContent).toContain('2010');
    expect(screen.getByTestId('import-yields-refusal').textContent).toContain('cannot be matched');
    expect((screen.getByTestId('import-yields-commit') as HTMLButtonElement).disabled).toBe(true);
    expect(vi.mocked(commitYieldImport)).not.toHaveBeenCalled();
  });

  it('a blank-only row gets its own line and not the invalid one', async () => {
    vi.mocked(previewYieldImport).mockResolvedValue({
      ...ok, can_commit: false,
      invalid: [{ row: 5, location_id: 1, year: null, column: null, value: '', reason: 'blank' }],
      refusals: [{ code: 'YIELD_IMPORT_NO_USABLE_YIELD', message: 'raw' }],
    });
    render(<ImportYieldsDialog listId="L1" listName="Brazil" onClose={() => {}} />);
    await pick();
    expect((await screen.findByTestId('import-yields-blank')).textContent).toContain('5');
    expect(screen.queryByTestId('import-yields-invalid')).toBeNull();
  });

  it('a column chosen on the field map is sent with the next preview', async () => {
    vi.mocked(previewYieldImport).mockResolvedValue(ok);
    render(<ImportYieldsDialog listId="L1" listName="Brazil" onClose={() => {}} />);
    await pick();
    await screen.findByTestId('import-yields-counts');
    const selects = screen.getAllByRole('combobox') as HTMLSelectElement[];
    const yieldSelect = selects.find((s) => Array.from(s.options).some((o) => o.value === 'notes'))!;
    fireEvent.change(yieldSelect, { target: { value: 'notes' } });
    await waitFor(() => expect(vi.mocked(previewYieldImport).mock.calls.length).toBeGreaterThan(1));
    const last = vi.mocked(previewYieldImport).mock.calls.at(-1)!;
    expect(Object.values(last[2] ?? {})).toContain('notes');
  });

  it('shows the server refusal text when the commit is refused', async () => {
    vi.mocked(previewYieldImport).mockResolvedValue(ok);
    vi.mocked(commitYieldImport).mockRejectedValue(new Error('nothing written'));
    render(<ImportYieldsDialog listId="L1" listName="Brazil" onClose={() => {}} />);
    await pick();
    fireEvent.click(await screen.findByTestId('import-yields-commit'));
    expect((await screen.findByTestId('import-yields-error')).textContent).toContain('nothing written');
  });

  const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((res) => { resolve = res; });
    return { promise, resolve };
  };

  it('a stale preview response neither shows nor clears busy, and commit sends the previewed selection', async () => {
    const first = deferred<YieldImportPreview>();
    const second = deferred<YieldImportPreview>();
    vi.mocked(previewYieldImport).mockResolvedValueOnce(ok);               // the pick's preview
    vi.mocked(previewYieldImport).mockReturnValueOnce(first.promise);      // choice A (slow)
    vi.mocked(previewYieldImport).mockReturnValueOnce(second.promise);     // choice B (fast)
    vi.mocked(commitYieldImport).mockResolvedValue({ list_id: 'L1', written: 1, replaced: 0, new_years: [] });
    render(<ImportYieldsDialog listId="L1" listName="Brazil" onClose={() => {}} />);
    await pick();
    await screen.findByTestId('import-yields-counts');
    const yieldSelect = () => (screen.getAllByRole('combobox') as HTMLSelectElement[])
      .find((s) => Array.from(s.options).some((o) => o.value === 'notes'))!;
    fireEvent.change(yieldSelect(), { target: { value: 'notes' } });
    fireEvent.change(yieldSelect(), { target: { value: 'plot' } });
    await waitFor(() => expect(vi.mocked(previewYieldImport)).toHaveBeenCalledTimes(3));
    first.resolve({ ...ok, matched: 99 });                       // the stale answer arrives while the newest is pending
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText(/99 rows matched/)).toBeNull();
    expect((screen.getByTestId('import-yields-commit') as HTMLButtonElement).disabled).toBe(true);   // still busy
    second.resolve({ ...ok, matched: 7 });
    await waitFor(() => expect(screen.getByTestId('import-yields-counts').textContent).toContain('7 rows matched'));
    expect(screen.getByTestId('import-yields-counts').textContent).not.toContain('99');
    const commit = screen.getByTestId('import-yields-commit') as HTMLButtonElement;
    expect(commit.disabled).toBe(false);
    fireEvent.click(commit);
    await screen.findByTestId('import-yields-done');
    expect(Object.values(vi.mocked(commitYieldImport).mock.calls[0][2] ?? {})).toContain('plot');
  });

  it('commit is disabled while a new column choice has no preview yet', async () => {
    const stale = deferred<YieldImportPreview>();
    const pending = deferred<YieldImportPreview>();
    vi.mocked(previewYieldImport).mockResolvedValueOnce(ok);
    vi.mocked(previewYieldImport).mockReturnValueOnce(stale.promise);
    vi.mocked(previewYieldImport).mockReturnValueOnce(pending.promise);
    render(<ImportYieldsDialog listId="L1" listName="Brazil" onClose={() => {}} />);
    await pick();
    await screen.findByTestId('import-yields-counts');
    const sel = (screen.getAllByRole('combobox') as HTMLSelectElement[])
      .find((s) => Array.from(s.options).some((o) => o.value === 'notes'))!;
    fireEvent.change(sel, { target: { value: 'notes' } });
    fireEvent.change(sel, { target: { value: 'plot' } });
    expect((screen.getByTestId('import-yields-commit') as HTMLButtonElement).disabled).toBe(true);
    stale.resolve(ok);                                           // an older answer must not re-enable commit
    await new Promise((r) => setTimeout(r, 0));
    expect((screen.getByTestId('import-yields-commit') as HTMLButtonElement).disabled).toBe(true);
    pending.resolve(ok);
    await waitFor(() => expect((screen.getByTestId('import-yields-commit') as HTMLButtonElement).disabled).toBe(false));
  });

  it('a stale inspect of an earlier file does not set the proposal or preview', async () => {
    const slow = deferred<FieldMapProposal>();
    vi.mocked(inspectUpload).mockReturnValueOnce(slow.promise).mockResolvedValueOnce(proposal);
    vi.mocked(previewYieldImport).mockResolvedValue(ok);
    render(<ImportYieldsDialog listId="L1" listName="Brazil" onClose={() => {}} />);
    await pick();                  // first file: inspect pending
    await pick();                  // second file supersedes it
    await screen.findByTestId('import-yields-counts');
    const calls = vi.mocked(previewYieldImport).mock.calls.length;
    slow.resolve(proposal);
    await new Promise((r) => setTimeout(r, 0));
    expect(vi.mocked(previewYieldImport).mock.calls.length).toBe(calls);   // the stale inspect started no preview
  });
});
