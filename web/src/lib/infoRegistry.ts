// SPDX-License-Identifier: Apache-2.0

// Single source of truth for ⓘ popover copy.
//
// The registry carries the i18n KEY, never English. The English text lives
// once, in `src/locales/en/common.json`; `InfoChip` (useTranslation('common'))
// resolves `titleKey` there. Re-introducing a `title: '<English>'` field would
// fork the catalog into a second, drifting source — guarded by
// `src/test/i18nRegistrySingleSource.test.ts`.

import { DRIVER_KEYS } from './drivers';

export interface InfoEntry {
  /** Key in the `common` namespace — the ns is fixed by InfoChip's useTranslation('common'). */
  titleKey: string;
  /** Keys of the popover paragraphs in the common namespace (the text lives only in the locale catalogs). */
  bodyKeys: string[];
}

/** One info-chip per driver category, derived from the enum — never hand-listed. */
export type DriverInfoKey = `driver_${(typeof DRIVER_KEYS)[number]}`;

export type InfoKey =
  | DriverInfoKey
  | 'post2020_sbtn'
  | 'post2020_jrc'
  | 'drivers_group'
  | 'dominant_driver'
  | 'alerts_columns'
  | 'alerts_date_range'
  | 'pct_of_location'
  | 'loss_years'
  | 'load_order_vs_id'
  | 'ef_commodity'
  | 'ef_total'
  | 'map_config_storage'
  | 'aggregate_excluded';

// Driver copy lives ONLY in the locale catalog (`drivers.<key>.{label,description}`),
// so these entries carry no inline English — InfoChip resolves them via lib/driverDisplay.ts,
// which adds the /api/meta non-display fallback a bare t() cannot. `titleKey` still
// NAMES the catalog key that copy comes from, so these entries satisfy the registry
// contract like every other one and their keys are covered across all five locales.
const DRIVER_INFO_ENTRIES = Object.fromEntries(
  DRIVER_KEYS.map((key) => [
    `driver_${key}`,
    { titleKey: `drivers.${key}.label`, bodyKeys: [] as string[] },
  ]),
) as Record<DriverInfoKey, InfoEntry>;

export const INFO_REGISTRY: Readonly<Record<InfoKey, InfoEntry>> = Object.freeze({
  ...DRIVER_INFO_ENTRIES,
  post2020_sbtn: {
    titleKey: 'info.post2020Sbtn.title',
    bodyKeys: ['info.post2020Sbtn.body_0', 'info.post2020Sbtn.body_1'],
  },
  post2020_jrc: {
    titleKey: 'info.post2020Jrc.title',
    bodyKeys: ['info.post2020Jrc.body_0', 'info.post2020Jrc.body_1'],
  },
  drivers_group: {
    titleKey: 'info.driversGroup.title',
    bodyKeys: ['info.driversGroup.body_0', 'info.driversGroup.body_1'],
  },
  dominant_driver: {
    // `common`-namespace key despite the non-`info.` prefix — the ns comes from
    // the consumer, not the key text.
    titleKey: 'table.colDominantDriver',
    bodyKeys: ['info.dominantDriver.body_0'],
  },
  alerts_columns: {
    titleKey: 'info.alertsColumns.title',
    bodyKeys: ['info.alertsColumns.body_0'],
  },
  alerts_date_range: {
    titleKey: 'info.alertsDateRange.title',
    bodyKeys: ['info.alertsDateRange.body_0', 'info.alertsDateRange.body_1'],
  },
  pct_of_location: {
    // Also a `common` key with a non-`info.` prefix — see the note on `dominant_driver`.
    titleKey: 'format.pctOfLocation',
    bodyKeys: ['info.pctOfLocation.body_0'],
  },
  loss_years: {
    titleKey: 'info.lossYears.title',
    bodyKeys: ['info.lossYears.body_0'],
  },
  load_order_vs_id: {
    titleKey: 'info.loadOrderVsId.title',
    bodyKeys: ['info.loadOrderVsId.body_0'],
  },
  ef_commodity: {
    // New `common` title key: the Commodity header key (table.colCommodity) lives in the
    // `lists` namespace, which InfoChip cannot resolve.
    titleKey: 'info.efCommodity.title',
    bodyKeys: ['info.efCommodity.body_0'],
  },
  ef_total: {
    titleKey: 'ef.col.total',
    bodyKeys: ['info.efTotal.body_0'],
  },
  aggregate_excluded: {
    // Beside each "All locations" total that leaves out locations with errors; InfoChip interpolates
    // {{n}} (locations in the totals), {{m}} (all locations) and {{k}} (locations with errors).
    titleKey: 'info.aggregateExcluded.title',
    bodyKeys: ['info.aggregateExcluded.body_0'],
  },
  map_config_storage: {
    titleKey: 'info.mapConfigStorage.title',
    bodyKeys: ['info.mapConfigStorage.body_0', 'info.mapConfigStorage.body_1', 'info.mapConfigStorage.body_2'],
  },
});
