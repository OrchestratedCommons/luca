// SPDX-License-Identifier: Apache-2.0
// The EF-only report group and the one shared map-mount predicate.
import { describe, it, expect } from 'vitest';
import { availableReportGroups, isEfOnlyReport } from './pdfReportChoice';
import { drawerMapMounted } from '../components/LocationDetailDrawer.mapGroup';

const base = { pdfInScope: true, hasEf: true, efLookbackMeta: {}, efYears: [{}] };

describe('availableReportGroups: efReportOnly', () => {
  it('offers EF alone, with or without post2020 in scope', () => {
    expect(availableReportGroups({ ...base, efReportOnly: true })).toEqual(['ef']);
    expect(availableReportGroups({ ...base, pdfInScope: false, efReportOnly: true })).toEqual(['ef']);
  });
  it('without the EF meta or years it is not an EF-only report', () => {
    expect(availableReportGroups({ ...base, efLookbackMeta: null, efReportOnly: true })).not.toEqual(['ef']);
    expect(availableReportGroups({ ...base, efYears: [], efReportOnly: true })).not.toEqual(['ef']);
  });
  it('is unchanged when not requested', () => {
    expect(availableReportGroups(base)).toEqual(['post2020_alerts', 'ef']);
    expect(availableReportGroups({ ...base, pdfInScope: false })).toEqual([]);
    expect(isEfOnlyReport(['ef'])).toBe(true);
    expect(isEfOnlyReport(['post2020_alerts', 'ef'])).toBe(false);
    expect(isEfOnlyReport(['post2020_alerts'])).toBe(false);
  });
});

describe('drawerMapMounted', () => {
  const t = (o: object) => drawerMapMounted({ post2020Measured: false, hasGeometry: true, shownGroup: 'ef', efMeasured: false, ...o });
  it('post2020 measured: mounted whatever the group', () => {
    expect(t({ post2020Measured: true, shownGroup: 'post2020_alerts' })).toBe(true);
    expect(t({ post2020Measured: true })).toBe(true);
  });
  it('post2020 not measured: only the EF group with EF measured', () => {
    expect(t({ efMeasured: true })).toBe(true);
    expect(t({ efMeasured: true, shownGroup: 'post2020_alerts' })).toBe(false);
    expect(t({})).toBe(false);
  });
  it('never without geometry', () => {
    expect(t({ post2020Measured: true, hasGeometry: false })).toBe(false);
  });
});
