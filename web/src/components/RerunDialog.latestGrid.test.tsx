// SPDX-License-Identifier: Apache-2.0

// The Run again dataset grid: headers and raw server dates, server-driven symbols and one source-kind Read
// from label, the summary line under the grid, and the removed mark/legend/changed-line UI absent.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../lib/i18n';
import type { RerunPreview, RunDatasetRow } from '../types/results';
import { ApiError } from '../api/client';
import { ageOf } from '../lib/dataUsed';
import { formatCostUsdBound } from '../lib/s3Reads';

vi.mock('../api/endpoints', () => ({
  getRerunPreview: vi.fn(),
  startRerun: vi.fn(),
  getDatasetProfiles: vi.fn(() => Promise.resolve(null)),
  resolveDatasetProfile: vi.fn(),
  applyDatasetProfile: vi.fn(),
}));

import { getDatasetProfiles, getRerunPreview, startRerun } from '../api/endpoints';
import RerunDialog from './RerunDialog';

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'lists', ...(opts ?? {}) });
const tc = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'common', ...(opts ?? {}) });
const datasetName = (key: string) => tc(`settings.datasetName.${key}`, { defaultValue: key });

const row = (dataset: string, over: Partial<RunDatasetRow> = {}): RunDatasetRow => ({
  dataset,
  group: 'main',
  marked: true,
  reason: null,
  current_edition: 's3://gnw/current',
  list_edition: 's3://gnw/list',
  last_edition: 's3://gnw/last',
  last_date: '2025-06-30T12:00:00Z',
  this_edition: 's3://gnw/current',
  this_date: '2025-07-01T12:00:00Z',
  newer: false,
  from: 's3',
  ...over,
});

const preview = (over: Partial<RerunPreview> = {}): RerunPreview => ({
  list_id: 'L1',
  name: 'Brazil 10 plots',
  new_name: 'Brazil 10 plots (2)',
  location_count: 10,
  datasets: [],
  billed: [],
  estimate: null,
  price_label: 'AWS list prices',
  list_checked_at: '2026-11-01T08:30:00Z',
  will_read_list: true,
  setup: { kind: 'latest', name: '__latest__' },
  dataset_rows: [row('pixel_area')],
  ...over,
});

const renderDialog = (p: RerunPreview) => {
  vi.mocked(getRerunPreview).mockResolvedValue(p);
  return render(
    <MemoryRouter><RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} /></MemoryRouter>,
  );
};

describe('RerunDialog dataset status grid', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
  });

  it('G1 shows the four headers with no date or digit', async () => {
    renderDialog(preview({ list_checked_at: '2026-11-01T08:30:00Z' }));
    const grid = await screen.findByTestId('rerun-dataset-grid');
    const headers = within(grid).getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual(['Dataset', 'Last run', 'This run', 'Read from']);
    for (const header of headers) expect(header ?? '').not.toMatch(/\d/);
  });

  it('G2 shows server dates exactly as sent and not recorded for null dates', async () => {
    renderDialog(preview({
      dataset_rows: [
        row('pixel_area', {
          last_date: '2025-06-30T12:00:00Z',
          this_date: '2025-07-01T12:00:00Z',
          newer: null,
        }),
        row('sbtn_area', { last_date: null, this_date: null, newer: null }),
      ],
    }));
    await screen.findByTestId('rerun-dataset-grid');
    expect(screen.getByTestId('rerun-dataset-now-pixel_area').textContent).toBe('2025-06-30T12:00:00Z');
    expect(screen.getByTestId('rerun-dataset-next-pixel_area').textContent).toBe('2025-07-01T12:00:00Z');
    expect(screen.getByTestId('rerun-dataset-now-sbtn_area').textContent).toBe(t('rerun.notRecorded'));
    expect(screen.getByTestId('rerun-dataset-next-sbtn_area').textContent).toBe(t('rerun.notRecorded'));
  });

  it('G3 takes the symbol from the server newer field only, never from dates or editions', async () => {
    renderDialog(preview({
      dataset_rows: [
        row('pixel_area', {
          newer: true,
          last_date: '2026-12-31T00:00:00Z',
          this_date: '2020-01-01T00:00:00Z',
          last_edition: 'same',
          this_edition: 'same',
          from: null,
        }),
        row('sbtn_area', {
          newer: false,
          last_date: '2020-01-01T00:00:00Z',
          this_date: '2026-12-31T00:00:00Z',
          last_edition: 'old',
          this_edition: 'new',
          from: null,
        }),
        row('jrc_area', { newer: null, from: null }),
      ],
    }));
    await screen.findByTestId('rerun-dataset-grid');
    expect(screen.getByTestId('rerun-dataset-next-pixel_area').textContent).toContain('↑');
    expect(screen.getByTestId('rerun-dataset-next-sbtn_area').textContent).toContain('=');
    const nullCell = screen.getByTestId('rerun-dataset-next-jrc_area').textContent ?? '';
    expect(nullCell).not.toContain('↑');
    expect(nullCell).not.toContain('=');

    const key = screen.getByTestId('rerun-dataset-key');
    expect(key.textContent).toContain('↑');
    expect(key.textContent).toContain('=');
    expect(screen.getByTestId('rerun-dataset-key-newer')).toBeTruthy();
    expect(screen.getByTestId('rerun-dataset-key-same')).toBeTruthy();
    expect(screen.queryByTestId('rerun-dataset-key-moved')).toBeNull();
    expect(screen.queryByTestId('rerun-dataset-key-billed')).toBeNull();
    expect(screen.queryByTestId('rerun-dataset-key-couldBeLocal')).toBeNull();
  });

  it('G4 reads from through the one source-kind map and never shows a moved symbol', async () => {
    renderDialog(preview({
      dataset_rows: [
        row('pixel_area', { reason: 'local', from: 's3', newer: false }),
        row('sbtn_area', { reason: 'local', from: 'local', newer: false }),
        row('jrc_area', { from: null, newer: null }),
      ],
    }));
    await screen.findByTestId('rerun-dataset-grid');
    const fromS3 = screen.getByTestId('rerun-dataset-from-pixel_area');
    expect(fromS3.textContent?.replace(/\s+/g, ' ').trim()).toBe(tc('settings.profiles.fromS3'));
    expect(within(fromS3).getByText('$')).toBeTruthy();
    expect(fromS3.querySelector('.dataset-status-symbol-moved')).toBeNull();

    const fromLocal = screen.getByTestId('rerun-dataset-from-sbtn_area');
    expect(fromLocal.textContent).toBe(tc('settings.profiles.fromLocal'));
    expect(fromLocal.textContent).not.toContain('$');

    expect(screen.getByTestId('rerun-dataset-from-jrc_area').textContent).toBe('');
    expect(screen.queryByTestId('rerun-dataset-key-moved')).toBeNull();
    expect(screen.getByTestId('rerun-dataset-key-billed')).toBeTruthy();
  });

  it('G5 shows the newer summary or the same summary only when every row is false', async () => {
    let view = renderDialog(preview({
      dataset_rows: [
        row('pixel_area', { newer: true }),
        row('int_dist', { newer: true }),
      ],
    }));
    await screen.findByTestId('rerun-newer-summary');
    expect(screen.getByTestId('rerun-newer-summary').textContent).toBe(t('rerun.newerSummary', {
      count: 2,
      datasets: `${datasetName('pixel_area')}, ${datasetName('int_dist')}`,
    }));
    view.unmount();

    view = renderDialog(preview({ dataset_rows: [row('int_dist', { newer: true })] }));
    await screen.findByTestId('rerun-newer-summary');
    expect(screen.getByTestId('rerun-newer-summary').textContent).toBe(t('rerun.newerSummary', {
      count: 1,
      datasets: datasetName('int_dist'),
    }));
    view.unmount();

    view = renderDialog(preview({
      will_read_list: true,
      list_checked_at: '2026-11-01T08:30:00Z',
      dataset_rows: [row('pixel_area', { newer: false }), row('int_dist', { newer: false })],
    }));
    await screen.findByTestId('rerun-same-summary');
    expect(screen.getByTestId('rerun-same-summary').textContent).toBe(
      t('rerun.sameSummary', { date: '2026-11-01' }));
    view.unmount();

    view = renderDialog(preview({
      will_read_list: false,
      list_checked_at: '2026-11-01T08:30:00Z',
      dataset_rows: [row('pixel_area', { newer: false })],
    }));
    await screen.findByTestId('rerun-same-summary');
    expect(screen.getByTestId('rerun-same-summary').textContent).toBe(t('rerun.sameSummarySettings'));
    view.unmount();

    view = renderDialog(preview({
      dataset_rows: [row('pixel_area', { newer: null }), row('int_dist', { newer: false })],
    }));
    await screen.findByTestId('rerun-dataset-grid');
    expect(screen.queryByTestId('rerun-newer-summary')).toBeNull();
    expect(screen.queryByTestId('rerun-same-summary')).toBeNull();
    view.unmount();
  });

  it('G6 removes the old marks, legend, changed lines and pending line', async () => {
    renderDialog(preview({
      datasets: [{ cfg_key: 'pixel_area', name: 'Pixel area', original: null, current: null, changed: true, billed: false }],
      dataset_rows: [row('pixel_area', { marked: true, newer: true })],
    }));
    await screen.findByTestId('rerun-dataset-grid');
    for (const id of [
      'rerun-legend', 'rerun-matches-list', 'rerun-changed-line', 'rerun-none-changed', 'rerun-changed-pending',
    ]) {
      expect(screen.queryByTestId(id), id).toBeNull();
    }
    expect(screen.queryByTestId('rerun-dataset-mark-pixel_area')).toBeNull();
    expect(document.querySelector('.rerun-mark, [data-testid^="rerun-dataset-mark-"]')).toBeNull();
  });

  it('G7 keeps the test ids, orders emissions rows after their group, and titles a not_in_list next cell', async () => {
    renderDialog(preview({
      dataset_rows: [
        row('pixel_area', { newer: false }),
        row('int_dist', { reason: 'not_in_list', newer: null }),
        row('emis_co2', { group: 'emissions_factor', newer: false }),
        row('emis_ch4', { group: 'emissions_factor', newer: null }),
      ],
    }));
    const grid = await screen.findByTestId('rerun-dataset-grid');
    expect(screen.getByTestId('rerun-dataset-row-pixel_area')).toBeTruthy();
    expect(screen.getByTestId('rerun-dataset-row-int_dist')).toBeTruthy();
    expect(screen.getByTestId('rerun-dataset-group-ef').textContent).toBe(t('rerun.latest.groupEf'));
    const bodyRows = Array.from(grid.querySelectorAll('tbody tr')).map((r) => r.getAttribute('data-testid'));
    expect(bodyRows).toEqual([
      'rerun-dataset-row-pixel_area',
      'rerun-dataset-row-int_dist',
      'rerun-dataset-group-ef',
      'rerun-dataset-subgroup-gas',
      'rerun-dataset-row-emis_co2',
      'rerun-dataset-row-emis_ch4',
    ]);
    expect(screen.getByTestId('rerun-dataset-next-int_dist').getAttribute('title'))
      .toBe(tc('settings.card.statusNotInManifest'));
  });

  it('renders no grid and no summary when the preview has no dataset rows', async () => {
    renderDialog(preview({ dataset_rows: [], setup: { kind: 'saved', name: 'Mid-2024 baseline' } }));
    expect(await screen.findByTestId('rerun-dialog')).toBeTruthy();
    await screen.findByTestId('rerun-latest-heading');
    expect(screen.queryByTestId('rerun-dataset-grid')).toBeNull();
    expect(screen.queryByTestId('rerun-newer-summary')).toBeNull();
    expect(screen.queryByTestId('rerun-same-summary')).toBeNull();
  });

  it('L1 applied Latest shows the switch on and locked, states why, and sends no switch flag', async () => {
    const p = preview({
      setup: { kind: 'latest', name: 'Custom' },
      will_read_list: true,
      list_check_cost: { requests: 1, max_bytes: 4097, max_cost_usd: 0.00041, price_label: 'AWS list prices' },
      datasets: [],
      billed: [],
      estimate: null,
      dataset_rows: [row('pixel_area')],
    });
    vi.mocked(getDatasetProfiles).mockResolvedValue(null as never);
    vi.mocked(getRerunPreview).mockResolvedValue(p);
    vi.mocked(startRerun).mockResolvedValue({ list_id: 'L2', job_id: 'J2', name: 'Brazil 10 plots (2)', billed: [] });
    render(<MemoryRouter><RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} /></MemoryRouter>);
    const toggle = await screen.findByTestId('rerun-latest-switch');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.getAttribute('aria-disabled')).toBe('true');
    expect(toggle.getAttribute('title')).toBe(t('rerun.latest.lockedTitle'));
    expect(vi.mocked(getRerunPreview).mock.calls[0]).toEqual(['L1']);
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(t('rerun.latest.statusOnByGlobal'));
    expect(screen.getByTestId('run-setup-latest-follow').textContent).toBe(t('rerun.latest.latestSettingsFollow'));
    expect(screen.queryByTestId('run-setup-turn-off')).toBeNull();
    expect(screen.queryByTestId('rerun-latest-heading')).toBeNull();
    expect(screen.queryByTestId('rerun-latest-switch-explain')).toBeNull();

    fireEvent.click(toggle);
    expect(vi.mocked(getRerunPreview)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(getRerunPreview).mock.calls[0]).toEqual(['L1']);

    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    const run = screen.getByTestId('rerun-confirm') as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('rerun-ack'));
    expect(run.disabled).toBe(false);
    fireEvent.click(run);
    await waitFor(() => expect(startRerun).toHaveBeenCalledTimes(1));
    expect(vi.mocked(startRerun).mock.calls[0][1]).toEqual({ acknowledge_cost: true, mode: 'copy' });
  });

  it.each([
    ['saved', { kind: 'saved' as const, name: 'Mid-2024 baseline' }],
    ['none', { kind: 'none' as const, name: null }],
    ['dated', { kind: 'saved' as const, name: 'Mid-2024 baseline' }],
    ['modified', { kind: 'modified' as const, name: 'Mid-2024 baseline' }],
  ])('L2 %s setup: switch works as today and the off run sends no acknowledgement for a non-billed run', async (_label, setup) => {
    const off = preview({ setup, will_read_list: false, list_check_cost: null, datasets: [], billed: [], estimate: null });
    const on = preview({
      setup,
      will_read_list: true,
      list_check_cost: { requests: 1, max_bytes: 4097, max_cost_usd: 0.00041, price_label: 'AWS list prices' },
      datasets: [],
      billed: [],
      estimate: null,
    });
    vi.mocked(getDatasetProfiles).mockResolvedValue(null as never);

    vi.mocked(getRerunPreview).mockResolvedValueOnce(off);
    vi.mocked(startRerun).mockResolvedValueOnce({ list_id: 'L2', job_id: 'J2', name: 'Brazil 10 plots (2)', billed: [] });
    const offView = render(<MemoryRouter><RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} /></MemoryRouter>);
    const offToggle = await screen.findByTestId('rerun-latest-switch');
    expect(offToggle.getAttribute('aria-pressed')).toBe('false');
    expect(offToggle.getAttribute('aria-disabled')).toBeNull();
    expect(offToggle.getAttribute('title')).toBeNull();
    expect(vi.mocked(getRerunPreview).mock.calls[0]).toEqual(['L1']);
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    fireEvent.click(screen.getByTestId('rerun-confirm'));
    await waitFor(() => expect(startRerun).toHaveBeenCalledTimes(1));
    expect(vi.mocked(startRerun).mock.calls[0][1]).toEqual({ acknowledge_cost: false, mode: 'copy' });
    offView.unmount();

    vi.mocked(getRerunPreview).mockReset().mockResolvedValueOnce(off).mockResolvedValueOnce(on);
    vi.mocked(startRerun).mockClear();
    const onView = render(<MemoryRouter><RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} /></MemoryRouter>);
    await screen.findByTestId('rerun-dataset-grid');
    const toggle = await screen.findByTestId('rerun-latest-switch');
    fireEvent.click(toggle);
    await waitFor(() => expect(vi.mocked(getRerunPreview)).toHaveBeenCalledTimes(2));
    expect(vi.mocked(getRerunPreview).mock.calls[1]).toEqual(['L1', undefined, true]);
    await screen.findByTestId('rerun-list-check-cost');
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    fireEvent.click(screen.getByTestId('rerun-ack'));
    fireEvent.click(screen.getByTestId('rerun-confirm'));
    await waitFor(() => expect(startRerun).toHaveBeenCalledTimes(1));
    expect(vi.mocked(startRerun).mock.calls[0][1]).toEqual({
      acknowledge_cost: true, mode: 'copy', switch_to_latest: true,
    });
    onView.unmount();
  });

  it('L3 all rows local under a saved setup keeps the switch enabled and shows the local check caption when on', async () => {
    const setup = { kind: 'saved' as const, name: 'Mid-2024 baseline' };
    const localRow = row('pixel_area', {
      marked: false, reason: 'local', from: 'local', current_edition: '/local/pa', list_edition: null,
      last_date: null, this_date: null, newer: null,
    });
    const off = preview({ setup, will_read_list: false, list_check_cost: null, datasets: [], billed: [], estimate: null, dataset_rows: [localRow] });
    const on = preview({
      setup,
      will_read_list: true,
      list_check_cost: { requests: 1, max_bytes: 4097, max_cost_usd: 0.00041, price_label: 'AWS list prices' },
      datasets: [], billed: [], estimate: null, dataset_rows: [localRow],
    });
    vi.mocked(getDatasetProfiles).mockResolvedValue(null as never);
    vi.mocked(getRerunPreview).mockReset().mockResolvedValueOnce(off).mockResolvedValueOnce(on);
    render(<MemoryRouter><RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} /></MemoryRouter>);
    await screen.findByTestId('rerun-dataset-grid');
    const toggle = await screen.findByTestId('rerun-latest-switch') as HTMLButtonElement;
    expect(toggle.disabled).toBe(false);
    fireEvent.click(toggle);
    const caption = await screen.findByTestId('rerun-list-check-caption');
    expect(caption.textContent).toBe(t('rerun.latest.captionLocalCheck'));
    expect(screen.queryByTestId('rerun-all-local-reason')).toBeNull();
    expect((screen.getByTestId('rerun-latest-switch') as HTMLButtonElement).disabled).toBe(false);
  });

  it('L4 the list-read cost line shows the server figure, and a null cost shows the named unknown line and plain acknowledgement with no dollar figure', async () => {
    const base = {
      setup: { kind: 'latest' as const, name: '__latest__' },
      will_read_list: true,
      datasets: [],
      billed: [],
      estimate: null,
    };
    vi.mocked(getDatasetProfiles).mockResolvedValue(null as never);

    vi.mocked(getRerunPreview).mockResolvedValueOnce(preview({
      ...base,
      list_check_cost: { requests: 1, max_bytes: 4097, max_cost_usd: 0.37, price_label: 'AWS list prices' },
    }));
    const first = render(<MemoryRouter><RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} /></MemoryRouter>);
    expect((await screen.findByTestId('rerun-list-check-cost')).textContent).toBe(
      t('rerun.costListCheck', { cost: formatCostUsdBound(0.37, 'en') }));
    first.unmount();

    vi.mocked(getRerunPreview).mockResolvedValueOnce(preview({
      ...base,
      list_check_cost: { requests: 1, max_bytes: 4097, max_cost_usd: 1.25, price_label: 'AWS list prices' },
    }));
    const second = render(<MemoryRouter><RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} /></MemoryRouter>);
    expect((await screen.findByTestId('rerun-list-check-cost')).textContent).toBe(
      t('rerun.costListCheck', { cost: formatCostUsdBound(1.25, 'en') }));
    second.unmount();

    vi.mocked(getRerunPreview).mockResolvedValueOnce(preview({ ...base, list_check_cost: null }));
    render(<MemoryRouter><RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} /></MemoryRouter>);
    const costLine = await screen.findByTestId('rerun-list-check-cost');
    expect(costLine.textContent).toBe(t('rerun.costListCheckUnknown'));
    expect(costLine.textContent).not.toContain('$');
    expect(screen.getByTestId('rerun-ack').parentElement?.textContent).toBe(t('rerun.ack'));
  });

  it('L5 local_may_bill uses the local acknowledgement and the known-only estimate line; false uses neither', async () => {
    const setup = { kind: 'saved' as const, name: 'Mid-2024 baseline' };
    const p = (localMayBill: boolean) => preview({
      setup,
      will_read_list: true,
      list_check_cost: { requests: 1, max_bytes: 4097, max_cost_usd: 0.37, price_label: 'AWS list prices' },
      datasets: [],
      billed: [],
      estimate: null,
      local_may_bill: localMayBill,
    });
    vi.mocked(getDatasetProfiles).mockResolvedValue(null as never);

    vi.mocked(getRerunPreview).mockResolvedValueOnce(p(true));
    const yes = render(<MemoryRouter><RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} /></MemoryRouter>);
    await screen.findByTestId('rerun-ack');
    expect(screen.getByTestId('rerun-ack').parentElement?.textContent).toBe(t('rerun.ackLatestLocal', {
      checkCost: formatCostUsdBound(0.37, 'en'),
      analysisCost: t('rerun.analysisCostUnknown'),
    }));
    expect(screen.getByTestId('rerun-estimate-known-only').textContent).toBe(t('rerun.estimateKnownOnly'));
    yes.unmount();

    vi.mocked(getRerunPreview).mockResolvedValueOnce(p(false));
    render(<MemoryRouter><RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} /></MemoryRouter>);
    await screen.findByTestId('rerun-ack');
    expect(screen.getByTestId('rerun-ack').parentElement?.textContent).toBe(t('rerun.ackWithListCheck', {
      checkCost: formatCostUsdBound(0.37, 'en'),
      analysisCost: t('rerun.analysisCostUnknown'),
    }));
    expect(screen.queryByTestId('rerun-estimate-known-only')).toBeNull();
    expect(screen.getByTestId('rerun-ack').parentElement?.textContent).not.toContain(t('rerun.ackLatestLocal', {
      checkCost: formatCostUsdBound(0.37, 'en'),
      analysisCost: t('rerun.analysisCostUnknown'),
    }));
  });

  it('L6 a refused read offers the earlier-list retry with the age and resends the refused body plus use_list_from once', async () => {
    const p = preview({
      setup: { kind: 'latest' as const, name: '__latest__' },
      will_read_list: true,
      list_check_cost: { requests: 1, max_bytes: 4097, max_cost_usd: 0.00041, price_label: 'AWS list prices' },
      datasets: [], billed: [], estimate: null,
    });
    vi.mocked(getDatasetProfiles).mockResolvedValue(null as never);
    vi.mocked(getRerunPreview).mockResolvedValueOnce(p);
    vi.mocked(startRerun)
      .mockRejectedValueOnce(new ApiError(409, 'check failed', 'RERUN_LIST_CHECK_FAILED', {
        cause: 'the manifest timed out', used_list_from: '2026-10-15T00:00:00Z',
      }))
      .mockResolvedValueOnce({ list_id: 'L2', job_id: 'J2', name: 'Brazil 10 plots (2)', billed: [] });
    render(<MemoryRouter><RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} /></MemoryRouter>);
    await screen.findByTestId('rerun-dataset-grid');
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    fireEvent.click(screen.getByTestId('rerun-ack'));
    fireEvent.click(screen.getByTestId('rerun-confirm'));
    const button = await screen.findByTestId('rerun-use-earlier-list');
    expect(button.textContent).toBe(t('rerun.useEarlierListAge', {
      date: '2026-10-15',
      age: ageOf(t, '2026-10-15T00:00:00Z').text,
    }));
    fireEvent.click(button);
    await waitFor(() => expect(startRerun).toHaveBeenCalledTimes(2));
    const first = vi.mocked(startRerun).mock.calls[0][1];
    const second = vi.mocked(startRerun).mock.calls[1][1];
    expect(first).toEqual({ acknowledge_cost: true, mode: 'copy' });
    expect(second).toEqual({ ...first, use_list_from: '2026-10-15T00:00:00Z' });
  });
});
