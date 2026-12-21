// SPDX-License-Identifier: Apache-2.0
//
// The words of the "Data used" statement. The statement itself comes from the one
// server source (app/results/vintage.py, carried as `data_used` on the list and the location detail); this module only
// renders it, for the PDF block and the results page header alike, so the two can never disagree. A run recorded
// before vintage recording reads "vintage not recorded" — never a guessed date. PDF-safe: ASCII separators only (the
// report's Helvetica draws WinAnsi text; see pdfLegend.ts).

import type { DataUsed, DataUsedLine, DataUsedProfile, ListCheck } from '../types/results';

type T = (key: string, opts?: Record<string, unknown>) => string;

const LATEST = '__latest__';
const CURRENCY = new Set([
  'current',
  'stale',
  'moved',
  'not_checked',
  'unknown_origin',
  'check_failed',
  // a copy the app registered itself whose content matches no manifest entry, and a run whose fingerprint was still
  // being computed: both are named states, never folded into "unknown"
  'no_manifest_match',
  'scan_pending',
]);

/** The date-only prefix of an ISO timestamp, or `null`. Exported so the Datasets sheet's
 *  "date stamp only" rows read the SAME helper this module's own lines use — a second `slice(0, 10)` would be a second
 *  date source for one wire field, and the two would disagree the first time either learned about a timezone. */
export const day = (iso: string | null | undefined): string | null => (iso ? iso.slice(0, 10) : null);

/** The one date an edition line shows: its recorded edition_date when present, else the old date field. */
const editionDay = (d: DataUsedLine): string | null => day(d.edition_date) ?? day(d.date);

/** The plural-aware age of a date or instant, beside `day`: "today", "yesterday", "{{count}} days ago".
 *  `old` is true after 7 days (8 or more), the one threshold the header and dialogs share. Uses UTC calendar
 *  days so a timestamp late in the day does not shift the answer, and accepts `now` for deterministic callers. */
export const ageOf = (
  t: T,
  iso: string | null | undefined,
  now: Date = new Date(),
): { text: string; old: boolean } => {
  const date = day(iso);
  if (!date) return { text: t('age.today', { ns: 'common' }), old: false };
  const then = Date.parse(`${date}T00:00:00Z`);
  const today = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(then)) return { text: t('age.today', { ns: 'common' }), old: false };
  const days = Math.max(0, Math.round((today - then) / 86400000));
  if (days === 0) return { text: t('age.today', { ns: 'common' }), old: false };
  if (days === 1) return { text: t('age.yesterday', { ns: 'common' }), old: false };
  return {
    text: t('age.daysAgo', { ns: 'common', count: days }),
    old: days > 7,
  };
};

export function profileLabel(
  t: T,
  profile: DataUsedProfile | null | undefined,
  listCheck?: ListCheck | null,
): string {
  if (!profile || !profile.name) return t('dataUsed.noProfile', { ns: 'common' });
  const name = profile.name === LATEST ? t('dataUsed.latestProfile', { ns: 'common' }) : profile.name;
  const pinned = profile.as_of ? t('dataUsed.asOf', { ns: 'common', date: profile.as_of }) : '';
  const base = pinned ? `${name} (${pinned})` : name;
  if (profile.state === 'modified') return t('dataUsed.modified', { ns: 'common', name: base });
  if (profile.name === LATEST && profile.state === 'applied' && listCheck?.ok !== true) {
    return t('dataUsed.latestNotRead', { ns: 'common', name: base });
  }
  return base;
}

/** One line per source dataset, preceded by the profile line; or the single "vintage not recorded" line. */
export function dataUsedLines(t: T, du: DataUsed | null | undefined): string[] {
  if (!du || !du.recorded) return [t('dataUsed.notRecorded', { ns: 'common' })];
  const lines = [t('dataUsed.profileLine', { ns: 'common', profile: profileLabel(t, du.profile, du.list_check) })];
  for (const d of du.datasets) {
    const edition = day(d.edition_date);
    const date = day(d.date);
    const stamp = edition
      ? t('dataUsed.updated', { ns: 'common', date: edition })
      : date
        ? t(d.date_kind === 'copied' ? 'dataUsed.copied' : 'dataUsed.updated', { ns: 'common', date })
        : t('dataUsed.dateNotRecorded', { ns: 'common' });
    const where = d.where === 's3' ? t('dataUsed.s3', { ns: 'common' }) : t('dataUsed.local', { ns: 'common' });
    const state = d.currency_state && CURRENCY.has(d.currency_state) ? d.currency_state : 'unknown';
    const currency = t(`dataUsed.currency.${state}`, { ns: 'common' });
    const version = d.version_id ?? t('dataUsed.versionNotRecorded', { ns: 'common' });
    lines.push(`${d.dataset}: ${stamp} | ${where} | ${version} | ${currency}`);
  }
  const check = du.list_check;
  if (check) {
    const used = day(check.checked_at ?? check.used_list_from);
    const cause = check.cause ?? t('dataUsed.listCheckCauseUnknown', { ns: 'common' });
    if (check.ok) {
      lines.push(t('dataUsed.listCheckRead', {
        ns: 'common', date: used ?? t('dataUsed.dateNotRecorded', { ns: 'common' }),
      }));
    } else if (used) {
      lines.push(t('dataUsed.listCheckFailed', { ns: 'common', cause, date: used }));
    } else {
      lines.push(t('dataUsed.listCheckFailedNoList', { ns: 'common', cause }));
    }
    for (const m of check.moved) {
      lines.push(t('dataUsed.listCheckMoved', {
        ns: 'common', dataset: m.dataset, from: m.old_location, to: m.new_location,
      }));
    }
  }
  return lines;
}

/** The results page header (one short line): the profile + the span of data dates. The full statement is
 *  `dataUsedLines`; the header carries it as its title. */
export function dataUsedSummary(t: T, du: DataUsed | null | undefined): string {
  if (!du || !du.recorded) return t('dataUsed.notRecordedShort', { ns: 'common' });
  const dates = du.datasets.map(editionDay).filter((d): d is string => d !== null).sort();
  const count = du.datasets.length;
  const profile = profileLabel(t, du.profile, du.list_check);
  const notRecorded = t('dataUsed.dateNotRecorded', { ns: 'common' });
  const alertsDate = day(du.datasets.find((d) => d.dataset === 'alerts')?.edition_date);
  const withAlertsEdition = (line: string): string =>
    alertsDate ? `${line} | ${t('dataUsed.alertsEdition', { ns: 'common', date: alertsDate })}` : line;
  if (dates.length === 0) {
    return withAlertsEdition(t('dataUsed.summaryNoDates', { ns: 'common', profile, count }));
  }
  const oldest = dates[0];
  const newest = dates[dates.length - 1];
  const check = du.list_check;
  if (check?.ok === true && check.origin === 'latest') {
    const read = day(check.checked_at ?? check.used_list_from) ?? notRecorded;
    return withAlertsEdition(t('dataUsed.summaryLatestRead', {
      ns: 'common', date: read, count, oldest, newest,
    }));
  }
  if (check?.ok === true && check.origin === 'switch') {
    const read = day(check.checked_at ?? check.used_list_from) ?? notRecorded;
    return withAlertsEdition(t('dataUsed.summarySwitchRead', {
      ns: 'common', date: read, profile, count, oldest, newest,
    }));
  }
  if (check?.ok === false) {
    const saved = day(check.used_list_from ?? check.checked_at) ?? notRecorded;
    return withAlertsEdition(t('dataUsed.summaryEarlierList', {
      ns: 'common', date: saved, count, oldest, newest,
    }));
  }
  return withAlertsEdition(t('dataUsed.summary', { ns: 'common', profile, count, oldest, newest }));
}
