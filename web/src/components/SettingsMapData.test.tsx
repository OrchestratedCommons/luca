// SPDX-License-Identifier: Apache-2.0
//
// The "Map visualizations" settings card and the List and app-wide clear dialogs, driven through the real component.
//
// The card is its own surface over the map store: two reads (the payload and, separately, the damaged walk), the
// live limit, the two clear entry points and the two conditional rows. It always renders and always reads.
//
// A refusal that already removed bytes or files shows the numbers it removed (read from the refusal's own `detail`,
// which `fetchJson` would collapse), never "Nothing was removed".

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';

import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import { ApiError } from '../api/client';
import type { AppMeta, ListMeta, MapDataResponse } from '../types/results';
import SettingsMapData from './SettingsMapData';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getMapData: vi.fn(),
    getMapDataDamaged: vi.fn(),
    putMapDataLimit: vi.fn(),
    getMapDataOverlap: vi.fn(),
    postMapDataClearLists: vi.fn(),
    postMapDataClearAll: vi.fn(),
    postMapDataClearEarlierFormat: vi.fn(),
    postMapDataClearDamaged: vi.fn(),
    getLists: vi.fn(),
  };
});

import {
  getLists,
  getMapData,
  getMapDataDamaged,
  getMapDataOverlap,
  postMapDataClearAll,
  postMapDataClearDamaged,
  postMapDataClearEarlierFormat,
  postMapDataClearLists,
  putMapDataLimit,
} from '../api/endpoints';

const MIB = 1024 ** 2;

const VIZ = { tier_factors: [1, 8, 16, 64], draw_floor_css_px: 2 };
const baseMeta = (viz: AppMeta['viz']): AppMeta => ({
  loss_years: [2018],
  driver_keys: [],
  driver_labels: {},
  none_floor_ha: 0.09,
  mixed_threshold: 0.05,
  show_eudr_badge: false,
  units: {},
  ...(viz ? { viz } : {}),
});
const META_ON = baseMeta(VIZ);

/** The card's payload: 8.4 MB used of a 2 GB limit, one tcl and one alerts edition. */
const PAYLOAD: MapDataResponse = {
  used_bytes: 8_808_038,
  max_gb: 2,
  editions: [
    { layer: 'tcl', edition: 'ed-tcl', version_date: '2025-06-01T00:00:00Z', size_bytes: 4_100_000 },
    { layer: 'alerts', edition: 'ed-alerts', version_date: '2026-10-08T00:00:00Z', size_bytes: 2_900_000 },
  ],
  earlier_format_bytes: 0,
};

const LISTS: ListMeta[] = [
  { list_id: 'list-x', name: 'X', location_count: 1, commodity: null, analyses: [], last_run: null, created_at: null },
  { list_id: 'list-y', name: 'Y', location_count: 1, commodity: null, analyses: [], last_run: null, created_at: null },
];

const cleared = (over: Record<string, unknown> = {}) => ({
  body: {
    outcome: 'cleared' as const,
    freed_bytes: 2 * MIB,
    kept_cells: 0,
    kept_lists: [],
    rows_cleared: 1,
    files_removed: 0,
    ...over,
  },
  code: null,
  freed_bytes: 0,
  files_removed: 0,
  rows_cleared: 0,
  overlap: [],
  message: null,
});

const refused = (over: Record<string, unknown> = {}) => ({
  body: null,
  code: 'clear_failed',
  freed_bytes: 0,
  files_removed: 0,
  rows_cleared: 0,
  overlap: [],
  message: null,
  ...over,
});

function renderCard(meta: AppMeta | null = META_ON) {
  return render(
    <I18nextProvider i18n={i18n}>
      <MetaValueProvider value={meta}>
        <SettingsMapData />
      </MetaValueProvider>
    </I18nextProvider>,
  );
}

async function mountCard(meta: AppMeta | null = META_ON) {
  const view = renderCard(meta);
  await screen.findByTestId('map-data-card');
  return view;
}

const mapT = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'map', ...(opts ?? {}) });

beforeEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.mocked(getMapData).mockResolvedValue(PAYLOAD as never);
  vi.mocked(getMapDataDamaged).mockResolvedValue({ count: 0, size_bytes: 0 } as never);
  vi.mocked(getLists).mockResolvedValue(LISTS as never);
  vi.mocked(getMapDataOverlap).mockResolvedValue({ lists: [] } as never);
});

// ── the map data card ───────────────────────────────────────────────────────────────────────────────

describe('the map data card', () => {
  it('the card shows the title, the Live badge and the two reads', async () => {
    await mountCard();

    // The title, the Live badge and the two reads (the damaged walk is its own request).
    expect(screen.getByText(mapT('mapData.title'), { selector: 'h2' })).toBeTruthy();
    expect(screen.getByText(mapT('mapData.liveBadge'))).toBeTruthy();
    expect(getMapData).toHaveBeenCalledTimes(1);
    expect(getMapDataDamaged).toHaveBeenCalledTimes(1);

    // The usage line: the Local data size format, the live limit.
    expect(screen.getByTestId('map-data-used').textContent).toBe('Stored map data: 8.4 MB of 2 GB limit');

    // The limit input and Save limit.
    expect((screen.getByTestId('map-data-limit-input') as HTMLInputElement).value).toBe('2');
    expect(screen.getByTestId('map-data-save-limit').textContent).toBe(mapT('mapData.saveLimit'));

    // "By data version:", one item per stored (layer, edition), joined by " · ".
    expect(screen.getByTestId('map-data-by-version').textContent).toBe(
      'By data version: TCL 2025-06-01 3.9 MB · Alerts 2026-10-08 2.8 MB',
    );

    // The two clear entry points and the never-expire line.
    expect(screen.getByTestId('map-data-clear-lists').textContent).toBe(mapT('mapData.clearLists'));
    expect(screen.getByTestId('map-data-hard-clear-all').textContent).toBe(mapT('mapData.hardClearAll'));
    expect(screen.getByTestId('map-data-never-expire').textContent).toBe(mapT('mapData.neverExpire'));

    // Nothing conditional is shown when nothing applies.
    expect(screen.queryByTestId('map-data-earlier-format')).toBeNull();
    expect(screen.queryByTestId('map-data-damaged')).toBeNull();
  });

  it('conditional rows', async () => {
    vi.mocked(getMapData).mockResolvedValue({ ...PAYLOAD, earlier_format_bytes: 3 * MIB } as never);
    vi.mocked(getMapDataDamaged).mockResolvedValue({ count: 2, size_bytes: 512 * 1024 } as never);
    await mountCard();

    expect(screen.getByTestId('map-data-earlier-format').textContent).toContain(
      mapT('mapData.earlierFormat', { size: '3 MB' }),
    );
    expect(screen.getByTestId('map-data-damaged').textContent).toContain(
      mapT('mapData.damaged', { count: '2', size: '0.5 MB' }),
    );

    // Clear calls its route and the card re-reads (both reads).
    vi.mocked(postMapDataClearEarlierFormat).mockResolvedValue(cleared({ freed_bytes: 3 * MIB }) as never);
    fireEvent.click(screen.getByTestId('map-data-clear-earlier-format'));
    await waitFor(() => expect(postMapDataClearEarlierFormat).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(getMapData).toHaveBeenCalledTimes(2));
    // `refresh()` runs the damaged walk only after the payload promise resolves, so this
    // assertion must wait for it instead of racing the microtask.
    await waitFor(() => expect(getMapDataDamaged).toHaveBeenCalledTimes(2));

    vi.mocked(postMapDataClearDamaged).mockResolvedValue(cleared({ freed_bytes: 512 * 1024, files_removed: 2 }) as never);
    fireEvent.click(screen.getByTestId('map-data-clear-damaged'));
    await waitFor(() => expect(postMapDataClearDamaged).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(getMapData).toHaveBeenCalledTimes(3));
  });

  it('save limit', async () => {
    vi.mocked(putMapDataLimit).mockResolvedValue({ ...PAYLOAD, max_gb: 3.5 } as never);
    await mountCard();

    fireEvent.change(screen.getByTestId('map-data-limit-input'), { target: { value: '3.5' } });
    fireEvent.click(screen.getByTestId('map-data-save-limit'));

    await waitFor(() => expect(putMapDataLimit).toHaveBeenCalledWith(3.5));
    // The usage line shows the reloaded limit the route answered.
    await waitFor(() =>
      expect(screen.getByTestId('map-data-used').textContent).toBe('Stored map data: 8.4 MB of 3.5 GB limit'),
    );
    // No clear route was called: saving a limit removes nothing.
    expect(postMapDataClearAll).not.toHaveBeenCalled();
    expect(postMapDataClearLists).not.toHaveBeenCalled();
    expect(postMapDataClearEarlierFormat).not.toHaveBeenCalled();
    expect(postMapDataClearDamaged).not.toHaveBeenCalled();
  });

  it('a refusal that removed bytes or files shows the numbers, never "Nothing was removed"', async () => {
    vi.mocked(getMapData).mockResolvedValue({ ...PAYLOAD, earlier_format_bytes: 3 * MIB } as never);
    await mountCard();

    // clear_failed carrying what it already removed: 2 MB and 3 files.
    vi.mocked(postMapDataClearEarlierFormat).mockResolvedValue(
      refused({ code: 'clear_failed', freed_bytes: 2 * MIB, files_removed: 3 }) as never,
    );
    fireEvent.click(screen.getByTestId('map-data-clear-earlier-format'));
    await waitFor(() =>
      expect(screen.getByTestId('map-data-notice').textContent).toBe(
        'Cleared 2 MB of map data (3 files). The rest could not be cleared.',
      ),
    );
    expect(screen.getByTestId('map-data-notice').textContent).not.toContain('Nothing was removed');

    // A refusal carrying no numbers keeps the generic failure sentence.
    vi.mocked(postMapDataClearEarlierFormat).mockResolvedValue(refused({ code: 'clear_failed' }) as never);
    fireEvent.click(screen.getByTestId('map-data-clear-earlier-format'));
    await waitFor(() =>
      expect(screen.getByTestId('map-data-notice').textContent).toBe(mapT('mapData.failed')),
    );
    // usage_unknown has its own sentence.
    vi.mocked(postMapDataClearEarlierFormat).mockResolvedValue(refused({ code: 'usage_unknown' }) as never);
    fireEvent.click(screen.getByTestId('map-data-clear-earlier-format'));
    await waitFor(() =>
      expect(screen.getByTestId('map-data-notice').textContent).toBe(mapT('mapData.usageUnknown')),
    );
  });
});

// ── unmeasured sizes in the map data card ─────────────────────────────────────────────────────────────

describe('K2 unmeasured map sizes', () => {
  it('unmeasured map sizes', async () => {
    // Every figure whose walk was incomplete reads as words, never as a figure. The used
    // line keeps the live limit; an edition and the earlier-format row read `sizeUnmeasured`; and a clear
    // answered with `freed_bytes: null` says the space freed could not be measured.
    vi.mocked(getMapData).mockResolvedValue({
      used_bytes: null,
      max_gb: 2,
      editions: [
        { layer: 'tcl', edition: 'ed-tcl', version_date: '2025-06-01T00:00:00Z', size_bytes: null },
        { layer: 'alerts', edition: 'ed-alerts', version_date: '2026-10-08T00:00:00Z', size_bytes: 2_900_000 },
      ],
      earlier_format_bytes: null,
    } as never);
    await mountCard();

    const sizeUnmeasured = i18n.t('settings.localData.sizeUnmeasured', { ns: 'common' });

    // The used line: words with the limit, and no figure for the store's own bytes.
    const used = screen.getByTestId('map-data-used').textContent as string;
    expect(used).toBe(mapT('mapData.usedUnmeasured', { limit: '2 GB' }));
    expect(used).not.toContain('MB');

    // An edition that was not fully measured reads the words; the edition fully read beside it keeps its
    // number as GB/MB words, never a raw key.
    const byVersion = screen.getByTestId('map-data-by-version').textContent as string;
    expect(byVersion).toContain(sizeUnmeasured);
    expect(byVersion).toContain('2.8 MB');
    expect(byVersion).not.toContain('settings.localData.sizeMb');
    expect(byVersion).not.toContain('0 MB');

    // The earlier-format row is SHOWN when its figure is unknown, with the words and no digit.
    const earlier = screen.getByTestId('map-data-earlier-format').textContent as string;
    expect(earlier).toContain(sizeUnmeasured);
    expect(earlier).not.toMatch(/\d/);

    // A 200 clear whose measurement was incomplete: words, no digit, no "Nothing was removed".
    vi.mocked(postMapDataClearEarlierFormat).mockResolvedValue(cleared({ freed_bytes: null }) as never);
    fireEvent.click(screen.getByTestId('map-data-clear-earlier-format'));
    await waitFor(() =>
      expect(screen.getByTestId('map-data-notice').textContent).toBe(mapT('mapData.freedUnmeasured')),
    );
    const done = screen.getByTestId('map-data-notice').textContent as string;
    expect(done).not.toMatch(/\d/);
    expect(done).not.toContain('Nothing was removed');

    // A refusal that removed files but could not measure the space: the words, then the rest.
    vi.mocked(postMapDataClearEarlierFormat).mockResolvedValue(
      refused({ code: 'clear_failed', freed_bytes: null, files_removed: 3 }) as never,
    );
    fireEvent.click(screen.getByTestId('map-data-clear-earlier-format'));
    await waitFor(() =>
      expect(screen.getByTestId('map-data-notice').textContent).toBe(
        `${mapT('mapData.freedUnmeasured')} ${mapT('mapData.partialRest')}`,
      ),
    );
    expect(screen.getByTestId('map-data-notice').textContent).not.toMatch(/\d/);
    expect(screen.getByTestId('map-data-notice').textContent).not.toContain('Nothing was removed');

    // A refusal that removed nothing and could not measure: unconfirmed, never "Nothing was removed".
    vi.mocked(postMapDataClearEarlierFormat).mockResolvedValue(
      refused({ code: 'clear_failed', freed_bytes: null }) as never,
    );
    fireEvent.click(screen.getByTestId('map-data-clear-earlier-format'));
    await waitFor(() =>
      expect(screen.getByTestId('map-data-notice').textContent).toBe(mapT('mapData.unconfirmed')),
    );
    expect(screen.getByTestId('map-data-notice').textContent).not.toContain('Nothing was removed');
  });

  it('the Lists clear keeps its kept sentence beside an unmeasured freed figure', async () => {
    vi.mocked(getMapData).mockResolvedValue({ ...PAYLOAD, used_bytes: null } as never);
    await mountCard();

    vi.mocked(postMapDataClearLists).mockResolvedValue(
      cleared({ freed_bytes: null, kept_cells: 3, kept_lists: [{ list_id: 'list-z', name: 'Z copy' }] }) as never,
    );
    fireEvent.click(screen.getByTestId('map-data-clear-lists'));
    await screen.findByTestId('map-data-lists-dialog');
    fireEvent.click(screen.getByTestId('map-data-list-list-x'));
    fireEvent.click(screen.getByTestId('map-data-lists-dialog-confirm'));

    await waitFor(() =>
      expect(screen.getByTestId('map-data-notice').textContent).toBe(
        `${mapT('mapData.freedUnmeasured')} ${mapT('vizgridClear.kept', { count: '3', names: "'Z copy'" })}`,
      ),
    );
  });
});

// ── the List and app-wide dialogs ───────────────────────────────────────────────────────────────────

describe('List and app-wide dialogs', () => {
  it('clear selected lists', async () => {
    await mountCard();

    fireEvent.click(screen.getByTestId('map-data-clear-lists'));
    const dialog = await screen.findByTestId('map-data-lists-dialog');
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    await waitFor(() => expect(getLists).toHaveBeenCalledTimes(1));

    // One checkbox per List, and the Clear action cannot run until one is checked (an empty
    // `list_ids` would be the route's `ids_empty` refusal, which is not what the user asked for).
    expect(screen.getByTestId('map-data-list-list-x')).toBeTruthy();
    expect(screen.getByTestId('map-data-list-list-y')).toBeTruthy();
    expect((screen.getByTestId('map-data-lists-dialog-confirm') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByTestId('map-data-list-list-x'));
    expect((screen.getByTestId('map-data-lists-dialog-confirm') as HTMLButtonElement).disabled).toBe(false);
    vi.mocked(postMapDataClearLists).mockResolvedValue(
      cleared({ freed_bytes: 2 * MIB, kept_cells: 3, kept_lists: [{ list_id: 'list-z', name: 'Z copy' }] }) as never,
    );
    fireEvent.click(screen.getByTestId('map-data-lists-dialog-confirm'));

    await waitFor(() => expect(postMapDataClearLists).toHaveBeenCalledTimes(1));
    expect(vi.mocked(postMapDataClearLists).mock.calls[0][0]).toEqual({
      list_ids: ['list-x'],
      hard: false,
      acknowledged: [],
    });
    await waitFor(() => expect(screen.queryByTestId('map-data-lists-dialog')).toBeNull());
    expect(screen.getByTestId('map-data-notice').textContent).toBe(
      `${mapT('mapData.listsDone', { count: '1', size: '2 MB' })} ${mapT('vizgridClear.kept', {
        count: '3',
        names: "'Z copy'",
      })}`,
    );
  });

  it('lists hard clear consent', async () => {
    vi.mocked(getMapDataOverlap).mockResolvedValue({
      lists: [{ list_id: 'list-y', name: 'Q3 sites' }, { list_id: 'list-w', name: 'Q3 sites v2' }],
    } as never);
    await mountCard();

    fireEvent.click(screen.getByTestId('map-data-clear-lists'));
    await screen.findByTestId('map-data-lists-dialog');
    fireEvent.click(screen.getByTestId('map-data-list-list-x'));

    // Hard clear first reads the overlap for the checked ids and warns with the names it returns.
    fireEvent.click(screen.getByTestId('map-data-lists-hard'));
    await waitFor(() => expect(getMapDataOverlap).toHaveBeenCalledWith(['list-x']));
    await waitFor(() =>
      expect(screen.getByTestId('map-data-lists-dialog-message').textContent).toBe(
        mapT('mapData.listsHardWarn', { count: '2', names: "'Q3 sites', 'Q3 sites v2'" }),
      ),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId('map-data-lists-dialog-cancel')),
    );

    // Confirming sends the acknowledged ids.
    vi.mocked(postMapDataClearLists).mockResolvedValue(cleared() as never);
    fireEvent.click(screen.getByTestId('map-data-lists-dialog-confirm'));
    await waitFor(() => expect(postMapDataClearLists).toHaveBeenCalledTimes(1));
    expect(vi.mocked(postMapDataClearLists).mock.calls[0][0]).toEqual({
      list_ids: ['list-x'],
      hard: true,
      acknowledged: ['list-y', 'list-w'],
    });

    // A 409 re-warns with the new names and sends nothing until confirmed again.
    fireEvent.click(screen.getByTestId('map-data-clear-lists'));
    await screen.findByTestId('map-data-lists-dialog');
    fireEvent.click(screen.getByTestId('map-data-list-list-x'));
    fireEvent.click(screen.getByTestId('map-data-lists-hard'));
    await screen.findByTestId('map-data-lists-dialog-message');
    vi.mocked(postMapDataClearLists).mockResolvedValue(
      refused({
        code: 'overlap_changed',
        overlap: [{ list_id: 'list-y', name: 'Q3 sites' }, { list_id: 'list-v', name: 'Q3 sites v3' }],
      }) as never,
    );
    fireEvent.click(screen.getByTestId('map-data-lists-dialog-confirm'));
    await waitFor(() =>
      expect(screen.getByTestId('map-data-lists-dialog-message').textContent).toBe(
        mapT('mapData.listsHardWarn', { count: '2', names: "'Q3 sites', 'Q3 sites v3'" }),
      ),
    );
    expect(postMapDataClearLists).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('map-data-lists-dialog')).toBeTruthy();
  });

  it('hard clear all', async () => {
    await mountCard();

    fireEvent.click(screen.getByTestId('map-data-hard-clear-all'));
    const dialog = await screen.findByTestId('map-data-all-dialog');
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    expect(screen.getByTestId('map-data-all-dialog-message').textContent).toBe(mapT('mapData.allWarn'));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId('map-data-all-dialog-cancel')),
    );

    vi.mocked(postMapDataClearAll).mockResolvedValue(cleared({ freed_bytes: 8 * MIB }) as never);
    fireEvent.click(screen.getByTestId('map-data-all-dialog-confirm'));
    await waitFor(() => expect(postMapDataClearAll).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('map-data-all-dialog')).toBeNull());
    expect(screen.getByTestId('map-data-notice').textContent).toBe(
      mapT('mapData.allDone', { size: '8 MB' }),
    );

    // A 503 with nothing removed keeps the generic `mapData.failed` message.
    vi.mocked(postMapDataClearAll).mockResolvedValue(refused({ code: 'clear_failed' }) as never);
    fireEvent.click(screen.getByTestId('map-data-hard-clear-all'));
    await screen.findByTestId('map-data-all-dialog');
    fireEvent.click(screen.getByTestId('map-data-all-dialog-confirm'));
    await waitFor(() =>
      expect(screen.getByTestId('map-data-notice').textContent).toBe(mapT('mapData.failed')),
    );

    // A transport failure is unconfirmed, never "Nothing was removed": no body reached the client,
    // so it cannot know whether the server removed anything.
    vi.mocked(postMapDataClearAll).mockRejectedValue(new ApiError(0, 'network'));
    fireEvent.click(screen.getByTestId('map-data-hard-clear-all'));
    await screen.findByTestId('map-data-all-dialog');
    fireEvent.click(screen.getByTestId('map-data-all-dialog-confirm'));
    await waitFor(() =>
      expect(screen.getByTestId('map-data-notice').textContent).toBe(mapT('mapData.unconfirmed')),
    );
  });

  it('a thrown clear failure is unconfirmed, never "Nothing was removed", and re-reads', async () => {
    vi.mocked(getMapData).mockResolvedValue({ ...PAYLOAD, earlier_format_bytes: 3 * MIB } as never);
    vi.mocked(getMapDataDamaged).mockResolvedValue({ count: 1, size_bytes: 1024 } as never);
    await mountCard();

    // clearEarlierFormat (transport).
    vi.mocked(postMapDataClearEarlierFormat).mockRejectedValue(new ApiError(0, 'network'));
    let reads = vi.mocked(getMapData).mock.calls.length;
    fireEvent.click(screen.getByTestId('map-data-clear-earlier-format'));
    await waitFor(() =>
      expect(screen.getByTestId('map-data-notice').textContent).toBe(mapT('mapData.unconfirmed')),
    );
    await waitFor(() => expect(vi.mocked(getMapData).mock.calls.length).toBeGreaterThan(reads));

    // clearDamaged (transport).
    vi.mocked(postMapDataClearDamaged).mockRejectedValue(new ApiError(0, 'network'));
    reads = vi.mocked(getMapData).mock.calls.length;
    fireEvent.click(screen.getByTestId('map-data-clear-damaged'));
    await waitFor(() =>
      expect(screen.getByTestId('map-data-notice').textContent).toBe(mapT('mapData.unconfirmed')),
    );
    await waitFor(() => expect(vi.mocked(getMapData).mock.calls.length).toBeGreaterThan(reads));

    // clearAll (transport).
    vi.mocked(postMapDataClearAll).mockRejectedValue(new ApiError(0, 'network'));
    reads = vi.mocked(getMapData).mock.calls.length;
    fireEvent.click(screen.getByTestId('map-data-hard-clear-all'));
    await screen.findByTestId('map-data-all-dialog');
    fireEvent.click(screen.getByTestId('map-data-all-dialog-confirm'));
    await waitFor(() =>
      expect(screen.getByTestId('map-data-notice').textContent).toBe(mapT('mapData.unconfirmed')),
    );
    await waitFor(() => expect(vi.mocked(getMapData).mock.calls.length).toBeGreaterThan(reads));

    // clearLists (transport).
    vi.mocked(postMapDataClearLists).mockRejectedValue(new ApiError(0, 'network'));
    reads = vi.mocked(getMapData).mock.calls.length;
    fireEvent.click(screen.getByTestId('map-data-clear-lists'));
    await screen.findByTestId('map-data-lists-dialog');
    fireEvent.click(screen.getByTestId('map-data-list-list-x'));
    fireEvent.click(screen.getByTestId('map-data-lists-dialog-confirm'));
    await waitFor(() =>
      expect(screen.getByTestId('map-data-notice').textContent).toBe(mapT('mapData.unconfirmed')),
    );
    await waitFor(() => expect(vi.mocked(getMapData).mock.calls.length).toBeGreaterThan(reads));
    expect(screen.getByTestId('map-data-notice').textContent).not.toContain('Nothing was removed');
  });

  it('a refusal that carries no code is unconfirmed, never "Nothing was removed", and re-reads', async () => {
    vi.mocked(getMapData).mockResolvedValue({ ...PAYLOAD, earlier_format_bytes: 3 * MIB } as never);
    await mountCard();

    // A non-JSON 5xx body: `vizClearRequest` parses nothing, so code is null and every count is 0.
    vi.mocked(postMapDataClearEarlierFormat).mockResolvedValue(refused({ code: null }) as never);
    const reads = vi.mocked(getMapData).mock.calls.length;
    fireEvent.click(screen.getByTestId('map-data-clear-earlier-format'));
    await waitFor(() =>
      expect(screen.getByTestId('map-data-notice').textContent).toBe(mapT('mapData.unconfirmed')),
    );
    await waitFor(() => expect(vi.mocked(getMapData).mock.calls.length).toBeGreaterThan(reads));
    expect(screen.getByTestId('map-data-notice').textContent).not.toContain('Nothing was removed');
  });

  it('the Lists dialog reports a Lists read failure instead of an empty selection', async () => {
    vi.mocked(getLists).mockRejectedValue(new ApiError(500, 'boom'));
    await mountCard();

    fireEvent.click(screen.getByTestId('map-data-clear-lists'));
    await waitFor(() => expect(screen.getByTestId('map-data-lists-error')).toBeTruthy());
    expect(screen.getByTestId('map-data-lists-error').textContent).toBe(mapT('mapData.listsLoadError'));
    expect(within(screen.getByTestId('map-data-lists-dialog')).queryByTestId('map-data-list-list-x')).toBeNull();
  });
});

// ── the card's edge cases ───────────────────────────────────────────────────────────────────────────

describe('card advisories', () => {
  it('a damaged-walk failure on Retry keeps the payload that loaded', async () => {
    // Retry runs the payload read then the damaged walk. Only the payload failing may flip the
    // card to the load-error state; a failed walk leaves the damaged row absent over a payload
    // that did load.
    vi.mocked(getMapData).mockRejectedValueOnce(new ApiError(500, 'boom'));
    renderCard();
    await screen.findByTestId('map-data-load-error');

    vi.mocked(getMapData).mockResolvedValue(PAYLOAD as never);
    vi.mocked(getMapDataDamaged).mockRejectedValue(new ApiError(500, 'walk'));
    fireEvent.click(screen.getByTestId('map-data-retry'));

    await waitFor(() => expect(screen.getByTestId('map-data-card')).toBeTruthy());
    expect(screen.queryByTestId('map-data-load-error')).toBeNull();
    expect(screen.queryByTestId('map-data-damaged')).toBeNull();
  });

  it('a second click while a conditional clear is in flight sends nothing', async () => {
    // The earlier-format and damaged buttons must be disabled while their request is in flight,
    // so a double click cannot post twice, and the card re-reads after the attempt.
    vi.mocked(getMapData).mockResolvedValue({ ...PAYLOAD, earlier_format_bytes: 3 * MIB } as never);
    await mountCard();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(postMapDataClearEarlierFormat).mockImplementation(async () => {
      await gate;
      return cleared({ freed_bytes: 3 * MIB }) as never;
    });

    fireEvent.click(screen.getByTestId('map-data-clear-earlier-format'));
    await waitFor(() => expect(postMapDataClearEarlierFormat).toHaveBeenCalledTimes(1));
    expect((screen.getByTestId('map-data-clear-earlier-format') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('map-data-clear-earlier-format'));
    expect(postMapDataClearEarlierFormat).toHaveBeenCalledTimes(1);

    release();
    await waitFor(() => expect(screen.getByTestId('map-data-notice')).toBeTruthy());
    expect((screen.getByTestId('map-data-clear-earlier-format') as HTMLButtonElement).disabled).toBe(false);
  });

  it('the limit floor is one constant: 0.05 is refused with the minimum the message states', async () => {
    // parseLimit and both refusal messages share `LIMIT_MIN_GB`, so a value below the stated
    // minimum is refused client-side and the sentence names the same number.
    await mountCard();

    fireEvent.change(screen.getByTestId('map-data-limit-input'), { target: { value: '0.05' } });

    expect((screen.getByTestId('map-data-save-limit') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('map-data-limit-refused').textContent).toBe(
      i18n.t('settings.localData.maxRefused.value_out_of_range', {
        ns: 'common',
        min: '0.1',
        max: '10,000',
      }),
    );
    expect(putMapDataLimit).not.toHaveBeenCalled();
  });
});
