// SPDX-License-Identifier: Apache-2.0
//
// Settings > Local data > "Map visualizations": one card over the map store, mounted from
// `SettingsLocalData`. The storage-full banner's pointer ("Increase the limit in Settings > Local data or
// clear earlier visualizations", `map.json` `vizgrid.storageFull`) leads here.
//
// Two reads: the payload (`GET /api/settings/map-data`) and, as a second request, the damaged-file walk
// (`GET /api/settings/map-data/damaged`), so the card never waits on the decode walk. The card always
// renders and always reads.
//
// Every clear posts through the one dialog (`MapClearDialog`) and the one refusal reader (`VizClearOutcome`):
// a refusal that already removed bytes or files shows the numbers it removed, never "Nothing was removed".
// The card re-reads after every attempt, so what it shows next is the store's own numbers, not a claim
// about them.

import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError } from '../api/client';
import {
  getLists,
  getMapData,
  getMapDataDamaged,
  getMapDataOverlap,
  postMapDataClearAll,
  postMapDataClearDamaged,
  postMapDataClearEarlierFormat,
  postMapDataClearLists,
  putMapDataLimit,
  type VizClearOutcome,
} from '../api/endpoints';
import { getLocale } from '../lib/i18n';
import { day } from '../lib/dataUsed';
import { storedSizeText } from '../lib/sourceCard';
import type { ListMeta, MapDataDamagedResponse, MapDataResponse, VizClearResponse, VizListRef } from '../types/results';
import MapClearDialog, { countOptions } from './MapClearDialog';

// Mirrors `app/api/routers/settings.py` MAP_DATA_MAX_GB. The server is the authority for the bound; the
// browser mirrors it only to explain it early (the Local data limit's own idiom). The lower bound is the
// SAME number the refusal message states (`LIMIT_MIN_GB`), so the enforced minimum and the stated one can
// never drift: a value below it is refused client-side with `value_out_of_range` before the PUT.
const LIMIT_MAX_GB = 10000;
const LIMIT_MIN_GB = 0.1;
const MAX_REFUSED_TOKENS = ['value_not_numeric', 'value_not_finite', 'value_out_of_range'];

type Dialog = 'none' | 'lists' | 'lists-warn' | 'all';

const stripField = (detail: string): string => {
  const idx = detail.indexOf(': ');
  return idx > 0 ? detail.slice(idx + 2) : detail;
};

const parseLimit = (raw: string): { value: number | null; token: string | null } => {
  const trimmed = raw.trim();
  if (trimmed === '') return { value: null, token: 'value_not_numeric' };
  const value = Number(trimmed);
  if (Number.isNaN(value)) return { value: null, token: 'value_not_numeric' };
  if (!Number.isFinite(value)) return { value: null, token: 'value_not_finite' };
  if (value < LIMIT_MIN_GB || value > LIMIT_MAX_GB) return { value: null, token: 'value_out_of_range' };
  return { value, token: null };
};

/** Each List name in single quotes, ", "-joined, e.g. "'Q3 suppliers', 'Q3 suppliers v2'". */
const namesText = (refs: VizListRef[]): string => refs.map((ref) => `'${ref.name}'`).join(', ');

const SettingsMapData: React.FC = () => {
  const { t, i18n } = useTranslation('map');

  const [payload, setPayload] = useState<MapDataResponse | null>(null);
  const [damaged, setDamaged] = useState<MapDataDamagedResponse | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [notice, setNotice] = useState('');
  const [limitInput, setLimitInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [limitError, setLimitError] = useState('');
  const [dialog, setDialog] = useState<Dialog>('none');
  const [lists, setLists] = useState<ListMeta[]>([]);
  const [listsFailed, setListsFailed] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [warnLists, setWarnLists] = useState<VizListRef[]>([]);
  const [busy, setBusy] = useState(false);

  const sizeText = (bytes: number | null) => storedSizeText(t, bytes);
  const countText = (n: number) => n.toLocaleString(getLocale());
  const limitText = (gb: number) =>
    t('settings.localData.sizeGb', {
      ns: 'common',
      value: gb.toLocaleString(getLocale(), { maximumFractionDigits: 3 }),
    });
  /** The layer name the map key already carries (`vizgrid.layer.*`), never a second layer table. */
  const layerLabel = (layer: string) =>
    i18n.exists(`vizgrid.layer.${layer}`, { ns: 'map' }) ? t(`vizgrid.layer.${layer}`) : layer;

  const refresh = useCallback(async () => {
    const fresh = await getMapData();
    setPayload(fresh);
    setLimitInput(String(fresh.max_gb));
    setLoadState('ready');
    // The damaged walk is its own read: a failed decode walk leaves the damaged row absent (an unread
    // count is never reported as 0) and never flips the card to a load error over a payload that did
    // load. Only `getMapData` can reject `refresh`, so Retry's `.catch` means the payload failed.
    try {
      const walked = await getMapDataDamaged();
      if (walked) setDamaged(walked);
    } catch { /* the payload that loaded stays shown */ }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoadState('loading');
    getMapData()
      .then((fresh) => {
        if (cancelled || !fresh) return;
        setPayload(fresh);
        setLimitInput(String(fresh.max_gb));
        setLoadState('ready');
      })
      .catch(() => { if (!cancelled) setLoadState('error'); });
    // The damaged walk is its own request: a slow decode never delays the card.
    getMapDataDamaged()
      .then((walked) => { if (!cancelled && walked) setDamaged(walked); })
      .catch(() => { /* the damaged row stays absent: an unread count is never reported as 0 */ });
    return () => { cancelled = true; };
  }, []);

  /** What a refusal already removed, or the honest sentence for what the client can actually know. */
  const refusalNotice = (outcome: VizClearOutcome): string => {
    // An explicit `freed_bytes: null` means the space freed could not be measured. It is never a figure
    // and never "Nothing was removed": with files removed it says so, and with none it is unconfirmed.
    if (outcome.freed_bytes === null) {
      return outcome.files_removed > 0
        ? `${t('mapData.freedUnmeasured')} ${t('mapData.partialRest')}`
        : t('mapData.unconfirmed');
    }
    if (outcome.freed_bytes > 0 || outcome.files_removed > 0) {
      const cleared = outcome.files_removed > 0
        ? t('mapData.filesDone', countOptions({
            count: countText(outcome.files_removed),
            size: sizeText(outcome.freed_bytes),
          }))
        : t('mapData.allDone', { size: sizeText(outcome.freed_bytes) });
      return `${cleared} ${t('mapData.partialRest')}`;
    }
    // A refusal with no `detail.code` is a body the client could not parse: it does not know whether
    // anything was removed, so it must never claim "Nothing was removed". `usage_unknown` is the one
    // code that does state nothing was removed.
    if (outcome.code === 'usage_unknown') return t('mapData.usageUnknown');
    if (outcome.code === null) return t('mapData.unconfirmed');
    return t('mapData.failed');
  };

  /** A THROWN request (a transport failure) carries no numbers to read, so the card says only that the
   *  clear is unconfirmed and re-reads; a thrown 503 from the consent preview IS the route's
   *  `usage_unknown`, which is the one refusal the client can name. */
  const thrownNotice = (err: unknown): string =>
    err instanceof ApiError && err.status === 503 ? t('mapData.usageUnknown') : t('mapData.unconfirmed');

  const afterOutcome = async (outcome: VizClearOutcome, done: (body: VizClearResponse) => string) => {
    setNotice(outcome.body ? done(outcome.body) : refusalNotice(outcome));
    await refresh().catch(() => { /* the re-read failed: the notice already states what we know */ });
  };

  const saveLimit = async () => {
    const parsed = parseLimit(limitInput);
    if (parsed.value === null) return;
    setSaving(true);
    setLimitError('');
    setNotice('');
    try {
      const fresh = await putMapDataLimit(parsed.value);
      setPayload(fresh);
      setLimitInput(String(fresh.max_gb));
      setNotice(t('settings.localData.saved', { ns: 'common', limit: limitText(fresh.max_gb) }));
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      const token = err instanceof ApiError && status === 422 ? stripField(err.message) : '';
      setLimitError(
        token && MAX_REFUSED_TOKENS.includes(token)
          ? t(`settings.localData.maxRefused.${token}`, {
              ns: 'common',
              min: String(LIMIT_MIN_GB),
              max: countText(LIMIT_MAX_GB),
            })
          : t('settings.localData.maxRefusedOther', {
              ns: 'common',
              detail: err instanceof ApiError ? err.message : '',
            }),
      );
    } finally {
      setSaving(false);
    }
  };

  /** A completed clear's sentence: the freed figure, or the honest unmeasured words. Every one of the four
   *  Settings clears reads this, so no clear can report an unmeasured freed figure as a number. */
  const doneText = (bytes: number | null, key: string, opts: Record<string, string> = {}): string =>
    bytes === null
      ? t('mapData.freedUnmeasured')
      : t(key, countOptions({ ...opts, size: sizeText(bytes) }));

  const clearEarlierFormat = async () => {
    setBusy(true);
    setNotice('');
    try {
      await afterOutcome(await postMapDataClearEarlierFormat(), (body) =>
        doneText(body.freed_bytes, 'mapData.allDone'));
    } catch (err) {
      setNotice(thrownNotice(err));
      await refresh().catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const clearDamaged = async () => {
    setBusy(true);
    setNotice('');
    try {
      await afterOutcome(await postMapDataClearDamaged(), (body) =>
        doneText(body.freed_bytes, 'mapData.filesDone', { count: countText(body.files_removed) }));
    } catch (err) {
      setNotice(thrownNotice(err));
      await refresh().catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const clearAll = async () => {
    setBusy(true);
    setNotice('');
    try {
      const outcome = await postMapDataClearAll();
      setDialog('none');
      await afterOutcome(outcome, (body) => doneText(body.freed_bytes, 'mapData.allDone'));
    } catch (err) {
      setDialog('none');
      setNotice(thrownNotice(err));
      await refresh().catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const openListsDialog = () => {
    setDialog('lists');
    setChecked(new Set());
    setWarnLists([]);
    setNotice('');
    setListsFailed(false);
    setLists([]);
    getLists()
      .then((rows) => setLists(rows ?? []))
      .catch(() => setListsFailed(true));
  };

  const openListsHardWarn = async () => {
    if (checked.size === 0) return;
    setBusy(true);
    setNotice('');
    try {
      const overlap = await getMapDataOverlap([...checked]);
      setWarnLists(overlap.lists);
      setDialog('lists-warn');
    } catch (err) {
      setDialog('none');
      setNotice(thrownNotice(err));
    } finally {
      setBusy(false);
    }
  };

  const clearLists = async (hard: boolean, acknowledged: string[]) => {
    setBusy(true);
    setNotice('');
    try {
      const outcome = await postMapDataClearLists({ list_ids: [...checked], hard, acknowledged });
      if (!outcome.body && hard && outcome.code === 'overlap_changed') {
        // The warning reappears with the new names (the refusal carries the current overlap) and
        // nothing is sent until the user confirms again.
        setWarnLists(outcome.overlap);
        setDialog('lists-warn');
        return;
      }
      setDialog('none');
      await afterOutcome(outcome, (body) => {
        // An unmeasured freed figure reads the honest words, and the kept sentence still follows when
        // cells were kept: the Lists clear is the one 200 answer that carries a second fact.
        const done = body.freed_bytes === null
          ? t('mapData.freedUnmeasured')
          : t('mapData.listsDone', countOptions({
              count: countText(checked.size),
              size: sizeText(body.freed_bytes),
            }));
        return body.kept_cells > 0
          ? `${done} ${t('vizgridClear.kept', countOptions({
              count: countText(body.kept_cells),
              names: namesText(body.kept_lists),
            }))}`
          : done;
      });
    } catch (err) {
      setDialog('none');
      setNotice(thrownNotice(err));
      await refresh().catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const parsedLimit = parseLimit(limitInput);
  const editions = payload?.editions ?? [];
  const versionItems = editions.map((edition) =>
    t('mapData.versionItem', {
      layer: layerLabel(edition.layer),
      date: day(edition.version_date)
        ?? t('settings.localData.dateUnknown', { ns: 'common' }),
      size: sizeText(edition.size_bytes),
    }));
  const earlierBytes = payload?.earlier_format_bytes ?? null;
  const damagedCount = damaged?.count ?? 0;
  const listsWarnText = t('mapData.listsHardWarn', countOptions({
    count: countText(warnLists.length),
    names: namesText(warnLists),
  }));

  return (
    <section className="settings-map-data" data-testid="settings-section-map-data" aria-labelledby="map-data-title">
      <h2 id="map-data-title">
        {t('mapData.title')}{' '}
        <span className="settings-badge is-live">{t('mapData.liveBadge')}</span>
      </h2>

      {loadState === 'loading' ? (
        <p className="settings-status" data-testid="map-data-loading">{t('settings.localData.loading', { ns: 'common' })}</p>
      ) : null}

      {loadState === 'error' ? (
        <p className="settings-error" role="alert" data-testid="map-data-load-error">
          {t('settings.localData.loadError', { ns: 'common' })}{' '}
          <button
            type="button"
            data-testid="map-data-retry"
            aria-label={`${t('settings.card.retry', { ns: 'common' })} — ${t('mapData.title')}`}
            onClick={() => { void refresh().catch(() => setLoadState('error')); }}
          >
            {t('settings.card.retry', { ns: 'common' })}
          </button>
        </p>
      ) : null}

      {loadState === 'ready' && payload ? (
        <div className="settings-card" data-testid="map-data-card">
          <p className="settings-status" data-testid="map-data-used">
            {payload.used_bytes === null
              ? t('mapData.usedUnmeasured', { limit: limitText(payload.max_gb) })
              : t('mapData.used', { used: sizeText(payload.used_bytes), limit: limitText(payload.max_gb) })}
          </p>

          <div className="settings-local-limit">
            <label className="settings-memory-field-label" htmlFor="map-data-limit-input">
              {t('mapData.limitLabel')}
            </label>
            <input
              id="map-data-limit-input"
              type="text"
              inputMode="decimal"
              data-testid="map-data-limit-input"
              value={limitInput}
              disabled={saving}
              onChange={(e) => { setLimitInput(e.target.value); setLimitError(''); }}
            />
            <button
              type="button"
              data-testid="map-data-save-limit"
              disabled={saving || parsedLimit.token !== null}
              onClick={() => { void saveLimit(); }}
            >
              {t('mapData.saveLimit')}
            </button>
          </div>

          {parsedLimit.token !== null ? (
            <p className="settings-error" role="alert" data-testid="map-data-limit-refused">
              {t(`settings.localData.maxRefused.${parsedLimit.token}`, {
                ns: 'common',
                min: String(LIMIT_MIN_GB),
                max: countText(LIMIT_MAX_GB),
              })}
            </p>
          ) : null}
          {limitError ? (
            <p className="settings-error" role="alert" data-testid="map-data-limit-error">{limitError}</p>
          ) : null}
          {saving ? (
            <p className="settings-status" role="status" data-testid="map-data-saving">
              {t('settings.localData.saving', { ns: 'common' })}
            </p>
          ) : null}

          {versionItems.length > 0 ? (
            <p className="settings-status" data-testid="map-data-by-version">
              {t('mapData.byVersion')} {versionItems.join(' · ')}
            </p>
          ) : null}

          <div className="settings-wizard-actions">
            <button type="button" data-testid="map-data-clear-lists" onClick={openListsDialog}>
              {t('mapData.clearLists')}
            </button>
            <button type="button" data-testid="map-data-hard-clear-all" onClick={() => { setDialog('all'); setNotice(''); }}>
              {t('mapData.hardClearAll')}
            </button>
          </div>

          <p className="settings-status" data-testid="map-data-never-expire">{t('mapData.neverExpire')}</p>

          {earlierBytes === null || earlierBytes > 0 ? (
            <p className="settings-status" data-testid="map-data-earlier-format">
              {t('mapData.earlierFormat', { size: sizeText(earlierBytes) })}{' '}
              <button type="button" data-testid="map-data-clear-earlier-format" disabled={busy} onClick={() => { void clearEarlierFormat(); }}>
                {t('mapData.clear')}
              </button>
            </p>
          ) : null}

          {damagedCount > 0 ? (
            <p className="settings-status" data-testid="map-data-damaged">
              {t('mapData.damaged', countOptions({
                count: countText(damagedCount),
                size: sizeText(damaged?.size_bytes ?? 0),
              }))}{' '}
              <button type="button" data-testid="map-data-clear-damaged" disabled={busy} onClick={() => { void clearDamaged(); }}>
                {t('mapData.clear')}
              </button>
            </p>
          ) : null}

          {notice ? (
            <p className="settings-status" role="status" data-testid="map-data-notice">{notice}</p>
          ) : null}
        </div>
      ) : null}

      {dialog === 'lists' || dialog === 'lists-warn' ? (
        <MapClearDialog
          testId="map-data-lists-dialog"
          title={t('mapData.listsDialogTitle')}
          message={dialog === 'lists-warn' ? listsWarnText : undefined}
          confirmLabel={dialog === 'lists-warn' ? t('vizgridClear.hardClear') : t('vizgridClear.clear')}
          extraAction={dialog === 'lists' ? {
            label: t('vizgridClear.hardClearOpen'),
            testId: 'map-data-lists-hard',
            onClick: () => { void openListsHardWarn(); },
          } : undefined}
          busy={busy}
          confirmDisabled={dialog === 'lists' && checked.size === 0}
          onCancel={() => setDialog('none')}
          onConfirm={() => { void clearLists(dialog === 'lists-warn', dialog === 'lists-warn' ? warnLists.map((ref) => ref.list_id) : []); }}
        >
          {dialog === 'lists' ? (
            listsFailed ? (
              <p className="settings-error" role="alert" data-testid="map-data-lists-error">
                {t('mapData.listsLoadError')}
              </p>
            ) : (
              <ul className="settings-update-list" data-testid="map-data-lists">
                {lists.map((list) => (
                  <li key={list.list_id}>
                    <label>
                      <input
                        type="checkbox"
                        data-testid={`map-data-list-${list.list_id}`}
                        checked={checked.has(list.list_id)}
                        onChange={(e) => {
                          const next = new Set(checked);
                          if (e.target.checked) next.add(list.list_id);
                          else next.delete(list.list_id);
                          setChecked(next);
                        }}
                      />{' '}
                      {list.name}
                    </label>
                  </li>
                ))}
              </ul>
            )
          ) : null}
        </MapClearDialog>
      ) : null}

      {dialog === 'all' ? (
        <MapClearDialog
          testId="map-data-all-dialog"
          title={t('mapData.hardClearAll')}
          message={t('mapData.allWarn')}
          confirmLabel={t('vizgridClear.hardClear')}
          busy={busy}
          onCancel={() => setDialog('none')}
          onConfirm={() => { void clearAll(); }}
        />
      ) : null}
    </section>
  );
};

export default SettingsMapData;
