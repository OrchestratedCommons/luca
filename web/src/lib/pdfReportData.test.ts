// SPDX-License-Identifier: Apache-2.0
//
// Unit suite for the pure data layer of the PDF report. In-isolation tests of the three-state
// discriminator, purity and formatting parity with the screen. No component render, no jsdom DOM
// dependency, no renderer.

import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';
import {
  classifyDrivers,
  classifyAlerts,
  assemblePdfDataSections,
  type AlertsPayload,
  type DriversPayload,
  type PdfAlertsInput,
  type PdfReportDetailInput,
  type PdfReportLabels,
} from './pdfReportData';
import { assembleDriverPie, assembleLossBars } from './lossChart';
import { finiteNumberOrNull, HA, pct, fmtISODate } from './format';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MODULE_PATH = resolve(__dirname, 'pdfReportData.ts');

// ---- purity fixtures --------------------------------------------------------
function moduleSource(): string {
  return readFileSync(MODULE_PATH, 'utf8');
}

// ---- shared label fixture --------------------------------------------------
const baseLabels: PdfReportLabels = {
  detailsHeading: 'Location details',
  totalAreaLabel: 'Total area:',
  nameLabel: 'Name',
  notesLabel: 'Notes',
  lossHeading: 'Post-2020 Forest Loss',
  gridColBasemap: 'Forest Basemap',
  gridColAllYears: 'All years',
  sbtnRowLabel: 'SBTN Loss in ha',
  jrcRowLabel: 'JRC Loss in ha',
  driversHeading: 'Drivers',
  driversEmpty: 'No driver attribution available.',
  driversCaption: 'Indicative breakdown.',
  driverGroupTitles: {
    temporary: 'Drivers of temporary disturbances',
    deforestation: 'Drivers of deforestation',
  },
  driverLabelMap: {
    perm_agric: 'Permanent agriculture',
    hard_commod: 'Hard commodities',
    shift_cult: 'Shifting cultivation',
    logging: 'Logging',
    wildfire: 'Wildfire',
    settle_infra: 'Settlement & infrastructure',
    other_nat: 'Other natural',
  },
  legendValueSuffix: 'of total area',
  alertsHeading: 'Recent Disturbance Alerts',
  alertsWindowLabel: 'Alerts window:',
  alertsNoneDetected: 'None detected',
  alertsRowLabels: {
    sbtn: 'Alerts in Natural Forest (SBTN)',
    jrc: 'Alerts in JRC Forest',
    all: 'All Alerts',
  },
  efHeading: 'Emissions factors (direct land-use change)',
  efCommodityLabel: 'Commodity',
  efAreaLabel: 'Area (ha)',
  efYieldLabel: 'Yield (kg/ha)',
  efProductionLabel: 'Production (t)',
  efYearColumn: 'Reporting year',
  efTotalColumn: 'Total (sum of gases)',
  efLatestYear: (y) => `${y} (latest)`,
  efYieldNeeded: 'Yield needed',
  efErrorText: 'Error',
  efOutsideCoverage: 'Outside coverage',
  efMethodNote: 'Method note.',
};

/** Any 4-state switch on `kind`: the shared consumer used by the positive control. */
function switchOnKind(p: DriversPayload): string {
  switch (p.kind) {
    case 'absent':
      return 'absent';
    case 'stated-empty':
      return `stated-empty:${p.statedEmptyText}`;
    case 'slices':
      return `slices:${p.slices.length}`;
  }
}

describe('classifyDrivers — the discrimination, with a RED witness', () => {
  it('RED witness: absent and all-zero are NOT the same verdict over an identical slice array', () => {
    // The assertion is on the discrimination, not the happy path. Both inputs produce the same
    // `slices = []`. An implementation classifying off the slice array alone
    // (`slices.length === 0 ? stated-empty : slices`) returns the same kind for both, so this
    // inequality fails against that broken version.
    const absent = classifyDrivers(null, [], 'empty');
    const statedEmpty = classifyDrivers({}, [], 'empty');
    expect(absent.kind).not.toBe(statedEmpty.kind);
    expect(absent.kind).toBe('absent');
    expect(statedEmpty.kind).toBe('stated-empty');
  });

  it('returns absent for drivers = null AND undefined, stated-empty for {} and all-zero — all with slices = []', () => {
    // null / undefined → absent; present-but-all-zero (incl. {}) → stated-empty.
    expect(classifyDrivers(null, [], 'empty').kind).toBe('absent');
    expect(classifyDrivers(undefined, [], 'empty').kind).toBe('absent');
    expect(classifyDrivers({}, [], 'empty')).toEqual({ kind: 'stated-empty', statedEmptyText: 'empty' });
    expect(classifyDrivers({ perm_agric: 0, logging: 0 }, [], 'empty')).toEqual({
      kind: 'stated-empty',
      statedEmptyText: 'empty',
    });
  });

  it('returns slices (rendering payload) when some value > 0', () => {
    const slices = [{ key: 'logging', label: 'x', value: 5, pct: 100, color: '#000', path: 'M' }];
    expect(classifyDrivers({ logging: 5 }, slices, 'empty')).toEqual({ kind: 'slices', slices });
  });
});

describe('classifyDrivers — every absence assertion carries a positive control', () => {
  it('absent: drivers = null → no slices key, kind === absent (control: can reach slices)', () => {
    // Same assertion block, same population.
    const absent = classifyDrivers(null, [], 'empty');
    const control = classifyDrivers({ logging: 5 }, [{ key: 'logging', label: 'x', value: 5, pct: 100, color: '#000', path: 'M' }], 'empty');
    expect(absent.kind).toBe('absent');
    expect(!('slices' in absent)).toBe(true);
    // Positive control — proves the classifier CAN reach the non-absent verdicts.
    expect(control.kind).toBe('slices');
    expect(control.kind === 'slices' && control.slices.length > 0).toBe(true);
  });

  it('conflated carrier: assembleDriverPie(null, {}) → [] (control: non-empty for a present value)', () => {
    // The conflated case from lossChart.ts: observed directly, then proven to be a
    // measurement of the input, not a broken call.
    expect(assembleDriverPie(null, {})).toHaveLength(0);
    const control = assembleDriverPie({ logging: 5 }, {});
    expect(control.length).toBeGreaterThan(0);
  });

  it('stated-empty payload has no slices key; the slices payload has one; both flow through the same switch on kind', () => {
    const statedEmpty = classifyDrivers({ logging: 0 }, [], 'empty');
    const slices = [{ key: 'logging', label: 'x', value: 5, pct: 100, color: '#000', path: 'M' }];
    const withSlices = classifyDrivers({ logging: 5 }, slices, 'empty');

    expect('slices' in statedEmpty).toBe(false);
    expect('slices' in withSlices).toBe(true);
    // Both verdicts reach their distinct branches of one shared switch, so the case is
    // split and neither is rendered as the other.
    expect(switchOnKind(statedEmpty)).toBe('stated-empty:empty');
    expect(switchOnKind(withSlices)).toBe('slices:1');
  });
});

describe('module purity, asserted mechanically', () => {
  const FORBIDDEN_IMPORTS = [
    "from 'react'",
    "from 'react-dom'",
    './prefs',
    './i18n',
    './pdfCapture',
    './pdfReport',
    'jspdf',
    'html2canvas',
  ];
  // The module must contain no DOM/environment/state reference. A bare `window` substring would
  // false-positive on the data fields `window_start`/`window_end` and the section field
  // `windowLine`, so the guard checks the actual DOM/window access patterns (`window.` /
  // `document.`), which those fields do not match.
  const FORBIDDEN_REFERENCES = ['window.', 'document.', 'localStorage', 'driversExpanded', 'getDriversExpanded'];

  it('pdfReportData.ts contains no forbidden import or environment/state reference', () => {
    const src = moduleSource();
    for (const token of [...FORBIDDEN_IMPORTS, ...FORBIDDEN_REFERENCES]) {
      expect(src.includes(token)).toBe(false);
    }
  });

  it('positive control: the module DOES carry the spec-mandated wired fields (window_start/windowLine), which are data, not DOM', () => {
    const src = moduleSource();
    // These are the very fields that made the old bare-`window` guard over-broad: they are
    // legitimate pure-data members, NOT DOM/window access — so they must be present.
    expect(src.includes('window_start')).toBe(true);
    expect(src.includes('windowLine')).toBe(true);
  });

  it('positive control: the same patterns DO find the trap carrier in LocationDetailDrawer.tsx', () => {
    const drawerPath = resolve(__dirname, '../components/LocationDetailDrawer.tsx');
    const drawer = readFileSync(drawerPath, 'utf8');
    // The screen carries the drivers-expanded accessor and DOM/react references, so a clean
    // result on the data module is a measurement, not a mis-aimed pattern set. The drawer
    // references the DOM via `window.location.reload()`, not `document`, so `window` is the
    // DOM positive control here.
    expect(drawer.includes('getDriversExpanded')).toBe(true);
    expect(drawer.includes('window')).toBe(true);
    expect(drawer.includes("from 'react'")).toBe(true);
  });
});

describe('assemblePdfDataSections — formatting parity with the screen', () => {
  // A fixture where SBTN is measured across 2021-2025, JRC is `null` on the wire.
  const fixture: PdfReportDetailInput = {
    location_id: 7,
    name: 'Test Location',
    annotation: 'a note',
    total_area_ha: 100,
    loss_by_year_sbtn: { 2021: 10, 2022: 0, 2023: 25, 2024: 5, 2025: 60 },
    loss_by_year_jrc: null,
    drivers: { logging: 5, perm_agric: 3 },
  };

  it('(a) areaLine is empty when total_area_ha is null, else `${HA(x)} ha`', () => {
    const nullArea = assemblePdfDataSections({ ...fixture, total_area_ha: null }, baseLabels);
    expect(nullArea.details.areaLine).toBe('');

    const present = assemblePdfDataSections(fixture, baseLabels);
    expect(present.details.areaLine).toBe(`${(100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ha`);
  });

  it('(b) loss.columns is the full canonical year pool even when the wire omits a zero year', () => {
    // assembleLossBars over the fixture yields the canonical 2021-2025 pool.
    const expectedColumns = [
      baseLabels.gridColBasemap,
      baseLabels.gridColAllYears,
      ...assembleLossBars(fixture.loss_by_year_sbtn, null).map(b => String(b.year)),
    ];
    const sections = assemblePdfDataSections(fixture, baseLabels);
    expect(sections.loss.columns).toEqual(expectedColumns);
    // Canonical pool length: 2 header cols + 5 years.
    expect(sections.loss.columns).toHaveLength(7);
  });

  it('(c) per-series blanking: a null series is blanked in every cell while the other renders — the two rows differ', () => {
    const sections = assemblePdfDataSections(fixture, baseLabels);
    const sbtnRow = sections.loss.rows.find(r => r.label === baseLabels.sbtnRowLabel)!;
    const jrcRow = sections.loss.rows.find(r => r.label === baseLabels.jrcRowLabel)!;

    // JRC is null on the wire → '' in its all-years cell AND every year cell.
    expect(jrcRow.cells.every(c => c === '')).toBe(true);
    // SBTN is measured → non-blank all-years cell, and a real value in at least the non-zero years.
    expect(sbtnRow.cells[0]).not.toBe('');
    expect(sbtnRow.cells.some(c => c !== '')).toBe(true);
    // The two rows are asserted to differ: the positive control that blanking is per-series,
    //   not a blanket blank.
    expect(sbtnRow.cells).not.toEqual(jrcRow.cells);
  });

  it('(d) pct over a zero totalAreaForPct yields —, never a crash or NaN%', () => {
    // total_area_ha = 0 → denominator 0 → pct returns '—'. The values still render, blanked only
    // for non-finite, never for a zero denominator.
    const zeroArea = assemblePdfDataSections({ ...fixture, total_area_ha: 0 }, baseLabels);
    const sbtnRow = zeroArea.loss.rows.find(r => r.label === baseLabels.sbtnRowLabel)!;
    // SBTN 2021=10 → '10.00 (—)' — the share is unknown (—), NOT fabricated.
    expect(sbtnRow.cells[1]).toBe(`${(10).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (—)`);
  });

  it('carries the title fallback and notes mirroring the drawer', () => {
    const named = assemblePdfDataSections(fixture, baseLabels);
    expect(named.details.name).toBe('Test Location');
    expect(named.details.notes).toBe('a note');

    const unnamed = assemblePdfDataSections({ ...fixture, name: null, annotation: null }, baseLabels);
    expect(unnamed.details.name).toBe('Location 7');
    expect(unnamed.details.notes).toBe('');
  });
});

describe('assemblePdfDataSections — legend grouping mirrors the screen', () => {
  it('slices spanning both groups produce both GNW_DRIVER_GROUPS in catalog order with passed titles', () => {
    // logging → temporary; perm_agric → deforestation.
    const sections = assemblePdfDataSections(
      {
        location_id: 1,
        total_area_ha: 100,
        drivers: { logging: 5, perm_agric: 3 },
      },
      baseLabels,
    );
    const sectionsPayload = sections.drivers.payload;
    expect(sectionsPayload.kind).toBe('slices');

    expect(sections.drivers.legendGroups.map(g => g.title)).toEqual([
      baseLabels.driverGroupTitles.temporary,
      baseLabels.driverGroupTitles.deforestation,
    ]);
  });

  it('a group with zero matching slices is OMITTED, not emitted with zero items', () => {
    // Only logging (temporary); deforestation must be omitted.
    const sections = assemblePdfDataSections(
      { location_id: 1, total_area_ha: 100, drivers: { logging: 5 } },
      baseLabels,
    );
    expect(sections.drivers.legendGroups).toHaveLength(1);
    expect(sections.drivers.legendGroups[0].title).toBe(baseLabels.driverGroupTitles.temporary);
    // Positive control: a slice added to the missing group produces two groups, so the omission
    //   is a response to the data, not to the grouping code.
    const withBoth = assemblePdfDataSections(
      { location_id: 1, total_area_ha: 100, drivers: { logging: 5, settle_infra: 2 } },
      baseLabels,
    );
    expect(withBoth.drivers.legendGroups).toHaveLength(2);
  });

  it('legend valueText mirrors drawer :466-468 and grouping follows GNW_DRIVER_GROUPS', () => {
    const sections = assemblePdfDataSections(
      { location_id: 1, total_area_ha: 100, drivers: { logging: 5 } },
      baseLabels,
    );
    const tempGroup = sections.drivers.legendGroups[0];
    const item = tempGroup.items[0];
    // `${HA(5)} ha (${pct(5,100)} ${legendValueSuffix})` → '5.00 ha (5% of total area)'.
    expect(item.label).toBe(baseLabels.driverLabelMap.logging);
    expect(item.color).toBeTruthy();
    expect(item.valueText).toContain(`${(5).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ha (5% ${baseLabels.legendValueSuffix})`);
  });
});

describe('assemblePdfDataSections — the drivers payload is split end-to-end', () => {
  it('absent drivers flow through assemblePdfDataSections as { kind: absent }', () => {
    const sections = assemblePdfDataSections({ location_id: 1, total_area_ha: 100, drivers: null }, baseLabels);
    expect(sections.drivers.payload).toEqual({ kind: 'absent' });
    expect(sections.drivers.legendGroups).toEqual([]);
  });

  it('all-zero drivers flow through as stated-empty with the driversEmpty text', () => {
    const sections = assemblePdfDataSections(
      { location_id: 1, total_area_ha: 100, drivers: { logging: 0, perm_agric: 0 } },
      baseLabels,
    );
    expect(sections.drivers.payload).toEqual({
      kind: 'stated-empty',
      statedEmptyText: baseLabels.driversEmpty,
    });
    expect(sections.drivers.legendGroups).toEqual([]);
  });
});

// ---- the alerts section at the data layer ----------------------------------------------------
const alertsDetail: PdfReportDetailInput = {
  location_id: 7,
  total_area_ha: 100,
  sbtn_alert_area_ha: 5,
  jrc_alert_area_ha: 7,
  alert_area_ha: 12,
  window_start: '2024-02-01',
  window_end: '2024-02-29',
};
const alertsInput: PdfAlertsInput = { inScope: true, alertsState: 'Complete', stateText: '' };

/** The valueText the assembly must produce for a field: parity with formatHaPctOrBlank. */
function expectedValue(field: number | null | undefined, totalArea: number): string {
  const v = finiteNumberOrNull(field);
  return v == null ? '' : `${HA(v)} (${pct(v, totalArea)})`;
}

function measuredRows(sections: ReturnType<typeof assemblePdfDataSections>): { label: string; valueText: string }[] {
  const p = sections.alerts.payload;
  expect(p.kind).toBe('measured');
  return p.kind === 'measured' ? p.rows : [];
}

describe('measured alerts render, SAVED VALUES ONLY', () => {
  it('payload.kind === measured with the three rows at formatHaPctOrBlank parity (SBTN/JRC/All)', () => {
    const sections = assemblePdfDataSections(alertsDetail, baseLabels, alertsInput);
    const totalArea = finiteNumberOrNull(alertsDetail.total_area_ha) ?? 0;
    expect(sections.alerts.heading).toBe(baseLabels.alertsHeading);
    const rows = measuredRows(sections);
    expect(rows).toEqual([
      { label: baseLabels.alertsRowLabels.sbtn, valueText: expectedValue(5, totalArea) },
      { label: baseLabels.alertsRowLabels.jrc, valueText: expectedValue(7, totalArea) },
      { label: baseLabels.alertsRowLabels.all, valueText: expectedValue(12, totalArea) },
    ]);
  });

  it('NEGATIVE CONTROL: every rendered figure equals formatHaPctOrBlank of the SAME input field — a rendered value not in the input is RED', () => {
    const composed = assemblePdfDataSections(alertsDetail, baseLabels, alertsInput);
    // The data-layer values are asserted to be a pure function of the input detail, never
    // of any second source / recompute. (Also proven mechanically in the purity tests.)
    const rows = measuredRows(composed);
    const totalArea = finiteNumberOrNull(alertsDetail.total_area_ha) ?? 0;
    expect(rows[0].valueText).toBe(expectedValue(alertsDetail.sbtn_alert_area_ha!, totalArea));
    expect(rows[1].valueText).toBe(expectedValue(alertsDetail.jrc_alert_area_ha!, totalArea));
    expect(rows[2].valueText).toBe(expectedValue(alertsDetail.alert_area_ha!, totalArea));
    expect(rows[2].valueText).toContain(`(${pct(12, totalArea)})`);
  });

  it('windowLine mirrors the drawer (:415-417) with an ASCII arrow the PDF font can render', () => {
    const sections = assemblePdfDataSections(alertsDetail, baseLabels, alertsInput);
    expect(sections.alerts.windowLine).toBe(
      `${baseLabels.alertsWindowLabel} ${fmtISODate('2024-02-01')} -> ${fmtISODate('2024-02-29')}`,
    );
  });

  it('a null alert value yields a BLANK (never 0)', () => {
    const detail: PdfReportDetailInput = {
      ...alertsDetail,
      alert_area_ha: 12,
      sbtn_alert_area_ha: null,
      jrc_alert_area_ha: 7,
    };
    const sections = assemblePdfDataSections(detail, baseLabels, alertsInput);
    const rows = measuredRows(sections);
    // sbtn is null ON THE WIRE → '' (blank), never '0.00 ha'.
    expect(rows[0].valueText).toBe('');
    expect(rows[0].valueText).not.toContain('0');
  });

  it('windowLine is NULL when window_start is null (line omitted, never an empty-value line)', () => {
    const sections = assemblePdfDataSections(
      { ...alertsDetail, window_start: null, window_end: null },
      baseLabels,
      alertsInput,
    );
    expect(sections.alerts.windowLine).toBeNull();
  });
});

describe('unmeasured renders the HONEST state and NO number', () => {
  it('Processing → { kind: unmeasured, stateText } — no rows, no partial number', () => {
    const sections = assemblePdfDataSections(alertsDetail, baseLabels, {
      inScope: true,
      alertsState: 'Processing',
      stateText: 'Processing…',
    });
    expect(sections.alerts.payload).toEqual({ kind: 'unmeasured', stateText: 'Processing…' });
  });

  it('Failed → { kind: unmeasured, stateText }', () => {
    const sections = assemblePdfDataSections(alertsDetail, baseLabels, {
      inScope: true,
      alertsState: 'Failed',
      stateText: 'Failed',
    });
    expect(sections.alerts.payload).toEqual({ kind: 'unmeasured', stateText: 'Failed' });
  });

  it('null → { kind: unmeasured, stateText } (the not-available answer, never omitted)', () => {
    const sections = assemblePdfDataSections(alertsDetail, baseLabels, {
      inScope: true,
      alertsState: null,
      stateText: 'Not available',
    });
    expect(sections.alerts.payload).toEqual({ kind: 'unmeasured', stateText: 'Not available' });
  });

  it('RED witness: even though `Processing` details still carry values on the wire, the payload is unmeasured — an implementation that renders when fields are present goes RED here', () => {
    const sections = assemblePdfDataSections(alertsDetail, baseLabels, {
      inScope: true,
      alertsState: 'Processing',
      stateText: 'Processing…',
    });
    const payload: AlertsPayload = sections.alerts.payload;
    expect(payload.kind).toBe('unmeasured');
    if (payload.kind === 'unmeasured') {
      // The saved values are present on the detail, yet no metrics are rendered before the analysis has finished.
      expect('rows' in payload).toBe(false);
    }
  });
});

describe('out-of-scope omits, and omits ONLY here', () => {
  it('analyses does not request alerts ⇒ { kind: out-of-scope } — the SOLE legitimate omission', () => {
    const sections = assemblePdfDataSections(alertsDetail, baseLabels, {
      inScope: false,
      alertsState: 'Complete',
      stateText: '',
    });
    expect(sections.alerts.payload).toEqual({ kind: 'out-of-scope' });
  });

  it('the DEFAULT (no alerts input) is out-of-scope — a call site that never wires alerts omits honestly', () => {
    const sections = assemblePdfDataSections(alertsDetail, baseLabels);
    expect(sections.alerts.payload).toEqual({ kind: 'out-of-scope' });
  });

  it('RED witness: out-of-scope is NOT unmeasured — collapsing them would render a state line for a list that never requested alerts', () => {
    const outOfScope = assemblePdfDataSections(alertsDetail, baseLabels, {
      inScope: false,
      alertsState: null,
      stateText: 'Processing…',
    });
    const unmeasured = assemblePdfDataSections(alertsDetail, baseLabels, {
      inScope: true,
      alertsState: 'Processing',
      stateText: 'Processing…',
    });
    expect(outOfScope.alerts.payload.kind).not.toBe(unmeasured.alerts.payload.kind);
    expect(outOfScope.alerts.payload.kind).toBe('out-of-scope');
    expect(unmeasured.alerts.payload.kind).toBe('unmeasured');
  });

  it('the classifier alone: out-of-scope vs unmeasured vs none-detected vs measured, first-match-wins', () => {
    expect(classifyAlerts({ inScope: false, measured: true, alertAreaHa: 12 })).toBe('out-of-scope');
    expect(classifyAlerts({ inScope: true, measured: false, alertAreaHa: 12 })).toBe('unmeasured');
    expect(classifyAlerts({ inScope: true, measured: true, alertAreaHa: 0 })).toBe('none-detected');
    expect(classifyAlerts({ inScope: true, measured: true, alertAreaHa: 12 })).toBe('measured');
  });
});

describe('none-detected is its own answer', () => {
  it('measured with alert_area_ha === 0 ⇒ { kind: none-detected } with noneDetectedText, NOT three rows', () => {
    const sections = assemblePdfDataSections(
      { ...alertsDetail, alert_area_ha: 0, sbtn_alert_area_ha: 0, jrc_alert_area_ha: 0 },
      baseLabels,
      alertsInput,
    );
    expect(sections.alerts.payload).toEqual({
      kind: 'none-detected',
      noneDetectedText: baseLabels.alertsNoneDetected,
    });
  });

  it('RED witness: dropping the none-detected kind degrades one measured "none" into three 0-row labels', () => {
    const sections = assemblePdfDataSections(
      { ...alertsDetail, alert_area_ha: 0, sbtn_alert_area_ha: 0, jrc_alert_area_ha: 0 },
      baseLabels,
      alertsInput,
    );
    const payload = sections.alerts.payload;
    expect(payload.kind).toBe('none-detected');
    if (payload.kind === 'none-detected') {
      expect('rows' in payload).toBe(false);
    }
  });

  it('a NON-zero measured result is still measured (the none-detected branch is 0-only, not presence)', () => {
    const sections = assemblePdfDataSections(alertsDetail, baseLabels, alertsInput);
    expect(sections.alerts.payload.kind).toBe('measured');
  });
});
