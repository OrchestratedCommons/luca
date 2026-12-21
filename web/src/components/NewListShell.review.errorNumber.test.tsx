// SPDX-License-Identifier: Apache-2.0
//
// The import review's Explanation cell leads with the standard error number the server sends
// (`RecordReportItem.error_number`, from app/results/queries.py:ERROR_CODES), so the screen, the error CSV
// and the user guide's "Error codes" section agree. The browser holds no number table of its own.
//
// Original to LUC Analytics.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import i18n from '../lib/i18n';
import { ReviewView } from './NewListShell.views';
import type { RecordReportItem, UploadJobStatus } from '../types/results';

const record = (over: Partial<RecordReportItem> = {}): RecordReportItem => ({
  load_order: 11,
  name: 'Plot 12',
  phase: 'parse',
  status: 'error',
  error_code: 'GEOMETRY_INVALID',
  error_number: 1001,
  explanation: 'record geometry could not be parsed',
  ...over,
});

const job = (records: RecordReportItem[]): UploadJobStatus => ({
  job_id: 'job-numbers',
  state: 'awaiting_commit',
  records_total: records.length,
  records_processed: records.length,
  locations_ok: 0,
  locations_error: records.length,
  report_ready: true,
  records,
  list_id: 'list-numbers',
  run_id: 'run-numbers',
  list_status: 'COMPLETE',
  computed: null,
  total: null,
  code: null,
  message: null,
  detail: null,
});

const renderReview = (records: RecordReportItem[]) =>
  render(
    <ReviewView
      jobStatus={job(records)}
      listName="Brazil plots"
      onCommit={vi.fn()}
      onDiscard={vi.fn()}
    />,
  );

beforeEach(() => {
  localStorage.clear();
});

afterEach(async () => {
  await i18n.changeLanguage('en');
  vi.restoreAllMocks();
});

describe('the review screen leads an explanation with its standard number', () => {
  it('renders `<number> - <translated text>` for a code the server numbered', () => {
    renderReview([record()]);
    const text = i18n.t('records.GEOMETRY_INVALID', { ns: 'upload', row: 12 });
    expect(screen.getByText(`1001 - ${text}`)).toBeTruthy();
    // Negative control: the bare sentence (no number) is NOT what the cell shows.
    expect(screen.queryByText(text)).toBeNull();
  });

  it('shows the number in the export language, the same digits in every language', async () => {
    await i18n.changeLanguage('fr');
    renderReview([record()]);
    const text = i18n.t('records.GEOMETRY_INVALID', { ns: 'upload', row: 12 });
    expect(screen.getByText(`1001 - ${text}`)).toBeTruthy();
  });

  it('leaves an unknown code unprefixed: the server text stands alone', () => {
    renderReview([
      record({ error_code: 'SOMETHING_NEW', error_number: null, explanation: 'the server said this' }),
    ]);
    expect(screen.getByText('the server said this')).toBeTruthy();
    expect(screen.queryByText(/^null - /)).toBeNull();
  });

  it('sorts the Explanation column by the numbered text it displays', async () => {
    const { container } = renderReview([
      record({ load_order: 0, name: 'A', error_code: 'INTERNAL', error_number: 9001 }),
      record({ load_order: 1, name: 'B', error_code: 'GEOMETRY_INVALID', error_number: 1001 }),
    ]);
    const header = container.querySelectorAll('thead th')[4];
    fireEvent.click(screen.getByRole('button', { name: i18n.t('upload.table.explanation', { ns: 'lists' }) }));
    await waitFor(() => expect(header.getAttribute('aria-sort')).toBe('ascending'));
    const cells = Array.from(container.querySelectorAll('tbody tr')).map(
      (row) => row.querySelectorAll('td')[4]?.textContent ?? '',
    );
    // Ascending by the DISPLAYED text: the 1001 row leads, because the number leads the sentence.
    expect(cells.map((cell) => cell.slice(0, 4))).toEqual(['1001', '9001']);
  });
});
