// SPDX-License-Identifier: Apache-2.0
//
// One dataset's group in the version home: an h4, a summary line, and one table whose
// tbody per dated version holds the version header (date words, badges, Lists line) and its copy rows. Purely
// presentational: the section owns state, requests and the busy rule and passes them in.

import React, { useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import type { VizListRef } from '../types/results';
import type {
  DatasetVersions,
  VersionedLocalDataEntry,
  VersionDateKind,
  VersionRow,
} from '../types/versionHome';
import { getLocale } from '../lib/i18n';
import { day } from '../lib/dataUsed';
import { datasetName, storedSizeText } from '../lib/sourceCard';
import SettingsInfoChip from './SettingsInfoChip';
import SettingsVersionSection from './SettingsVersionSection';
import SettingsUnrecordedLists from './SettingsUnrecordedLists';
import { kindsHelp } from './SettingsKindsHelp';

export const plainInt = (n: number) => n.toLocaleString(getLocale());

/** i18next types `count` as a number (it drives pluralization). The section's counts are locale-formatted
 *  STRINGS and the catalog has no plural suffixes, so the string rides the same slot unchanged. */
export const tOptions = (options: Record<string, string>) => options as unknown as { count: number };

const MAX_NAMES = 3;

/** The cfg keys the Dataset sources cards own: the six core ones and the four emissions-factor ones
 *  (`app/core/datasets.py:44-47`, `dataset_keys(ef=True)`); any other group is a folder on disk that no card
 *  configures, and its DOM id cannot use its raw name. */
export const CONFIGURED_KEYS = [
  'pixel_area', 'sbtn_area', 'jrc_area', 'int_dist', 'tcl_drivers', 'tcl_year',
  'filtered_tcl_year', 'emis_co2', 'emis_ch4', 'emis_n2o',
];

export const groupId = (cfgKey: string, index: number): string =>
  CONFIGURED_KEYS.includes(cfgKey) ? cfgKey : `legacy-${index}`;

/** The date words of a version, the same words in the header, the confirm items and the results items. */
export const versionDateWords = (
  t: TFunction,
  date: string | null,
  kind: VersionDateKind | string | null,
): string => {
  const d = day(date);
  if (d === null) return t('settings.localData.dateUnknown', { ns: 'common' });
  if (kind === 'copied') return t('settings.localData.versionCopied', { ns: 'common', date: d });
  if (kind === 'first_cached') return t('settings.localData.firstSaved', { ns: 'common', date: d });
  return d;
};

const quoted = (lists: VizListRef[]) => lists.map((l) => `'${l.name}'`).join(', ');

export type ReasonLine = { text: string; cls: string } | null;

export interface SettingsVersionGroupProps {
  dataset: DatasetVersions;
  index: number;
  entries: Record<string, VersionedLocalDataEntry>;
  entryIndex: (id: string) => number;
  listsState: 'ok' | 'unknown';
  selected: Set<string>;
  busy: boolean;
  reasonLine: (entry: VersionedLocalDataEntry) => ReasonLine;
  onToggle: (id: string) => void;
  onToggleAll: (ids: string[], allTicked: boolean) => void;
  openChip: string | null;
  onChip: (id: string) => void;
}

const KIND_ORDER = ['shared', 'download', 'manual'];

const SettingsVersionGroup: React.FC<SettingsVersionGroupProps> = ({
  dataset, index, entries, entryIndex, listsState, selected, busy, reasonLine, onToggle, onToggleAll, openChip, onChip,
}) => {
  const { t, i18n } = useTranslation('common');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const selectAllRef = useRef<HTMLInputElement>(null);

  const gid = groupId(dataset.cfg_key, index);
  const name = datasetName(t, dataset.cfg_key);
  const copyIds = dataset.versions.flatMap((v) => v.copies);
  const copies = copyIds.map((id) => entries[id]).filter(Boolean);
  const deletable = copies.filter((e) => e.deletable);
  const allTicked = deletable.length > 0 && deletable.every((e) => selected.has(e.id));
  const someTicked = deletable.some((e) => selected.has(e.id));
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someTicked && !allTicked;
  }, [someTicked, allTicked]);

  const unlisted = dataset.configured === true && !dataset.current_listed;
  const layerName = dataset.map_layer
    ? (i18n.exists(`vizgrid.layer.${dataset.map_layer}`, { ns: 'map' })
      ? t(`vizgrid.layer.${dataset.map_layer}`, { ns: 'map' })
      : dataset.map_layer)
    : null;
  // A total that includes a copy not fully measured is never shown as a figure.
  const unmeasured = copies.some((e) => e.size_bytes === null);
  const total = copies.reduce((sum, e) => sum + (e.size_bytes ?? 0), 0);
  const summary = copies.length === 0
    ? t('settings.localData.datasetSummaryNone')
    : unmeasured
      ? t('settings.localData.datasetSummaryUnmeasured', tOptions({ count: plainInt(copies.length) }))
      : t('settings.localData.datasetSummary', tOptions({
          size: storedSizeText(t, total),
          count: plainInt(copies.length),
        }));

  const listsLine = (v: VersionRow, n: number) => {
    const idOf = `vl-${gid}-${n}`;
    if (listsState === 'unknown') return { id: idOf, text: t('settings.localData.listsUnknown'), toggle: false, open: false };
    if (v.lists.length === 0) {
      const own = new Set<string>();
      const elsewhere: VizListRef[] = [];
      for (const id of v.copies) {
        for (const u of entries[id]?.users ?? []) {
          if (!own.has(u.list_id)) { own.add(u.list_id); elsewhere.push(u); }
        }
      }
      return {
        id: idOf,
        text: elsewhere.length > 0
          ? t('settings.localData.listsElsewhere', { names: quoted(elsewhere) })
          : t('settings.localData.listsNone'),
        toggle: false,
        open: false,
      };
    }
    const open = expanded.has(v.key);
    if (v.lists.length <= MAX_NAMES || open) {
      return { id: idOf, text: t('settings.localData.listsRun', { names: quoted(v.lists) }), toggle: v.lists.length > MAX_NAMES, open };
    }
    return {
      id: idOf,
      text: t('settings.localData.listsRunMore', tOptions({
        names: quoted(v.lists.slice(0, MAX_NAMES)),
        more: plainInt(v.lists.length - MAX_NAMES),
      })),
      toggle: true,
      open,
    };
  };

  const currentVersion = dataset.versions.find((v) => v.current) ?? null;

  const sortedCopies = (v: VersionRow) =>
    v.copies
      .map((id) => entries[id])
      .filter(Boolean)
      .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));

  return (
    <section
      className="settings-version-group"
      aria-labelledby={`versions-${gid}`}
      data-testid={`local-group-${gid}`}
    >
      <SettingsVersionSection
        gid={gid}
        cfgKey={dataset.cfg_key}
        name={name}
        defaultOpen={unlisted || (listsState === 'ok' && dataset.lists_unrecorded.length > 0)}
        summary={(
          <p className="settings-status">
            {layerName ? `${t('settings.localData.mapName', { name: layerName })} ` : ''}
            {summary}
            {currentVersion ? ` ${t('settings.localData.currentVersionDate', { date: versionDateWords(t, currentVersion.date, currentVersion.date_kind) })}` : ''}
          </p>
        )}
      >
      {unlisted ? (
        <p className="settings-status" data-testid={`local-current-unlisted-${gid}`}>
          {t('settings.localData.currentNotListed')}
        </p>
      ) : null}
      {dataset.versions.length === 0 ? (
        unlisted ? null : (
          <p className="settings-status" data-testid={`local-empty-${gid}`}>{t('settings.localData.datasetEmpty')}</p>
        )
      ) : (
        <div className="settings-memory-table-wrap settings-local-table-wrap">
          <table className="settings-memory-table settings-local-table settings-version-table">
            <caption className="visually-hidden">{t('settings.localData.caption', { name })}</caption>
            <thead>
              <tr>
                <th scope="col" className="settings-local-select-col">
                  <label className="settings-select-all">
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      data-testid={`local-select-all-${gid}`}
                      aria-label={t('settings.localData.selectAllDataset', { name })}
                      checked={allTicked}
                      disabled={busy || deletable.length === 0}
                      onChange={() => onToggleAll(deletable.map((e) => e.id), allTicked)}
                    />
                    <span>{t('settings.localData.selectAllLabel')}</span>
                  </label>
                </th>
                <th scope="col">
                  <span className="settings-memory-th-label">
                    {t('settings.localData.colLayer')}
                    <SettingsInfoChip
                      id={`kinds-${gid}`}
                      idPrefix="local"
                      ariaLabel={t('settings.chipAbout', { field: t('settings.localData.colLayer') })}
                      text={kindsHelp(t)}
                      open={openChip === `kinds-${gid}`}
                      onToggle={() => onChip(`kinds-${gid}`)}
                    />
                  </span>
                </th>
                <th scope="col" className="is-numeric">{t('settings.localData.colSize')}</th>
              </tr>
            </thead>
            {dataset.versions.map((v, n) => {
              const line = listsLine(v, n);
              const shared = sortedCopies(v).filter((e) => e.kind === 'shared');
              const dateId = `vh-${gid}-${n}-date`;
              return (
                <tbody key={v.key} data-testid={`local-version-${gid}-${n}`}>
                  <tr>
                    <th scope="rowgroup" colSpan={3} id={`vh-${gid}-${n}`} className="settings-version-header">
                      <span id={dateId} className="settings-version-date">
                        {versionDateWords(t, v.date, v.date_kind)}
                      </span>
                      {v.current ? (
                        <span className="settings-badge is-live">{t('settings.localData.marker.current')}</span>
                      ) : null}
                      {v.wri?.latest ? (
                        <span className="settings-badge is-info">{t('settings.localData.marker.latest')}</span>
                      ) : null}
                      <span className="settings-version-lists" data-testid={`local-lists-${gid}-${n}`}>
                        <span id={line.id}>{line.text}</span>
                        {line.toggle ? (
                          <button
                            type="button"
                            className="settings-version-toggle"
                            aria-expanded={line.open}
                            aria-controls={line.id}
                            data-testid={`local-lists-toggle-${gid}-${n}`}
                            onClick={() => setExpanded((prev) => {
                              const next = new Set(prev);
                              if (next.has(v.key)) next.delete(v.key); else next.add(v.key);
                              return next;
                            })}
                          >
                            {line.open
                              ? t('settings.localData.listsShowFewer')
                              : t('settings.localData.listsShowAll', tOptions({ count: plainInt(v.lists.length) }))}
                          </button>
                        ) : null}
                      </span>
                    </th>
                  </tr>
                  {v.wri ? (
                    <tr data-testid={`local-wri-${gid}-${n}`}>
                      <td className="settings-local-select-col" />
                      <td>
                        {t(v.wri.latest ? 'settings.localData.wriLatest' : 'settings.localData.wriListed', {
                          date: day(v.wri.listed_at) ?? t('settings.localData.dateUnknown'),
                        })}
                      </td>
                      <td className="is-numeric settings-local-size">
                        {'—'}
                        <span className="visually-hidden">{t('settings.localData.kind.wri')}</span>
                      </td>
                    </tr>
                  ) : null}
                  {v.copies.length === 0 ? (
                    <tr>
                      <td className="settings-local-select-col">
                        <span className="visually-hidden">{t('settings.localData.noCheckbox')}</span>
                      </td>
                      <td>{t('settings.localData.kind.none')}</td>
                      <td className="is-numeric settings-local-size">
                        {'—'}
                        <span className="visually-hidden">{t('settings.localData.kind.none')}</span>
                      </td>
                    </tr>
                  ) : null}
                  {sortedCopies(v).map((entry) => {
                    const i = entryIndex(entry.id);
                    const reason = reasonLine(entry);
                    const firstId = `ld-${i}-first`;
                    const twoShared = shared.length >= 2 && entry.kind === 'shared';
                    const labelledBy = `versions-${gid} ${dateId} ld-${i}-kind${twoShared ? ` ${firstId}` : ''}`;
                    return (
                      <tr key={entry.id} data-testid={`local-row-${entry.id}`}>
                        <td className="settings-local-select-col">
                          <label className="settings-source-checkbox">
                            <input
                              type="checkbox"
                              data-testid={`local-check-${entry.id}`}
                              aria-labelledby={labelledBy}
                              aria-describedby={!entry.deletable ? `ld-${i}-reason` : undefined}
                              checked={selected.has(entry.id)}
                              disabled={!entry.deletable || busy}
                              onChange={() => onToggle(entry.id)}
                            />
                          </label>
                        </td>
                        <td>
                          <span className="settings-local-kindline">
                            <span id={`ld-${i}-kind`}>{t(`settings.localData.kind.${entry.kind}`)}</span>
                            {twoShared ? (
                              <span id={firstId}>
                                {entry.first_cached
                                  ? t('settings.localData.firstSaved', { date: day(entry.first_cached) })
                                  : t('settings.localData.dateUnknown')}
                              </span>
                            ) : null}
                            {entry.in_use ? (
                              <span className="settings-badge is-restart">{t('settings.localData.marker.inUse')}</span>
                            ) : null}
                          </span>
                          {entry.kind !== 'shared' ? (
                            <span className="settings-local-folder" data-testid={`local-folder-${entry.id}`}>
                              {t('settings.localData.folder', { path: entry.path })}
                            </span>
                          ) : null}
                          {reason ? (
                            <span id={`ld-${i}-reason`} className={reason.cls} data-testid={`local-reason-${entry.id}`}>
                              {reason.text}
                            </span>
                          ) : null}
                          {entry.size_bytes === null ? (
                            <span className="settings-status" data-testid={`local-size-note-${entry.id}`}>
                              {t('settings.localData.sizeUnmeasuredNote')}
                            </span>
                          ) : null}
                        </td>
                        <td className="is-numeric settings-local-size" data-testid={`local-size-${entry.id}`}>
                          {storedSizeText(t, entry.size_bytes)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              );
            })}
          </table>
        </div>
      )}
      {listsState === 'ok' && dataset.lists_unrecorded.length > 0 ? (
        <SettingsUnrecordedLists gid={gid} name={name} lists={dataset.lists_unrecorded} openChip={openChip} onChip={onChip} />
      ) : null}
      </SettingsVersionSection>
    </section>
  );
};

export default SettingsVersionGroup;
