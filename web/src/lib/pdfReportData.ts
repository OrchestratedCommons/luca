// SPDX-License-Identifier: Apache-2.0
//
// The PURE DATA LAYER of the per-location PDF report.
// Data in, verdict out. No renderer, no DOM, no preference lookup, no i18n lookup, no caller.
// Every label is an explicit parameter; nothing here reaches for a locale.
//
// THE KEY INVARIANT HERE:
//   `assembleDriverPie` CANNOT distinguish ABSENT from ALL-ZERO (lossChart.ts returns [] for
//   `!drivers` and for total<=0). So `classifyDrivers` MUST READ THE RAW FIELD —
//   never the slice array alone — so that "we do not know" (absent → REFUSE) is never degraded
//   into "there is none" (stated-empty). The two facts must never share a representation.

import type { PieSlice } from './lossChart';
import { assembleDriverPie, assembleLossBars, GNW_DRIVER_GROUPS } from './lossChart';
import { finiteNumberOrNull, fixed, HA, pct, fmtISODate, upTo } from './format';
import { isMeasured } from './wireState';
import type { EfRow, VizStatusValue } from '../types/results';
import { EF_GAS_SYMBOLS, EF_UNIT } from './efUnits';

/** The drivers payload, SPLIT. Three states, never interchangeable. */
export type DriversPayload =
  | { kind: 'absent' }                                   // → the caller REFUSES
  | { kind: 'stated-empty'; statedEmptyText: string }    // → the driversEmpty line
  | { kind: 'slices'; slices: PieSlice[] };              // → pie + grouped legend

/**
 * The alerts payload, SPLIT into FOUR states.
 * Each collapse would give a real wrong answer. `out-of-scope` is the ONLY
 * state that produces no output at all, which is what makes omission a state with exactly
 * one meaning. `stateText` is the honest not-computed string (resolved via wireStateLabel
 * at the assembly site, never here); `noneDetectedText` is the drawer's `noneDetected`.
 */
export type AlertsPayload =
  | { kind: 'out-of-scope' }                                   // alerts analysis not part of this list → no output
  | { kind: 'unmeasured'; stateText: string }                  // honest not-computed state
  | { kind: 'none-detected'; noneDetectedText: string }        // measured, and the measurement is zero
  | { kind: 'measured'; rows: { label: string; valueText: string }[] };

/**
 * The alerts section shape. `windowLine` is `string | null`; `null` OMITS the line, never
 * draws an empty one (drawSettingsLegend precedent). `payload` is the split payload above.
 */
export interface PdfAlertsSection {
  heading: string;
  windowLine: string | null;
  payload: AlertsPayload;
}

/**
 * The emissions factor payload. `out-of-scope` (the list has no ef analysis) draws no page. There is no
 * `unmeasured` state: an ef analysis that has not finished refuses the report before assembly (the export permission),
 * so the page is never a processing placeholder.
 */
export type EfPayload =
  | { kind: 'out-of-scope' }
  | { kind: 'measured'; rows: PdfEfYearRow[] };

/** One reporting year of the table. A row waiting for a yield or in error carries its state text and no numbers. */
export interface PdfEfYearRow {
  yearText: string;
  /** Total, CO2, CH4, N2O as formatted text; empty when `stateText` is set. */
  cells: string[];
  /** The EF tab's own text for a row with no factor ("Yield needed", the error word); null for a number row. */
  stateText: string | null;
  /** The EF tab's outside-coverage warning for a flagged row with a total; null otherwise. */
  warning: string | null;
}

export interface PdfEfSection {
  heading: string;
  /** Location and commodity. */
  placeLine: string;
  /** Area, yield and production of the newest year; null when the area is not known. */
  quantityLine: string | null;
  columns: string[];
  unitLine: string;
  payload: EfPayload;
  methodNote: string;
}

export interface PdfLegendItem {
  label: string;
  valueText: string;
  color: string;
}

export interface PdfLegendGroup {
  title: string;
  items: PdfLegendItem[];
}

export interface PdfDataSections {
  details: {
    heading: string;
    name: string;
    areaLine: string;
    notesLabel: string;
    notes: string;
  };
  loss: {
    heading: string;
    columns: string[];
    rows: { label: string; cells: string[] }[];
  };
  drivers: {
    heading: string;
    payload: DriversPayload;
    caption: string;
    legendGroups: PdfLegendGroup[];
  };
  alerts: PdfAlertsSection;
  /** Absent means `out-of-scope` (a call site that never wires the emissions factors). */
  ef?: PdfEfSection;
}

/**
 * Structural subset of the wire-safe detail shape the drawer already uses
 * (LocationDetailDrawer.tsx `LocationDetailWireSafe`). The declared `LocationDetail`
 * types `drivers` as REQUIRED (web/src/types/results.ts) while the wire may omit it — which
 * is exactly why this input widens it: a required type would make the ABSENT state
 * UNREPRESENTABLE. `drivers` is the split field.
 */
export interface PdfReportDetailInput {
  location_id: number;
  name?: string | null;
  annotation?: string | null;                              // the drawer's "Notes"
  total_area_ha?: number | null;
  loss_by_year_sbtn?: Record<number, number> | null;
  loss_by_year_jrc?: Record<number, number> | null;
  drivers?: Record<string, number> | null;                 // the split field
  // The alerts payload's value fields. The honest-state gate (`alerts_wire_state`)
  // is threaded separately via `PdfAlertsInput`; these are the SAVED VALUES ONLY the
  // measured payload renders, never recomputed at render time.
  alerts_wire_state?: VizStatusValue | null;
  alert_area_ha?: number | null;
  sbtn_alert_area_ha?: number | null;
  jrc_alert_area_ha?: number | null;
  window_start?: string | null;
  window_end?: string | null;
}

/**
 * Every string the screen already uses, passed as parameters — verbatim from the keys in
 * `lists.json` (drawer namespace) — never looked up here. The module stays locale-free.
 */
export interface PdfReportLabels {
  detailsHeading: string;
  totalAreaLabel: string;       // lists.json:35 drawer.totalArea — prefix of the area line.
                              // Carried through for the renderer: this layer emits the bare `areaLine`;
                              // the heading composition that applies this prefix is
                              // the renderer's form choice.
  nameLabel: string;            // lists.json:36 — carried for the renderer (this layer emits `name`).
  notesLabel: string;           // lists.json:37
  lossHeading: string;          // lists.json:20  drawer.lossTitle
  gridColBasemap: string;       // lists.json:25
  gridColAllYears: string;      // lists.json:26
  sbtnRowLabel: string;         // lists.json:27
  jrcRowLabel: string;          // lists.json:28
  driversHeading: string;
  driversEmpty: string;         // lists.json:30
  driversCaption: string;       // lists.json:34
  alertsHeading: string;        // lists:drawer.alertsTitle
  alertsWindowLabel: string;    // lists:drawer.alertsWindow
  alertsNoneDetected: string;   // lists:drawer.noneDetected
  alertsRowLabels: { sbtn: string; jrc: string; all: string };  // common:alertsHeaders.*
  driverGroupTitles: Record<'temporary' | 'deforestation', string>;  // lists.json:42, keys at lossChart.ts:62
  /** Per-driver display labels, keyed on DRIVER_KEYS — the same map the drawer builds via
   *  driverDisplay.driverLabelMap(t, apiLabels). Passed in, never looked up. */
  driverLabelMap: Record<string, string>;
  legendValueSuffix: string;    // "of total area" — a parameter, not a hardcoded English string
  // The emissions factor page. Every one reuses a catalog key the EF tab already reads.
  efHeading: string;            // lists:upload.ef.checkbox
  efCommodityLabel: string;     // lists:table.colCommodity
  efAreaLabel: string;          // common:ef.col.area
  efYieldLabel: string;         // common:ef.col.yield
  efProductionLabel: string;    // common:ef.col.production
  efYearColumn: string;         // common:ef.year.label
  efTotalColumn: string;        // common:ef.col.total
  efLatestYear: (year: number) => string;   // common:ef.year.latest
  efYieldNeeded: string;        // common:ef.status.yieldNeeded
  efErrorText: string;          // common:state.error
  efOutsideCoverage: string;    // common:ef.outsideCoverage
  efMethodNote: string;         // common:ef.method.* joined
}

/**
 * THE DISCRIMINATOR. Reads the RAW FIELD — never the slice array alone.
 *
 * The raw-field test is FIRST and UNCONDITIONAL. Once `drivers != null` is established,
 * `slices.length === 0` is *unambiguous* — it can now only mean "present and all ≤ 0"
 * (lossChart.ts), because the `!drivers` limb has already been excluded. So the slice
 * array is a legitimate secondary signal only DOWNSTREAM of the raw-field test; it is never the
 * discriminator.
 *
 * `slices` is passed in rather than computed because `assembleDriverPie` needs the localized
 * label map and this module must not reach for i18n. `assembleDriverPie` is called by
 * `assemblePdfDataSections`, never by `classifyDrivers`.
 */
export function classifyDrivers(
  drivers: Record<string, number> | null | undefined,
  slices: PieSlice[],
  statedEmptyText: string,
): DriversPayload {
  if (drivers == null) return { kind: 'absent' };          // reads the RAW FIELD
  if (slices.length === 0) return { kind: 'stated-empty', statedEmptyText };
  return { kind: 'slices', slices };
}

/**
 * Formatting helper, reproduced verbatim from the drawer:
 *   `finiteNumberOrNull(v)`; `null` ⇒ `''`, else `` `${HA(v)} (${pct(v, totalAreaForPct)})` ``.
 * Byte-identical to the drawer's alerts value in LocationDetailDrawer.tsx — reused, never
 * re-authored. `null` yields `''` — blank, never `0` (an unmeasured value is never shown as zero).
 */
function formatHaPctOrBlank(value: number | null | undefined, totalAreaForPct: number): string {
  const safeValue = finiteNumberOrNull(value);
  if (safeValue == null) return '';
  return `${HA(safeValue)} (${pct(safeValue, totalAreaForPct)})`;
}

/**
 * The per-alerts-section inputs threaded from the assembly site. The data layer stays
 * i18n-free, so `stateText` (the honest not-computed string) and `inScope` are resolved
 * where the locale/scope live; `alertsState` is threaded because the drawer computes it from
 * `currentDetail.alerts_wire_state` — never re-derived from a second source here.
 */
export interface PdfAlertsInput {
  /** `analyses?.includes('alerts')` — the SOLE producer of `out-of-scope`. */
  inScope: boolean;
  /** `alerts_wire_state` — the honest-state gate, consumed ONLY through `isMeasured`. */
  alertsState: VizStatusValue | null | undefined;
  /** `wireStateLabel(t, alertsState)` — resolved at the assembly site, never here. */
  stateText: string;
}

/**
 * THE ALERTS DISCRIMINATOR. Resolution order, first match wins:
 *   not-in-scope → `out-of-scope`; `!isMeasured` → `unmeasured`; `alertAreaHa === 0` →
 *   `none-detected`; else `measured`. Parallel to `classifyDrivers`: reads the wire-state/scope
 *   signals, never collapses the four states. All four kinds MUST NOT be told apart by a
 *   string-compare of `alerts_wire_state` inline — `measured` is a `boolean` here because the
 *   gate is expressed via `isMeasured` upstream.
 */
export function classifyAlerts(args: {
  inScope: boolean;
  measured: boolean;
  alertAreaHa: number | null;
}): 'out-of-scope' | 'unmeasured' | 'none-detected' | 'measured' {
  if (!args.inScope) return 'out-of-scope';
  if (!args.measured) return 'unmeasured';
  if (args.alertAreaHa === 0) return 'none-detected';
  return 'measured';
}

/** The three rows the measured payload renders, in drawer order (SBTN / JRC / All). Saved
 * values only, via the shared `formatHaPctOrBlank` — never recomputed. */
function buildAlertRows(
  detail: PdfReportDetailInput,
  labels: PdfReportLabels,
  totalAreaForPct: number,
): { label: string; valueText: string }[] {
  return [
    { label: labels.alertsRowLabels.sbtn, valueText: formatHaPctOrBlank(detail.sbtn_alert_area_ha, totalAreaForPct) },
    { label: labels.alertsRowLabels.jrc, valueText: formatHaPctOrBlank(detail.jrc_alert_area_ha, totalAreaForPct) },
    { label: labels.alertsRowLabels.all, valueText: formatHaPctOrBlank(detail.alert_area_ha, totalAreaForPct) },
  ];
}

/** The alerts window line: `null` when `window_start` is null, else
 * `` `${alertsWindowLabel} ${fmtISODate(start)} -> ${fmtISODate(end)}` `` (mirrors the drawer).
 * ASCII `->` rather than `→`: this line is drawn into the PDF, whose default Helvetica
 * (WinAnsiEncoding) has no U+2192 - see pdfLegend.formatAlertRange. */
function buildAlertWindowLine(detail: PdfReportDetailInput, labels: PdfReportLabels): string | null {
  if (detail.window_start == null) return null;
  return `${labels.alertsWindowLabel} ${fmtISODate(detail.window_start)} -> ${fmtISODate(detail.window_end)}`;
}

/** The alerts data-section payload, classified off the threaded inputs + the detail's saved
 * values. `alerts` default (absent) ⇒ `out-of-scope` — the honest state for a call site that
 * never wires alerts (no heading, no rows, no state line). */
function buildAlertsSection(
  detail: PdfReportDetailInput,
  labels: PdfReportLabels,
  alerts: PdfAlertsInput | undefined,
  totalAreaForPct: number,
): PdfAlertsSection {
  const inScope = alerts?.inScope ?? false;
  const kind = classifyAlerts({
    inScope,
    measured: isMeasured(alerts?.alertsState),
    alertAreaHa: finiteNumberOrNull(detail.alert_area_ha),
  });

  let payload: AlertsPayload;
  switch (kind) {
    case 'out-of-scope':
      payload = { kind: 'out-of-scope' };
      break;
    case 'unmeasured':
      payload = { kind: 'unmeasured', stateText: alerts?.stateText ?? '' };
      break;
    case 'none-detected':
      payload = { kind: 'none-detected', noneDetectedText: labels.alertsNoneDetected };
      break;
    case 'measured':
      payload = { kind: 'measured', rows: buildAlertRows(detail, labels, totalAreaForPct) };
      break;
  }

  return {
    heading: labels.alertsHeading,
    windowLine: buildAlertWindowLine(detail, labels),
    payload,
  };
}

/** The emissions factor inputs threaded from the assembly site: whether the list has the analysis, and this
 * location's row for each processed year (newest first). Passed in; this module fetches nothing. */
export interface PdfEfInput {
  inScope: boolean;
  years: { year: number; row: EfRow }[];
}

/** A fetched emissions factor year list is unfinished while any year is still pending (F-1: no number is shown or
 * exported for it). The report refusal and the Details pane share this one predicate. */
export function efYearsUnfinished(years: PdfEfInput['years']): boolean {
  return years.some((y) => y.row.status === 'pending');
}

/**
 * The emissions factor section, built like `buildAlertsSection`: `out-of-scope` (no ef analysis, or no year to show)
 * draws no page; `measured` is one row per processed year. The newest year is marked with the EF tab's "(latest)"
 * wording. A yield-needed row shows the tab's text, never a number.
 */
function buildEfSection(
  detail: PdfReportDetailInput,
  labels: PdfReportLabels,
  ef: PdfEfInput | undefined,
): PdfEfSection {
  const years = ef?.years ?? [];
  const newest = years[0]?.row;
  const unit = EF_UNIT;
  const base = {
    heading: labels.efHeading,
    columns: [
      labels.efYearColumn,
      labels.efTotalColumn,
      EF_GAS_SYMBOLS.co2,
      EF_GAS_SYMBOLS.ch4,
      EF_GAS_SYMBOLS.n2o,
    ],
    unitLine: unit,
    methodNote: labels.efMethodNote,
  };
  if (!ef?.inScope || !newest) {
    return { ...base, placeLine: '', quantityLine: null, payload: { kind: 'out-of-scope' } };
  }
  const area = finiteNumberOrNull(newest.total_area_ha);
  const yieldKg = finiteNumberOrNull(newest.yield_kg_ha);
  const production = finiteNumberOrNull(newest.production_mg);
  const parts = [
    area == null ? null : `${labels.efAreaLabel}: ${HA(area)}`,
    yieldKg == null ? null : `${labels.efYieldLabel}: ${upTo(yieldKg, 4)}`,
    production == null ? null : `${labels.efProductionLabel}: ${HA(production)}`,
  ].filter((x): x is string => x != null);
  const placeParts = [detail.name || `Location ${newest.location_id}`];
  if (newest.commodity) placeParts.push(`${labels.efCommodityLabel}: ${newest.commodity}`);
  const rows: PdfEfYearRow[] = years.map(({ year, row }, i) => {
    const yearText = i === 0 ? labels.efLatestYear(year) : String(year);
    const gases = row.status === 'ok' ? row.ef : null;
    if (gases) {
      return {
        yearText,
        cells: [gases.total, gases.co2, gases.ch4, gases.n2o].map((v) => {
          const n = finiteNumberOrNull(v);
          return n == null ? '' : fixed(n, 4);
        }),
        stateText: null,
        warning: row.outside_tcl_coverage ? labels.efOutsideCoverage : null,
      };
    }
    return {
      yearText,
      cells: [],
      warning: null,
      stateText: row.status === 'yield_needed' ? labels.efYieldNeeded : labels.efErrorText,
    };
  });
  return {
    ...base,
    placeLine: placeParts.join(' · '),
    quantityLine: parts.length ? parts.join(' · ') : null,
    payload: { kind: 'measured', rows },
  };
}

/**
 * Assemble the full data-section payload for the report from a single `PdfReportDetailInput`.
 * All of items 1–4 are derived from ONE detail value, joined on its own `location_id` —
 * the single `detail` argument guarantees the `pct` denominator and the loss/driver/alert values
 * come from the same object. Form-neutral: emits columns + rows, no LOSS_SECTION_FORM choice.
 * `alerts` (optional) threads the wire-state/scope signals resolved at the assembly site; absent ⇒
 * the alerts section is `out-of-scope`.
 */
export function assemblePdfDataSections(
  detail: PdfReportDetailInput,
  labels: PdfReportLabels,
  alerts?: PdfAlertsInput,
  ef?: PdfEfInput,
): PdfDataSections {
  const totalAreaForPct = finiteNumberOrNull(detail.total_area_ha) ?? 0;

  // details — mirror the identity section of the drawer.
  const area = finiteNumberOrNull(detail.total_area_ha);
  const name = detail.name || `Location ${detail.location_id}`;
  const areaLine = area == null ? '' : `${HA(area)} ha`;
  const notes = detail.annotation ?? '';

  // loss — mirror the on-screen LOSS TABLE of the drawer.
  // `assembleLossBars` yields the FULL canonical year pool; missing years default to 0.
  const lossBars = assembleLossBars(detail.loss_by_year_sbtn ?? {}, detail.loss_by_year_jrc ?? {});
  const columns = [labels.gridColBasemap, labels.gridColAllYears, ...lossBars.map(b => String(b.year))];

  // Per-series blanking rule (as in the drawer): a series that is `null` on the wire renders
  // '' in every year cell, and its all-years total is null ⇒ ''. The
  // other series still renders values — the two rows differ, which is the positive control.
  const hasSbtn = detail.loss_by_year_sbtn != null;
  const hasJrc = detail.loss_by_year_jrc != null;
  const sbtnCells = hasSbtn
    ? [
        formatHaPctOrBlank(
          Object.values(detail.loss_by_year_sbtn!).reduce((s, v) => s + (v ?? 0), 0),
          totalAreaForPct,
        ),
        ...lossBars.map(b => formatHaPctOrBlank(b.sbtn, totalAreaForPct)),
      ]
    : Array(lossBars.length + 1).fill('');
  const jrcCells = hasJrc
    ? [
        formatHaPctOrBlank(
          Object.values(detail.loss_by_year_jrc!).reduce((s, v) => s + (v ?? 0), 0),
          totalAreaForPct,
        ),
        ...lossBars.map(b => formatHaPctOrBlank(b.jrc, totalAreaForPct)),
      ]
    : Array(lossBars.length + 1).fill('');

  const rows = [
    { label: labels.sbtnRowLabel, cells: sbtnCells },
    { label: labels.jrcRowLabel, cells: jrcCells },
  ];

  // drivers — the split field, classified off the RAW FIELD.
  // assembleDriverPie is called HERE (with the passed-in driver label map), never by
  // classifyDrivers — the localized map cannot be resolved inside this i18n-free module.
  const slices = assembleDriverPie(detail.drivers ?? null, labels.driverLabelMap);
  const payload = classifyDrivers(detail.drivers ?? null, slices, labels.driversEmpty);

  // Legend grouping mirrors the screen: GNW_DRIVER_GROUPS in catalog order; a group
  // with zero matching slices is OMITTED. Value text (as in the drawer):
  // `` `${HA(s.value)} ha (${pct(s.value, totalAreaForPct)} of total area)` `` — the trailing
  // "of total area" is the `legendValueSuffix` parameter.
  const legendGroups: PdfLegendGroup[] = [];
  if (payload.kind === 'slices') {
    for (const group of GNW_DRIVER_GROUPS) {
      const groupSlices = payload.slices.filter(s => group.keys.includes(s.key));
      if (groupSlices.length === 0) continue;
      legendGroups.push({
        title: labels.driverGroupTitles[group.groupKey],
        items: groupSlices.map(s => ({
          label: s.label,
          color: s.color,
          valueText: `${HA(s.value)} ha (${pct(s.value, totalAreaForPct)} ${labels.legendValueSuffix})`,
        })),
      });
    }
  }

  return {
    details: {
      heading: labels.detailsHeading,
      name,
      areaLine,
      notesLabel: labels.notesLabel,
      notes,
    },
    loss: {
      heading: labels.lossHeading,
      columns,
      rows,
    },
    drivers: {
      heading: labels.driversHeading,
      payload,
      caption: labels.driversCaption,
      legendGroups,
    },
    alerts: buildAlertsSection(detail, labels, alerts, totalAreaForPct),
    ef: buildEfSection(detail, labels, ef),
  };
}
