// SPDX-License-Identifier: Apache-2.0

// What is pending, derived from the readiness record.
// A capture-readiness refusal names WHAT is still pending — "basemap tiles loading n of m",
// "the map's analysis layers still rendering" — instead of the bare "not ready" sentence. This
// module is pure: it reads the record the wait already produced (`CaptureReadinessRecord`,
// captureExit.ts) and returns structured causes; the component turns them into catalog strings.
// The causes are derived from the SAME snapshot/state the refusal was decided on, never from a
// second read of the page, so the copy cannot disagree with the verdict.
//
// Wording constraint: the list's "Ready" status means the analysis is FINISHED. The
// analysis cause therefore speaks of the map's analysis-layer RENDER (the cells request the
// drawer's map draws from), never of the analysis itself, so the two never contradict.

import type { CaptureReadinessRecord } from './captureExit';

export type ReadinessRefusalCause =
  /** The basemap itself is not resolved yet (no tile layer identity). */
  | { kind: 'basemap_unresolved' }
  /** Tiles were requested and some have not reported back: `loaded` of `total`. */
  | { kind: 'tiles_pending'; loaded: number; total: number }
  /** Every requested tile reported, but the layer has not fired `load` (the epoch is unsealed). */
  | { kind: 'tiles_unsealed'; loaded: number; total: number }
  /** No tile of this epoch was ever requested. */
  | { kind: 'tiles_not_started' }
  /** Some tiles reported an error. */
  | { kind: 'tiles_errored'; errors: number; total: number }
  /** The map's analysis-layer render (the cells response) is still in flight. */
  | { kind: 'analysis_rendering' }
  /** The map's analysis-layer render did not complete (unavailable / failed / timed out / stale). */
  | { kind: 'analysis_render_incomplete' };

/**
 * Derive the pending causes from a refused (or not-ready-at-deadline) readiness record.
 * Returns `[]` for a permitted record, an UNGATED record, and the non-GATED refusals
 * (`PRECONDITION_REFUSED`, `THREW`), whose cause is not "something pending".
 * Order: basemap → tiles → analysis, the order the refusal logic itself evaluates them.
 */
export function describeReadinessRefusal(record: CaptureReadinessRecord): ReadinessRefusalCause[] {
  if (record.kind !== 'GATED') return [];
  if (record.state === 'READY') return [];

  const causes: ReadinessRefusalCause[] = [];

  if (record.refusalReasonKey === 'refusal.basemap.unresolved') {
    causes.push({ kind: 'basemap_unresolved' });
  }

  // Tiles Leaflet discarded mid-load (tileabort/tileunload, never re-requested) are neither
  // loaded nor pending — they leave BOTH n and m. m = the live tiles (started - discarded); n = live - pending - errors.
  const { started, pending, errors, sealed } = record.snapshot;
  const discarded = record.snapshot.discarded ?? 0;
  const total = Math.max(0, started - discarded);
  const loaded = Math.max(0, total - pending - errors);
  if (errors > 0) {
    causes.push({ kind: 'tiles_errored', errors, total });
  } else if (total === 0) {
    causes.push({ kind: 'tiles_not_started' });
  } else if (pending > 0) {
    causes.push({ kind: 'tiles_pending', loaded, total });
  } else if (!sealed) {
    causes.push({ kind: 'tiles_unsealed', loaded, total });
  }

  switch (record.analysis) {
    case 'PENDING':
    case 'STALE_PENDING':
      causes.push({ kind: 'analysis_rendering' });
      break;
    case 'UNAVAILABLE':
    case 'FAILED':
    case 'TIMED_OUT':
    case 'STALE_TERMINAL':
      causes.push({ kind: 'analysis_render_incomplete' });
      break;
    default:
      break; // NOT_REQUESTED / READY / DOWNSAMPLED — nothing pending on the analysis limb
  }

  return causes;
}

/** The catalog key (namespace `map`) and interpolation values for one cause. */
export function refusalCauseCatalogEntry(
  cause: ReadinessRefusalCause,
): { key: string; values?: Record<string, number> } {
  switch (cause.kind) {
    case 'basemap_unresolved':
      return { key: 'report.exportPendingBasemap' };
    case 'tiles_pending':
      return { key: 'report.exportPendingTiles', values: { loaded: cause.loaded, total: cause.total } };
    case 'tiles_unsealed':
      return { key: 'report.exportPendingTilesUnsealed', values: { loaded: cause.loaded, total: cause.total } };
    case 'tiles_not_started':
      return { key: 'report.exportPendingTilesNotStarted' };
    case 'tiles_errored':
      return { key: 'report.exportPendingTilesFailed', values: { errors: cause.errors, total: cause.total } };
    case 'analysis_rendering':
      return { key: 'report.exportPendingAnalysisRender' };
    case 'analysis_render_incomplete':
      return { key: 'report.exportPendingAnalysisIncomplete' };
  }
}
