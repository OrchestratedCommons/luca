// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { getExportPermission, downloadPdfReport, getEfLocationYears } from '../api/endpoints';
import { captureIsPermitted, waitForCaptureReadiness } from '../lib/captureWait';
import type { ReadinessSources } from '../lib/captureWait';
import { describeReadinessRefusal, refusalCauseCatalogEntry } from '../lib/captureRefusalCopy';
import { resolveCaptureReadinessBudgetMs } from '../lib/captureReadinessConfig';
// Types only: the PDF composer (and jsPDF with it) is loaded when a report is made, not with the page.
import type { HaltCommitMeta, PdfDeps, PdfNoteTemplates } from '../lib/pdfReport';
import { efYearsUnfinished, type PdfDataSections, type PdfEfInput } from '../lib/pdfReportData';
import { captureReportPanels, type PdfCaptureResult } from '../lib/pdfCapture';
import { describeThrown } from '../lib/errorDetail';
import type { PdfLegendSnapshot } from '../lib/pdfLegend';
import { dataUsedLines } from '../lib/dataUsed';
import { fallbackAttributionEntries, getAttribution } from '../api/attribution';
import type { DataUsed } from '../types/results';
import { fixed } from '../lib/format';
import { efLegendBar } from '../lib/efPalette';
import type { MapGroupId } from '../lib/mapGroups';
import { reportChoices, reportFilename, reportGroupsFor, type ReportChoice } from '../lib/pdfReportChoice';
import { captureGroupPairs } from '../lib/pdfGroupCapture';
import PdfReportChoiceMenu from './PdfReportChoiceMenu';

/** The report date as `YYYY-MM-DD` in LOCAL time (a UTC slice would print yesterday west of Greenwich). */
export function localReportDate(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The group wiring of a drawer that can offer more than one report (see lib/pdfReportChoice.ts): the groups its
 *  location has, the live map's group switch and the per-group legend read. Absent: today's single button. */
export interface PdfReportGroupsWiring {
  available: MapGroupId[];
  /** The location's EF years are still pending: the integrated and EF entries are unavailable. */
  efPending: boolean;
  shownGroup: MapGroupId;
  setShownGroup: (group: MapGroupId) => void;
  readLegendFor: (group: MapGroupId) => PdfLegendSnapshot | null;
  /** The EF analysis' own "Data used" statement (location detail `data_used_ef`). */
  dataUsedEf?: DataUsed | null;
  /** True while the sidebar map is being driven for the capture (the host blocks map input). */
  onPreparing?: (preparing: boolean) => void;
}

interface PdfReportButtonProps {
  groups?: PdfReportGroupsWiring;
  listId: string;
  /** The location this report is for. Present: the server verdict is that location's (its
   *  analysis finished). Absent: the whole list's (the list COMPLETE). */
  locId?: number;
  /** Which analysis this report is for. 'ef' = the EF-only report (the caller decides: the location's only report is
   *  the EF one); the button never re-derives that from `groups`. */
  analysis: 'post2020' | 'alerts' | 'ef';
  start?: string;
  end?: string;
  /** Live map root to capture (the `.map-container` wrapping the Leaflet instance).
   *  When null, capture cannot proceed and the button refuses (fail-closed). */
  mapRoot?: HTMLElement | null;
  /** Injectable for tests; defaults to the browser-only html2canvas capture. */
  capture?: typeof captureReportPanels;
  /** Injectable jsPDF factory for tests. */
  deps?: PdfDeps;
  /** Location-scoped override for the report title; defaults to the list-level title. */
  title?: string;
  /** Location-scoped override for the download filename base; defaults to `list-<id>-<analysis>-report.pdf`. */
  filenameBase?: string;
  /** The report's data sections (details, loss, drivers), threaded into `meta.sections`.
   *  Absent: the single-page two-panel path (list-level or unwired). */
  sections?: PdfDataSections;
  /** The list has the emissions factors analysis: the report then needs that analysis finished for this location
   *  (a second export permission, analysis `ef`) and carries its page. `assemble` rebuilds the sections with the
   *  location's per-year factors, fetched at click time. Absent: no check, no page. */
  ef?: { assemble: (input: PdfEfInput) => PdfDataSections };
  /** Prefix for the area line (mirrors the drawer `drawer.totalArea` suffix). */
  totalAreaLabel?: string;
  /** Reads the map-key state at the instant of capture. Handed to `capture`, never called by this
   *  component directly. */
  readLegend?: () => PdfLegendSnapshot | null;
  /** The capture-readiness guard. Absent: no wait (the no-geometry path keeps failing fast via
   *  `mapRoot === null`, never waiting out a budget). When present, handleClick waits through the
   *  capture-readiness protocol and refuses (`report.exportNotReady`) unless `captureIsPermitted`. */
  readiness?: PdfReportReadiness;
  /** Where the refusal / failure lines render. When the host supplies a node, the message is
   *  portalled into it (the drawer hands the full-width strip below its header buttons, so a long
   *  "what is pending" sentence never wraps the button row); absent, the lines render inline after
   *  the button. */
  messageSlot?: HTMLElement | null;
  /** The server's "Data used" statement for this analysis (location detail `data_used`). */
  dataUsed?: DataUsed | null;
  /** The report footer's names: the list, the location and the location's order in the tables (`load_order + 1`,
   *  `null` when it has none). Absent: no footer band (the list-level report). */
  footerInfo?: PdfFooterInfo;
  /** An external disable, set by the host while the analysis is unfinished. OR-ed with the
   *  component's own `busy`; absent: busy only. */
  disabled?: boolean;
  /** Id of the host's explanation node, set while disabled so a screen reader is told why the
   *  button is unavailable. Absent: no attribute. */
  ariaDescribedBy?: string;
}

/** The footer band's names (the copy around them is resolved from the catalogs at compose time). */
export interface PdfFooterInfo {
  listName: string;
  locationName: string;
  order: number | null;
}

/** The refusal discriminator carried on the error node (`data-refusal`). The served-build e2e reads
 *  this, never the sentence, to tell a capture-readiness refusal from every other outcome. */
type RefusalKind = 'readiness' | 'f1' | 'capture' | 'compose' | 'request';

/** The readiness prop contract. `resolveBudgetMs` is a resolver read at click time, never a
 *  resolved number that would freeze for the life of the component. `now`/`timers` are optional;
 *  unsupplied they default inside the wait. */
export interface PdfReportReadiness {
  readReadiness: () => ReadinessSources;
  subscribeReadiness: (cb: () => void) => () => void;
  resolveBudgetMs?: () => number;
  now?: () => number;
  timers?: { set: (fn: () => void, ms: number) => unknown; clear: (h: unknown) => void };
}

/**
 * The PDF report button.
 *
 * Flow (the "no export until the analysis has finished" verdict is always server-sourced, never
 * trusted from a forged payload):
 *   1. fetch `export_permission` for this (list_id, analysis, window[, locId]) tuple;
 *   2. if refused, show the refusal (`refusedText`) and produce no file;
 *   3. build the halt-commit note from the same permission response (never a separately-fetched
 *      ListMeta, so the note cannot straddle a state change);
 *   4. capture the two identical-extent panels;
 *   5. re-check `permitted` immediately before assembly (fail closed);
 *   6. compose + download.
 *
 * `refusedText` (`report.exportRefused`, or `completeness.exportNotFinished` for an unfinished
 * location) is exclusively the unfinished-analysis refusal: it is emitted only in the
 * two `!perm.permitted` branches (steps 2 and 5). A capture, composition or transport failure must
 * not claim an analysis state, so those sites use their own keys:
 *   - capture fails (step 4) -> `report.exportCaptureFailed`;
 *   - composition fails (step 6) -> `report.exportComposeFailed`;
 *   - the request itself throws (any step) -> `report.exportRequestFailed`.
 *
 * The request-catch keeps the thrown value: the plain sentence above still leads, and a separate
 * detail line carries the thrown error's `name` + `message` (never its stack), so a failure names
 * its cause instead of only its category.
 */
const PdfReportButton: React.FC<PdfReportButtonProps> = ({
  listId,
  locId,
  analysis,
  start,
  end,
  mapRoot,
  capture = captureReportPanels,
  deps,
  title,
  filenameBase,
  sections,
  ef,
  totalAreaLabel,
  readLegend,
  readiness,
  messageSlot,
  dataUsed,
  footerInfo,
  disabled,
  ariaDescribedBy,
  groups,
}) => {
  const { t } = useTranslation('map');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refusalKind, setRefusalKind] = useState<RefusalKind | null>(null);
  const fail = (kind: RefusalKind, message: string): void => {
    setRefusalKind(kind);
    setError(message);
  };
  // The cause detail line, a sibling to `error`. Reset alongside it.
  const [detail, setDetail] = useState<string | null>(null);
  // The wait can outlive the drawer (`onExit`/settlement still fire after unmount). This liveness
  // ref guards every post-`await` state write so a drawer the user closed mid-wait produces no
  // user-visible downstream effect (same discipline as the drawer's own `liveRef`/`makeGate`).
  const liveRef = useRef(true);
  useEffect(() => {
    liveRef.current = true;
    return () => {
      liveRef.current = false;
    };
  }, []);

  const noteTemplates: PdfNoteTemplates = {
    committedMidway: (computed, total, percent) =>
      t('report.committedMidway', { computed, total, percent }),
    committedMidwayUnquantified: t('report.committedMidwayUnquantified'),
  };

  /** The unfinished-analysis refusal sentence for a verdict: the location's, or the list's. */
  const refusalText = (p: { reason?: string | null }): string =>
    p.reason === 'LOCATION_NOT_FINISHED'
      ? t('completeness.exportNotFinished', { ns: 'common' })
      : t('report.exportRefused');

  const handleClick = async (choice?: ReportChoice) => {
    // The groups this report carries; `null` = today's single report (no group wiring, or one group). A location whose
    // only report is the EF one (post2020 not measured) is a single button that carries the EF group.
    const efOnly = analysis === 'ef';
    const picked = choice ?? (efOnly ? 'ef' : undefined);
    const gr = groups && picked && (groups.available.length > 1 || efOnly) ? reportGroupsFor(picked, groups.available) : null;
    setBusy(true);
    setError(null);
    setRefusalKind(null);
    setDetail(null);
    try {
      // The EF-only report asks the EF verdict (its own analysis); post2020 is not measured and is never asked.
      const perm = await getExportPermission(listId, analysis, start, end, locId);
      // An unfinished location's refusal names the location, not the list.
      const refusedText = efOnly ? t('report.groupProcessing', { group: t('report.groupNameEf') }) : refusalText(perm);
      if (!perm.permitted) {
        fail('f1', refusedText);
        return; // no file
      }
      // A list with the emissions factors needs that analysis finished for this location too: a refusal refuses the
      // report, it never drops the page.
      let reportSections = sections;
      // A standalone Post report needs none of the EF checks; the others need them all, before any capture or switch.
      const efRefusal = (plain: string): string =>
        gr ? t('report.groupProcessing', { group: t('report.groupNameEf') }) : plain;
      if (ef && (!gr || gr.includes('ef'))) {
        const efPerm = efOnly ? perm : await getExportPermission(listId, 'ef', undefined, undefined, locId);
        if (!efPerm.permitted) {
          fail('f1', efRefusal(refusalText(efPerm)));
          return; // no file
        }
        if (locId == null) {
          fail('request', t('report.exportRequestFailed'));
          return;
        }
        const years = await getEfLocationYears(listId, locId);
        // A year still pending is an unfinished analysis: refuse rather than draw a processing row.
        if (years.length === 0 || efYearsUnfinished(years)) {
          fail('f1', efRefusal(t('completeness.exportNotFinished', { ns: 'common' })));
          return;
        }
        reportSections = ef.assemble({ inScope: true, years });
      }
      const { buildHaltCommitNote, composePdfReport } = await import('../lib/pdfReport');

      const meta: HaltCommitMeta = {
        list_status: perm.list_status,
        computed: perm.computed,
        total: perm.total,
        counts_trustworthy: perm.counts_trustworthy,
      };
      const note = buildHaltCommitNote(meta, noteTemplates);

      // Readiness wait: after the halt-commit note, immediately before the capture. Absent readiness
      // (or a not-yet-mounted boundary map) skips the wait entirely, so the no-geometry path keeps
      // failing fast via `mapRoot === null` instead of waiting out a budget.
      // Returns true when the capture is permitted; on a refusal it has already shown it. A closed drawer returns false.
      const awaitReady = async (): Promise<boolean> => {
      if (!readiness) return true;
      {
        // The budget is resolved at click time (never a render-time number), and the deadline is
        // computed once per capture.
        const budgetMs =
          readiness.resolveBudgetMs ? readiness.resolveBudgetMs() : resolveCaptureReadinessBudgetMs();
        const now = readiness.now ?? (() => Date.now());
        const deadlineAt = now() + budgetMs;
        const record = await waitForCaptureReadiness({
          panel: 'left',   // a stable label for the single wait, not a selector
          readReadiness: readiness.readReadiness,
          subscribeReadiness: readiness.subscribeReadiness,
          deadlineAt,
          now,
          // A second timers default would be a second decider; pass through.
          timers: readiness.timers ?? undefined,
          // onExit logs only when delivery.ok === false; it never branches on arrival, and
          // `{ ok: false }` never enters an aggregate.
          onExit: (delivery) => {
            if (delivery.ok === false) {
              console.warn('PdfReportButton: readiness wait exited without delivery', delivery);
            }
          },
        });
        // The wait can outlive the drawer. Return immediately after the `await`, before the
        // capture: a closed drawer must not capture/compose/download, and must not update a dead
        // component.
        if (!liveRef.current) return false;
        if (!captureIsPermitted(record)) {
          // The refusal names what is pending, derived from the record the wait refused on (never a
          // second read of the page): "basemap tiles loading (6 of 9 loaded)", "the map's analysis
          // layers to finish rendering". The list's "Ready" means the analysis is finished, so the
          // analysis cause speaks of the map render only. With no derivable cause (a non-GATED
          // refusal) the plain sentence still leads.
          const causes = describeReadinessRefusal(record);
          if (causes.length === 0) {
            fail('readiness', t('report.exportNotReady'));
          } else {
            const items = causes
              .map((c) => { const e = refusalCauseCatalogEntry(c); return t(e.key, e.values ?? {}); })
              .join('; ');
            fail('readiness', t('report.exportNotReadyPending', { items }));
          }
          return false; // no capture, no compose, no download (the unfinished-analysis refusal is absent here)
        }
      }
      return true;
      };

      let panels: PdfCaptureResult | null;
      let pairs: Partial<Record<MapGroupId, PdfCaptureResult>> | null = null;
      if (gr && groups) {
        // Each group's pair is captured from the live sidebar in turn (the same wait and capture as the single report).
        const budgetMs = readiness?.resolveBudgetMs ? readiness.resolveBudgetMs() : resolveCaptureReadinessBudgetMs();
        let refused = false;
        groups.onPreparing?.(true);
        try {
          pairs = await captureGroupPairs(gr, {
            setShownGroup: groups.setShownGroup,
            shownGroup: groups.shownGroup,
            wait: async () => {
              const ok = await awaitReady();
              if (!ok) refused = true;
              return ok;
            },
            capture: (o) => capture(mapRoot ?? null, o),
            readLegendFor: groups.readLegendFor,
            readiness,
            switchBudgetMs: budgetMs,
            live: () => liveRef.current,
          });
        } finally {
          groups.onPreparing?.(false);
        }
        if (!liveRef.current || refused) return;
        panels = pairs ? (pairs[gr[0]] ?? null) : null;
        if (!panels) {
          fail('capture', t('report.exportCaptureFailed'));
          return;
        }
      } else {
        if (!(await awaitReady())) return;
        panels = await capture(mapRoot ?? null, { readLegend });
      }
      if (!panels) {
        fail('capture', t('report.exportCaptureFailed'));
        return;
      }

      // Fail-closed re-check immediately before assembly: a forged permitted payload / stale
      // permission is refused here, not after the file.
      if (!perm.permitted) {
        fail('f1', refusedText);
        return;
      }

      const captions = [t('report.panelLeft'), t('report.panelRight')] as [string, string];
      const scaleNote =
        panels.scale > 1.001
          ? t('report.scaleNote', { scale: fixed(panels.scale, 2) })
          : null;

      // Build the resolved legend metadata from the capture result's snapshot, and only from it. The
      // one permitted post-capture read is the i18n catalog for layer labels (`t(layer.labelKey)`);
      // every state-derived value (colour, opacity, ranges, the row set) comes from the snapshot.
      //
      // The coarse-summary explanation is drawn under the right-hand image. Its predicate is the same
      // `merged` field the resolution line below is built from (one claim, never a second
      // derivation): merged cells are a summary of many source pixels; native cells are not, so the
      // note is absent.
      //
      // `merged` alone does not say that the square's size is what is drawn: the density squares are
      // a density-display state ("Show density", MapLayers' `showDensity` -> `coarseCellPaint`). With
      // it off the positive cell is filled to its true bounds (presence only), and the legacy `/grid`
      // path draws full cells too. The capture snapshot does not carry that state (`PdfLegendSnapshot`
      // / `PdfResolutionLine` stop at `merged`). So the note is worded to be true in every merged
      // mode: the presence clause holds whenever a cell is filled, and the share clause is guarded on
      // a square actually being drawn inside the cell, so a presence-mode image is never described by
      // it. The wording lives in `report.coarseSummaryNote`.
      const resolveLegend = (pair: PdfCaptureResult) => {
      const resolutionClaim = pair.legend?.resolution ?? null;
      const rightPanelNote = resolutionClaim?.merged ? t('report.coarseSummaryNote') : null;

      const legend = pair.legend
        ? {
            heading: t('report.legendHeading'),
            rows: pair.legend.rows.map((r) => ({
              label: t(r.labelKey),
              color: r.color,
              opacityPct: r.opacityPct,
            })),
            lossYearsLine:
              pair.legend.lossYearsLine != null
                ? t('report.legendLossYears', { years: pair.legend.lossYearsLine })
                : null,
            alertRangeLine:
              pair.legend.alertRangeLine != null
                ? t('report.legendAlertRange', { range: pair.legend.alertRangeLine })
                : null,
            // One line stating the resolution of the images above it, composed from the snapshot's
            // structured claim (never re-derived here) with the same reason copy the map shows, so the
            // export and the screen cannot say different things. `null` when nothing was served to state.
            //
            // The claim distinguishes the label from the cells. A user-chosen Auto whose drawn cells are
            // native is `kind: 'auto'` with `merged: false`: it may not claim Max resolution (the user
            // chose Auto) and it must not call native cells merged. So the native case takes its own
            // line, and the merged case states the merged factor.
            resolutionLine: resolutionClaim
              ? (() => {
                  const res = resolutionClaim;
                  const ratio = Math.round(res.ratio);
                  const base =
                    res.kind === 'max'
                      ? t('report.resolutionMax', { ratio })
                      : res.merged
                        ? t('report.resolutionAuto', { ratio })
                        : t('report.resolutionAutoNative', { ratio });
                  const reason =
                    res.reason === 'sub_pixel'
                      ? t('chips.cellDetailForcedSubPixel')
                      : res.reason === 'envelope'
                        ? t('chips.cellDetailForcedEnvelope')
                        : null;
                  return reason != null ? `${base} ${reason}` : base;
                })()
              : null,
            // The sub-pixel presence disclosure travels into the export, rendered only when the
            // snapshot captured the disclosing state (Max detail and served cell pitch < 1 device px).
            subPixelPresenceNote: pair.legend.subPixelPresenceDisclosed
              ? t('report.subPixelPresenceLegend')
              : null,
            // The EF group's year bar: the bar is derived once, by `efLegendBar`, from the snapshot's inputs; the caption
            // is resolved here.
            ...(pair.legend.group === 'ef' && pair.legend.ef
              ? {
                  ef: {
                    caption: t('key.efLegendCaption'),
                    bar: efLegendBar(pair.legend.ef.years, pair.legend.ef.anchor, pair.legend.ef.latestYear, pair.legend.ef.windowYears),
                    rangeLine: pair.legend.efRangeLine,
                  },
                }
              : {}),
          }
        : null;
      return { legend, rightPanelNote };
      };
      const main = resolveLegend(panels);
      const { legend, rightPanelNote } = main;
      // The integrated report's second pair (the EF map), drawn on its own page before the EF data page.
      const efPair = gr && gr.length > 1 && pairs?.ef ? pairs.ef : null;
      const efPairLegend = efPair ? resolveLegend(efPair) : null;

      // Every report carries the data attribution with the access date (WRI's Terms of Use, paragraph J).
      const attributionAnalysis = gr
        ? (gr.length > 1 ? 'detail_ef' : gr[0] === 'ef' ? 'ef' : 'detail')
        : ef ? 'detail_ef' : sections ? 'detail' : analysis;
      const attributionEntries = await getAttribution(listId, attributionAnalysis)
        .then((a) => a.entries)
        .catch(() => fallbackAttributionEntries(undefined, attributionAnalysis));
      if (!liveRef.current) return;

      // The report date is computed ONCE: the ISO day the footer carries and the text it states must be the same
      // day, never two reads of the clock that can straddle midnight.
      const reportDate = localReportDate(new Date());
      const blob = composePdfReport(
        [
          { canvas: panels.left, caption: captions[0] },
          { canvas: panels.right, caption: captions[1] },
        ],
        {
          title: title ?? `${t('view.title')} — ${listId}`,
          note,
          scaleNote,
          captions,
          sections: reportSections,
          totalAreaLabel,
          legend,
          rightPanelNote,
          ...(gr ? { reportGroups: gr } : {}),
          ...(efPair && efPairLegend
            ? {
                efMapPair: {
                  panels: [
                    { canvas: efPair.left, caption: captions[0] },
                    { canvas: efPair.right, caption: captions[1] },
                  ] as [{ canvas: HTMLCanvasElement; caption: string }, { canvas: HTMLCanvasElement; caption: string }],
                  legend: efPairLegend.legend,
                  rightPanelNote: efPairLegend.rightPanelNote,
                },
              }
            : {}),
          // Every PDF names the data it used (absent statement = "vintage not recorded")
          // A standalone EF report names the EF analysis' statement; the integrated one adds it after the main one.
          dataUsed: {
            heading: t('dataUsed.heading', { ns: 'common' }),
            lines: dataUsedLines(t, gr?.length === 1 && gr[0] === 'ef' ? groups?.dataUsedEf : dataUsed),
            ...(gr && gr.length > 1
              ? { second: { heading: t('dataUsed.heading', { ns: 'common' }), lines: dataUsedLines(t, groups?.dataUsedEf) } }
              : {}),
          },
          attribution: { heading: t('dataSources.citeHeading', { ns: 'common' }), entries: attributionEntries },
          // The footer band: the list and the location (with its order in the tables), the generation date in
          // local time and "Page X of N", all resolved here so the composer stays i18n-free.
          footer: footerInfo
            ? {
                ...footerInfo,
                reportDate,
                reportDateText: t('report.footerReportDate', { date: reportDate }),
                pageText: (page: number, total: number) => t('report.footerPage', { page, total }),
              }
            : undefined,
        },
        deps,
      );
      if (!blob) {
        fail('compose', t('report.exportComposeFailed'));
        return;
      }

      downloadPdfReport(
        gr && picked && locId != null ? reportFilename(picked, locId) : filenameBase ?? `list-${listId}-${analysis}-report.pdf`,
        blob,
      );
    } catch (err) {
      // Bind the thrown value so the message can name a cause, not just a category. `name` +
      // `message` surface in the UI detail line; the bound object goes to the console so a devtools
      // capture can expand the stack on demand (never rendered into a string).
      // A wait that threw after unmount must not update a dead component.
      if (!liveRef.current) return;
      console.error('PdfReportButton: PDF export threw', err);
      fail('request', t('report.exportRequestFailed'));
      const d = describeThrown(err);
      setDetail(t('report.exportFailureDetail', { name: d.name, message: d.message }));
    } finally {
      if (liveRef.current) setBusy(false);
    }
  };

  const messages = (
    <>
      {error && (
        <span className="error-text" role="alert" data-testid="pdf-report-error" data-refusal={refusalKind ?? undefined}>
          {error}
        </span>
      )}
      {detail && (
        <span className="error-detail-text" data-testid="pdf-report-error-detail">
          {detail}
        </span>
      )}
    </>
  );

  const choices = groups ? reportChoices(groups.available) : [];
  if (groups && choices.length > 0) {
    const notFinished = t('completeness.exportNotFinished', { ns: 'common' });
    const entryLabel: Record<ReportChoice, string> = {
      integrated: t('report.choiceIntegrated'),
      post2020_alerts: t('report.choicePost'),
      ef: t('report.choiceEf'),
    };
    return (
      <>
        <PdfReportChoiceMenu
          buttonLabel={t('actions.downloadPdfReport')}
          entries={choices.map((c) => ({
            choice: c,
            label: entryLabel[c],
            disabled: c !== 'post2020_alerts' && groups.efPending,
            reason: notFinished,
          }))}
          onChoose={(c) => void handleClick(c)}
          disabled={busy || !!disabled}
          ariaDescribedBy={ariaDescribedBy}
        />
        {messageSlot ? createPortal(messages, messageSlot) : messages}
      </>
    );
  }

  return (
    <>
      <button
        className="download-button"
        type="button"
        onClick={() => void handleClick()}
        disabled={busy || !!disabled}
        aria-describedby={ariaDescribedBy}
        data-testid="pdf-report-button"
      >
        {t('actions.downloadPdfReport')}
      </button>
      {/* The host's slot below the buttons when it supplies one; inline otherwise. */}
      {messageSlot ? createPortal(messages, messageSlot) : messages}
    </>
  );
};

export default PdfReportButton;
export type { PdfCaptureResult };
