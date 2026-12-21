// SPDX-License-Identifier: Apache-2.0
//
// The version home UI. The payloads are synthetic rows (a base fixture and its update / rewrite variants), no
// real places.
vi.hoisted(() => { process.env.TZ = 'UTC'; });

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';

import SettingsLocalData from './SettingsLocalData';
import type { VizListRef } from '../types/results';
import type {
  DatasetVersions,
  VersionRow,
  VersionedLocalDataEntry,
  VersionedLocalDataResponse,
} from '../types/versionHome';

vi.mock('../api/endpoints', () => ({
  getLocalData: vi.fn(),
  deleteLocalData: vi.fn(),
  putLocalDataMaxSize: vi.fn(),
  getMapData: vi.fn(() => Promise.reject(new Error('unmocked getMapData'))),
  getMapDataDamaged: vi.fn(() => Promise.reject(new Error('unmocked getMapDataDamaged'))),
  getLists: vi.fn(() => Promise.reject(new Error('unmocked getLists'))),
}));

import { getLocalData } from '../api/endpoints';

const GIB = 1024 ** 3;
const giB = (n: number) => Math.round(n * GIB);

const list = (name: string): VizListRef => ({ list_id: `id-${name}`, name });
const LA = list('List A');
const LB = list('List B');
const LC = list('List C');
const LD = list('List D');
const LE = list('List E');
const LF = list('List F');
const LG = list('List G');
const LH = list('List H');

const entry = (
  e: Partial<VersionedLocalDataEntry> & Pick<VersionedLocalDataEntry, 'id' | 'dataset' | 'kind' | 'size_bytes' | 'version_key'>,
): VersionedLocalDataEntry => ({
  identity: e.id,
  users: [],
  version_date: null,
  date_source: 'unknown',
  first_cached: null,
  current: false,
  in_use: false,
  deletable: true,
  refusal: null,
  path: `/data/${e.id}`,
  ...e,
});

const ST1 = entry({
  id: 'shared:tcl_year:st1', dataset: 'tcl_year', kind: 'shared', size_bytes: giB(12.3), version_key: 'content:h1',
  version_date: '2025-03-01', date_source: 'registry', current: true, users: [LA], first_cached: '2026-10-12T09:00:00Z',
});
const D0 = entry({
  id: 'edition:tcl_year:d0', dataset: 'tcl_year', kind: 'download', size_bytes: giB(96.1), version_key: 'content:h0',
  version_date: '2024-03-01', date_source: 'registry', users: [LB], path: '/scratch/dl/tcl_v2024',
});
const ST2 = entry({
  id: 'shared:int_dist:st2', dataset: 'int_dist', kind: 'shared', size_bytes: giB(2.3), version_key: 'store:aaaabbbbccccdddd',
  date_source: 'first_cached', first_cached: '2026-10-02T12:00:00Z', users: [LA],
});

const row = (r: Partial<VersionRow> & Pick<VersionRow, 'key'>): VersionRow => ({
  date: null, date_kind: null, current: false, wri: null, lists: [], copies: [], ...r,
});
const group = (cfg_key: string, versions: VersionRow[], extra: Partial<DatasetVersions> = {}): DatasetVersions => ({
  cfg_key, map_layer: null, configured: true, current_listed: true, lists_unrecorded: [], versions, ...extra,
});

const V_TCL = group('tcl_year', [
  row({ key: 'content:h1', date: '2025-03-01', date_kind: 'manifest_updatetime', current: true, lists: [LA], copies: [ST1.id] }),
  row({ key: 'content:h0', date: '2024-03-01', date_kind: 'manifest_updatetime', lists: [LB, LE], copies: [D0.id] }),
  row({ key: 'content:hx', date: '2023-03-01', date_kind: 'manifest_updatetime', lists: [LD], copies: [] }),
], { map_layer: 'TCL', lists_unrecorded: [LC] });
const V_INT = group('int_dist', [
  row({ key: ST2.version_key, date: '2026-10-02T12:00:00Z', date_kind: 'first_cached', lists: [LA], copies: [ST2.id] }),
]);

const payload = (
  entries: VersionedLocalDataEntry[],
  tcl: DatasetVersions,
  extra: Partial<VersionedLocalDataResponse> = {},
  more: DatasetVersions[] = [],
): VersionedLocalDataResponse => ({
  entries,
  lists_state: 'ok',
  datasets: [
    group('pixel_area', []), group('sbtn_area', []), group('jrc_area', []), V_INT,
    group('tcl_drivers', []), tcl, ...more,
  ],
  cache_used_bytes: entries.filter((e) => e.kind === 'shared').reduce((s, e) => s + (e.size_bytes ?? 0), 0),
  other_bytes: entries.filter((e) => e.kind !== 'shared').reduce((s, e) => s + (e.size_bytes ?? 0), 0),
  over_limit: false,
  max_gb: 50,
  max_gb_source: 'default',
  ...extra,
});

async function mount(p: VersionedLocalDataResponse) {
  vi.mocked(getLocalData).mockResolvedValue(p as never);
  render(<SettingsLocalData />);
  await screen.findByTestId('local-data-table');
}

const nameOf = (el: HTMLElement) =>
  (el.getAttribute('aria-labelledby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ');

beforeEach(() => { vi.resetAllMocks(); });

describe('version home groups', () => {
  it('renders fixture V', async () => {
    const legacy = entry({
      id: 'edition:old tcl!:v', dataset: 'old tcl!', kind: 'manual', size_bytes: giB(1), version_key: 'store:old',
      version_date: '2020-01-01', date_source: 'registry', deletable: false, refusal: 'outside_app_roots',
    });
    const legacyGroup = group('old tcl!', [row({ key: 'store:old', date: '2020-01-01', date_kind: 'manifest_updatetime', copies: [legacy.id] })]);
    await mount(payload([ST1, D0, ST2, legacy], V_TCL, {}, [legacyGroup]));

    const h4s = Array.from(document.querySelectorAll('h4')).map((h) => h.textContent);
    expect(h4s.slice(-2)).toEqual(['Tree-cover loss year', 'old tcl!']);
    expect(document.getElementById('versions-tcl_year')).toBeTruthy();
    expect(document.getElementById('versions-legacy-6')?.textContent).toBe('old tcl!');
    expect(screen.getByTestId('local-group-tcl_year').textContent).toContain('On the map: TCL.');
    expect(screen.getByTestId('local-group-tcl_year').textContent).toContain('On this computer: 108.4 GB in 2 copies.');

    expect(document.getElementById('vh-tcl_year-0-date')?.textContent).toBe('2025-03-01');
    expect(document.getElementById('vh-tcl_year-1-date')?.textContent).toBe('2024-03-01');
    const v0 = screen.getByTestId('local-version-tcl_year-0');
    expect(within(v0).getByText('In use for new runs')).toBeTruthy();
    expect(screen.getByTestId('local-lists-tcl_year-0').textContent).toBe("Run on this version: 'List A'");
    expect(screen.getByTestId('local-lists-tcl_year-1').textContent).toBe("Run on this version: 'List B', 'List E'");
    expect(screen.getByTestId(`local-size-${ST1.id}`).textContent).toBe('12.3 GB');
    expect(screen.getByTestId(`local-size-${D0.id}`).textContent).toBe('96.1 GB');
    expect(screen.getByTestId(`local-folder-${D0.id}`).textContent).toContain('/scratch/dl/tcl_v2024');
    expect(within(screen.getByTestId('local-version-tcl_year-2')).getAllByText('Not on this computer').length).toBe(2);
    expect(screen.getByTestId('local-unrecorded-tcl_year').textContent).toContain("Version not recorded: 'List C'");

    const groups = Array.from(document.querySelectorAll('[data-testid^="local-group-"]')).map((g) => (g as HTMLElement).dataset.testid);
    expect(groups[groups.length - 1]).toBe('local-group-legacy-6');
  });

  it('wri rows', async () => {
    const tcl = group('tcl_year', [
      row({ key: 'content:h1', date: '2025-03-01', date_kind: 'manifest_updatetime', copies: [ST1.id], wri: { latest: true, listed_at: '2026-10-12T00:00:00Z' } }),
      row({ key: 'content:h2', date: '2024-03-01', date_kind: 'manifest_updatetime', wri: { latest: false, listed_at: '2026-08-01T00:00:00Z' } }),
    ]);
    await mount(payload([ST1], tcl));
    const latest = screen.getByTestId('local-wri-tcl_year-0');
    expect(latest.textContent).toContain("At WRI — latest (WRI's list read 2026-10-12)");
    const listed = screen.getByTestId('local-wri-tcl_year-1');
    expect(listed.textContent).toContain('Listed by WRI on 2026-08-01. It may have been removed since.');
    expect(latest.querySelector('input')).toBeNull();
    expect(listed.querySelector('input')).toBeNull();
    expect(within(screen.getByTestId('local-version-tcl_year-0')).getByText('Latest at WRI')).toBeTruthy();
    expect(within(screen.getByTestId('local-version-tcl_year-1')).queryByText('Latest at WRI')).toBeNull();
  });

  it('current not listed', async () => {
    await mount(payload([ST1], group('tcl_year', [row({ key: 'content:h1', date: '2025-03-01', date_kind: 'manifest_updatetime', copies: [ST1.id] })], { current_listed: false })));
    expect(screen.getByTestId('local-current-unlisted-tcl_year').textContent).toContain(
      'The version new runs read is not among the versions below.');
    expect(screen.queryByTestId('local-current-unlisted-int_dist')).toBeNull();
  });

  it('current not listed on a configured dataset with no copies and no Lists (e.g. S3-backed)', async () => {
    await mount(payload([], group('tcl_year', [], { current_listed: false })));
    expect(screen.getByTestId('local-current-unlisted-tcl_year')).toBeTruthy();
  });

  it('current not listed and no versions shows ONE notice, not also the empty notice', async () => {
    await mount(payload([], group('tcl_year', [], { current_listed: false })));
    expect(screen.getByTestId('local-current-unlisted-tcl_year')).toBeTruthy();
    expect(screen.queryByTestId('local-empty-tcl_year')).toBeNull();
  });

  it('an unset dataset with no versions shows only the empty notice', async () => {
    await mount(payload([], group('tcl_year', [], { current_listed: false, configured: false })));
    expect(screen.getByTestId('local-empty-tcl_year')).toBeTruthy();
  });

  it('an unknown configured state (null) does not claim the current version is unlisted', async () => {
    await mount(payload([], group('tcl_year', [], { current_listed: false, configured: null })));
    expect(screen.queryByTestId('local-current-unlisted-tcl_year')).toBeNull();
  });

  it('an unset dataset stays quiet even when current_listed is false', async () => {
    await mount(payload([], group('tcl_year', [], { current_listed: false, configured: false })));
    expect(screen.queryByTestId('local-current-unlisted-tcl_year')).toBeNull();
  });

  it('lists overflow and show all', async () => {
    const many = group('tcl_year', [
      row({ key: 'content:h1', date: '2025-03-01', date_kind: 'manifest_updatetime', lists: [LA, LB, LC, LD], copies: [ST1.id] }),
    ]);
    await mount(payload([ST1, ST2], many));
    const line = screen.getByTestId('local-lists-tcl_year-0');
    expect(line.textContent).toContain("Run on this version: 'List A', 'List B', 'List C' and 1 more");
    const toggle = screen.getByTestId('local-lists-toggle-tcl_year-0');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toBe('Show all 4 Lists');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.textContent).toBe('Show fewer');
    expect(line.textContent).toContain("'List D'");
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toBeTruthy();
  });

  it('date words', async () => {
    const copied = entry({
      id: 'shared:tcl_drivers:c', dataset: 'tcl_drivers', kind: 'shared', size_bytes: 10, version_key: 'k:copied',
    });
    const none = entry({
      id: 'shared:jrc_area:n', dataset: 'jrc_area', kind: 'shared', size_bytes: 10, version_key: 'k:none',
    });
    const p = payload([copied, none, ST2], V_TCL);
    p.datasets = p.datasets.map((d) => {
      if (d.cfg_key === 'tcl_drivers') return group('tcl_drivers', [row({ key: 'k:copied', date: '2024-08-02T00:00:00Z', date_kind: 'copied', copies: [copied.id] })]);
      if (d.cfg_key === 'jrc_area') return group('jrc_area', [row({ key: 'k:none', copies: [none.id] })]);
      return d;
    });
    await mount(p);
    expect(document.getElementById('vh-tcl_drivers-0-date')?.textContent).toBe('Copied 2024-08-02');
    expect(document.getElementById('vh-jrc_area-0-date')?.textContent).toBe('Date not recorded');
    expect(document.getElementById('vh-int_dist-0-date')?.textContent).toBe('First saved 2026-10-02');
  });

  it('lists elsewhere', async () => {
    const ST4 = entry({
      id: 'shared:tcl_year:st4', dataset: 'tcl_year', kind: 'shared', size_bytes: giB(3), version_key: 'store:st4',
      version_date: '2024-03-01', date_source: 'registry', users: [LG, LH],
    });
    const rewrite = group('tcl_year', [
      row({ key: 'content:h0', date: '2024-03-01', date_kind: 'manifest_updatetime', lists: [LG], copies: [] }),
      row({ key: 'store:st4', date: '2024-03-01', date_kind: 'manifest_updatetime', lists: [], copies: [ST4.id] }),
    ]);
    await mount(payload([ST4, ST2], rewrite));
    const line = screen.getByTestId('local-lists-tcl_year-1').textContent ?? '';
    expect(line).toContain("Its copies were read by Lists shown under another version: 'List G', 'List H'");
    expect(line).not.toContain('No List is recorded');
  });

  it('checkbox names are dataset, date and kind', async () => {
    await mount(payload([ST1, D0, ST2], V_TCL));
    const box = screen.getByRole('checkbox', { name: 'Tree-cover loss year 2025-03-01 Saved automatically' });
    expect(box).toBe(screen.getByTestId(`local-check-${ST1.id}`));
    expect(nameOf(box as HTMLElement)).not.toMatch(/In use|Latest|Run on/);
    expect(screen.getByRole('checkbox', { name: 'Tree-cover loss year 2024-03-01 Full download' })).toBe(
      screen.getByTestId(`local-check-${D0.id}`),
    );
  });

  it('two shared copies show their first saved day', async () => {
    const ST3 = entry({
      id: 'shared:tcl_year:st3', dataset: 'tcl_year', kind: 'shared', size_bytes: giB(0.5), version_key: 'content:h1',
      version_date: '2025-03-01', date_source: 'registry', first_cached: '2026-10-13T09:00:00Z', users: [LF],
    });
    const upd = group('tcl_year', [
      row({ key: 'content:h1', date: '2025-03-01', date_kind: 'manifest_updatetime', current: true, lists: [LA, LF], copies: [ST1.id, ST3.id] }),
    ]);
    await mount(payload([ST1, ST3, ST2], upd));
    const n1 = nameOf(screen.getByTestId(`local-check-${ST1.id}`));
    const n3 = nameOf(screen.getByTestId(`local-check-${ST3.id}`));
    expect(n1).toBe('Tree-cover loss year 2025-03-01 Saved automatically First saved 2026-10-12');
    expect(n3).toBe('Tree-cover loss year 2025-03-01 Saved automatically First saved 2026-10-13');
    expect(n1).not.toBe(n3);
  });
});
