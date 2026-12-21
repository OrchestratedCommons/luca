// SPDX-License-Identifier: Apache-2.0
//
// The words of a collapsed dataset card, derived from ONE source each: what the dataset reads
// (`source_kind` / `location` / `selected_version`), its currency (`upstream.state`, the eight states) and the latest
// download job. Shared by the card and the wizard so both say the same thing for the same state. Status words are
// honest and never upgraded: only `current` reads "Matches WRI's list" (or "Newest in WRI's list" under Latest); check_failed / not_checked / no_manifest_match /
// scan_pending / unknown_origin all read "Not checked"; a configured dataset the WRI manifest does not list
// (no `manifest_entry_name`, state unknown_origin) reads "Not in the WRI manifest".

import type { TFunction } from 'i18next';

import type { SourceConfigItem, SourceDownloadJob, SourceProbeOutcome, SourceProbeResult } from '../types/results';
import { ageOf, day } from './dataUsed';
import { getLocale } from './i18n';
import { expandVersionSection } from './seeVersions';

const GIB = 1024 ** 3;
export const ACTIVE_JOB_STATES = new Set(['queued', 'running', 'pausing', 'cancelling']);
export const INCOMPLETE_JOB_STATES = new Set(['paused', 'interrupted', 'failed']);

export const datasetName = (t: TFunction, key: string): string => t(`settings.datasetName.${key}`, { defaultValue: key });

/** The saved WRI-list read time carried by the cards (`manifest_read_at`). Cards with no value are ignored.
 *  A single shared value is the page's list read time; two different values are a mixed state (no chosen date);
 *  none at all means the list has not been read yet. Never merge or pick a latest/earliest value. */
export type ListReadState =
  | { kind: 'none' }
  | { kind: 'one'; date: string }
  | { kind: 'mixed'; dates: string[] };

export const listReadState = (sources: SourceConfigItem[]): ListReadState => {
  const values = sources.map((s) => s.manifest_read_at).filter((v): v is string => Boolean(v));
  const unique = [...new Set(values)];
  if (unique.length === 0) return { kind: 'none' };
  if (unique.length === 1) return { kind: 'one', date: unique[0] };
  return { kind: 'mixed', dates: unique };
};

/** A configured local dataset that reads a copy on this computer (not a user's own unmanaged folder). */
export const readsLocalCopy = (source: SourceConfigItem): boolean => {
  if (!isConfigured(source) || source.source_kind !== 'local') return false;
  const origin = source.selected_version?.origin;
  return origin === 'downloaded' || (!origin && Boolean(source.local_copy));
};
export const datasetAbout = (t: TFunction, key: string): string => t(`settings.datasetAbout.${key}`, { defaultValue: '' });

/** The one line the Pixel area card adds: it also feeds the emissions-factor analysis (no second Pixel area card). */
export const usedByLine = (t: TFunction, key: string): string | null => (key === 'pixel_area' ? t('settings.card.usedByPixelArea') : null);

export const fmtGb = (bytes: number): string => (bytes / GIB).toLocaleString(getLocale(), { maximumFractionDigits: 1 });

/**
 * THE one function that turns a byte count into words on the
 * Settings page. `null` means the copy was not fully measured, and it reads as words, never as a figure: a
 * partial number shown as a total is the defect this function exists to prevent.
 *
 * The GB / MB / tiny / 0 MB branches are the words the Settings "Local data" section prints
 * (one function per fact; no component formats bytes itself).
 *
 * The keys are named with the `common` namespace explicitly, so the SAME words
 * come out whatever namespace the caller's translator is bound to — the map card's `useTranslation('map')` and
 * the drawer's `['lists', 'map']` both reach them.
 */
export const storedSizeText = (t: TFunction, bytes: number | null): string => {
  const common = { ns: 'common' } as const;
  if (bytes === null) return t('settings.localData.sizeUnmeasured', common);
  if (bytes >= GIB) {
    return t('settings.localData.sizeGb', {
      ...common,
      value: (bytes / GIB).toLocaleString(getLocale(), { maximumFractionDigits: 1 }),
    });
  }
  if (bytes > 0) {
    const mb = bytes / 1024 ** 2;
    if (mb < 0.1) return t('settings.localData.sizeTiny', common);
    return t('settings.localData.sizeMb', {
      ...common,
      value: mb.toLocaleString(getLocale(), { maximumFractionDigits: 1 }),
    });
  }
  return t('settings.localData.sizeMb', { ...common, value: '0' });
};

/** A dataset with no location reads nothing yet: the card says "Not set up yet" and shows its description. A
 *  new install's WRI default has no location until the first analysis, but it is set up: WRI online. */
export const isConfigured = (source: SourceConfigItem): boolean =>
  Boolean(source.location && source.location.trim()) ||
  (source.source_kind === 's3' && source.location_origin === 'default');

/** The one discriminator: the WRI manifest lists no entry for this dataset (null, absent or ""). */
export const hasNoManifestEntry = (source: SourceConfigItem): boolean => !source.manifest_entry_name;

export type CardStatus = 'downloading' | 'up_to_date' | 'newer' | 'not_checked' | 'not_in_manifest' | null;

const notInManifest = (source: SourceConfigItem): boolean =>
  isConfigured(source) && hasNoManifestEntry(source) && source.upstream?.state === 'unknown_origin';

/** The one status word. A running download is progress, not a currency claim. */
export const cardStatus = (source: SourceConfigItem, job: SourceDownloadJob | null): CardStatus => {
  if (job && ACTIVE_JOB_STATES.has(job.state) && source.source_kind === 's3') return 'downloading';
  // a card with no source yet shows only the honest "not checked" (it has no copy to be newer than)
  if (!isConfigured(source)) return source.upstream?.state === 'not_checked' ? 'not_checked' : null;
  if (job && INCOMPLETE_JOB_STATES.has(job.state) && source.source_kind === 's3') return 'not_checked';
  if (notInManifest(source)) return 'not_in_manifest';
  const state = source.upstream?.state;
  if (state === 'current') return 'up_to_date';
  if (state === 'stale' || state === 'moved') return 'newer';
  return 'not_checked';
};

export const STATUS_WORD_KEYS: Record<Exclude<CardStatus, null>, string> = {
  downloading: 'settings.card.statusDownloading',
  up_to_date: 'settings.card.statusUpToDate',
  newer: 'settings.card.statusNewer',
  not_checked: 'settings.card.statusNotChecked',
  not_in_manifest: 'settings.card.statusNotInManifest',
};

/** The one status word for a card: the current word carries the saved list read date and age when there is one,
 *  and under an applied Latest setup says "Newest in WRI's list" instead of "Matches". `listReadAt` is the page's
 *  shared saved list read time; omitted (a mixed page), it falls back to the card's own recorded read time so each
 *  card keeps its own date. */
export const statusWord = (
  t: TFunction,
  source: SourceConfigItem,
  job: SourceDownloadJob | null,
  listReadAt?: string | null,
  latestApplied = false,
): string | null => {
  const status = cardStatus(source, job);
  if (!status) return null;
  if (status === 'up_to_date') {
    const date = day(listReadAt === undefined ? source.manifest_read_at : listReadAt);
    if (!date) return t('settings.card.statusUpToDateNoDate');
    if (latestApplied) return t('settings.card.statusNewestLatest', { date });
    return t('settings.card.statusUpToDate', { date, age: ageOf(t, date).text });
  }
  return t(STATUS_WORD_KEYS[status]);
};

/** The full currency sentence (settings.upstreamState.*, incl. the check_failed cause): the status word's tooltip and
 *  its visually-hidden text, so no detail of the former status line is lost. */
export const currencySentence = (t: TFunction, source: SourceConfigItem): string => {
  const up = source.upstream ?? null;
  if (!up) return '';
  if (notInManifest(source)) return t('settings.card.notInManifestHelp');
  const fmt = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString(getLocale()) : '—');
  const opts = {
    entry: up.entry_name || '—',
    entryLocation: up.entry_location || '—',
    recorded: up.recorded_location || source.location,
    updatetime: fmt(up.entry_updatetime),
    checked: fmt(up.checked_at),
    copied: fmt(source.local_copy?.downloaded_at),
    cause: t(`settings.upstreamCause.${up.failure_cause ?? 'unknown'}`, { code: '', defaultValue: up.failure_cause ?? '' }),
  };
  const stateKey = up.state === 'current' ? (source.source_kind === 's3' ? 'current_s3' : 'current_local') : up.state;
  return t(`settings.upstreamState.${stateKey}`, opts);
};

/** The date a local copy is "from": its upstream production date when recorded, else when it was copied. */
export const copyDate = (source: SourceConfigItem): string | null => {
  const sv = source.selected_version;
  return sv?.version_date ?? sv?.updatetime ?? sv?.copied_at ?? source.local_copy?.downloaded_at ?? null;
};

/** Card line 2 — `Using: …`, one row of the collapsed-card table. */
export const usingLine = (t: TFunction, source: SourceConfigItem, job: SourceDownloadJob | null): string => {
  if (job && source.source_kind === 's3') {
    const progress = { done: fmtGb(job.bytes_done), total: fmtGb(job.bytes_total) };
    if (ACTIVE_JOB_STATES.has(job.state)) return t('settings.card.usingDownloading', progress);
    if (INCOMPLETE_JOB_STATES.has(job.state)) return t('settings.card.usingUnfinished', progress);
  }
  if (!isConfigured(source)) return t('settings.card.notSetUp');
  if (source.source_kind === 's3') {
    if (!hasNoManifestEntry(source)) return t('settings.card.usingS3');
    const location = (source.location ?? '').trim();
    if (source.published_location && location.replace(/\/+$/, '') === source.published_location.replace(/\/+$/, '')) {
      return t('settings.card.usingWriPublished');
    }
    const name = location.replace(/\/+$/, '').split('/').filter(Boolean).pop() ?? location;
    return t('settings.card.usingS3Path', { name });
  }
  const origin = source.selected_version?.origin;
  const downloaded = origin === 'downloaded' || (!origin && Boolean(source.local_copy));
  if (!downloaded) return t('settings.card.usingFolder');
  const state = source.upstream?.state;
  const key = state === 'stale' || state === 'moved' ? 'settings.card.usingCopyOld' : 'settings.card.usingCopy';
  const date = day(copyDate(source));
  return date === null ? t('settings.card.usingCopyNoDate') : t(key, { date });
}

/** The card's "See versions": the matching section expands and focuses its own heading, else the section's title. */
export function seeVersions(cfgKey: string): void {
  if (expandVersionSection(cfgKey)) return;
  const target = document.getElementById('local-data-title');
  if (!target) return;
  target.scrollIntoView?.({ block: 'start' });
  target.focus({ preventScroll: true });
}

// Every probe outcome maps to its OWN i18n key — no shared/generic fallback (shared so the
// wizard's confirm step and the Advanced row render the same reason with the URI, region and AWS code).
export const PROBE_MESSAGE_KEYS: Record<SourceProbeOutcome, string> = {
  ok: 'settings.probeOk',
  gate2_requester_pays_disabled: 'settings.probeGate2RequesterPaysDisabled',
  gate1_unauthorized: 'settings.probeGate1Unauthorized',
  gate1_no_credential: 'settings.probeGate1NoCredential',
  gate1_decrypt_failed: 'settings.probeGate1DecryptFailed',
  unreachable: 'settings.probeUnreachable',
  not_a_zarr_store: 'settings.probeNotAZarrStore',
  timed_out: 'settings.probeTimedOut',
  gate1_invalid_credential: 'settings.probeGate1InvalidCredential',
  location_not_found: 'settings.probeLocationNotFound',
  region_mismatch: 'settings.probeRegionMismatch',
  permission_denied: 'settings.probePermissionDenied',
  aws_error: 'settings.probeAwsError',
};

export const probeMessage = (t: TFunction, result: SourceProbeResult): string => {
  const opts = {
    code: result.aws_error_code || result.detail_code,
    uri: result.probed_uri || '',
    region: result.region || '',
    bucketRegion: result.bucket_region || t('settings.regionUnknown'),
  };
  if (result.outcome === 'location_not_found' && result.detail_code === 'no_objects_at_prefix') {
    return t('settings.probeLocationEmptyPrefix', opts);
  }
  return t(PROBE_MESSAGE_KEYS[result.outcome], opts);
};
