// SPDX-License-Identifier: Apache-2.0
//
// The emissions factor section of the report data: out-of-scope draws no page; measured is one row per processed
// year, the newest marked, a yield-needed row shown with the EF tab's text and never a number.

import { describe, it, expect } from 'vitest';
import { assemblePdfDataSections, type PdfReportLabels } from './pdfReportData';
import type { EfRow } from '../types/results';

const labels = {
  detailsHeading: 'Details', totalAreaLabel: 'Area', nameLabel: 'Name', notesLabel: 'Notes', lossHeading: 'Loss',
  gridColBasemap: 'Basemap', gridColAllYears: 'All', sbtnRowLabel: 'SBTN', jrcRowLabel: 'JRC', driversHeading: 'Drivers',
  driversEmpty: 'none', driversCaption: 'caption', alertsHeading: 'Alerts', alertsWindowLabel: 'Window',
  alertsNoneDetected: 'None', alertsRowLabels: { sbtn: 'a', jrc: 'b', all: 'c' },
  driverGroupTitles: { temporary: 't', deforestation: 'd' }, driverLabelMap: {}, legendValueSuffix: 'of total',
  efHeading: 'Emissions factors', efCommodityLabel: 'Commodity', efAreaLabel: 'Area (ha)', efYieldLabel: 'Yield (kg/ha)',
  efProductionLabel: 'Production (t)', efYearColumn: 'Reporting year', efTotalColumn: 'Total',
  efLatestYear: (y: number) => `${y} (latest)`, efYieldNeeded: 'Yield needed', efErrorText: 'Error', efOutsideCoverage: 'Outside tree cover loss coverage', efMethodNote: 'Method.',
} as PdfReportLabels;

const row = (over: Partial<EfRow>): EfRow => ({
  location_id: 1, name: 'Parcel', load_order: 0, commodity: 'Cocoa', commodity_code: 'COCO', status: 'ok', error: null,
  total_area_ha: 100, yield_kg_ha: 1500, production_mg: 150, outside_tcl_coverage: false,
  ef: { total: 3.51184, co2: 3.0433, ch4: 0.4446, n2o: 0.0239 }, ...over,
});

describe('assemblePdfDataSections ef', () => {
  const detail = { location_id: 1, name: 'Parcel' };

  it('no ef input, or a list without the analysis, is out-of-scope (no page)', () => {
    expect(assemblePdfDataSections(detail, labels).ef?.payload).toEqual({ kind: 'out-of-scope' });
    expect(assemblePdfDataSections(detail, labels, undefined, { inScope: false, years: [{ year: 2025, row: row({}) }] })
      .ef?.payload).toEqual({ kind: 'out-of-scope' });
  });

  it('measured: one row per processed year, the newest marked, numbers to four decimals', () => {
    const ef = assemblePdfDataSections(detail, labels, undefined, {
      inScope: true,
      years: [{ year: 2025, row: row({}) }, { year: 2024, row: row({ ef: { total: 0, co2: 0, ch4: 0, n2o: 0 } }) }],
    }).ef!;
    expect(ef.placeLine).toBe('Parcel · Commodity: Cocoa');
    expect(ef.quantityLine).toContain('Area (ha): 100.00');
    expect(ef.payload).toEqual({
      kind: 'measured',
      rows: [
        { yearText: '2025 (latest)', cells: ['3.5118', '3.0433', '0.4446', '0.0239'], stateText: null, warning: null },
        { yearText: '2024', cells: ['0.0000', '0.0000', '0.0000', '0.0000'], stateText: null, warning: null },
      ],
    });
  });

  it('a yield-needed year carries the tab text and no number', () => {
    const ef = assemblePdfDataSections(detail, labels, undefined, {
      inScope: true,
      years: [{ year: 2025, row: row({ status: 'yield_needed', ef: null, yield_kg_ha: null, production_mg: null }) }],
    }).ef!;
    expect(ef.payload).toEqual({ kind: 'measured', rows: [{ yearText: '2025 (latest)', cells: [], stateText: 'Yield needed', warning: null }] });
    expect(ef.quantityLine).toBe('Area (ha): 100.00');
  });

  it('a flagged row carries the outside-coverage warning and an unflagged row does not', () => {
    const ef = assemblePdfDataSections(detail, labels, undefined, {
      inScope: true,
      years: [
        { year: 2025, row: row({ outside_tcl_coverage: true }) },
        { year: 2024, row: row({ outside_tcl_coverage: false }) },
      ],
    }).ef!;
    const rows = (ef.payload as { rows: { warning: string | null }[] }).rows;
    expect(rows.map((r) => r.warning)).toEqual(['Outside tree cover loss coverage', null]);
  });

  it('the place line shows the name the details section uses, not the EF row name', () => {
    const ef = assemblePdfDataSections({ location_id: 1, name: 'Renamed' }, labels, undefined, {
      inScope: true,
      years: [{ year: 2025, row: row({ name: 'Old name' }) }],
    }).ef!;
    expect(ef.placeLine).toBe('Renamed · Commodity: Cocoa');
  });
});
