// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import i18n from './i18n';

type NsKey = [ns: 'common' | 'map' | 'lists' | 'alerts', key: string];

const WAVE5_KEYS: NsKey[] = [
  ['common', 'info.post2020Sbtn.title'],
  ['common', 'info.post2020Jrc.title'],
  ['common', 'info.driversGroup.title'],
  ['common', 'info.alertsColumns.title'],
  ['common', 'info.alertsDateRange.title'],
  ['common', 'info.lossYears.title'],
  ['common', 'info.loadOrderVsId.title'],
  ['common', 'table.colLocationName'],
  ['common', 'table.colSizeHa'],
  ['common', 'table.colDominantDriver'],
  ['common', 'table.allLocations'],
  ['common', 'table.pageOfPages'],
  ['common', 'alertsHeaders.disturbanceCaption'],
  ['common', 'alertsHeaders.naturalForestSbtn'],
  ['common', 'alertsHeaders.jrcForest'],
  ['common', 'alertsHeaders.allAlerts'],
  ['common', 'settings.configured'],
  ['common', 'lossYears.filterLabel'],
  ['map', 'layer.pixelJrc'],
  ['map', 'layer.pixelSbtn'],
  ['map', 'layer.pixelAlerts'],
  ['map', 'layer.pixelTcl'],
  ['map', 'layer.parcels'],
  ['map', 'layer.selection'],
  ['map', 'selector.satellite'],
  ['map', 'selector.tileBudget'],
  ['map', 'chip.alertDates'],
  ['map', 'chip.alertDatesAny'],
  ['lists', 'table.colName'],
  ['lists', 'table.colLocations'],
  ['lists', 'table.colCommodity'],
  ['lists', 'table.colLastProcessed'],
  ['lists', 'table.colCreated'],
  ['lists', 'drawer.totalArea'],
  ['lists', 'drawer.nameLabel'],
  ['lists', 'drawer.notesLabel'],
  ['lists', 'drawer.saving'],
  ['lists', 'drawer.save'],
  ['lists', 'drawer.noneDetected'],
  ['lists', 'drawer.alertsWindow'],
  ['lists', 'drawer.driverGroup.temporary'],
  ['lists', 'drawer.driverGroup.deforestation'],
  ['alerts', 'results.postTab'],
  ['alerts', 'results.locationsCount'],
  ['alerts', 'results.commodityLabel'],
  ['alerts', 'results.analysisUpdated'],
  ['alerts', 'chip.alertsPrefix'],
  ['alerts', 'chip.customSuffix'],

  // --- UI-chrome + InfoChip bodies ---
  ['common', 'info.post2020Sbtn.body_0'],
  ['common', 'info.post2020Sbtn.body_1'],
  ['common', 'info.post2020Jrc.body_0'],
  ['common', 'info.post2020Jrc.body_1'],
  ['common', 'info.driversGroup.body_0'],
  ['common', 'info.driversGroup.body_1'],
  ['common', 'info.dominantDriver.body_0'],
  ['common', 'info.alertsColumns.body_0'],
  ['common', 'info.alertsDateRange.body_0'],
  ['common', 'info.alertsDateRange.body_1'],
  ['common', 'info.pctOfLocation.body_0'],
  ['common', 'info.lossYears.body_0'],
  ['common', 'info.loadOrderVsId.body_0'],
  ['alerts', 'chip.startDate'],
  ['alerts', 'chip.endDate'],
  ['alerts', 'window.dataEndCaption'],
  ['alerts', 'window.unconfirmedEndCaption'],
  ['alerts', 'window.customEndCaption'],
  ['alerts', 'window.dateRangeControl'],
  ['map', 'chip.startDate'],
  ['map', 'chip.endDate'],
  ['lists', 'upload.plotsAnalysed'],
];

const IDENTICAL_OK = new Set<string>();

describe('MT differs from EN', () => {
  it.each(['es', 'pt', 'fr', 'id'] as const)('key values differ from EN for %s (except curated identicals)', (lng) => {
    for (const [ns, key] of WAVE5_KEYS) {
      if (IDENTICAL_OK.has(`${ns}:${key}`)) continue;
      expect(i18n.t(key, { ns, lng })).not.toBe(i18n.t(key, { ns, lng: 'en' }));
    }
  });
});

describe('interpolation and protected-token guards', () => {
  it.each(['es', 'pt', 'fr', 'id'] as const)('preserves interpolation placeholders in %s', (lng) => {
    for (const key of ['dataEndCaption', 'unconfirmedEndCaption', 'customEndCaption']) {
      expect(i18n.t(`window.${key}`, { ns: 'alerts', lng })).toContain('{{floor}}');
      expect(i18n.t(`window.${key}`, { ns: 'alerts', lng })).toContain('{{stamp}}');
    }
    expect(i18n.t('upload.plotsAnalysed', { ns: 'lists', lng })).toContain('{{done}}');
    expect(i18n.t('upload.plotsAnalysed', { ns: 'lists', lng })).toContain('{{total}}');
  });

  it.each(['es', 'pt', 'fr', 'id'] as const)('preserves protected SBTN/JRC tokens in body copy for %s', (lng) => {
    expect(i18n.t('info.post2020Sbtn.body_0', { ns: 'common', lng })).toContain('SBTN');
    expect(i18n.t('info.post2020Jrc.body_0', { ns: 'common', lng })).toContain('JRC');
  });

  it('value-locks plots-analysed interpolation in en and preserves numbers in MT', () => {
    expect(i18n.t('upload.plotsAnalysed', { ns: 'lists', done: 3, total: 10, lng: 'en' })).toBe('3 / 10 plots analyzed');

    for (const lng of ['es', 'pt', 'fr', 'id'] as const) {
      const resolved = i18n.t('upload.plotsAnalysed', { ns: 'lists', done: 3, total: 10, lng });
      expect(resolved).toContain('3');
      expect(resolved).toContain('10');
    }
  });
});

describe('held-out value guard', () => {
  const heldOutValues = [
    'Permanent agriculture',
    'Logging',
    'Other natural disturbances',
    'Mixed',
    'coffee',
    'Soy',
    'Highest confidence',
    'High confidence',
  ];

  const enValues = WAVE5_KEYS.map(([ns, key]) => i18n.t(key, { ns, lng: 'en' }));

  it('does not introduce held-out data values into catalog keys', () => {
    for (const value of heldOutValues) {
      expect(enValues).not.toContain(value);
    }
  });
});
