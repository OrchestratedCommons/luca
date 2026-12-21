// SPDX-License-Identifier: Apache-2.0
//
// Dataset config setups: the always-true "Setup in use (Global Settings)" status line, the Saved setups chooser,
// the always-shown Use-this-setup confirmation (one dataset status grid, a key of the symbols present, one
// keep-on-this-computer paragraph; opening Latest reads WRI's list first), rename / delete, and Save current
// choices as (exact editions or editions on a date). Loading writes all datasets or none; lists and their
// analyses are never touched.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import {
  applyDatasetProfile,
  deleteDatasetProfile,
  getDatasetProfiles,
  renameDatasetProfile,
  resolveDatasetProfile,
  saveDatasetProfile,
} from '../api/endpoints';
import type { DatasetProfile, DatasetProfileList, ProfilePlan, SourceConfigItem } from '../types/results';
import { LATEST_PROFILE, profileRefusalText, readWriListForSwitch } from '../lib/profileSwitch';
import { cardStatus, datasetName, listReadState, readsLocalCopy } from '../lib/sourceCard';
import { ageOf, day } from '../lib/dataUsed';
import { formatCostUsdBound } from '../lib/s3Reads';
import { getLocale } from '../lib/i18n';
import DatasetStatusGrid, { fromForTarget, type DatasetStatusGridRow } from './DatasetStatusGrid';
import SettingsDialog from './SettingsDialog';
import SettingsInfoChip from './SettingsInfoChip';

const LATEST = LATEST_PROFILE;

type Props = {
  onSourcesChanged: () => Promise<void> | void;
  sources?: SourceConfigItem[];
};

const trimSlash = (value: string | null | undefined): string => (value ?? '').replace(/\/+$/, '');

const DatasetProfileBar: React.FC<Props> = ({ onSourcesChanged, sources = [] }) => {
  const { t } = useTranslation('common');
  const [list, setList] = useState<DatasetProfileList | null>(null);
  const [chosen, setChosen] = useState('');
  const [plan, setPlan] = useState<ProfilePlan | null>(null);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [asOf, setAsOf] = useState('');
  const [keepMode, setKeepMode] = useState<'exact' | 'dated'>('exact');
  const [renaming, setRenaming] = useState('');
  const [dialog, setDialog] = useState<'goback' | 'save' | null>(null);
  const [reading, setReading] = useState(false);
  const [readFailure, setReadFailure] = useState<{ cause: string; savedDate: string | null } | null>(null);
  const [readDate, setReadDate] = useState<string | null>(null);
  const [chipOpen, setChipOpen] = useState(false);
  const goBackRef = useRef<HTMLButtonElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const confirmSeq = useRef(0);

  const refused = (err: unknown): string => profileRefusalText(t, err);
  const label = (n: string) => (n === LATEST ? t('dataUsed.latestProfile') : n);
  const causeText = (cause: string | null): string => t(`settings.upstreamCause.${cause || 'unknown'}`, {
    defaultValue: cause || t('settings.upstreamCause.unknown'),
  });
  const hasListCost = Boolean(list?.list_check_cost);
  const costText = list?.list_check_cost
    ? formatCostUsdBound(list.list_check_cost.max_cost_usd, getLocale())
    : '';
  const cardMap = new Map(sources.map((s) => [s.cfg_key, s]));
  const readState = listReadState(sources);
  const listDate = readState.kind === 'one' ? day(readState.date) : null;
  const listAge = listDate ? ageOf(t, listDate).text : '';

  const refresh = useCallback(async () => {
    try {
      const next = await getDatasetProfiles();
      setList(next);
      return next;
    } catch (err: unknown) {
      setError(refused(err));
      return null;
    }
    // Created once: `refused` reads `t`, which changes only with the UI language, and a new `refresh` would re-run
    // the profile load below on every language switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const close = () => {
    confirmSeq.current += 1;
    const back = dialog === 'save' ? saveRef : goBackRef;
    setDialog(null);
    setPlan(null);
    setAck(false);
    setRenaming('');
    setReading(false);
    setReadFailure(null);
    setReadDate(null);
    setTimeout(() => back.current?.focus(), 0);
  };

  const load = async (target: string, acknowledged: boolean) => {
    setBusy(true);
    setError('');
    try {
      await applyDatasetProfile(target, acknowledged);
      setMessage(target === LATEST
        ? t('settings.profiles.loadedLatest')
        : t('settings.profiles.loaded', { name: label(target) }));
      setChosen('');
      if (dialog) close();
      await refresh();
      await onSourcesChanged();
    } catch (err: unknown) {
      setError(refused(err));
    } finally {
      setBusy(false);
    }
  };

  const runLatestRead = async (seq: number, target: string) => {
    setReading(true);
    setReadFailure(null);
    setReadDate(null);
    setPlan(null);
    setAck(false);
    const result = await readWriListForSwitch();
    if (seq !== confirmSeq.current) return;
    if (result.ok) {
      setReadDate(day(result.listReadAt) ?? listDate);
      try {
        const next = await resolveDatasetProfile(target);
        if (seq !== confirmSeq.current) return;
        setReading(false);
        setPlan(next);
      } catch (err: unknown) {
        if (seq !== confirmSeq.current) return;
        setReading(false);
        setError(refused(err));
        setDialog(null);
      }
      return;
    }
    const cause = result.cause ?? 'unknown';
    const savedDate = day(result.listReadAt) ?? listDate;
    if (!savedDate) {
      setReading(false);
      setReadFailure({ cause, savedDate: null });
      return;
    }
    try {
      const next = await resolveDatasetProfile(target);
      if (seq !== confirmSeq.current) return;
      setReading(false);
      setReadFailure({ cause, savedDate });
      setPlan(next);
    } catch (err: unknown) {
      if (seq !== confirmSeq.current) return;
      setReading(false);
      setReadFailure({ cause, savedDate });
      setError(refused(err));
    }
  };

  // Use this setup: always the dry run first, then the confirmation; nothing is applied before its button.
  // Latest reads WRI's list first (while the dialog shows the reading state) and never advances Settings there.
  const openConfirm = async () => {
    if (!chosen) return;
    setMessage('');
    setError('');
    setPlan(null);
    setAck(false);
    setReading(false);
    setReadFailure(null);
    setReadDate(null);
    const seq = ++confirmSeq.current;
    if (chosen === LATEST) {
      setDialog('goback');
      await runLatestRead(seq, chosen);
      return;
    }
    try {
      const next = await resolveDatasetProfile(chosen);
      if (seq !== confirmSeq.current) return;
      setPlan(next);
      setDialog('goback');
    } catch (err: unknown) {
      if (seq === confirmSeq.current) setError(refused(err));
    }
  };

  const retryLatestRead = async () => {
    const seq = ++confirmSeq.current;
    await runLatestRead(seq, chosen);
  };

  const openSave = () => {
    setMessage('');
    setError('');
    setKeepMode('exact');
    setAsOf('');
    setDialog('save');
  };

  const save = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const body = { name, as_of: keepMode === 'dated' ? (asOf || null) : null };
      setList(await saveDatasetProfile(body));
      setMessage(t('settings.profiles.saved', { name: name.trim() }));
      setName('');
      setAsOf('');
      setKeepMode('exact');
      close();
    } catch (err: unknown) {
      setError(refused(err));
    } finally {
      setBusy(false);
    }
  };

  const rename = async () => {
    try {
      setList(await renameDatasetProfile(chosen, renaming));
      setChosen(renaming.trim());
      close();
    } catch (err: unknown) {
      setError(refused(err));
    }
  };

  const remove = async () => {
    try {
      setList(await deleteDatasetProfile(chosen));
      setChosen('');
      close();
    } catch (err: unknown) {
      setError(refused(err));
    }
  };

  const unresolved = plan ? Object.keys(plan.refused).length > 0 : false;
  const billed = plan ? plan.billed.length > 0 : false;
  const failureNoList = Boolean(readFailure && !readFailure.savedDate);
  const canLoad = Boolean(plan) && !busy && !reading && !failureNoList && !unresolved && (!billed || ack);
  const active = list?.active ?? null;
  const state = list?.state ?? 'none';
  const activeName = active?.name ?? null;
  const latestChosen = chosen === LATEST;

  const optionLabel = (p: DatasetProfile): string => {
    if (p.payload.as_of) return t('settings.profiles.optionDated', { name: p.name, date: p.payload.as_of });
    const entries = Object.values(p.payload.datasets ?? {});
    if (entries.length > 0 && entries.every((e) => e.version === 'latest')) {
      return t('settings.profiles.optionFollow', { name: p.name });
    }
    return p.name;
  };

  const modifiedDatasetNames = (): string[] => {
    const resolved = active?.resolved ?? {};
    const out: string[] = [];
    for (const [key, rec] of Object.entries(resolved)) {
      const card = cardMap.get(key);
      if (!card) continue;
      const kindDiffers = (card.source_kind ?? '') !== (rec.source_kind ?? '');
      const locationDiffers = trimSlash(card.location) !== trimSlash(rec.location);
      if (kindDiffers || locationDiffers) out.push(datasetName(t, key));
    }
    return out;
  };

  let mainStatus = '';
  let currencyStatus: string | null = null;
  if (!active || state === 'none') {
    mainStatus = t('settings.profiles.activeNone');
  } else {
    const name = label(active.name ?? '');
    const loaded = day(active.applied_at) ?? '';
    if (state === 'modified') {
      mainStatus = t('settings.profiles.activeApplied', { name, date: loaded });
      const changed = modifiedDatasetNames();
      currencyStatus = changed.length > 0
        ? t('settings.profiles.activeModified', { datasets: changed.join(', '), name })
        : t('settings.profiles.activeModifiedNoNames', { name });
    } else if (active.as_of) {
      mainStatus = t('settings.profiles.activeDated', { name, asOf: active.as_of, date: loaded });
      currencyStatus = t('settings.profiles.datedReminder');
    } else if (activeName === LATEST) {
      mainStatus = t('settings.profiles.activeLatest', { date: loaded });
      currencyStatus = hasListCost
        ? t('settings.profiles.latestFollows', { cost: costText })
        : t('settings.profiles.latestFollowsNoCost');
    } else {
      mainStatus = t('settings.profiles.activeApplied', { name, date: loaded });
      const newerCards = sources.filter((s) => cardStatus(s, null) === 'newer');
      const notChecked = sources.some((s) => {
        const st = cardStatus(s, null);
        return st !== null && st !== 'up_to_date' && st !== 'newer';
      });
      if (newerCards.length > 0) {
        currencyStatus = listDate
          ? t('settings.profiles.newerInList', { count: newerCards.length, date: listDate, age: listAge, name })
          : t('settings.profiles.newerInListNoDate', { count: newerCards.length, name });
      } else if (notChecked || !listDate) {
        currencyStatus = t('settings.profiles.scopeCompare');
      } else {
        const localCopies = sources.filter((s) => readsLocalCopy(s));
        if (localCopies.length > 0) {
          currencyStatus = t('settings.profiles.matchesListLocal', {
            count: localCopies.length,
            date: listDate,
            age: listAge,
            datasets: localCopies.map((s) => datasetName(t, s.cfg_key)).join(', '),
          });
        } else {
          currencyStatus = t('settings.profiles.matchesList', { date: listDate, age: listAge });
        }
      }
    }
  }

  // ── plan/data grid wording ───────────────────────────────────────────────────
  const fromForCard = (card: SourceConfigItem | undefined): { text: string; billed: boolean; local: boolean } => {
    if (!card) return { text: '', billed: false, local: false };
    if (card.source_kind === 's3') return fromForTarget(t, 's3');
    return fromForTarget(t, readsLocalCopy(card) ? 'local' : 'folder');
  };

  const buildGridRows = (currentPlan: ProfilePlan): DatasetStatusGridRow[] => {
    const skipped = currentPlan.skipped ?? {};
    const keys: string[] = sources.map((s) => s.cfg_key);
    const add = (key: string) => { if (!keys.includes(key)) keys.push(key); };
    for (const key of Object.keys(currentPlan.datasets)) add(key);
    for (const key of Object.keys(skipped)) add(key);
    for (const key of Object.keys(currentPlan.refused)) add(key);
    const rows: DatasetStatusGridRow[] = keys.map((key) => {
      const card = cardMap.get(key);
      const group = card?.group === 'emissions' ? 'emissions' : null;
      const now = card?.edition_date ?? '';
      const p = currentPlan.datasets[key];
      if (p) {
        const source = fromForTarget(t, p.target);
        const next = p.edition_date ?? '';
        const nextSymbol = now && next && now === next
          ? 'same'
          : now && next && next > now
            ? 'newer'
            : undefined;
        const noteTitle = p.note && p.note !== 'no_local_copy_of_latest'
          ? t(`settings.profiles.note.${p.note}`, { defaultValue: p.note })
          : undefined;
        const note = p.note === 'no_local_copy_of_latest' && card && readsLocalCopy(card)
          ? t('settings.profiles.rowOlderLocal')
          : undefined;
        return {
          key,
          dataset: datasetName(t, key),
          group,
          now,
          next,
          nextTitle: noteTitle,
          nextSymbol,
          from: source.text,
          billed: Boolean(p.billed || p.target === 's3'),
          local: source.local,
          note,
        };
      }
      const currentSource = fromForCard(card);
      const skipCode = skipped[key];
      if (skipCode) {
        return {
          key,
          dataset: datasetName(t, key),
          group,
          now,
          next: '',
          nextText: t('settings.profiles.cellUnchanged'),
          nextTitle: t(`settings.profiles.skippedReason.${skipCode}`, {
            defaultValue: t('settings.profiles.skippedReason.unknown'),
          }),
          from: currentSource.text,
          billed: currentSource.billed,
          local: currentSource.local,
        };
      }
      const refuseCode = currentPlan.refused[key];
      if (refuseCode) {
        return {
          key,
          dataset: datasetName(t, key),
          group,
          now,
          next: '',
          nextText: t(`settings.profiles.refused.${refuseCode}`, {
            defaultValue: t('settings.profiles.refused.unknown'),
          }),
          nextTitle: t('settings.profiles.planRefused', {
            dataset: datasetName(t, key),
            reason: t(`settings.profiles.refused.${refuseCode}`, { defaultValue: t('settings.profiles.refused.unknown') }),
          }),
          from: currentSource.text,
          billed: currentSource.billed,
          local: currentSource.local,
        };
      }
      return {
        key,
        dataset: datasetName(t, key),
        group,
        now,
        next: '',
        nextText: t('settings.profiles.cellUnchanged'),
        from: currentSource.text,
        billed: currentSource.billed,
        local: currentSource.local,
      };
    });
    return [
      ...rows.filter((r) => r.group !== 'emissions'),
      ...rows.filter((r) => r.group === 'emissions'),
    ];
  };

  const renderPlanDialog = () => {
    if (reading) {
      return (
        <>
          <h2 id="profile-goback-title" ref={headingRef} tabIndex={-1}>
            {t('settings.header.goBackTitle', { name: label(chosen) })}
          </h2>
          <p className="settings-status" data-testid="profile-reading">
            {hasListCost
              ? t('settings.profiles.readingList', { cost: costText })
              : t('settings.profiles.readingListNoCost')}
          </p>
          <div className="settings-wizard-actions">
            <button type="button" data-testid="profile-goback-cancel" onClick={close}>{t('settings.wizard.cancel')}</button>
            <button type="button" data-testid="profile-load" disabled>
              {t('settings.profiles.load')}
              {latestChosen ? (
                <>
                  <span aria-hidden="true" title={t('settings.wizard.billedHidden')}> $</span>
                  <span className="visually-hidden"> ({t('settings.wizard.billedHidden')})</span>
                </>
              ) : null}
            </button>
          </div>
        </>
      );
    }

    const gridRows = plan ? buildGridRows(plan) : [];
    const showLocalHelp = latestChosen && gridRows.some((r) => r.billed);
    const gridLabels = {
      dataset: t('settings.profiles.colDataset'),
      now: t('settings.profiles.colNow'),
      next: latestChosen ? t('settings.profiles.colLatest') : t('settings.profiles.colWithSetup'),
      from: t('settings.profiles.colFrom'),
    };

    return (
      <>
        <h2 id="profile-goback-title" ref={headingRef} tabIndex={-1}>
          {t('settings.header.goBackTitle', { name: label(chosen) })}
        </h2>
        {readFailure ? (
          <p className="settings-error" role="alert" data-testid="profile-read-failed">
            {readFailure.savedDate
              ? t('settings.profiles.readFailed', {
                cause: causeText(readFailure.cause),
                date: readFailure.savedDate,
                age: ageOf(t, readFailure.savedDate).text,
              })
              : t('settings.profiles.readFailedNoList', { cause: causeText(readFailure.cause) })}
          </p>
        ) : null}
        {plan ? (
          <>
            {latestChosen ? (
              readFailure ? null : (
                <>
                  <p className="settings-status" data-testid="profile-latest-lead">
                    {t('settings.profiles.latestLead', {
                      date: readDate ?? day(new Date().toISOString()) ?? '',
                    })}
                  </p>
                  <p className="settings-status" data-testid="profile-latest-promise">
                    {t('settings.profiles.latestPromise')}
                  </p>
                </>
              )
            ) : (
              <p className="settings-status" data-testid="profile-plan-title">{t('settings.profiles.planTitle')}</p>
            )}
            <div className="settings-profile-plan" data-testid="profile-plan">
              <DatasetStatusGrid
                labels={gridLabels}
                rows={gridRows}
                groupLabel={t('settings.profiles.planEfGroup')}
                groupTestId="profile-plan-ef-heading"
                testIdPrefix="dataset-status"
                keyNote={showLocalHelp ? t('settings.profiles.keyAnyLocal') : undefined}
              />
            </div>
            {showLocalHelp ? (
              <section className="settings-profile-keep-local" data-testid="profile-keep-local">
                <h3>{t('settings.profiles.keepLocalHeading')}</h3>
                <ol>
                  <li>
                    <Trans
                      t={t}
                      i18nKey="settings.profiles.keepLocalStep1"
                      values={{ cancel: t('settings.wizard.cancel') }}
                      components={{ b: <strong /> }}
                    />
                  </li>
                  <li>
                    <Trans
                      t={t}
                      i18nKey="settings.profiles.keepLocalStep2"
                      values={{
                        change: t('settings.card.change'),
                        download: t('settings.wizard.optionB'),
                      }}
                      components={{ b: <strong /> }}
                    />
                  </li>
                  <li>
                    <Trans
                      t={t}
                      i18nKey="settings.profiles.keepLocalStep3"
                      values={{ latest: t('dataUsed.latestProfile') }}
                      components={{ b: <strong /> }}
                    />
                  </li>
                </ol>
                <p>{t('settings.profiles.keepLocalNewer')}</p>
                <p>
                  <a
                    href={'/guide/06-settings#' + t('settings.profiles.keepLocalAnchor')}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t('settings.profiles.keepLocalMore')}
                  </a>
                </p>
              </section>
            ) : null}
            {plan.as_of ? (
              <p className="settings-status" data-testid="profile-dated-note">
                {t('settings.profiles.useDatedNote', { asOf: plan.as_of })}
              </p>
            ) : null}
            <p className="settings-status" data-testid="profile-keeps-lists">
              {t('settings.profiles.useKeepsLists')}
              {plan.as_of ? ` ${t('settings.profiles.useReturnHint')}` : ''}
            </p>
            {unresolved ? <p className="settings-error" role="alert">{t('settings.profiles.unresolvedNote')}</p> : null}
            {billed && !unresolved ? (
              <label className="settings-source-checkbox">
                <input type="checkbox" data-testid="profile-ack" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                <span><span aria-hidden="true">$ </span>{t('settings.profiles.ack')}</span>
              </label>
            ) : null}
            {chosen !== LATEST && chosen !== '' ? (
              <div className="settings-profile-manage">
                <label>
                  {t('settings.profiles.renameLabel')}
                  <input type="text" data-testid="profile-rename-input" value={renaming} onChange={(e) => setRenaming(e.target.value)} />
                </label>
                <button type="button" data-testid="profile-rename" disabled={!renaming.trim()} onClick={() => void rename()}>
                  {t('settings.profiles.renameSave')}
                </button>
                <button type="button" data-testid="profile-delete" aria-describedby="profile-delete-note" onClick={() => void remove()}>
                  {t('settings.profiles.delete')}
                </button>
                <span className="settings-status" id="profile-delete-note">{t('settings.profiles.deleteNote')}</span>
              </div>
            ) : null}
          </>
        ) : null}
        {error ? <p className="settings-error" role="alert" data-testid="profile-error">{error}</p> : null}
        <div className="settings-wizard-actions">
          {readFailure ? (
            <button type="button" data-testid="profile-try-again" onClick={() => void retryLatestRead()}>
              {t('settings.profiles.tryAgain')}
            </button>
          ) : null}
          <button type="button" data-testid="profile-goback-cancel" onClick={close}>{t('settings.wizard.cancel')}</button>
          <button type="button" data-testid="profile-load" disabled={!canLoad} onClick={() => void load(chosen, ack)}>
            {t('settings.profiles.load')}
            {billed || latestChosen ? (
              <>
                <span aria-hidden="true" title={t('settings.wizard.billedHidden')}> $</span>
                <span className="visually-hidden"> ({t('settings.wizard.billedHidden')})</span>
              </>
            ) : null}
          </button>
        </div>
      </>
    );
  };

  return (
    <div className="settings-profiles-wrap" data-testid="dataset-profiles">
      <div className="settings-profiles-status">
        <p className="settings-status" data-testid="profile-active" data-state={state} role="status">
          <span>{t('settings.header.setupInUse')}</span>{' '}
          <SettingsInfoChip
            id="setup-in-use"
            idPrefix="setup"
            ariaLabel={t('settings.chipAbout', { field: t('settings.header.setupInUse') })}
            text={t('settings.profiles.latestInfo')}
            open={chipOpen}
            onToggle={() => setChipOpen(!chipOpen)}
          />{' '}
          {mainStatus}
        </p>
        {currencyStatus ? (
          <p className="settings-status" data-testid="profile-currency">{currencyStatus}</p>
        ) : null}
      </div>
      <div className="settings-sources-header-row settings-profiles">
        <label>
          {t('settings.header.savedSetups')}{' '}
          <select
            data-testid="profile-select"
            value={chosen}
            onChange={(e) => { setChosen(e.target.value); setMessage(''); setError(''); }}
          >
            <option value="">{t('settings.profiles.selectPlaceholder')}</option>
            <option value={LATEST}>{t('dataUsed.latestProfile')}</option>
            {(list?.profiles ?? []).map((p) => (
              <option key={p.name} value={p.name}>{optionLabel(p)}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          ref={goBackRef}
          data-testid="profile-goback"
          disabled={busy || !chosen}
          title={latestChosen
            ? (hasListCost
              ? t('settings.header.goBackLatestTitle', { cost: costText })
              : t('settings.header.goBackLatestTitleNoCost'))
            : undefined}
          onClick={() => void openConfirm()}
        >
          {latestChosen ? t('settings.header.goBackLatest') : t('settings.header.goBack')}
        </button>
        <button type="button" ref={saveRef} data-testid="profile-save-open" onClick={openSave}>
          {t('settings.header.saveSetup')}
        </button>
        {message ? <p className="settings-probe-result is-ok" role="status" data-testid="profile-message">{message}</p> : null}
        {error && !dialog ? <p className="settings-error" role="alert" data-testid="profile-error">{error}</p> : null}
      </div>

      {dialog === 'goback' ? (
        <SettingsDialog labelledBy="profile-goback-title" testId="profile-goback-dialog" onClose={close} headingRef={headingRef}>
          {renderPlanDialog()}
        </SettingsDialog>
      ) : null}

      {dialog === 'save' ? (
        <SettingsDialog labelledBy="profile-save-title" testId="profile-save-dialog" onClose={close} headingRef={headingRef}>
          <h2 id="profile-save-title" ref={headingRef} tabIndex={-1}>{t('settings.profiles.saveTitle')}</h2>
          <fieldset className="settings-profile-save" data-testid="profile-save-form">
            <legend>{t('settings.profiles.keepLegend')}</legend>
            <label>
              {t('settings.profiles.nameLabel')}
              <input type="text" data-testid="profile-name-input" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="settings-source-checkbox">
              <input
                type="radio"
                name="profile-keep"
                data-testid="profile-keep-exact"
                checked={keepMode === 'exact'}
                onChange={() => setKeepMode('exact')}
              />
              <span>
                {t('settings.profiles.keepExact')}
                <span className="settings-status"> {t('settings.profiles.keepExactHint')}</span>
              </span>
            </label>
            <label className="settings-source-checkbox">
              <input
                type="radio"
                name="profile-keep"
                data-testid="profile-keep-dated"
                checked={keepMode === 'dated'}
                onChange={() => setKeepMode('dated')}
              />
              <span>
                {t('settings.profiles.keepDated')}{' '}
                <input type="date" data-testid="profile-asof-input" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
                <span className="settings-status"> {t('settings.profiles.keepDatedHint')}</span>
              </span>
            </label>
          </fieldset>
          <p className="settings-status" data-testid="profile-save-note">{t('settings.profiles.saveNote')}</p>
          {error ? <p className="settings-error" role="alert" data-testid="profile-error">{error}</p> : null}
          <div className="settings-wizard-actions">
            <button type="button" data-testid="profile-save-cancel" onClick={close}>{t('settings.wizard.cancel')}</button>
            <button
              type="button"
              data-testid="profile-save"
              disabled={busy || !name.trim() || (keepMode === 'dated' && !asOf)}
              onClick={() => void save()}
            >
              {t('settings.profiles.save')}
            </button>
          </div>
        </SettingsDialog>
      ) : null}
    </div>
  );
};

export default DatasetProfileBar;
