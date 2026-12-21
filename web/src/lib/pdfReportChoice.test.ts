// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { availableReportGroups, reportChoices, reportFilename, reportGroupsFor } from './pdfReportChoice';

const META = { years: [2001, 2002], window_years: 2 };
const YEARS = [{ year: 2002 }];
const base = { pdfInScope: true, hasEf: true, efLookbackMeta: META, efYears: YEARS };

describe('availableReportGroups', () => {
  it('Post alone without EF, EF needs the analysis, the map meta and fetched years', () => {
    expect(availableReportGroups({ ...base, hasEf: false })).toEqual(['post2020_alerts']);
    expect(availableReportGroups({ ...base, efLookbackMeta: null })).toEqual(['post2020_alerts']);
    expect(availableReportGroups({ ...base, efYears: [] })).toEqual(['post2020_alerts']);
    expect(availableReportGroups({ ...base, efYears: null })).toEqual(['post2020_alerts']);
    expect(availableReportGroups(base)).toEqual(['post2020_alerts', 'ef']);
  });
  it('nothing when Post-2020 is out of scope (no EF-only report)', () => {
    expect(availableReportGroups({ ...base, pdfInScope: false })).toEqual([]);
  });
});

describe('choices, groups and filenames', () => {
  it('one group offers no menu; two offer integrated first', () => {
    expect(reportChoices(['post2020_alerts'])).toEqual([]);
    expect(reportChoices(['post2020_alerts', 'ef'])).toEqual(['integrated', 'post2020_alerts', 'ef']);
  });
  it('a choice maps to its groups in report order', () => {
    const av = ['post2020_alerts', 'ef'] as const;
    expect(reportGroupsFor('integrated', av)).toEqual(['post2020_alerts', 'ef']);
    expect(reportGroupsFor('ef', av)).toEqual(['ef']);
    expect(reportGroupsFor('post2020_alerts', av)).toEqual(['post2020_alerts']);
  });
  it('the file names', () => {
    expect(reportFilename('integrated', 7)).toBe('location-7-report.pdf');
    expect(reportFilename('post2020_alerts', 7)).toBe('location-7-post2020-alerts-report.pdf');
    expect(reportFilename('ef', 7)).toBe('location-7-ef-report.pdf');
  });
});
