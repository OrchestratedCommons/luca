// SPDX-License-Identifier: Apache-2.0
//
// The import review table: paging, page size, natural sort, default Errors filter, chips,
// search, the sticky decision bar, Discard's confirm, Commit's double-click guard, the F-1
// denominator invariant, 1-based Order and the localized explanation rendered from the error code.
//
// Original to LUC Analytics.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import { ReviewView } from './NewListShell.views';
import type { RecordReportItem, UploadJobStatus } from '../types/results';

const PAGE_SIZE_KEY = 'lucanalytics.importReviewPageSize';

const record = (i: number, status: 'ok' | 'error' = 'ok', over: Partial<RecordReportItem> = {}): RecordReportItem => ({
  load_order: i,
  name: `Plot ${i}`,
  phase: status === 'error' ? 'parse' : 'analysis',
  status,
  error_code: status === 'error' ? 'GEOMETRY_INVALID' : null,
  explanation: status === 'error' ? 'record geometry could not be parsed' : null,
  ...over,
});

const job = (records: RecordReportItem[], over: Partial<UploadJobStatus> = {}): UploadJobStatus => ({
  job_id: 'job-review',
  state: 'awaiting_commit',
  records_total: records.length,
  records_processed: records.length,
  locations_ok: records.filter((r) => r.status === 'ok').length,
  locations_error: records.filter((r) => r.status === 'error').length,
  report_ready: true,
  records,
  list_id: 'list-review',
  run_id: 'run-review',
  list_status: 'COMPLETE',
  computed: null,
  total: null,
  code: null,
  message: null,
  detail: null,
  ...over,
});

const many = (total: number, errors: number): RecordReportItem[] =>
  Array.from({ length: total }, (_, i) => record(i, i < errors ? 'error' : 'ok'));

const rows = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('tbody tr')) as HTMLTableRowElement[];

const cellText = (row: HTMLTableRowElement, index: number) => row.querySelectorAll('td')[index]?.textContent ?? '';

const renderReview = (
  records: RecordReportItem[],
  over: Partial<UploadJobStatus> = {},
  props: Partial<{ onCommit: () => void; onDiscard: () => void }> = {},
) => render(
  <ReviewView
    jobStatus={job(records, over)}
    listName="Brazil plots"
    onCommit={props.onCommit ?? vi.fn()}
    onDiscard={props.onDiscard ?? vi.fn()}
  />,
);

beforeEach(() => {
  localStorage.clear();
});

afterEach(async () => {
  await i18n.changeLanguage('en');
  vi.restoreAllMocks();
});

describe('T1 paging (5,000 rows, negative control in DONE)', () => {
  it('renders exactly 25 tbody rows of a 5,000-row import by default', () => {
    const { container } = renderReview(many(5000, 0));
    expect(rows(container)).toHaveLength(25);
    // The operator's complaint was 5,000 rows in one table; the bound is the assertion.
    expect(rows(container).length).toBeLessThan(5000);
  });
});

describe('T2 page size', () => {
  it('choosing 10 renders 10 rows and stores the preference', () => {
    const { container } = renderReview(many(100, 0));
    fireEvent.change(screen.getByRole('combobox', { name: i18n.t('table.rowsPerPage', { ns: 'common' }) }), {
      target: { value: '10' },
    });
    expect(rows(container)).toHaveLength(10);
    expect(localStorage.getItem(PAGE_SIZE_KEY)).toBe('10');
  });

  it('a stored 50 opens at 50 rows', () => {
    localStorage.setItem(PAGE_SIZE_KEY, '50');
    const { container } = renderReview(many(100, 0));
    expect(rows(container)).toHaveLength(50);
  });

  it.each(['abc', '7'])('a stored %s falls back to 25 and does not crash', (stored) => {
    localStorage.setItem(PAGE_SIZE_KEY, stored);
    const { container } = renderReview(many(100, 0));
    expect(rows(container)).toHaveLength(25);
  });

  it('a localStorage that throws falls back to 25 and does not crash', () => {
    const original = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
      if (key === PAGE_SIZE_KEY) throw new Error('private mode');
      return original.call(this, key);
    });
    const { container } = renderReview(many(100, 0));
    expect(rows(container)).toHaveLength(25);
  });
});

describe('T3 natural sort', () => {
  it('Name ascending reads 1, 2, 10, 11, 100, 101', () => {
    const names = ['1', '10', '100', '101', '11', '2'];
    const { container } = renderReview(names.map((name, i) => record(i, 'ok', { name })));
    fireEvent.click(screen.getByRole('button', { name: /Name/ }));
    expect(rows(container).map((r) => cellText(r, 1))).toEqual(['1', '2', '10', '11', '100', '101']);
  });
});

describe('T4 default view and the denominator', () => {
  it('opens on Errors when errors > 0 and states the total', () => {
    renderReview(many(278, 8));
    expect(
      screen.getByRole('button', { name: i18n.t('upload.review.filterErrors', { ns: 'lists', count: 8 }) })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(screen.getByText(/Showing 1–8 of 8 errors · 278 total/)).toBeTruthy();
  });

  it('opens on All with the no-errors note when errors = 0', () => {
    renderReview(many(278, 0));
    expect(screen.getByText(i18n.t('upload.review.noErrors', { ns: 'lists', total: 278 }))).toBeTruthy();
    expect(screen.getByText(/Showing 1–25 of 278 · 278 total/)).toBeTruthy();
  });
});

describe('T5 filters', () => {
  it('chip counts sum to the total', () => {
    renderReview(many(278, 8));
    const all = i18n.t('upload.review.filterAll', { ns: 'lists', count: 278 });
    const errors = i18n.t('upload.review.filterErrors', { ns: 'lists', count: 8 });
    const ok = i18n.t('upload.review.filterOk', { ns: 'lists', count: 270 });
    expect(screen.getByText(all)).toBeTruthy();
    expect(screen.getByText(errors)).toBeTruthy();
    expect(screen.getByText(ok)).toBeTruthy();
  });

  it('search combines with the Errors chip (AND) and a filter change returns to page 1', async () => {
    const records = [
      record(0, 'error', { name: 'A', explanation: 'geometry could not be read' }),
      record(1, 'error', { name: 'B', error_code: 'ANALYSIS_ERROR', explanation: 'analysis failed' }),
      ...Array.from({ length: 60 }, (_, i) => record(i + 2, 'ok')),
    ];
    const { container } = renderReview(records);

    // All 62 rows, page 3 of 3.
    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.review.filterAll', { ns: 'lists', count: 62 }) }));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('actions.next', { ns: 'common' }) }));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('actions.next', { ns: 'common' }) }));
    expect(screen.getByText(/Page 3 of/)).toBeTruthy();

    // A chip change returns to page 1 (the Errors chip has 2 rows).
    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.review.filterErrors', { ns: 'lists', count: 2 }) }));
    await waitFor(() => expect(screen.getByText(/Page 1 of 1/)).toBeTruthy());

    // Search ANDs with the Errors chip: only the row whose explanation matches.
    fireEvent.change(screen.getByRole('searchbox', { name: i18n.t('upload.review.searchLabel', { ns: 'lists' }) }), {
      target: { value: 'geometry' },
    });
    await waitFor(() => expect(rows(container)).toHaveLength(1), { timeout: 1500 });
    expect(cellText(rows(container)[0], 1)).toBe('A');
  });

  it('the ERRORS stat is a button that sets the Errors filter', () => {
    renderReview(many(278, 8));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.review.errorsJump', { ns: 'lists', count: 8 }) }));
    expect(screen.getByText(/Showing 1–8 of 8 errors · 278 total/)).toBeTruthy();
  });

  it('search matches the explanation shown on screen, not the server English text (fr)', async () => {
    await i18n.changeLanguage('fr');
    const records = [
      record(0, 'error', { name: 'A', error_code: 'GEOMETRY_INVALID', explanation: 'server english alpha' }),
      record(1, 'error', { name: 'B', error_code: 'ANALYSIS_ERROR', explanation: 'server english beta' }),
    ];
    const { container } = renderReview(records);
    const search = screen.getByRole('searchbox', { name: i18n.t('upload.review.searchLabel', { ns: 'lists' }) });

    // The cell shows the French sentence rendered from the code.
    expect(screen.getByText(i18n.t('records.GEOMETRY_INVALID', { ns: 'upload', row: 1 }))).toBeTruthy();

    // The word on screen finds the row.
    fireEvent.change(search, { target: { value: 'géométrie' } });
    await waitFor(() => expect(rows(container)).toHaveLength(1), { timeout: 1500 });
    expect(cellText(rows(container)[0], 1)).toBe('A');

    // The server's English text is not what the reader sees, so searching it finds nothing.
    fireEvent.change(search, { target: { value: 'server english beta' } });
    await waitFor(() => expect(rows(container)).toHaveLength(0), { timeout: 1500 });
  });

  it('sorts the Explanation column by the displayed text, not the server text (fr)', async () => {
    await i18n.changeLanguage('fr');
    // >10 rows so TanStack picks its alphanumeric comparator; the displayed sentences then order by row
    // ("Ligne 2" before "Ligne 10"). The server English texts order the two rows the OTHER way, so an
    // accessor on the server text would put Ten before Two.
    const records = Array.from({ length: 12 }, (_, i) =>
      record(i, 'error', { name: `P${i}`, error_code: 'ANALYSIS_ERROR', explanation: 'mmm server' }));
    records[2] = record(2, 'error', { name: 'Two', error_code: 'GEOMETRY_INVALID', explanation: 'zzz server' });
    records[10] = record(10, 'error', { name: 'Ten', error_code: 'ANALYSIS_ERROR', explanation: 'aaa server' });
    const { container } = renderReview(records);

    const explanationHeader = container.querySelectorAll('thead th')[4];
    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.table.explanation', { ns: 'lists' }) }));
    await waitFor(() => expect(explanationHeader.getAttribute('aria-sort')).toBe('ascending'));

    const names = rows(container).map((r) => cellText(r, 1));
    expect(names.indexOf('Two')).toBeGreaterThanOrEqual(0);
    expect(names.indexOf('Two')).toBeLessThan(names.indexOf('Ten'));
  });
});

describe('T6 Discard confirm', () => {
  it('does not discard when the confirm is declined, and discards once when accepted', () => {
    const onDiscard = vi.fn();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderReview(many(10, 1), {}, { onDiscard });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.discard', { ns: 'lists' }) }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(onDiscard).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.discard', { ns: 'lists' }) }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });
});

describe('T7 Commit', () => {
  it('calls onCommit once on a double click and stays enabled while errors > 0', () => {
    const onCommit = vi.fn();
    renderReview(many(10, 2), {}, { onCommit });
    const button = screen.getByRole('button', { name: i18n.t('upload.commitList', { ns: 'lists' }) }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });
});

describe('T8 F-1 invariant', () => {
  it('shows the counts only when ok + error equals the total', () => {
    renderReview(many(10, 2));
    expect(screen.getByTestId('locations-ok')).toBeTruthy();
    expect(screen.getByTestId('locations-error')).toBeTruthy();
  });

  it('a fixture with ok + error < total shows the pending note and no counts', () => {
    const records = many(7, 2);
    renderReview(records, { records_total: 10, records_processed: 7, locations_ok: 5, locations_error: 2 });
    expect(screen.queryByTestId('locations-ok')).toBeNull();
    expect(screen.queryByTestId('locations-error')).toBeNull();
    expect(screen.getByTestId('run-status-pending')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: i18n.t('upload.commitList', { ns: 'lists' }) }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe('T12 Order is 1-based', () => {
  it('the first row shows 1, not 0', () => {
    const { container } = renderReview([record(0, 'ok', { name: 'First' })]);
    expect(cellText(rows(container)[0], 0)).toBe('1');
  });
});

describe('T11 i18n', () => {
  it('renders the range line in Spanish', () => {
    const es = i18n.cloneInstance({ lng: 'es' });
    render(
      <I18nextProvider i18n={es}>
        <ReviewView jobStatus={job(many(278, 8))} onCommit={vi.fn()} onDiscard={vi.fn()} />
      </I18nextProvider>,
    );
    expect(screen.getByText(i18n.t('upload.review.rangeErrors', { ns: 'lists', lng: 'es', from: 1, to: 8, count: 8, total: 278 })))
      .toBeTruthy();
  });
});

describe('explanations rendered from the code', () => {
  it('renders a localized explanation for a known code, not the server English text', () => {
    renderReview([record(0, 'error', { error_code: 'GEOMETRY_INVALID', explanation: 'record geometry could not be parsed' })]);
    expect(screen.getByText(i18n.t('records.GEOMETRY_INVALID', { ns: 'upload', row: 1 }))).toBeTruthy();
    expect(screen.queryByText('record geometry could not be parsed')).toBeNull();
  });

  it('falls back to the server English text for an unknown code', () => {
    renderReview([record(0, 'error', { error_code: 'SOMETHING_NEW', explanation: 'the server said this' })]);
    expect(screen.getByText('the server said this')).toBeTruthy();
  });
});
