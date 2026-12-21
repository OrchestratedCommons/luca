// SPDX-License-Identifier: Apache-2.0
//
// The i18n → parameter bridge for the per-location PDF report.
//
// `pdfReportData.ts` is deliberately i18n-free: every string the screen already uses is an
// explicit parameter, never looked up. This module is the ONE place that resolves those parameters
// from the live catalogs.
//
// `legendValueSuffix` is the single shared "of total area" suffix (`drawer.legendValueSuffix`), read by BOTH the
// on-screen legend (`LocationDetailDrawer.tsx`) and the PDF labels — one key, two readers, so screen and PDF
// cannot drift, and both follow the user's language.

import type { PdfReportLabels } from './pdfReportData';
import { driverLabelMap, type Translate } from './driverDisplay';

/** The method paragraphs of the EF tab's "How these factors are calculated" drawer, in its order. */
const EF_METHOD_NOTE_KEYS = ['deforestation', 'scope', 'gross', 'weights', 'production', 'gases', 'rounding', 'perLocation'] as const;

/** The shared "…of total area" suffix in the current language. One key, two readers (screen + PDF). */
export const legendValueSuffix = (t: Translate): string => t('drawer.legendValueSuffix');

/**
 * Build the full PDF label parameter set from the live catalogs.
 *
 * `t` is the drawer's `useTranslation('lists')` function — which can still reach the `common`
 * namespace via the `{ ns: 'common' }` option (the drivers heading lives in `common.info`, used on
 * screen in `LocationDetailDrawer.tsx`). `driverLabels` is the API-supplied `useDriverLabels()`
 * map; `driverLabelMap` (same helper the drawer uses) is reused, not recomputed.
 */
export function buildPdfReportLabels(
  t: Translate,
  driverLabels: Record<string, string>,
): PdfReportLabels {
  return {
    detailsHeading: t('drawer.title'),
    totalAreaLabel: t('drawer.totalArea'),
    nameLabel: t('drawer.nameLabel'),
    notesLabel: t('drawer.notesLabel'),
    lossHeading: t('drawer.lossTitle'),
    gridColBasemap: t('drawer.gridColBasemap'),
    gridColAllYears: t('drawer.gridColAllYears'),
    sbtnRowLabel: t('drawer.sbtnLossInHa'),
    jrcRowLabel: t('drawer.jrcLossInHa'),
    driversHeading: t('info.driversGroup.title', { ns: 'common' }),
    driversEmpty: t('drawer.driversEmpty'),
    driversCaption: t('drawer.driversIndicativeCaption'),
    // The alerts section labels. Every key already exists;
    // no new locale keys are introduced.
    alertsHeading: t('drawer.alertsTitle'),
    alertsWindowLabel: t('drawer.alertsWindow'),
    alertsNoneDetected: t('drawer.noneDetected'),
    alertsRowLabels: {
      sbtn: t('alertsHeaders.naturalForestSbtn', { ns: 'common' }),
      jrc: t('alertsHeaders.jrcForest', { ns: 'common' }),
      all: t('alertsHeaders.allAlerts', { ns: 'common' }),
    },
    driverGroupTitles: {
      temporary: t('drawer.driverGroup.temporary'),
      deforestation: t('drawer.driverGroup.deforestation'),
    },
    driverLabelMap: driverLabelMap(t, driverLabels),
    legendValueSuffix: legendValueSuffix(t),
    // The emissions factor page reads the EF tab's own keys, so screen and PDF cannot drift.
    efHeading: t('upload.ef.checkbox'),
    efCommodityLabel: t('table.colCommodity'),
    efAreaLabel: t('ef.col.area', { ns: 'common' }),
    efYieldLabel: t('ef.col.yield', { ns: 'common' }),
    efProductionLabel: t('ef.col.production', { ns: 'common' }),
    efYearColumn: t('ef.year.label', { ns: 'common' }),
    efTotalColumn: t('ef.col.total', { ns: 'common' }),
    efLatestYear: (year: number) => t('ef.year.latest', { ns: 'common', year }),
    efYieldNeeded: t('ef.status.yieldNeeded', { ns: 'common' }),
    efErrorText: t('state.error', { ns: 'common' }),
    efOutsideCoverage: t('ef.outsideCoverage', { ns: 'common' }),
    efMethodNote: `${t('ef.method.lead', { ns: 'common' })}. ${EF_METHOD_NOTE_KEYS.map((k) => t(`ef.method.${k}`, { ns: 'common' })).join(' ')}`,
  };
}
