// SPDX-License-Identifier: Apache-2.0

import { useTranslation } from 'react-i18next';
import { getLocale } from '../lib/i18n';
import type { VizGateState, VizIdleReason, VizStatusValue } from '../types/results';
import '../styles/VizStatusColumn.css';

// The Idle-reason texts. One reason -> key table, so every value the server's IDLE_REASONS
// vocabulary (app/results/viz_status_vocab.py) can send renders its own sentence, and a value
// added later cannot silently fall back to a bare "Not requested". A value this client does not
// know renders the plain Idle badge (never a raw token, never a crash).
//
// The table is typed against the wire mirror `VizIdleReason`, so a fixed reason the server
// adds (or renames) fails to compile here until the client carries its text.
const FIXED_IDLE_REASON_KEYS: Record<Exclude<VizIdleReason, `version_unavailable:${string}`>, string> = {
  cleared: 'viz.reason.cleared',
  lost: 'viz.reason.lost',
  storage_full: 'viz.reason.storageFull',
  format_changed: 'viz.reason.formatChanged',
};

export const IDLE_REASON_KEYS: Record<string, string> = FIXED_IDLE_REASON_KEYS;

// `version_unavailable:<cause>` is one reason shape with a closed cause list, so it resolves by
// prefix rather than by table entry (mirrors viz_status_vocab.VERSION_UNAVAILABLE_PREFIX).
export const VERSION_UNAVAILABLE_PREFIX = 'version_unavailable:';

/** The i18n key for a wire reason, or null when this client has no text for it. */
export function idleReasonKey(reason: string): string | null {
  if (reason.startsWith(VERSION_UNAVAILABLE_PREFIX)) return 'viz.reason.versionUnavailable';
  return IDLE_REASON_KEYS[reason] ?? null;
}

/** `updated_at` as the browser-local calendar date, like the page's other dates
 *  (`new Date(...).toLocaleDateString(getLocale())`, as in ListsTable). Splitting the ISO
 *  string instead would report the UTC date and can show the user the wrong day. */
export function localDateText(iso: string | null | undefined, locale?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(locale ?? getLocale());
}

// Gate-state-only meta: the two reserved empties (out_of_coverage / sub_pixel) are not produced
// yet and must not receive a badge/message here.
const STATUS_META: Record<Exclude<VizGateState, 'Stale'>, { icon: string; labelKey: string; cls: string }> = {
  Idle: { icon: '\u25CB', labelKey: 'viz.status.idle', cls: 'viz-badge--idle' },
  Requested: { icon: '\u25D4', labelKey: 'viz.status.requested', cls: 'viz-badge--requested' },
  Processing: { icon: '\u25D1', labelKey: 'viz.status.processing', cls: 'viz-badge--processing' },
  Complete: { icon: '\u2713', labelKey: 'viz.status.complete', cls: 'viz-badge--complete' },
  Failed: { icon: '\u2715', labelKey: 'viz.status.failed', cls: 'viz-badge--failed' },
};

export interface VizStatusCellProps {
  status: VizStatusValue;
  acting: boolean;
  disabled: boolean;
  errorMessage?: string | null;
  /** The row's reason. On an Idle row it replaces the badge text with the reason sentence; on
   *  every other status it is not rendered (reason texts are the Idle-with-a-reason family only). */
  failureReason?: string | null;
  /** The pinned version's date for a `version_unavailable:<cause>` row (YYYY-MM-DD as stored). */
  versionDate?: string | null;
  /** The row's UTC timestamp, whose local calendar date a `cleared` row shows. */
  updatedAt?: string | null;
  onTag: () => void;
  onRetry: () => void;
  onCancel: () => void;
}

export default function VizStatusCell({
  status,
  acting,
  disabled,
  errorMessage,
  failureReason,
  versionDate,
  updatedAt,
  onTag,
  onRetry,
  onCancel,
}: VizStatusCellProps) {
  const { t } = useTranslation('common');

  const effectiveStatus = (status === 'Stale' ? 'Idle' : status) as Exclude<VizGateState, 'Stale'>;
  // A reserved empty-result value (out_of_coverage / sub_pixel) can arrive later. It is not a
  // renderable gate state, so guard before dereferencing meta: never crash the cell; fall back
  // safely the same way wireState.ts does (unavailable token).
  const meta = effectiveStatus in STATUS_META ? STATUS_META[effectiveStatus] : null;
  const icon = meta ? meta.icon : '';
  // An Idle row with a reason reads as the reason sentence: the whole visible text, prefix
  // included ("Not saved · map storage full"), because the prefixes are not one shared status
  // word. Idle without a reason shows the plain status badge.
  const reason = effectiveStatus === 'Idle' && failureReason ? failureReason : null;
  const reasonKey = reason ? idleReasonKey(reason) : null;
  // A `version_unavailable:<cause>` row shows the pinned version's stored date; a `cleared` row
  // shows the local calendar date of its `updated_at`; a missing date reads "Date unknown".
  const reasonText = reason && reasonKey
    ? t(reasonKey, {
        date: reason.startsWith(VERSION_UNAVAILABLE_PREFIX)
          ? (versionDate || t('viz.reason.dateUnknown'))
          : (localDateText(updatedAt) ?? t('viz.reason.dateUnknown')),
      })
    : null;
  const label = reasonText ?? (meta ? t(meta.labelKey) : t('wire.state.unavailable'));
  const cls = meta ? meta.cls : 'viz-badge--idle';

  const action =
    effectiveStatus === 'Idle'
      ? { label: t('viz.actions.tag'), fn: onTag, testKey: 'tag' }
      : effectiveStatus === 'Failed'
        ? { label: t('viz.actions.retry'), fn: onRetry, testKey: 'retry' }
        : effectiveStatus === 'Requested'
          ? { label: t('viz.actions.cancel'), fn: onCancel, testKey: 'cancel' }
          : null;

  return (
    <div className="viz-cell">
      <span className={`viz-badge ${cls}`} aria-label={label}>
        <span className="viz-badge__icon" aria-hidden="true">{icon}</span>
        <span className="viz-badge__text">{label}</span>
      </span>
      {action && (
        <button
          type="button"
          className="action-button viz-action"
          data-viz-action={action.testKey}
          title={errorMessage ?? undefined}
          disabled={acting || disabled}
          onClick={(e) => {
            e.stopPropagation();
            action.fn();
          }}
        >
          {acting ? t('viz.actions.acting') : action.label}
        </button>
      )}
    </div>
  );
}
