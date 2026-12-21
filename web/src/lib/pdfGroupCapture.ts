// SPDX-License-Identifier: Apache-2.0

/**
 * Capture one map pair per group from the LIVE sidebar map, in turn: switch the shown group, wait for the same
 * capture-readiness the single-group report waits for, capture, and finally put the shown group back. Any refused
 * wait or empty pair is a null result (fail-closed: nothing is composed).
 */

import type { MapGroupId } from './mapGroups';
import type { PdfCaptureResult } from './pdfCapture';
import type { PdfLegendSnapshot } from './pdfLegend';
import type { ReadinessSources } from './captureWait';

export interface GroupCaptureDeps {
  setShownGroup: (group: MapGroupId) => void;
  shownGroup: MapGroupId;
  /** The readiness wait (the button's own): `true` = permitted to capture. */
  wait: () => Promise<boolean>;
  /** The capture of the live map (captureReportPanels bound to the capture root). */
  capture: (opts: { readLegend: () => PdfLegendSnapshot | null }) => Promise<PdfCaptureResult | null>;
  readLegendFor: (group: MapGroupId) => PdfLegendSnapshot | null;
  /** The drawer's readiness source: after a switch the wait must not run on the PREVIOUS group's record. */
  readiness?: { readReadiness: () => ReadinessSources; subscribeReadiness: (cb: () => void) => () => void };
  /** How long the switched map may take to commit its pending readiness. */
  switchBudgetMs?: number;
  /** False once the drawer is gone: stop before composing. */
  live?: () => boolean;
}

const DEFAULT_SWITCH_BUDGET_MS = 10_000;

/**
 * Switch and wait for the switched map's readiness to commit a non-READY analysis state (useVizgridMap commits
 * `pending` synchronously on a group change). A record that merely changes while the analysis stays READY, or
 * equals the pre-switch state, does not count.
 */
function switchAndObserve(group: MapGroupId, deps: GroupCaptureDeps): Promise<boolean> {
  const r = deps.readiness;
  if (!r) {
    deps.setShownGroup(group);
    return Promise.resolve(true);
  }
  const before = r.readReadiness().analysis;
  return new Promise<boolean>((resolve) => {
    let done = false;
    let unsub: () => void = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      unsub();
      if (timer !== undefined) clearTimeout(timer);
      resolve(ok);
    };
    // Subscribe BEFORE the switch: the pending commit must not be missed.
    unsub = r.subscribeReadiness(() => {
      const now = r.readReadiness().analysis;
      if (now !== 'READY' && now !== before) finish(true);
    });
    timer = setTimeout(() => finish(false), deps.switchBudgetMs ?? DEFAULT_SWITCH_BUDGET_MS);
    deps.setShownGroup(group);
  });
}

export async function captureGroupPairs(
  groups: readonly MapGroupId[],
  deps: GroupCaptureDeps,
): Promise<Partial<Record<MapGroupId, PdfCaptureResult>> | null> {
  const original = deps.shownGroup;
  let current = original;
  const out: Partial<Record<MapGroupId, PdfCaptureResult>> = {};
  const alive = () => (deps.live ? deps.live() : true);
  try {
    for (const group of groups) {
      if (current !== group) {
        current = group;
        if (!(await switchAndObserve(group, deps))) return null;
      }
      if (!alive()) return null;
      if (!(await deps.wait())) return null;
      if (!alive()) return null;
      const pair = await deps.capture({ readLegend: () => deps.readLegendFor(group) });
      if (!pair) return null;
      out[group] = pair;
    }
    return out;
  } finally {
    if (current !== original) deps.setShownGroup(original);
  }
}
