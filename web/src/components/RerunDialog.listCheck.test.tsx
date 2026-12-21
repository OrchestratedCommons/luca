// SPDX-License-Identifier: Apache-2.0

// "Run again with current data" and the run-only switch: the dialog shows the Global Settings in use, a dataset
// grid with This run dates, the list-check cost and combined acknowledgement only while the switch is on, the
// recomputed estimate while loading, the refusal with its earlier-list retry, and never writes Settings.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../lib/i18n';
import { ageOf } from '../lib/dataUsed';
import { ApiError } from '../api/client';
import type { DatasetProfileList, ProfileActive, RerunPreview, RunDatasetRow } from '../types/results';

vi.mock('../api/endpoints', () => ({
  getRerunPreview: vi.fn(),
  startRerun: vi.fn(),
  getDatasetProfiles: vi.fn(),
  resolveDatasetProfile: vi.fn(),
  applyDatasetProfile: vi.fn(),
}));

import {
  applyDatasetProfile,
  getDatasetProfiles,
  getRerunPreview,
  resolveDatasetProfile,
  startRerun,
} from '../api/endpoints';
import RerunDialog from './RerunDialog';

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'lists', ...(opts ?? {}) });
const tc = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'common', ...(opts ?? {}) });
const OFF_THIS = '2026-10-02T00:00:00Z';
const ON_THIS = '2026-11-05T00:00:00Z';
const row = (dataset: string, over: Partial<RunDatasetRow> = {}): RunDatasetRow => ({
  dataset,
  group: 'main',
  marked: true,
  reason: null,
  current_edition: 's3://gnw/current',
  list_edition: 's3://gnw/list',
  last_edition: 's3://gnw/last',
  last_date: '2026-10-01T00:00:00Z',
  this_edition: 's3://gnw/current',
  this_date: OFF_THIS,
  newer: false,
  from: 's3',
  ...over,
});
const baseRows = (thisDate: string): RunDatasetRow[] => [
  row('pixel_area', {
    current_edition: 's3://gnw/pa.v1', list_edition: 's3://gnw/pa.v1', this_edition: 's3://gnw/pa.v1', this_date: thisDate,
  }),
  row('int_dist', {
    current_edition: 's3://gnw/int.v1', list_edition: 's3://gnw/int.v1', this_edition: 's3://gnw/int.v1', this_date: thisDate,
  }),
  row('emis_co2', {
    group: 'emissions_factor',
    current_edition: 's3://gnw/ef.v1',
    list_edition: 's3://gnw/ef.v1',
    this_edition: 's3://gnw/ef.v1',
    this_date: thisDate,
  }),
];

const preview = (over: Partial<RerunPreview> = {}): RerunPreview => ({
  list_id: 'L1',
  name: 'Brazil 10 plots',
  new_name: 'Brazil 10 plots (2)',
  location_count: 10,
  datasets: [{ cfg_key: 'int_dist', name: 'Disturbance alerts', original: null, current: null, changed: true, billed: true }],
  billed: ['int_dist'],
  estimate: { bytes: 5 * 1024 * 1024, requests: 120, by_op: {}, cost_usd: 0.02, price_label: 'AWS list prices', datasets: [] },
  price_label: 'AWS list prices',
  list_checked_at: '2026-11-01T08:30:00Z',
  list_check_cost: null,
  marked_estimate: null,
  setup: { kind: 'saved', name: 'Mid-2024 baseline' },
  will_read_list: false,
  dataset_rows: baseRows(OFF_THIS),
  ...over,
});

const listWithActive = (active: ProfileActive | null): DatasetProfileList => ({
  builtin: { name: '__latest__', payload: { kind: 'p', version: 1, as_of: null, datasets: {} } },
  profiles: [],
  active,
  state: active ? 'applied' : 'none',
});

const activeLatest = (appliedAt: string | null = '2026-12-03T12:00:00Z'): ProfileActive => ({
  name: '__latest__', applied_at: appliedAt, as_of: null, resolved: {},
});
const activeSaved = (appliedAt: string | null = '2026-12-03T12:00:00Z'): ProfileActive => ({
  name: 'Mid-2024 baseline', applied_at: appliedAt, as_of: null, resolved: {},
});

const renderDialog = () => render(
  <MemoryRouter><RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} /></MemoryRouter>,
);

const acknowledgement = () => screen.getByTestId('rerun-ack').parentElement?.textContent ?? '';

const useOnPreview = (over: Partial<RerunPreview> = {}): RerunPreview => preview({
  list_check_cost: { requests: 1, max_bytes: 4097, max_cost_usd: 0.00041, price_label: 'AWS list prices' },
  marked_estimate: { bytes: 2 * 1024 * 1024, requests: 60, by_op: {}, cost_usd: 0.01, price_label: 'AWS list prices', datasets: [] },
  dataset_rows: baseRows(ON_THIS),
  will_read_list: true,
  ...over,
});

describe('RerunDialog WRI list check and run-only switch', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
    vi.mocked(getDatasetProfiles).mockResolvedValue(listWithActive(activeSaved()));
  });

  it('T1 state A renders the three headings, the grid with outline marks and the EF group, the off status with name and date, and no list-check line', async () => {
    vi.mocked(getRerunPreview).mockResolvedValue(preview({ list_check_cost: { requests: 1, max_bytes: 4097, max_cost_usd: 0.00041, price_label: 'AWS list prices' } }));
    renderDialog();
    expect((await screen.findByTestId('rerun-section-data')).textContent).toContain(t('rerun.section.data'));
    expect(screen.getByTestId('rerun-section-results').textContent).toContain(t('rerun.section.results'));
    expect(screen.getByTestId('rerun-section-cost').textContent).toContain(t('rerun.section.cost'));
    expect(screen.getByTestId('rerun-dataset-row-pixel_area')).toBeTruthy();
    expect(screen.getByTestId('rerun-dataset-row-int_dist')).toBeTruthy();
    expect(screen.getByTestId('rerun-dataset-group-ef').textContent).toBe(t('rerun.latest.groupEf'));
    expect(screen.getByTestId('rerun-dataset-row-emis_co2')).toBeTruthy();
    expect(screen.getByTestId('rerun-dataset-next-pixel_area').textContent).toContain(OFF_THIS);
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(
      t('rerun.latest.statusOffSetup', { name: 'Mid-2024 baseline', date: '2026-12-03' }),
    );
    expect(screen.queryByTestId('rerun-list-check-cost')).toBeNull();
    expect(screen.getByTestId('rerun-latest-switch').textContent).toBe(t('runSetup.switch'));
    expect(screen.getByTestId('rerun-latest-switch').getAttribute('aria-pressed')).toBe('false');

    const run = screen.getByTestId('rerun-confirm');
    expect(run.textContent).toBe(t('rerun.run'));
    fireEvent.click(screen.getByTestId('rerun-mode-in-place'));
    expect(run.textContent).toBe(t('rerun.runUpdate'));
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    expect(run.textContent).toBe(t('rerun.runCopy'));
  });

  it('T2 pressing the switch re-reads the preview with switch_to_latest; while loading the estimate is updating and Run is disabled, then the list-check line and combined acknowledgement show', async () => {
    let release!: (p: RerunPreview) => void;
    const pending = new Promise<RerunPreview>((resolve) => { release = resolve; });
    vi.mocked(getRerunPreview)
      .mockResolvedValueOnce(preview())
      .mockReturnValueOnce(pending);
    vi.mocked(startRerun).mockResolvedValue({ list_id: 'L2', job_id: 'J2', name: 'Brazil 10 plots (2)', billed: ['int_dist'] });
    renderDialog();
    await screen.findByTestId('rerun-dataset-grid');
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    fireEvent.click(screen.getByTestId('rerun-ack'));
    const run = screen.getByTestId('rerun-confirm') as HTMLButtonElement;
    expect(run.disabled).toBe(false);

    fireEvent.click(screen.getByTestId('rerun-latest-switch'));
    await waitFor(() => expect(getRerunPreview).toHaveBeenCalledTimes(2));
    expect(vi.mocked(getRerunPreview).mock.calls[1]).toEqual(['L1', undefined, true]);
    const toggle = screen.getByTestId('rerun-latest-switch');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.textContent).toContain(t('runSetup.switchOn'));
    expect(screen.getByTestId('rerun-estimate-updating').textContent).toBe(t('rerun.estimateUpdating'));
    expect(screen.queryByTestId('rerun-dataset-grid')).toBeNull();
    expect(screen.queryByTestId('rerun-estimate')).toBeNull();
    expect(screen.queryByTestId('rerun-list-check-cost')).toBeNull();
    expect(screen.queryByTestId('rerun-ack')).toBeNull();
    expect(run.disabled).toBe(true);

    release(useOnPreview());
    expect((await screen.findByTestId('rerun-list-check-cost')).textContent).toContain('$0.0005');
    expect(screen.getByTestId('rerun-dataset-next-pixel_area').textContent).toContain(ON_THIS);
    const combined = acknowledgement();
    expect(combined).toContain("reading WRI's list (at most $0.0005)");
    expect(combined).toContain('the analysis (about $0.02)');
    expect(screen.getByTestId('rerun-estimate').textContent).toContain('$0.02');
    expect((screen.getByTestId('rerun-ack') as HTMLInputElement).checked).toBe(false);
    expect(run.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('rerun-ack'));
    expect(run.disabled).toBe(false);
    fireEvent.click(run);
    await waitFor(() => expect(vi.mocked(startRerun)).toHaveBeenCalled());
    expect(vi.mocked(startRerun).mock.calls[0][1]).toMatchObject({ switch_to_latest: true, mode: 'copy' });
  });

  it('T3 pressing the switch again restores state A text and the analysis acknowledgement, unchecked', async () => {
    vi.mocked(getRerunPreview)
      .mockResolvedValueOnce(preview())
      .mockResolvedValueOnce(useOnPreview())
      .mockResolvedValueOnce(preview());
    renderDialog();
    await screen.findByTestId('rerun-dataset-grid');
    fireEvent.click(screen.getByTestId('rerun-latest-switch'));
    await screen.findByTestId('rerun-list-check-cost');
    expect(screen.getByTestId('rerun-dataset-next-pixel_area').textContent).toContain(ON_THIS);
    expect(acknowledgement()).toContain("reading WRI's list");
    fireEvent.click(screen.getByTestId('rerun-ack'));
    expect((screen.getByTestId('rerun-ack') as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByTestId('rerun-latest-switch'));
    await waitFor(() => expect(getRerunPreview).toHaveBeenCalledTimes(3));
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(
      t('rerun.latest.statusOffSetup', { name: 'Mid-2024 baseline', date: '2026-12-03' }),
    );
    expect(screen.queryByTestId('rerun-list-check-cost')).toBeNull();
    expect(screen.getByTestId('rerun-estimate').textContent).toContain('$0.02');
    const ack = screen.getByTestId('rerun-ack') as HTMLInputElement;
    expect(ack.checked).toBe(false);
    expect(acknowledgement()).toBe(t('rerun.ack'));
    expect(screen.getByTestId('rerun-dataset-next-pixel_area').textContent).toContain(OFF_THIS);
    expect(screen.getByTestId('rerun-latest-switch').getAttribute('aria-pressed')).toBe('false');
  });

  it('T4 Settings stay unchanged from the dialog: off and on runs send the switch value and no profile write endpoint is called', async () => {
    vi.mocked(getRerunPreview)
      .mockResolvedValueOnce(preview())
      .mockResolvedValueOnce(useOnPreview());
    vi.mocked(startRerun).mockResolvedValue({ list_id: 'L2', job_id: 'J2', name: 'Brazil 10 plots (2)', billed: ['int_dist'] });
    const offView = renderDialog();
    await screen.findByTestId('rerun-dataset-grid');
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    fireEvent.click(screen.getByTestId('rerun-ack'));
    fireEvent.click(screen.getByTestId('rerun-confirm'));
    await waitFor(() => expect(vi.mocked(startRerun)).toHaveBeenCalledTimes(1));
    const offBody = vi.mocked(startRerun).mock.calls[0][1];
    expect(offBody.switch_to_latest ?? false).toBe(false);
    offView.unmount();

    vi.mocked(startRerun).mockClear();
    vi.mocked(getRerunPreview).mockReset()
      .mockResolvedValueOnce(preview())
      .mockResolvedValueOnce(useOnPreview());
    renderDialog();
    await screen.findByTestId('rerun-dataset-grid');
    fireEvent.click(screen.getByTestId('rerun-latest-switch'));
    await screen.findByTestId('rerun-list-check-cost');
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    fireEvent.click(screen.getByTestId('rerun-ack'));
    fireEvent.click(screen.getByTestId('rerun-confirm'));
    await waitFor(() => expect(vi.mocked(startRerun)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(startRerun).mock.calls[0][1]).toMatchObject({ switch_to_latest: true, mode: 'copy' });
    expect(vi.mocked(resolveDatasetProfile)).not.toHaveBeenCalled();
    expect(vi.mocked(applyDatasetProfile)).not.toHaveBeenCalled();
  });

  it('T5 local rows show this run and read from this computer with the note, not_in_list titles the next cell, and all local leaves the switch enabled with the nothing-billed line', async () => {
    vi.mocked(getRerunPreview).mockResolvedValue(preview({
      dataset_rows: [
        row('pixel_area', { marked: false, reason: 'local', current_edition: '/local/pa', list_edition: null,
          from: 'local', last_date: null, this_date: null, newer: null }),
        row('int_dist', { marked: false, reason: 'not_in_list', current_edition: 's3://gnw/int', list_edition: null,
          last_date: null, this_date: null, newer: null }),
      ],
    }));
    const first = renderDialog();
    await screen.findByTestId('rerun-dataset-grid');
    expect(screen.getByTestId('rerun-dataset-next-pixel_area').textContent).toBe(t('rerun.notRecorded'));
    expect(screen.getByTestId('rerun-dataset-from-pixel_area').textContent).toBe(tc('settings.profiles.fromLocal'));
    expect(screen.getByTestId('rerun-dataset-next-int_dist').getAttribute('title'))
      .toBe(tc('settings.card.statusNotInManifest'));
    expect(screen.getByTestId('rerun-local-note').textContent).toBe(t('rerun.latest.localNote'));
    expect((screen.getByTestId('rerun-latest-switch') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId('rerun-dataset-key-billed')).toBeTruthy();
    expect(screen.queryByTestId('rerun-dataset-key-moved')).toBeNull();
    first.unmount();

    vi.mocked(getRerunPreview).mockResolvedValue(preview({
      datasets: [{ cfg_key: 'pixel_area', name: 'Pixel area', original: null, current: null, changed: false, billed: false }],
      billed: [],
      estimate: null,
      dataset_rows: [row('pixel_area', { marked: false, reason: 'local', current_edition: '/local/pa', list_edition: null,
        from: 'local', last_date: null, this_date: null, newer: null })],
    }));
    renderDialog();
    await screen.findByTestId('rerun-dataset-grid');
    expect((screen.getByTestId('rerun-latest-switch') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId('rerun-all-local-reason')).toBeNull();
    expect(screen.getByTestId('rerun-no-billing').textContent).toBe(t('rerun.noBilling'));
    expect(screen.queryByTestId('rerun-ack')).toBeNull();
  });

  it('T6 a null change counts as not known with its count and hides the no-change sentence', async () => {
    vi.mocked(getRerunPreview).mockResolvedValue(preview({
      datasets: [
        { cfg_key: 'pixel_area', name: 'Pixel area', original: null, current: null, changed: null, billed: false },
      ],
      billed: [],
      estimate: null,
    }));
    renderDialog();
    expect((await screen.findByTestId('rerun-changed-unknown')).textContent).toBe(
      t('rerun.changedUnknown', { count: 1, name: 'Brazil 10 plots' }),
    );
    expect(screen.queryByTestId('rerun-none-changed')).toBeNull();
  });

  it('T7 a refused start shows the rewritten refusal and earlier-list button; pressing it sends use_list_from and switch_to_latest true', async () => {
    vi.mocked(getRerunPreview)
      .mockResolvedValueOnce(preview())
      .mockResolvedValueOnce(useOnPreview());
    vi.mocked(startRerun)
      .mockRejectedValueOnce(new ApiError(409, 'check failed', 'RERUN_LIST_CHECK_FAILED', {
        cause: 'the manifest timed out', used_list_from: '2026-10-15T00:00:00Z',
      }))
      .mockResolvedValueOnce({ list_id: 'L2', job_id: 'J2', name: 'Brazil 10 plots (2)', billed: ['int_dist'] });
    renderDialog();
    await screen.findByTestId('rerun-dataset-grid');
    fireEvent.click(screen.getByTestId('rerun-latest-switch'));
    await screen.findByTestId('rerun-list-check-cost');
    fireEvent.click(screen.getByTestId('rerun-ack'));
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    fireEvent.click(screen.getByTestId('rerun-confirm'));

    const refused = await screen.findByTestId('rerun-list-check-refused');
    expect(refused.textContent).toContain(t('rerun.listCheckFailed', { cause: 'the manifest timed out' }));
    expect(refused.textContent).toContain("WRI's list could not be read: the manifest timed out. The run did not start. Nothing was changed.");
    const button = screen.getByTestId('rerun-use-earlier-list');
    expect(button.textContent).toBe(t('rerun.useEarlierListAge', {
      date: '2026-10-15',
      age: ageOf(t, '2026-10-15T00:00:00Z').text,
    }));
    expect(screen.getByTestId('rerun-use-earlier-list-hint').textContent).toBe(t('rerun.useEarlierListHint'));
    fireEvent.click(button);

    await waitFor(() => expect(vi.mocked(startRerun)).toHaveBeenCalledTimes(2));
    const first = vi.mocked(startRerun).mock.calls[0][1];
    const second = vi.mocked(startRerun).mock.calls[1][1];
    expect(first.switch_to_latest).toBe(true);
    expect(second).toEqual({ ...first, use_list_from: '2026-10-15T00:00:00Z', switch_to_latest: true });
  });

  it('T8 status variants name the Global Settings with dates, never __latest__ or a guessed date; match line only when every marked row matches', async () => {
    vi.mocked(getRerunPreview).mockResolvedValue(preview({ setup: { kind: 'none', name: null } }));
    vi.mocked(getDatasetProfiles).mockResolvedValue(listWithActive(null));
    const none = renderDialog();
    expect((await screen.findByTestId('run-setup-statement')).textContent).toBe(t('rerun.latest.statusOff'));
    none.unmount();

    const datedActive: ProfileActive = { name: 'Mid-2024 baseline', applied_at: '2026-12-18T09:00:00Z', as_of: '2024-06-30', resolved: {} };
    vi.mocked(getDatasetProfiles).mockResolvedValue(listWithActive(datedActive));
    vi.mocked(getRerunPreview).mockResolvedValue(preview({ setup: { kind: 'saved', name: 'Mid-2024 baseline' } }));
    const dated = renderDialog();
    expect((await screen.findByTestId('run-setup-statement')).textContent).toBe(
      t('rerun.latest.statusOffDated', { name: 'Mid-2024 baseline', asOf: '2024-06-30', date: '2026-12-18' }),
    );
    expect(screen.getByTestId('rerun-dated-keep').textContent).toBe(t('rerun.latest.datedKeep', { name: 'Mid-2024 baseline' }));
    dated.unmount();

    const modifiedActive: ProfileActive = { name: 'FY2025', applied_at: '2026-12-17T00:00:00Z', as_of: null, resolved: {} };
    vi.mocked(getDatasetProfiles).mockResolvedValue(listWithActive(modifiedActive));
    vi.mocked(getRerunPreview).mockResolvedValue(preview({ setup: { kind: 'modified', name: 'FY2025' } }));
    const modified = renderDialog();
    expect((await screen.findByTestId('run-setup-statement')).textContent).toBe(
      t('rerun.latest.statusOffModified', { name: 'FY2025', date: '2026-12-17' }),
    );
    modified.unmount();

    vi.mocked(getDatasetProfiles).mockResolvedValue(listWithActive({ ...activeLatest(), applied_at: null }));
    vi.mocked(getRerunPreview).mockResolvedValue(preview({
      setup: { kind: 'saved', name: '__latest__' },
      will_read_list: true,
    }));
    const unknownDate = renderDialog();
    const unknownText = (await screen.findByTestId('run-setup-statement')).textContent ?? '';
    expect(unknownText).toBe(t('rerun.latest.statusOffSetup', {
      name: tc('dataUsed.latestProfile'), date: t('rerun.notRecorded'),
    }));
    expect(unknownText).not.toContain('__latest__');
    expect(unknownText).not.toMatch(/20\d\d-\d\d-\d\d/);
    expect(screen.getByTestId('rerun-same-summary').textContent).toContain('2026-11-01');
    unknownDate.unmount();

    vi.mocked(getDatasetProfiles).mockResolvedValue(listWithActive(activeLatest()));
    vi.mocked(getRerunPreview).mockResolvedValue(preview({
      dataset_rows: [
        row('pixel_area', { current_edition: 's3://gnw/pa.v1', list_edition: 's3://gnw/pa.v1', newer: false }),
        row('int_dist', { current_edition: 's3://gnw/int.v1', list_edition: 's3://gnw/int.v2', newer: true }),
      ],
    }));
    renderDialog();
    await screen.findByTestId('rerun-dataset-grid');
    expect(screen.queryByTestId('rerun-same-summary')).toBeNull();
    expect(screen.getByTestId('rerun-newer-summary')).toBeTruthy();
    expect(screen.getByTestId('rerun-dataset-key-newer')).toBeTruthy();
  });

  it('T8 datedOverride shows in warn style while the switch is on', async () => {
    const datedActive: ProfileActive = { name: 'Mid-2024 baseline', applied_at: '2026-12-18T09:00:00Z', as_of: '2024-06-30', resolved: {} };
    vi.mocked(getDatasetProfiles).mockResolvedValue(listWithActive(datedActive));
    vi.mocked(getRerunPreview)
      .mockResolvedValueOnce(preview({ setup: { kind: 'saved', name: 'Mid-2024 baseline' } }))
      .mockResolvedValueOnce(useOnPreview({ setup: { kind: 'saved', name: 'Mid-2024 baseline' } }));
    renderDialog();
    await screen.findByTestId('rerun-dataset-grid');
    expect(screen.getByTestId('rerun-dated-keep')).toBeTruthy();
    fireEvent.click(screen.getByTestId('rerun-latest-switch'));
    const warn = await screen.findByTestId('rerun-dated-override');
    expect(warn.getAttribute('role')).toBe('note');
    expect(warn.className).toContain('rerun-warn');
    expect(warn.textContent).toBe(t('rerun.latest.datedOverride', { name: 'Mid-2024 baseline' }));
    expect(screen.queryByTestId('rerun-dated-keep')).toBeNull();
  });

  it('T7 negative: a refused switch-off start retries the same request plus use_list_from without switching on', async () => {
    vi.mocked(getRerunPreview).mockResolvedValueOnce(preview());
    vi.mocked(startRerun)
      .mockRejectedValueOnce(new ApiError(409, 'check failed', 'RERUN_LIST_CHECK_FAILED', {
        cause: 'the manifest timed out', used_list_from: '2026-10-15T00:00:00Z',
      }))
      .mockResolvedValueOnce({ list_id: 'L2', job_id: 'J2', name: 'Brazil 10 plots (2)', billed: ['int_dist'] });
    renderDialog();
    await screen.findByTestId('rerun-dataset-grid');
    fireEvent.click(screen.getByTestId('rerun-ack'));
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    fireEvent.click(screen.getByTestId('rerun-confirm'));
    const button = await screen.findByTestId('rerun-use-earlier-list');
    fireEvent.click(button);

    await waitFor(() => expect(vi.mocked(startRerun)).toHaveBeenCalledTimes(2));
    const first = vi.mocked(startRerun).mock.calls[0][1];
    const second = vi.mocked(startRerun).mock.calls[1][1];
    expect(first.switch_to_latest).toBeUndefined();
    expect(second).toEqual({ ...first, use_list_from: '2026-10-15T00:00:00Z' });
    expect('switch_to_latest' in second).toBe(false);
  });

  it('a failed re-read keeps the dialog and the switch; turning the switch off restores state A exactly', async () => {
    vi.mocked(getRerunPreview)
      .mockResolvedValueOnce(preview())
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(preview());
    renderDialog();
    await screen.findByTestId('rerun-dataset-grid');
    fireEvent.click(screen.getByTestId('rerun-latest-switch'));
    await waitFor(() => expect(getRerunPreview).toHaveBeenCalledTimes(2));
    expect((await screen.findByTestId('rerun-reread-error')).textContent).toContain('network down');
    expect(screen.queryByTestId('rerun-dataset-grid')).toBeNull();
    const toggle = screen.getByTestId('rerun-latest-switch') as HTMLButtonElement;
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.disabled).toBe(false);

    fireEvent.click(toggle);
    await waitFor(() => expect(getRerunPreview).toHaveBeenCalledTimes(3));
    await screen.findByTestId('rerun-dataset-grid');
    expect(screen.getByTestId('rerun-latest-switch').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(
      t('rerun.latest.statusOffSetup', { name: 'Mid-2024 baseline', date: '2026-12-03' }),
    );
    expect(screen.queryByTestId('rerun-list-check-cost')).toBeNull();
    expect((screen.getByTestId('rerun-ack') as HTMLInputElement).checked).toBe(false);
    expect(screen.getByTestId('rerun-dataset-next-pixel_area').textContent).toContain(OFF_THIS);
  });

  it('when the switch is on the toggle stays enabled even if the on-state preview has no marked row, and turning it off restores state A', async () => {
    const onAllLocal = useOnPreview({
      datasets: [{ cfg_key: 'pixel_area', name: 'Pixel area', original: null, current: null, changed: false, billed: false }],
      billed: [],
      estimate: null,
      dataset_rows: [row('pixel_area', { marked: false, reason: 'local', current_edition: '/local/pa', list_edition: null,
        from: 'local', last_date: null, this_date: ON_THIS, newer: null })],
    });
    vi.mocked(getRerunPreview)
      .mockResolvedValueOnce(preview())
      .mockResolvedValueOnce(onAllLocal)
      .mockResolvedValueOnce(preview());
    renderDialog();
    await screen.findByTestId('rerun-dataset-grid');
    fireEvent.click(screen.getByTestId('rerun-latest-switch'));
    await waitFor(() => expect(getRerunPreview).toHaveBeenCalledTimes(2));
    await screen.findByTestId('rerun-dataset-from-pixel_area');
    const toggle = screen.getByTestId('rerun-latest-switch') as HTMLButtonElement;
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.disabled).toBe(false);
    expect(screen.getByTestId('rerun-dataset-next-pixel_area').textContent).toBe(ON_THIS);

    fireEvent.click(toggle);
    await waitFor(() => expect(getRerunPreview).toHaveBeenCalledTimes(3));
    await screen.findByTestId('rerun-dataset-next-pixel_area');
    expect(screen.getByTestId('rerun-dataset-next-pixel_area').textContent).toContain(OFF_THIS);
    expect(screen.getByTestId('rerun-latest-switch').getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('rerun-list-check-cost')).toBeNull();
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(
      t('rerun.latest.statusOffSetup', { name: 'Mid-2024 baseline', date: '2026-12-03' }),
    );
  });

  it('S1 (i) an earlier-list retry resends the refused request body with its switch true and use_list_from', async () => {
    vi.mocked(getRerunPreview)
      .mockResolvedValueOnce(preview())
      .mockResolvedValueOnce(useOnPreview());
    vi.mocked(startRerun)
      .mockRejectedValueOnce(new ApiError(409, 'check failed', 'RERUN_LIST_CHECK_FAILED', {
        cause: 'the manifest timed out', used_list_from: '2026-10-15T00:00:00Z',
      }))
      .mockResolvedValueOnce({ list_id: 'L2', job_id: 'J2', name: 'Brazil 10 plots (2)', billed: ['int_dist'] });
    renderDialog();
    await screen.findByTestId('rerun-dataset-grid');
    fireEvent.click(screen.getByTestId('rerun-latest-switch'));
    await screen.findByTestId('rerun-list-check-cost');
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    fireEvent.click(screen.getByTestId('rerun-ack'));
    fireEvent.click(screen.getByTestId('rerun-confirm'));
    await screen.findByTestId('rerun-use-earlier-list');

    // Change live dialog state without touching the switch: the retry must still resend the refused body.
    fireEvent.click(screen.getByTestId('rerun-ack'));
    fireEvent.click(screen.getByTestId('rerun-use-earlier-list'));

    await waitFor(() => expect(vi.mocked(startRerun)).toHaveBeenCalledTimes(2));
    const first = vi.mocked(startRerun).mock.calls[0][1];
    const second = vi.mocked(startRerun).mock.calls[1][1];
    expect(first).toMatchObject({ switch_to_latest: true, acknowledge_cost: true, mode: 'copy' });
    expect(second).toEqual({ ...first, use_list_from: '2026-10-15T00:00:00Z' });
    expect(second.switch_to_latest).toBe(true);
    expect(second.acknowledge_cost).toBe(true);
  });

  it('S1 (ii) toggling the switch after a refusal clears the refusal and its earlier-list button', async () => {
    const onNoMarked = useOnPreview({
      dataset_rows: [row('pixel_area', { marked: false, reason: 'local', current_edition: '/local/pa', list_edition: null,
        from: 'local', last_date: null, this_date: ON_THIS, newer: null })],
    });
    vi.mocked(getRerunPreview)
      .mockResolvedValueOnce(preview())
      .mockResolvedValueOnce(onNoMarked)
      .mockRejectedValueOnce(new Error('off re-read failed'));
    vi.mocked(startRerun).mockRejectedValueOnce(new ApiError(409, 'check failed', 'RERUN_LIST_CHECK_FAILED', {
      cause: 'the manifest timed out', used_list_from: '2026-10-15T00:00:00Z',
    }));
    renderDialog();
    await screen.findByTestId('rerun-dataset-grid');
    fireEvent.click(screen.getByTestId('rerun-latest-switch'));
    await screen.findByTestId('rerun-dataset-from-pixel_area');
    expect(screen.getByTestId('rerun-dataset-next-pixel_area').textContent).toBe(ON_THIS);
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    fireEvent.click(screen.getByTestId('rerun-ack'));
    fireEvent.click(screen.getByTestId('rerun-confirm'));
    await screen.findByTestId('rerun-list-check-refused');
    expect(screen.getByTestId('rerun-use-earlier-list')).toBeTruthy();

    fireEvent.click(screen.getByTestId('rerun-latest-switch'));
    await waitFor(() => expect(getRerunPreview).toHaveBeenCalledTimes(3));
    await screen.findByTestId('rerun-reread-error');
    expect(screen.queryByTestId('rerun-list-check-refused')).toBeNull();
    expect(screen.queryByTestId('rerun-use-earlier-list')).toBeNull();
    const toggle = screen.getByTestId('rerun-latest-switch') as HTMLButtonElement;
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.disabled).toBe(false);
  });

  it('S2 a failed toggle re-read shows no grid, figure or acknowledgement, disables Run, keeps the switch enabled, and turning it off restores state A', async () => {
    const noBill = preview({
      datasets: [{ cfg_key: 'int_dist', name: 'Disturbance alerts', original: null, current: null, changed: true, billed: false }],
      billed: [],
    });
    vi.mocked(getRerunPreview)
      .mockResolvedValueOnce(noBill)
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(noBill);
    renderDialog();
    await screen.findByTestId('rerun-dataset-grid');
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    const run = screen.getByTestId('rerun-confirm') as HTMLButtonElement;
    expect(run.disabled).toBe(false);

    fireEvent.click(screen.getByTestId('rerun-latest-switch'));
    await waitFor(() => expect(getRerunPreview).toHaveBeenCalledTimes(2));
    await screen.findByTestId('rerun-reread-error');
    expect(screen.queryByTestId('rerun-dataset-grid')).toBeNull();
    expect(screen.queryByTestId('rerun-estimate')).toBeNull();
    expect(screen.queryByTestId('rerun-ack')).toBeNull();
    expect(run.disabled).toBe(true);
    const toggle = screen.getByTestId('rerun-latest-switch') as HTMLButtonElement;
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.disabled).toBe(false);

    fireEvent.click(toggle);
    await waitFor(() => expect(getRerunPreview).toHaveBeenCalledTimes(3));
    await screen.findByTestId('rerun-dataset-grid');
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(
      t('rerun.latest.statusOffSetup', { name: 'Mid-2024 baseline', date: '2026-12-03' }),
    );
    expect(screen.queryByTestId('rerun-list-check-cost')).toBeNull();
    expect(screen.queryByTestId('rerun-ack')).toBeNull();
    expect(screen.getByTestId('rerun-dataset-next-pixel_area').textContent).toContain(OFF_THIS);
  });

  it('S3 hasMarked comes only from the last successful off preview; an on preview with none and a failed re-read keep the switch usable', async () => {
    const onNoMarked = useOnPreview({
      dataset_rows: [row('pixel_area', { marked: false, reason: 'local', current_edition: '/local/pa', list_edition: null,
        from: 'local', last_date: null, this_date: ON_THIS, newer: null })],
    });
    vi.mocked(getRerunPreview)
      .mockResolvedValueOnce(preview())
      .mockResolvedValueOnce(onNoMarked)
      .mockRejectedValueOnce(new Error('off re-read failed'))
      .mockResolvedValueOnce(useOnPreview())
      .mockResolvedValueOnce(preview());
    renderDialog();
    await screen.findByTestId('rerun-dataset-grid');
    fireEvent.click(screen.getByTestId('rerun-latest-switch'));
    await waitFor(() => expect(getRerunPreview).toHaveBeenCalledTimes(2));
    await screen.findByTestId('rerun-dataset-from-pixel_area');
    expect(screen.getByTestId('rerun-dataset-next-pixel_area').textContent).toBe(ON_THIS);

    fireEvent.click(screen.getByTestId('rerun-latest-switch'));
    await waitFor(() => expect(getRerunPreview).toHaveBeenCalledTimes(3));
    await screen.findByTestId('rerun-reread-error');
    const toggle = screen.getByTestId('rerun-latest-switch') as HTMLButtonElement;
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.disabled).toBe(false);

    fireEvent.click(toggle);
    await waitFor(() => expect(getRerunPreview).toHaveBeenCalledTimes(4));
    await screen.findByTestId('rerun-dataset-next-pixel_area');
    expect(screen.getByTestId('rerun-dataset-next-pixel_area').textContent).toContain(ON_THIS);
    expect(screen.getByTestId('rerun-latest-switch').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByTestId('rerun-latest-switch'));
    await waitFor(() => expect(getRerunPreview).toHaveBeenCalledTimes(5));
    await screen.findByTestId('rerun-dataset-grid');
    expect(screen.getByTestId('rerun-latest-switch').getAttribute('aria-pressed')).toBe('false');
  });

  it('a failed re-read on the way on hides every element of the held off preview', async () => {
    const datedActive: ProfileActive = { name: 'Mid-2024 baseline', applied_at: '2026-12-18T09:00:00Z', as_of: '2024-06-30', resolved: {} };
    vi.mocked(getDatasetProfiles).mockResolvedValue(listWithActive(datedActive));
    const offPreview = preview({
      setup: { kind: 'saved', name: 'Mid-2024 baseline' },
      datasets: [{ cfg_key: 'int_dist', name: 'Disturbance alerts', original: null, current: null, changed: true, billed: false }],
      billed: [],
      list_check_cost: { requests: 1, max_bytes: 4097, max_cost_usd: 0.00041, price_label: 'AWS list prices' },
    });
    vi.mocked(getRerunPreview).mockResolvedValueOnce(offPreview).mockRejectedValueOnce(new Error('network down'));
    renderDialog();
    await screen.findByTestId('rerun-dataset-grid');
    expect(screen.getByTestId('rerun-latest-heading')).toBeTruthy();
    expect(screen.getByTestId('run-setup-notice')).toBeTruthy();
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(
      t('rerun.latest.statusOffDated', { name: 'Mid-2024 baseline', asOf: '2024-06-30', date: '2026-12-18' }),
    );
    expect(screen.getByTestId('rerun-dated-keep').textContent).toBe(t('rerun.latest.datedKeep', { name: 'Mid-2024 baseline' }));
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    const run = screen.getByTestId('rerun-confirm') as HTMLButtonElement;
    expect(run.disabled).toBe(false);

    fireEvent.click(screen.getByTestId('rerun-latest-switch'));
    await waitFor(() => expect(getRerunPreview).toHaveBeenCalledTimes(2));
    expect((await screen.findByTestId('rerun-reread-error')).textContent).toContain('network down');
    expect(screen.getByTestId('rerun-latest-switch').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTestId('rerun-dataset-grid')).toBeNull();
    expect(screen.queryByTestId('rerun-latest-heading')).toBeNull();
    expect(screen.queryByTestId('run-setup-notice')).toBeNull();
    expect(screen.queryByTestId('rerun-dated-keep')).toBeNull();
    expect(screen.queryByTestId('rerun-dated-override')).toBeNull();
    expect(screen.queryByTestId('rerun-list-check-cost')).toBeNull();
    expect(run.disabled).toBe(true);
  });

  it('a failed re-read on the way off hides every element of the held on preview', async () => {
    const datedActive: ProfileActive = { name: 'Mid-2024 baseline', applied_at: '2026-12-18T09:00:00Z', as_of: '2024-06-30', resolved: {} };
    vi.mocked(getDatasetProfiles).mockResolvedValue(listWithActive(datedActive));
    const noBill = {
      datasets: [{ cfg_key: 'int_dist', name: 'Disturbance alerts', original: null, current: null, changed: true, billed: false }],
      billed: [],
    };
    const offPreview = preview({ setup: { kind: 'saved', name: 'Mid-2024 baseline' }, ...noBill });
    const onPreview = useOnPreview({ setup: { kind: 'saved', name: 'Mid-2024 baseline' }, ...noBill });
    vi.mocked(getRerunPreview)
      .mockResolvedValueOnce(offPreview)
      .mockResolvedValueOnce(onPreview)
      .mockRejectedValueOnce(new Error('off re-read down'));
    renderDialog();
    await screen.findByTestId('rerun-dataset-grid');
    fireEvent.click(screen.getByTestId('rerun-latest-switch'));
    await screen.findByTestId('rerun-list-check-cost');
    expect(screen.getByTestId('rerun-latest-heading')).toBeTruthy();
    expect(screen.getByTestId('run-setup-notice')).toBeTruthy();
    expect(screen.getByTestId('run-setup-statement').textContent).toBe(t('rerun.latest.statusOn'));
    expect(screen.getByTestId('rerun-dated-override').textContent).toBe(
      t('rerun.latest.datedOverride', { name: 'Mid-2024 baseline' }),
    );
    fireEvent.click(screen.getByTestId('rerun-ack'));
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    const run = screen.getByTestId('rerun-confirm') as HTMLButtonElement;
    expect(run.disabled).toBe(false);

    fireEvent.click(screen.getByTestId('rerun-latest-switch'));
    await waitFor(() => expect(getRerunPreview).toHaveBeenCalledTimes(3));
    expect((await screen.findByTestId('rerun-reread-error')).textContent).toContain('off re-read down');
    expect(screen.getByTestId('rerun-latest-switch').getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('rerun-dataset-grid')).toBeNull();
    expect(screen.queryByTestId('rerun-latest-heading')).toBeNull();
    expect(screen.queryByTestId('run-setup-notice')).toBeNull();
    expect(screen.queryByTestId('rerun-dated-keep')).toBeNull();
    expect(screen.queryByTestId('rerun-dated-override')).toBeNull();
    expect(screen.queryByTestId('rerun-list-check-cost')).toBeNull();
    expect(run.disabled).toBe(true);
  });

  it('D-T4 a reload that changes the list-check cost clears the tick and disables Start; identical figures keep it', async () => {
    const secondCost = { requests: 1, max_bytes: 4097, max_cost_usd: 0.00082, price_label: 'AWS list prices' };
    vi.mocked(getRerunPreview)
      .mockResolvedValueOnce(useOnPreview())
      .mockResolvedValueOnce(useOnPreview({ list_check_cost: secondCost, list_checked_at: '2026-11-02T08:30:00Z' }));
    const view = render(
      <MemoryRouter><RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} /></MemoryRouter>,
    );
    await screen.findByTestId('rerun-list-check-cost');
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    fireEvent.click(screen.getByTestId('rerun-ack'));
    const run = screen.getByTestId('rerun-confirm') as HTMLButtonElement;
    expect((screen.getByTestId('rerun-ack') as HTMLInputElement).checked).toBe(true);
    expect(run.disabled).toBe(false);

    view.rerender(
      <MemoryRouter><RerunDialog listId="L2" listName="Brazil 10 plots" onClose={() => {}} /></MemoryRouter>,
    );
    await waitFor(() => expect(getRerunPreview).toHaveBeenLastCalledWith('L2'));
    await screen.findByText(t('rerun.listCheckedAt', { date: '2026-11-02' }));
    expect((screen.getByTestId('rerun-ack') as HTMLInputElement).checked).toBe(false);
    expect(run.disabled).toBe(true);
    view.unmount();

    vi.mocked(getRerunPreview).mockReset()
      .mockResolvedValueOnce(useOnPreview())
      .mockResolvedValueOnce(useOnPreview({ list_checked_at: '2026-11-03T08:30:00Z' }));
    const same = render(
      <MemoryRouter><RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} /></MemoryRouter>,
    );
    await screen.findByTestId('rerun-list-check-cost');
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    fireEvent.click(screen.getByTestId('rerun-ack'));
    expect((screen.getByTestId('rerun-ack') as HTMLInputElement).checked).toBe(true);

    same.rerender(
      <MemoryRouter><RerunDialog listId="L2" listName="Brazil 10 plots" onClose={() => {}} /></MemoryRouter>,
    );
    await waitFor(() => expect(getRerunPreview).toHaveBeenLastCalledWith('L2'));
    await screen.findByText(t('rerun.listCheckedAt', { date: '2026-11-03' }));
    expect((screen.getByTestId('rerun-ack') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByTestId('rerun-confirm') as HTMLButtonElement).disabled).toBe(false);
  });

  it('T10 every new or rewritten key exists in all five locales with the en placeholders, and en statusOffSetup is exact', () => {
    const keys = [
      'rerun.title', 'rerun.intro',
      'rerun.section.data', 'rerun.section.results', 'rerun.section.cost',
      'rerun.changedUnknown_one', 'rerun.changedUnknown_other',
      'rerun.newerSummary_one', 'rerun.newerSummary_other',
      'rerun.sameSummary', 'rerun.sameSummarySettings',
      'rerun.billedCount_one', 'rerun.billedCount_other',
      'rerun.estimate', 'rerun.estimateUpdating', 'rerun.costListCheck', 'rerun.noBilling',
      'rerun.listCheckFailed', 'rerun.listCheckFailedNoCause',
      'rerun.useEarlierList', 'rerun.useEarlierListHint', 'rerun.useEarlierListAge', 'rerun.ackWithListCheck',
      'rerun.costListCheckUnknown', 'rerun.ackLatestLocal', 'rerun.estimateKnownOnly',
      'rerun.runUpdate', 'rerun.runCopy', 'rerun.modeLegend',
      'rerun.latest.heading', 'rerun.latest.colDataset', 'rerun.latest.colLastRun',
      'rerun.latest.colThisRun', 'rerun.latest.colFrom',
      'rerun.latest.groupEf', 'rerun.latest.localNote',
      'rerun.latest.statusOff', 'rerun.latest.statusOffSetup', 'rerun.latest.statusOffDated',
      'rerun.latest.statusOffModified', 'rerun.latest.statusOn', 'rerun.latest.turnOffHint',
      'rerun.latest.datedKeep',
      'rerun.latest.datedOverride', 'rerun.latest.statusOnByGlobal', 'rerun.latest.lockedTitle',
      'rerun.latest.latestSettingsFollow', 'rerun.latest.switchExplain', 'rerun.latest.captionLocalCheck',
      'runSetup.none', 'runSetup.latest', 'runSetup.saved', 'runSetup.dated',
      'runSetup.modified', 'runSetup.changeHint', 'runSetup.switch', 'runSetup.switchOn',
    ];
    const read = (lng: string, key: string) => {
      let cur: unknown = i18n.getResourceBundle(lng, 'lists');
      for (const part of key.split('.')) cur = (cur as Record<string, unknown>)[part];
      return cur as string;
    };
    const placeholders = (s: string) => (s.match(/\{\{\w+\}\}/g) ?? []).sort().join(',');
    for (const key of keys) {
      const en = read('en', key);
      expect(typeof en, key).toBe('string');
      for (const lng of ['es', 'fr', 'id', 'pt']) {
        const tr = read(lng, key);
        expect(typeof tr, `${lng} ${key}`).toBe('string');
        expect(placeholders(tr), `${lng} ${key}`).toBe(placeholders(en));
      }
    }
    expect(read('en', 'rerun.latest.statusOffSetup')).toBe(
      'Off. This run uses the Global Settings: {{name}}, loaded {{date}}.',
    );
    expect(read('en', 'rerun.latest.colLastRun')).toBe('Last run');
    expect(read('en', 'rerun.latest.colThisRun')).toBe('This run');
    expect(read('en', 'rerun.latest.colFrom')).toBe('Read from');
    expect(read('en', 'rerun.sameSummary')).toBe(
      "Every dataset is the same edition as in the last run, by WRI's list of {{date}}.",
    );
    expect(read('en', 'rerun.sameSummarySettings')).toBe(
      'Every dataset is the same edition as in the last run, by the Global Settings.',
    );
    const removed = [
      'rerun.changedHeading', 'rerun.changedLine', 'rerun.noneChanged', 'rerun.changedLatestPending',
      'rerun.latest.colLatest', 'rerun.latest.rowLocal', 'rerun.latest.matchesList', 'rerun.latest.legend',
      'rerun.latest.allLocal',
    ];
    for (const lng of ['en', 'es', 'fr', 'id', 'pt']) {
      for (const key of removed) expect(read(lng, key), `${lng} ${key}`).toBeUndefined();
    }
  });
});
