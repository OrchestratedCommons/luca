// SPDX-License-Identifier: Apache-2.0
//
// Settings "Local data": every zarr layer kept on this computer, by date and size, with checkboxes to
// delete the ones no longer wanted and a live limit for the automatic cache.
//
// The three routes are thin pass-throughs over the store (`app/core/zarr_store.py`); this component renders
// exactly what they return and never invents a figure it did not receive. Two traps shape it: deleting is
// irreversible for full downloads and own copies, and saving a lower limit deletes layers inside the same
// request. Neither may happen silently.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { deleteLocalData, getLocalData, putLocalDataMaxSize } from '../api/endpoints';
import { ApiError } from '../api/client';
import type { VersionedLocalDataEntry as LocalDataEntry, VersionedLocalDataResponse as LocalDataResponse } from '../types/versionHome';
import { getLocale } from '../lib/i18n';
import { datasetName, storedSizeText } from '../lib/sourceCard';
import SettingsDialog from './SettingsDialog';
import SettingsInfoChip from './SettingsInfoChip';
import SettingsVersionGroup, { plainInt, tOptions, versionDateWords } from './SettingsVersionGroup';
// The map card is its own component over its own store; this file's GET does not change.
import SettingsMapData from './SettingsMapData';

const GIB = 1024 ** 3;
// Mirrors app/api/routers/settings.py (LOCAL_DATA_MIN_GB / LOCAL_DATA_MAX_GB / LOCAL_DATA_MAX_IDS). The server
// is the authority for every bound; the browser mirrors them only to explain them early.
const LIMIT_MIN_GB = 1;
const LIMIT_MAX_GB = 10000;
const DELETE_MAX_IDS = 500;

const REFUSAL_KEYS: Record<string, string> = {
  in_use: 'settings.localData.refusal.in_use',
  selected_source: 'settings.localData.refusal.selected_source',
  outside_app_roots: 'settings.localData.refusal.outside_app_roots',
  unknown_id: 'settings.localData.refusal.unknown_id',
  delete_failed: 'settings.localData.refusal.delete_failed',
};
const MAX_REFUSED_TOKENS = ['value_not_numeric', 'value_not_finite', 'value_out_of_range'];
const IDS_REFUSED_TOKENS = ['ids_empty', 'ids_too_many', 'ids_duplicate'];

const typedGb = (n: number) => n.toLocaleString(getLocale(), { maximumFractionDigits: 3 });

const SettingsLocalData: React.FC = () => {
  const { t } = useTranslation('common');

  const [payload, setPayload] = useState<LocalDataResponse | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [reloading, setReloading] = useState(false);
  const [reloadFailed, setReloadFailed] = useState(false);

  const [selected, setSelected] = useState<Set<string>>(new Set());

  const [confirmRows, setConfirmRows] = useState<LocalDataEntry[] | null>(null);
  const [identity, setIdentity] = useState<Record<string, { entry: LocalDataEntry; date: string | null; kind: string | null }>>({});
  const [deleting, setDeleting] = useState(false);
  const [outcomes, setOutcomes] = useState<{
    requested: string[];
    deleted: Set<string>;
    refused: Record<string, string>;
  } | null>(null);
  const [deleteAlert, setDeleteAlert] = useState('');

  const [maxInput, setMaxInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveNotice, setSaveNotice] = useState('');
  const [saveUnconfirmed, setSaveUnconfirmed] = useState(false);
  const [removedBySave, setRemovedBySave] = useState<{ count: number; size: number | null } | null>(null);

  const [openChip, setOpenChip] = useState<string | null>(null);

  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  const confirmHeadingRef = useRef<HTMLHeadingElement>(null);
  const deletingRef = useRef<HTMLParagraphElement>(null);
  const resultsHeadingRef = useRef<HTMLHeadingElement>(null);
  const deleteAlertRef = useRef<HTMLParagraphElement>(null);

  const busy = reloading || deleting || saving;

  // ── the tolerant first fetch ──
  const firstLoad = () => {
    setLoadState('loading');
    return getLocalData()
      .then((fresh) => {
        if (!fresh) return;
        setPayload(fresh);
        setMaxInput(String(fresh.max_gb));
        setLoadState('ready');
      })
      .catch(() => { setLoadState('error'); });
  };

  useEffect(() => {
    let cancelled = false;
    getLocalData()
      .then((fresh) => {
        if (cancelled || !fresh) return;
        setPayload(fresh);
        setMaxInput(String(fresh.max_gb));
        setLoadState('ready');
      })
      .catch(() => {
        if (!cancelled) setLoadState('error');
      });
    return () => { cancelled = true; };
  }, []);

  // ── focus moves ──
  useEffect(() => { if (deleting) deletingRef.current?.focus(); }, [deleting]);
  useEffect(() => { if (outcomes) resultsHeadingRef.current?.focus(); }, [outcomes]);
  useEffect(() => { if (deleteAlert) deleteAlertRef.current?.focus(); }, [deleteAlert]);

  const rows = payload?.entries ?? [];

  // the display order is the groups' own: datasets in card order, versions newest first, copies in kind order
  const entriesById = useMemo(
    () => Object.fromEntries(rows.map((r) => [r.id, r])) as Record<string, LocalDataEntry>,
    [payload],
  );
  const displayRows = useMemo(
    () => (payload?.datasets ?? []).flatMap((d) => d.versions.flatMap((v) => v.copies))
      .map((id) => entriesById[id]).filter(Boolean),
    [payload, entriesById],
  );

  const selectedRows = displayRows.filter((r) => selected.has(r.id));
  // A sum is null when ANY of its parts is null, so a partial figure is never shown as a total.
  const selectedSize = selectedRows.some((r) => r.size_bytes === null)
    ? null
    : selectedRows.reduce((sum, r) => sum + (r.size_bytes ?? 0), 0);
  const tooManySelected = selected.size > DELETE_MAX_IDS;

  const limitText = (gb: number) => t('settings.localData.sizeGb', { value: typedGb(gb) });

  // one date per version: a copy's date is its version's; the entry carries the same pair from the route
  const versionDate = (entry: LocalDataEntry): { date: string | null; kind: string | null } => {
    const version = payload?.datasets
      .find((d) => d.cfg_key === entry.dataset)?.versions.find((v) => v.key === entry.version_key);
    return version
      ? { date: version.date, kind: version.date_kind }
      : { date: entry.version_date, kind: entry.date_source };
  };
  const dateText = (entry: LocalDataEntry, snap?: { date: string | null; kind: string | null }): string => {
    const { date, kind } = snap ?? versionDate(entry);
    return versionDateWords(t, date, kind);
  };

  const kindText = (entry: LocalDataEntry) => t(`settings.localData.kind.${entry.kind}`);

  const outcomeFor = (id: string): string | null => {
    if (!outcomes || !outcomes.requested.includes(id)) return null;
    if (outcomes.refused[id]) return outcomes.refused[id]; // a refusal wins over a claim of deletion
    if (outcomes.deleted.has(id)) return 'deleted';
    return 'no_answer';
  };

  const outcomeText = (token: string): string => {
    if (token === 'deleted') return t('settings.localData.outcome.deleted');
    if (token === 'no_answer') return t('settings.localData.outcome.noAnswer');
    if (REFUSAL_KEYS[token]) return t(REFUSAL_KEYS[token]);
    return t('settings.localData.refusalOther', { token });
  };
  const outcomeClass = (token: string): string => {
    if (token === 'deleted') return 'settings-probe-result is-ok';
    if (token === 'in_use' || token === 'selected_source' || token === 'outside_app_roots' || token === 'unknown_id') {
      return 'settings-status';
    }
    return 'settings-error';
  };

  // ── the limit: the browser mirrors the route's bounds and its refusal vocabulary ──
  const parseLimit = (raw: string): { value: number | null; token: string | null } => {
    const trimmed = raw.trim();
    if (trimmed === '') return { value: null, token: 'value_not_numeric' };
    const value = Number(trimmed);
    if (Number.isNaN(value)) return { value: null, token: 'value_not_numeric' };
    if (!Number.isFinite(value)) return { value: null, token: 'value_not_finite' };
    if (value < LIMIT_MIN_GB || value > LIMIT_MAX_GB) return { value: null, token: 'value_out_of_range' };
    return { value, token: null };
  };
  const parsedLimit = parseLimit(maxInput);
  const typedLowerThanUsed =
    parsedLimit.value !== null && payload !== null && payload.cache_used_bytes !== null
    && parsedLimit.value * GIB < payload.cache_used_bytes;
  // With the use UNKNOWN, a typed limit below the limit in force cannot be compared — say so.
  const typedLowerUnknown =
    parsedLimit.value !== null && payload !== null && payload.cache_used_bytes === null
    && parsedLimit.value < payload.max_gb;
  // The over-limit state is READ FROM THE WIRE (true | false | null), never computed here.
  const overLimit = payload?.over_limit ?? null;

  const stripField = (detail: string): string => {
    const idx = detail.indexOf(': ');
    return idx > 0 ? detail.slice(idx + 2) : detail;
  };

  // ── reload: rows stay visible, ticks keep only ids still present and deletable ──
  const applyFresh = (fresh: LocalDataResponse, keepTicks: boolean) => {
    setPayload(fresh);
    setSelected((prev) => new Set(
      keepTicks ? fresh.entries.filter((e) => prev.has(e.id) && e.deletable).map((e) => e.id) : [],
    ));
  };

  const reload = async (keepTicks: boolean): Promise<boolean> => {
    setReloading(true);
    setReloadFailed(false);
    try {
      const fresh = await getLocalData();
      applyFresh(fresh, keepTicks);
      return true;
    } catch {
      setReloadFailed(true);
      return false;
    } finally {
      setReloading(false);
    }
  };

  const openConfirm = () => {
    if (busy || selected.size === 0 || tooManySelected) return;
    setConfirmRows(selectedRows);
    // The identity each outcome joins to is captured HERE, when the confirm opens: the reload after the
    // delete removes the rows, so a row's name/date/kind/size must survive in the results block.
    setIdentity(Object.fromEntries(selectedRows.map((r) => [r.id, { entry: r, ...versionDate(r) }])));
  };
  const closeConfirm = () => {
    setConfirmRows(null);
    deleteButtonRef.current?.focus();
  };

  const confirmDelete = async () => {
    if (!confirmRows) return;
    const requested = confirmRows.map((r) => r.id);
    setConfirmRows(null);
    setDeleteAlert('');
    setOutcomes(null);
    setDeleting(true);
    try {
      const result = await deleteLocalData(requested);
      setOutcomes({ requested, deleted: new Set(result.deleted), refused: result.refused ?? {} });
      // A failed reload leaves NO stale tick (a tick could confirm a layer the page can
      // no longer see). On success `applyFresh(false)` has already cleared the selection.
      if (!(await reload(false))) setSelected(new Set());
    } catch (err: unknown) {
      const status = err instanceof ApiError ? err.status : 0;
      const token = err instanceof ApiError && status === 422 ? stripField(err.message) : '';
      if (IDS_REFUSED_TOKENS.includes(token)) {
        setDeleteAlert(t(`settings.localData.idsRefused.${token}`, { max: plainInt(DELETE_MAX_IDS) }));
      } else {
        setDeleteAlert(t('settings.localData.deleteRequestFailed'));
      }
      // Same rule for a rejected delete: the reload is the only view of the store.
      if (!(await reload(true))) setSelected(new Set());
    } finally {
      setDeleting(false);
    }
  };

  const saveLimit = async () => {
    if (busy || parsedLimit.value === null || !payload) return;
    // capture, at the press, the shared rows on screen: the PUT replaces them and the join is on id
    const captured = rows
      .filter((r) => r.kind === 'shared')
      .map((r) => ({ id: r.id, size_bytes: r.size_bytes }));
    setSaving(true);
    setSaveError('');
    setSaveNotice('');
    setSaveUnconfirmed(false);
    setRemovedBySave(null);
    try {
      const fresh = await putLocalDataMaxSize(parsedLimit.value);
      const present = new Set(fresh.entries.map((e) => e.id));
      const gone = captured.filter((r) => !present.has(r.id));
      setPayload(fresh);
      setMaxInput(String(fresh.max_gb));
      setSelected(new Set());
      setOutcomes(null);
      setSaveNotice(t('settings.localData.saved', { limit: limitText(fresh.max_gb) }));
      if (gone.length > 0) {
        setRemovedBySave({
          count: gone.length,
          size: gone.some((r) => r.size_bytes === null)
            ? null
            : gone.reduce((sum, r) => sum + (r.size_bytes ?? 0), 0),
        });
      }
    } catch (err: unknown) {
      const status = err instanceof ApiError ? err.status : 0;
      if (status === 422) {
        const token = stripField(err instanceof Error ? err.message : '');
        setSaveError(
          MAX_REFUSED_TOKENS.includes(token)
            ? t(`settings.localData.maxRefused.${token}`, { min: plainInt(LIMIT_MIN_GB), max: plainInt(LIMIT_MAX_GB) })
            : t('settings.localData.maxRefusedOther', { detail: err instanceof Error ? err.message : '' }),
        );
      } else {
        // Only a 422 is a refusal. Every other answer (400/401/403/404/409/413, a 5xx,
        // or no answer at all) did not state a verdict about the stored limit, so the page says the save is
        // UNCONFIRMED and re-reads the inventory: the value it then shows is the one actually in force.
        setSaveUnconfirmed(true);
        await reload(true);
      }
    } finally {
      setSaving(false);
    }
  };

  const chip = (id: string, field: string, text: string) => (
    <SettingsInfoChip
      id={id}
      idPrefix="local"
      ariaLabel={t('settings.chipAbout', { field })}
      text={text}
      open={openChip === id}
      onToggle={() => setOpenChip(openChip === id ? null : id)}
    />
  );

  const indexOf = (id: string) => rows.findIndex((r) => r.id === id);

  const resultItemText = (snap: { entry: LocalDataEntry; date: string | null; kind: string | null }, token: string) =>
    t('settings.localData.resultItem', {
      layer: datasetName(t, snap.entry.dataset),
      date: dateText(snap.entry, snap),
      kind: kindText(snap.entry),
      size: storedSizeText(t, snap.entry.size_bytes),
      outcome: outcomeText(token),
    });

  const reasonLine = (entry: LocalDataEntry): { text: string; cls: string } | null => {
    const token = outcomeFor(entry.id);
    if (token) return { text: outcomeText(token), cls: outcomeClass(token) };
    if (entry.deletable) return null;
    return {
      text: t(REFUSAL_KEYS[entry.refusal ?? ''] ?? 'settings.localData.refusalOther', { token: entry.refusal ?? '' }),
      cls: 'settings-status',
    };
  };

  const confirmPixelArea = (confirmRows ?? []).some((r) => r.dataset === 'pixel_area');
  const confirmCurrent = (confirmRows ?? []).some((r) => r.kind === 'shared' && r.current);
  const confirmPermanent = (confirmRows ?? []).some((r) => r.kind === 'download' || r.kind === 'manual');
  const confirmSize = (confirmRows ?? []).some((r) => r.size_bytes === null)
    ? null
    : (confirmRows ?? []).reduce((sum, r) => sum + (r.size_bytes ?? 0), 0);

  return (
    <section
      className="settings-local-data"
      data-testid="settings-section-local-data"
      aria-labelledby="local-data-title"
    >
      <h2 id="local-data-title" tabIndex={-1}>{t('settings.localData.title')}</h2>
      <p className="settings-status">{t('settings.localData.intro')}</p>

      {loadState === 'loading' ? (
        <p className="settings-status" data-testid="local-loading">{t('settings.localData.loading')}</p>
      ) : null}

      {loadState === 'error' ? (
        <p className="settings-error" role="alert" data-testid="local-load-error">
          {t('settings.localData.loadError')}{' '}
          <button
            type="button"
            data-testid="local-retry"
            aria-label={`${t('settings.card.retry')} — ${t('settings.localData.title')}`}
            onClick={() => { void firstLoad(); }}
          >
            {t('settings.card.retry')}
          </button>
        </p>
      ) : null}

      {loadState === 'ready' && payload ? (
        <div className="settings-card">
          {/* 1. THE LIMIT — the cap, what it covers, and the input that changes it */}
          <div className="settings-memory-group" data-testid="local-group-limit">
            <h3>
              {t('settings.localData.limitHeading')}{' '}
              <span className="settings-badge is-live">{t('settings.localData.liveBadge')}</span>
            </h3>
            <p className="settings-status" data-testid="local-summary-used">
              {payload.cache_used_bytes === null
                ? t('settings.localData.usedUnmeasured', { limit: limitText(payload.max_gb) })
                : t('settings.localData.used', {
                    used: storedSizeText(t, payload.cache_used_bytes),
                    limit: limitText(payload.max_gb),
                  })}
            </p>
            <p className="settings-status" data-testid="local-summary-other">
              {payload.other_bytes === null
                ? t('settings.localData.otherUnmeasured')
                : t('settings.localData.other', { size: storedSizeText(t, payload.other_bytes) })}
            </p>
            {/* The tri-state the WIRE carries — true | false | null. A partial figure is never shown. */}
            {overLimit === true ? (
              <p className="settings-memory-warning" role="status" data-testid="local-over-limit">
                {payload.cache_used_bytes === null
                  ? t('settings.localData.overLimitNoFigure')
                  : t('settings.localData.overLimit', {
                      over: storedSizeText(t, payload.cache_used_bytes - payload.max_gb * GIB),
                    })}
              </p>
            ) : overLimit === null ? (
              <p className="settings-memory-warning" role="status" data-testid="local-over-limit">
                {t('settings.localData.limitUnknown')}
              </p>
            ) : null}

            <div className="settings-local-limit">
              <label className="settings-memory-field-label" htmlFor="local-max-input">
                {t('settings.localData.maxLabel')}
              </label>
              <div className="settings-memory-field-note" data-testid="local-max-note">
                {chip('limit', t('settings.localData.maxLabel'), t('settings.localData.chipLimit', {
                  alerts: datasetName(t, 'int_dist'),
                  pixelArea: datasetName(t, 'pixel_area'),
                }))}
                <small className="settings-memory-parenthetical">
                  {t('settings.localData.maxNote', {
                    min: plainInt(LIMIT_MIN_GB),
                    max: plainInt(LIMIT_MAX_GB),
                    source: t(`settings.localData.maxSource.${payload.max_gb_source}`),
                  })}
                </small>
              </div>
              <input
                id="local-max-input"
                type="text"
                inputMode="decimal"
                data-testid="local-max-input"
                value={maxInput}
                disabled={busy}
                onChange={(e) => { setMaxInput(e.target.value); setSaveError(''); }}
              />
              <button
                type="button"
                data-testid="local-save-limit"
                disabled={busy || parsedLimit.token !== null}
                onClick={() => { void saveLimit(); }}
              >
                {t('settings.localData.saveLimit')}
              </button>
            </div>

            {parsedLimit.token !== null ? (
              <p className="settings-error" role="alert" data-testid="local-max-refused">
                {t(`settings.localData.maxRefused.${parsedLimit.token}`, {
                  min: plainInt(LIMIT_MIN_GB),
                  max: plainInt(LIMIT_MAX_GB),
                })}
              </p>
            ) : null}
            {typedLowerThanUsed ? (
              <p className="settings-memory-warning" role="status" data-testid="local-lower-warning">
                {t('settings.localData.lowerWarning', { used: storedSizeText(t, payload.cache_used_bytes) })}
              </p>
            ) : typedLowerUnknown ? (
              <p className="settings-memory-warning" role="status" data-testid="local-lower-warning">
                {t('settings.localData.lowerWarningUnknown')}
              </p>
            ) : null}
            {saving ? <p className="settings-status" role="status" data-testid="local-saving">{t('settings.localData.saving')}</p> : null}
            {saveNotice ? (
              <p className="settings-probe-result is-ok" role="status" data-testid="local-saved">{saveNotice}</p>
            ) : null}
            {removedBySave ? (
              <p className="settings-status" role="status" data-testid="local-removed-by-save">
                {removedBySave.size === null
                  ? t('settings.localData.removedBySaveUnmeasured', tOptions({
                      count: plainInt(removedBySave.count),
                    }))
                  : t('settings.localData.removedBySave', tOptions({
                      count: plainInt(removedBySave.count),
                      size: storedSizeText(t, removedBySave.size),
                    }))}
              </p>
            ) : null}
            {saveError ? <p className="settings-error" role="alert" data-testid="local-save-error">{saveError}</p> : null}
            {saveUnconfirmed ? (
              <p className="settings-error" role="alert" data-testid="local-save-unconfirmed">
                {t('settings.localData.saveUnconfirmed')}
              </p>
            ) : null}
          </div>

          {/* 2. THE STORED LAYERS — one row per inventory entry */}
          <div className="settings-memory-group" data-testid="local-group-layers">
            <h3>{t('settings.localData.layersHeading')}</h3>

            {/* A failed reload replaces ONLY the table area. The results block, the delete
                alert and the status lines live OUTSIDE this branch, so the per-id outcomes of an irreversible
                delete survive a reload that failed after it. */}
            <div className="settings-sources-header-row">
              {rows.length > 0 ? (
                <button
                  type="button"
                  ref={deleteButtonRef}
                  data-testid="local-delete-selected"
                  disabled={busy || selected.size === 0 || tooManySelected}
                  onClick={openConfirm}
                >
                  {t('settings.localData.deleteSelected')}
                </button>
              ) : null}
              <button
                type="button"
                className="settings-local-refresh"
                data-testid="local-refresh"
                disabled={busy}
                onClick={() => { void reload(true); }}
              >
                {t('settings.localData.refresh')}
              </button>
            </div>

            {tooManySelected ? (
              <p className="settings-error" role="alert" data-testid="local-ids-refused">
                {t('settings.localData.idsRefused.ids_too_many', { max: plainInt(DELETE_MAX_IDS) })}
              </p>
            ) : selected.size === 0 ? (
              <p className="settings-status" data-testid="local-selection">
                {t('settings.localData.selectionNone')}
              </p>
            ) : (
              <p className="settings-status" role="status" data-testid="local-selection">
                {selectedSize === null
                  ? t('settings.localData.selectionUnmeasured', tOptions({ count: plainInt(selected.size) }))
                  : t('settings.localData.selection', tOptions({
                      count: plainInt(selected.size),
                      size: storedSizeText(t, selectedSize),
                    }))}
              </p>
            )}

            {payload.lists_state === 'unknown' ? (
              <p className="settings-status" role="status" data-testid="local-lists-unknown">
                {t('settings.localData.listsUnknownNote')}
              </p>
            ) : null}

            {reloading ? (
              <p className="settings-status" role="status" data-testid="local-reloading">
                {t('settings.localData.reloading')}
              </p>
            ) : null}
            {deleting ? (
              <p className="settings-status" role="status" tabIndex={-1} ref={deletingRef} data-testid="local-deleting">
                {t('settings.localData.deleting')}
              </p>
            ) : null}
            {deleteAlert ? (
              <p className="settings-error" role="alert" tabIndex={-1} ref={deleteAlertRef} data-testid="local-delete-failed">
                {deleteAlert}
              </p>
            ) : null}

            {/* the results block sits between the status lines and the table */}
            {outcomes ? (
              <div className="settings-disclosure" data-testid="local-results">
                <h3 tabIndex={-1} ref={resultsHeadingRef} data-testid="local-results-heading">
                  {t('settings.localData.resultsHeading')}
                </h3>
                <p className="settings-status" data-testid="local-results-summary">
                  {t('settings.localData.resultsSummary', {
                    deleted: plainInt(outcomes.requested.filter((id) => outcomeFor(id) === 'deleted').length),
                    requested: plainInt(outcomes.requested.length),
                  })}
                </p>
                <ul className="settings-update-list">
                  {outcomes.requested.map((id) => {
                    const token = outcomeFor(id) ?? 'no_answer';
                    const entry = identity[id];
                    return (
                      <li
                        key={id}
                        className={outcomeClass(token)}
                        data-testid={`local-result-${id}`}
                        data-outcome={token}
                      >
                        {entry ? resultItemText(entry, token) : outcomeText(token)}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {reloadFailed ? (
              <p className="settings-error" role="alert" data-testid="local-reload-error">
                {t('settings.localData.loadError')}{' '}
                <button
                  type="button"
                  data-testid="local-reload-retry"
                  aria-label={`${t('settings.card.retry')} — ${t('settings.localData.title')}`}
                  onClick={() => { void reload(true); }}
                >
                  {t('settings.card.retry')}
                </button>
              </p>
            ) : rows.length === 0 && payload.datasets.every((d) => d.versions.length === 0 && d.lists_unrecorded.length === 0) ? (
              <p className="settings-status" data-testid="local-empty">{t('settings.localData.empty')}</p>
            ) : (
              <div data-testid="local-data-table" aria-busy={reloading || deleting}>
                {payload.datasets.map((dataset, index) => (
                  <SettingsVersionGroup
                    key={dataset.cfg_key}
                    dataset={dataset}
                    index={index}
                    entries={entriesById}
                    entryIndex={indexOf}
                    listsState={payload.lists_state}
                    selected={selected}
                    busy={busy}
                    reasonLine={reasonLine}
                    onToggle={(id) => {
                      setSelected((prev) => {
                        const next = new Set(prev);
                        if (next.has(id)) next.delete(id);
                        else next.add(id);
                        return next;
                      });
                    }}
                    onToggleAll={(ids, allTicked) => {
                      setSelected((prev) => {
                        const next = new Set(prev);
                        ids.forEach((id) => { if (allTicked) next.delete(id); else next.add(id); });
                        return next;
                      });
                    }}
                    openChip={openChip}
                    onChip={(id) => setOpenChip(openChip === id ? null : id)}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}

      {/* The "Map visualizations" card: its own component over the map store. The grid store is the only
          map path, so the card always renders. */}
      <SettingsMapData />

      {confirmRows ? (
        <SettingsDialog
          role="alertdialog"
          labelledBy="local-confirm-title"
          testId="local-delete-dialog"
          headingRef={confirmHeadingRef}
          focusKey="local-confirm"
          onClose={closeConfirm}
        >
          <h2 id="local-confirm-title" tabIndex={-1} ref={confirmHeadingRef}>
            {t('settings.localData.confirmTitle')}
          </h2>
          <p className="settings-status" data-testid="local-confirm-summary">
            {confirmSize === null
              ? t('settings.localData.confirmSummaryUnmeasured', tOptions({ count: plainInt(confirmRows.length) }))
              : t('settings.localData.confirmSummary', tOptions({
                  count: plainInt(confirmRows.length),
                  size: storedSizeText(t, confirmSize),
                }))}
          </p>
          <ul className="settings-update-list">
            {confirmRows.map((entry) => (
              <li key={entry.id} data-testid={`local-confirm-item-${entry.id}`}>
                {t('settings.localData.confirmItem', {
                  layer: datasetName(t, entry.dataset),
                  date: dateText(entry),
                  kind: kindText(entry),
                  size: storedSizeText(t, entry.size_bytes),
                })}
              </li>
            ))}
          </ul>
          {confirmPixelArea ? (
            <p className="settings-source-warning" data-testid="local-delete-warn-pixel-area">
              {t('settings.localData.warnPixelArea', { name: datasetName(t, 'pixel_area') })}
            </p>
          ) : null}
          {confirmCurrent ? (
            <p className="settings-source-warning" data-testid="local-delete-warn-current">
              {t('settings.localData.warnCurrent')}
            </p>
          ) : null}
          {confirmPermanent ? (
            <p className="settings-source-warning" data-testid="local-delete-warn-permanent">
              {t('settings.localData.warnPermanent')}
            </p>
          ) : null}
          <div className="settings-wizard-actions">
            <button type="button" data-testid="local-confirm-cancel" onClick={closeConfirm}>
              {t('settings.localData.confirmCancel')}
            </button>
            <button type="button" data-testid="local-confirm-delete" onClick={() => { void confirmDelete(); }}>
              {t('settings.localData.confirmDelete')}
            </button>
          </div>
        </SettingsDialog>
      ) : null}
    </section>
  );
};

export default SettingsLocalData;
