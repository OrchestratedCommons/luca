// SPDX-License-Identifier: Apache-2.0
//
// Fixtures and helpers shared by the SettingsLocalData.*.test.tsx files: the seven-row fixture (A..G), the entry
// builder, the grouped-datasets composer and the mount helper.

import { vi } from 'vitest';
import { render, screen } from '@testing-library/react';

import SettingsLocalData from './SettingsLocalData';
import type { LocalDataEntry as BaseEntry } from '../types/results';
import type { VersionedLocalDataEntry as LocalDataEntry, VersionedLocalDataResponse as LocalDataResponse, DatasetVersions } from '../types/versionHome';
import { getLocalData } from '../api/endpoints';

export const GIB = 1024 ** 3;
export const MIB = 1024 ** 2;
export const KIB = 1024;

export const giB = (n: number) => Math.round(n * GIB);

export const entry = (e: Partial<LocalDataEntry> & Pick<BaseEntry, 'id' | 'dataset' | 'kind' | 'size_bytes'>): LocalDataEntry => ({
  identity: e.id,
  version_key: `store:${e.id}`,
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

// A shared tcl_year 2025-03-01 12.3 GiB current
export const A = entry({ id: 'shared:tcl_year:i1', dataset: 'tcl_year', kind: 'shared', size_bytes: giB(12.3), version_date: '2025-03-01', date_source: 'registry', current: true, path: '/zstore/tcl_year/i1' });
// B shared int_dist first_cached 2026-10-02T12:00:00Z 2.3 GiB in_use
export const B = entry({ id: 'shared:int_dist:i1', dataset: 'int_dist', kind: 'shared', size_bytes: giB(2.3), date_source: 'first_cached', first_cached: '2026-10-02T12:00:00+00:00', in_use: true, deletable: false, refusal: 'in_use', path: '/zstore/int_dist/i1' });
// C shared pixel_area date unknown 850 MiB
export const C = entry({ id: 'shared:pixel_area:i1', dataset: 'pixel_area', kind: 'shared', size_bytes: 850 * MIB, path: '/zstore/pixel_area/i1' });
// D shared jrc_area 2024-06-30 512 KiB
export const D = entry({ id: 'shared:jrc_area:i1', dataset: 'jrc_area', kind: 'shared', size_bytes: 512 * KIB, version_date: '2024-06-30', date_source: 'registry', path: '/zstore/jrc_area/i1' });
// E download tcl_drivers 2025-01-15 96.1 GiB current (the dataset reads it) — selected_source
export const E = entry({ id: 'edition:tcl_drivers:vd', dataset: 'tcl_drivers', kind: 'download', size_bytes: giB(96.1), version_date: '2025-01-15', date_source: 'registry', current: true, deletable: false, refusal: 'selected_source', path: '/data/downloads/tcl_drivers_copy' });
// F manual tcl_year 2023-12-01 20 GiB outside the app roots
export const F = entry({ id: 'edition:tcl_year:vm', dataset: 'tcl_year', kind: 'manual', size_bytes: giB(20), version_date: '2023-12-01', date_source: 'registry', deletable: false, refusal: 'outside_app_roots', path: 'D:\\gfw\\tcl_year' });
// G download sbtn_area 2024-11-20 40 GiB
export const G = entry({ id: 'edition:sbtn_area:vd', dataset: 'sbtn_area', kind: 'download', size_bytes: giB(40), version_date: '2024-11-20', date_source: 'registry', path: '/data/downloads/sbtn_area_copy' });

export const ALL = [A, B, C, D, E, F, G];
const CARD_ORDER = ['pixel_area', 'sbtn_area', 'jrc_area', 'int_dist', 'tcl_drivers', 'tcl_year'];

// The grouped view reads the route's `datasets`; a test payload composes them from its entries, one version per
// entry (its own `version_key`), in the card order, with the entry's own date.
export const groupsOf = (entries: LocalDataEntry[]): DatasetVersions[] =>
  CARD_ORDER.map((cfg_key) => ({
    cfg_key,
    map_layer: null,
    configured: true,
    current_listed: true,
    lists_unrecorded: [],
    versions: entries.filter((e) => e.dataset === cfg_key).map((e) => ({
      key: e.version_key,
      date: e.version_date ?? e.first_cached,
      date_kind: e.version_date ? ('manifest_updatetime' as const) : e.first_cached ? ('first_cached' as const) : null,
      current: e.current,
      wri: null,
      lists: [],
      copies: [e.id],
    })),
  }));

export const FIXTURE: LocalDataResponse = {
  lists_state: 'ok',
  datasets: groupsOf(ALL),
  entries: ALL,
  cache_used_bytes: A.size_bytes! + B.size_bytes! + C.size_bytes! + D.size_bytes!,
  other_bytes: E.size_bytes! + F.size_bytes! + G.size_bytes!,
  over_limit: false,
  max_gb: 50,
  max_gb_source: 'default',
};

export const withEntries = (entries: LocalDataEntry[]): LocalDataResponse => ({
  ...FIXTURE,
  entries,
  datasets: groupsOf(entries),
  cache_used_bytes: entries.filter((e) => e.kind === 'shared').reduce((s, e) => s + (e.size_bytes ?? 0), 0),
  other_bytes: entries.filter((e) => e.kind !== 'shared').reduce((s, e) => s + (e.size_bytes ?? 0), 0),
});

export async function mount(fixture: LocalDataResponse = FIXTURE) {
  vi.mocked(getLocalData).mockResolvedValue(fixture as never);
  render(<SettingsLocalData />);
  await screen.findByTestId('local-data-table');
}
