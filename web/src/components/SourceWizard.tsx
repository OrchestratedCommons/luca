// SPDX-License-Identifier: Apache-2.0
//
// The per-dataset wizard behind a card's Change button. Three paths:
//   A  WRI online, always the latest   -> [credential] -> confirm  [ Use WRI online $ ]
//   B  Download a copy to this computer -> [version] -> (copy already here -> confirm [ Use this copy ])
//                                                    | ([credential] -> destination -> confirm [ Start download $ ])
//   C  A folder I already have          -> folder -> is it WRI's? -> confirm [ Use this folder ]
// Nothing is written before a confirm press: Cancel / X / Esc discards everything typed. The credential step
// appears only when no working shared AWS credential exists and only on a branch that bills, so step counts are honest
// and never padded. Every confirm re-reads the dataset first and refuses to write when it changed meanwhile. Path C runs
// only the free local zarr-shape check.
//
// Step 1 opens with NO option picked and only Cancel; Next appears once one is. The free STS check is the page's ONE
// shared check (sharedS3Check: once per page load, again only when the credential changes), never re-run on open; path C
// never waits for it, and A/B picked while it runs shows a disabled "Checking your AWS key…" Next. Path C's folder field
// starts at the dataset's current folder and Browse opens at its parent (read scope: the read-only browse roots too).

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  adoptSourceFolder,
  checkS3Credential,
  getDownloadPreflight,
  getSourceSettings,
  getSourceSize,
  probeSourceSetting,
  putSourceSetting,
  readUpstreamManifest,
  selectSourceVersion,
  startSourceDownload,
} from '../api/endpoints';
import type {
  DatasetVersionItem,
  DownloadPreflightResponse,
  S3CredentialCheckResult,
  SourceConfigItem,
  SourceProbeResult,
  SourceSizeResponse,
} from '../types/results';
import { day } from '../lib/dataUsed';
import { datasetName, fmtGb, probeMessage } from '../lib/sourceCard';
import { s3CheckMessage } from '../lib/s3CheckMessage';
import type { SharedS3Check } from '../lib/sharedS3Check';
import DirectoryPicker, { parentFolder } from './DirectoryPicker';
import RadioOption from './RadioOption';
import SettingsDialog from './SettingsDialog';

type Path = 'A' | 'B' | 'C';
type Step = 'choose' | 'cred' | 'confirmA' | 'version' | 'confirmCopy' | 'dest' | 'confirmB' | 'folder' | 'link' | 'confirmC';
const LATEST = '__latest__';
const LOCAL_ORIGINS = new Set(['downloaded', 'adopted', 'user_designated']);

type Props = {
  source: SourceConfigItem;
  /** a download of this dataset is running: the wizard opens read-only */
  downloadRunning?: boolean;
  onClose: () => void;
  onDone: () => Promise<void> | void;
  /** The page's ONE check of the shared AWS key (never re-run by opening the wizard) */
  s3Check: SharedS3Check;
};

/** The folder this dataset reads now: its local location, else the selected local version's path */
const currentFolder = (s: SourceConfigItem): string =>
  s.source_kind === 'local' ? s.location ?? '' : s.selected_version?.local_path ?? '';

/** The fields a confirm compares with a fresh read before writing ("This dataset changed while you were here"). */
const identity = (s: SourceConfigItem | undefined): string =>
  JSON.stringify(s ? [s.source_kind, s.location, s.selected_version?.version_id ?? null, Boolean(s.requester_pays)] : null);

const SourceWizard: React.FC<Props> = ({ source, downloadRunning = false, onClose, onDone, s3Check }) => {
  const { t } = useTranslation('common');
  const key = source.cfg_key;
  const name = datasetName(t, key);
  const opened = useRef(identity(source));
  const headingRef = useRef<HTMLHeadingElement>(null);

  const recommended: Path | null =
    source.recommended_sourcing === 'read_s3' ? 'A' : source.recommended_sourcing === 'download_local' ? 'B' : null;
  // nothing is picked on open (the Recommended badge still names the suggestion)
  const [path, setPath] = useState<Path | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  // null = the shared check has not settled yet
  const credOk: boolean | null = s3Check.result ? Boolean(s3Check.result.valid) : s3Check.failed ? false : null;
  const [username, setUsername] = useState(source.username ?? '');
  const [secret, setSecret] = useState('');
  const [credCheck, setCredCheck] = useState<S3CredentialCheckResult | null>(null);
  const [credChecked, setCredChecked] = useState('');
  const [credError, setCredError] = useState('');
  const [credBusy, setCredBusy] = useState(false);
  const [version, setVersion] = useState(LATEST);
  const [showOlder, setShowOlder] = useState(false);
  const [destination, setDestination] = useState('');
  const [preflight, setPreflight] = useState<DownloadPreflightResponse | null>(null);
  const [preflightError, setPreflightError] = useState('');
  const [size, setSize] = useState<SourceSizeResponse | null>(null);
  const [sizeBusy, setSizeBusy] = useState(false);
  const [sizeError, setSizeError] = useState('');
  const [ack, setAck] = useState(false);
  const [folder, setFolder] = useState(() => currentFolder(source));
  const [link, setLink] = useState(Boolean(source.manifest_entry_name));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [probeFailure, setProbeFailure] = useState<SourceProbeResult | null>(null);

  // the page's shared STS check (a working shared credential skips the credential step): started in the background
  // only when no result exists and none is running — opening the wizard never re-runs a settled check
  const { ensure } = s3Check;
  useEffect(() => { ensure(); }, [ensure]);
  useEffect(() => {
    let cancelled = false;
    getSourceSize(key, false)
      .then((s) => { if (!cancelled && s) setSize(s); })
      .catch(() => { /* size stays unknown */ });
    return () => { cancelled = true; };
  }, [key]);

  const localVersions = useMemo<DatasetVersionItem[]>(
    () => (source.versions ?? []).filter(
      (v) => LOCAL_ORIGINS.has(v.origin) && v.state !== 'scan_failed' && v.local_path
        && !(source.source_kind === 'local' && v.local_path === source.location),
    ),
    [source],
  );
  const olderSeen = (source.versions ?? []).filter((v) => v.origin === 'upstream');
  const needCred = credOk !== true;

  const steps: Step[] = useMemo(() => {
    if (path === null) return ['choose'];
    if (path === 'A') return ['choose', ...(needCred ? (['cred'] as Step[]) : []), 'confirmA'];
    if (path === 'C') return ['choose', 'folder', 'link', 'confirmC'];
    const head: Step[] = ['choose', ...(localVersions.length > 0 ? (['version'] as Step[]) : [])];
    if (version !== LATEST) return [...head, 'confirmCopy'];
    return [...head, ...(needCred ? (['cred'] as Step[]) : []), 'dest', 'confirmB'];
  }, [path, needCred, localVersions.length, version]);
  const step = steps[Math.min(stepIndex, steps.length - 1)];


  const clearOutcome = () => { setError(''); setProbeFailure(null); };
  const go = (delta: number) => { clearOutcome(); setAck(false); setStepIndex((i) => Math.max(0, Math.min(steps.length - 1, i + delta))); };

  // ── the credential step ────────────────────────────────────────────────────────────────────────────────
  const typedPair = (): { username: string; secret: string } | undefined => {
    const u = username.trim();
    const s = secret.trim();
    return u && s ? { username: u, secret: s } : undefined;
  };
  // the stored access key id shown back with an empty secret is the credential in use, never a half pair
  const halfPair = (): boolean => {
    const u = username.trim();
    const s = secret.trim();
    if (!s && (!u || u === (source.username ?? '').trim())) return false;
    return (u !== '') !== (s !== '');
  };
  const credFingerprint = JSON.stringify(typedPair() ?? null);
  const credPassed = Boolean(credCheck?.valid) && credChecked === credFingerprint;
  const runCredCheck = async () => {
    if (credBusy) return;
    if (halfPair()) {
      setCredError(t('settings.credentialPairRequired'));
      return;
    }
    setCredBusy(true);
    setCredError('');
    setCredCheck(null);
    try {
      const fp = credFingerprint;
      const result = await checkS3Credential(typedPair());
      setCredCheck(result);
      setCredChecked(result.valid ? fp : '');
    } catch (err: unknown) {
      setCredError(t('settings.probeRefused', { detail: err instanceof Error && err.message ? err.message : String(err) }));
    } finally {
      setCredBusy(false);
    }
  };

  // ── the destination step ───────────────────────────────────────────────────────────────────────────────
  const onDestination = async (dir: string) => {
    setDestination(dir);
    setPreflight(null);
    setPreflightError('');
    if (!dir.trim()) return;
    try {
      setPreflight(await getDownloadPreflight(key, dir));
    } catch (err: unknown) {
      const code = err instanceof Error ? err.message : '';
      setPreflightError(t(`settings.downloadRefused.${code || 'not_under_download_root'}`, { defaultValue: code }));
    }
  };
  const checkSize = async () => {
    setSizeBusy(true);
    setSizeError('');
    try {
      setSize(await getSourceSize(key, true));
    } catch (err: unknown) {
      const code = err instanceof Error ? err.message : '';
      setSizeError(code ? t(`settings.downloadRefused.${code}`, { defaultValue: code }) : t('settings.sizeFailed'));
    } finally {
      setSizeBusy(false);
    }
  };
  const needBytes = size?.bytes ?? null;
  const notEnoughSpace = preflight?.free_bytes != null && needBytes != null && preflight.free_bytes < needBytes;
  const destReason = !destination.trim()
    ? t('settings.wizard.destNeedsFolder')
    : preflightError
      ? preflightError
      : !preflight
        ? ''
        : !preflight.writable
          ? t('settings.downloadNotWritable')
          : notEnoughSpace
            ? t('settings.downloadNotEnoughSpace')
            : '';
  const destOk = destination.trim() !== '' && preflight !== null && !destReason;

  // ── the confirm presses ────────────────────────────────────────────────────────────────────────────────
  const unchanged = async (): Promise<boolean> => {
    const fresh = (await getSourceSettings()).sources?.find((s) => s.cfg_key === key);
    if (identity(fresh) !== opened.current) {
      setError(t('settings.wizard.changedWhileHere'));
      return false;
    }
    return true;
  };
  const refusal = (err: unknown, family: 'downloadRefused' | 'versionRefused'): string => {
    const code = err instanceof Error ? err.message : '';
    return t(`settings.${family}.${code || 'unknown'}`, { defaultValue: code || t('settings.saveFailed') });
  };

  /** Switching to S3: read the WRI manifest entry -> test the store -> save. Any failure saves nothing. */
  const pointAtWri = async (): Promise<boolean> => {
    const pair = typedPair();
    if (!source.manifest_entry_name) {
      // WRI publishes this store but its manifest does not list it: probe and save its published location, no manifest read
      if (!source.published_location) return false; // nothing known about it: path A is not offered
      const published = { source_kind: 's3' as const, location: source.published_location, requester_pays: true, ...(pair ?? {}) };
      const check = await probeSourceSetting(key, published);
      if (check.outcome !== 'ok') {
        setProbeFailure(check);
        setError(t('settings.connectionFailed', { reason: probeMessage(t, check) }));
        return false;
      }
      await putSourceSetting(key, published);
      return true;
    }
    const manifest = await readUpstreamManifest({ acknowledge_requester_pays: true, ...(pair ?? {}) });
    if (!manifest.ok) {
      const cause = t(`settings.upstreamCause.${manifest.cause ?? 'unknown'}`, { code: manifest.aws_error_code || '', defaultValue: manifest.cause ?? '' });
      setError(t('settings.manifestReadFailed', { cause }));
      return false;
    }
    const entry = manifest.entries.find((e) => e.cfg_key === key);
    if (!entry?.location) {
      setError(t('settings.manifestEntryMissing', { entry: entry?.entry_name ?? source.manifest_entry_name ?? key }));
      return false;
    }
    const body = { source_kind: 's3' as const, location: entry.location, requester_pays: true, ...(pair ?? {}) };
    const probe = await probeSourceSetting(key, body);
    if (probe.outcome !== 'ok') {
      setProbeFailure(probe);
      setError(t('settings.connectionFailed', { reason: probeMessage(t, probe) }));
      return false;
    }
    await putSourceSetting(key, body);
    return true;
  };

  const finish = async () => {
    // a key typed here was saved with the source: the shared credential changed, so its check runs again
    if (typedPair()) s3Check.recheck();
    await onDone();
    onClose();
  };

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    clearOutcome();
    try {
      if (!(await unchanged())) return;
      if (step === 'confirmA') {
        if (await pointAtWri()) await finish();
      } else if (step === 'confirmB') {
        const alreadyWri = source.source_kind === 's3' && !typedPair();
        if (!alreadyWri && !(await pointAtWri())) return;
        try {
          await startSourceDownload(key, { destination: destination.trim(), acknowledge_cost: true });
        } catch (err: unknown) {
          setError(refusal(err, 'downloadRefused'));
          if (!alreadyWri) {
            if (typedPair()) s3Check.recheck(); // the source (and any typed key) was saved before the refusal
            await onDone();
          }
          return;
        }
        await finish();
      } else if (step === 'confirmCopy') {
        await selectSourceVersion(key, { target: 'version', version_id: version });
        await finish();
      } else if (step === 'confirmC') {
        const row = await adoptSourceFolder(key, { path: folder.trim(), link: link && Boolean(source.manifest_entry_name) });
        await selectSourceVersion(key, { target: 'version', version_id: row.version_id });
        await finish();
      }
    } catch (err: unknown) {
      setError(refusal(err, step === 'confirmC' || step === 'confirmCopy' ? 'versionRefused' : 'downloadRefused'));
    } finally {
      setBusy(false);
    }
  };

  // ── rendering ──────────────────────────────────────────────────────────────────────────────────────────
  const billed = (label: string) => (
    <>
      {label} <span aria-hidden="true" title={t('settings.wizard.billedHidden')}>$</span>
      <span className="visually-hidden"> ({t('settings.wizard.billedHidden')})</span>
    </>
  );
  // collapsed by default; two bullets, no "$" legend inside the wizard
  const costDetails = (
    <details className="settings-wizard-costs" data-testid={`wizard-costs-${key}`}>
      <summary>{t('settings.wizard.costDetails')}</summary>
      <ul>
        <li className="settings-source-warning">{t('settings.wizard.costPay')}</li>
        <li className="settings-source-warning">{t('settings.wizard.costPrivacy')}</li>
      </ul>
    </details>
  );
  const option = (id: string, checked: boolean, onPick: () => void, label: React.ReactNode, help: string, opts: { disabled?: boolean; badge?: boolean; testId: string }) => (
    <RadioOption
      id={id}
      name={`wizard-${key}-${step}`}
      checked={checked}
      onChange={onPick}
      label={label}
      help={help}
      disabled={opts.disabled}
      testId={opts.testId}
      helpMarker
      badge={opts.badge ? <span className="settings-badge is-live" data-testid={`${opts.testId}-recommended`}>{t('settings.wizard.recommended')}</span> : undefined}
    />
  );

  let heading = '';
  let body: React.ReactNode = null;
  let nextDisabled = false;
  let nextReason = '';
  let nextLabel = t('settings.wizard.next');
  let confirmLabel: React.ReactNode = null;
  let confirmTestId = '';
  // one plain sentence above the buttons: what pressing the confirm bills NOW
  let billedNow = '';

  const versionLabel = (v: DatasetVersionItem): string =>
    v.origin === 'downloaded'
      ? t('settings.wizard.versionCopy', { date: day(v.version_date ?? v.updatetime ?? v.copied_at) ?? '—' })
      : v.origin === 'adopted'
        ? t('settings.versionOptionAdopted', { path: v.local_path ?? '' })
        : t('settings.versionOptionUserDesignated', { path: v.local_path ?? '' });
  const chosenVersion = localVersions.find((v) => v.version_id === version) ?? null;

  if (downloadRunning) {
    heading = name;
    body = <p className="settings-status" role="status" data-testid={`wizard-download-running-${key}`}>{t('settings.wizard.downloadRunning')}</p>;
  } else if (step === 'choose') {
    heading = t('settings.wizard.chooseQuestion', { name });
    const inManifest = Boolean(source.manifest_entry_name);
    const published = !inManifest && Boolean(source.published_location);
    const offerA = inManifest || published;
    // path C never waits for the key check; A/B picked while it runs wait with a named label
    const waitingForKey = path !== null && path !== 'C' && credOk === null;
    nextDisabled = path === null || waitingForKey;
    if (waitingForKey) nextLabel = t('settings.wizard.checkingKey');
    body = (
      <fieldset className="settings-wizard-choice" role="radiogroup" data-testid={`wizard-choice-${key}`}>
        <legend className="visually-hidden">{heading}</legend>
        {option(`wiz-${key}-a`, path === 'A' && offerA, () => { if (!offerA) return; setPath('A'); setStepIndex(0); }, t('settings.wizard.optionA'), inManifest ? t('settings.wizard.optionAHelp') : published ? t('settings.wizard.optionAPublished') : t('settings.wizard.notInManifest'), { disabled: !offerA, badge: recommended === 'A' && offerA, testId: `wizard-path-a-${key}` })}
        {option(`wiz-${key}-b`, path === 'B', () => { setPath('B'); setStepIndex(0); }, t('settings.wizard.optionB'), t('settings.wizard.optionBHelp'), { badge: recommended === 'B', testId: `wizard-path-b-${key}` })}
        {option(`wiz-${key}-c`, path === 'C', () => { setPath('C'); setStepIndex(0); }, t('settings.wizard.optionC'), t('settings.wizard.optionCHelp'), { testId: `wizard-path-c-${key}` })}
      </fieldset>
    );
  } else if (step === 'cred') {
    heading = t('settings.wizard.credTitle');
    nextDisabled = !credPassed;
    nextReason = credPassed ? '' : t('settings.wizard.credNeedsCheck');
    body = (
      <>
        <p className="settings-status settings-wizard-help" data-wizard-help="true">{t('settings.wizard.credHelp')}</p>
        <label>
          {t('settings.accessKeyId')}
          <input type="text" autoComplete="off" value={username} data-testid={`source-access-key-${key}`} onChange={(e) => setUsername(e.target.value)} />
        </label>
        <label>
          {t('settings.secretAccessKey')}
          <input type="password" autoComplete="new-password" value={secret} data-testid={`source-secret-${key}`} onChange={(e) => setSecret(e.target.value)} />
        </label>
        <button type="button" className="settings-probe-button" disabled={credBusy} data-testid={`check-credentials-${key}`} onClick={() => void runCredCheck()}>
          {t('settings.wizard.checkKey')}
        </button>
        {credError ? <p className="settings-error" role="alert">{credError}</p> : null}
        {credCheck ? (
          <p
            className={`settings-probe-result ${credCheck.valid ? 'is-ok' : 'is-error'}`}
            role={credCheck.valid ? 'status' : 'alert'}
            data-testid={`credential-check-${key}`}
            data-outcome={credCheck.outcome}
          >
            {s3CheckMessage(t, credCheck)}
          </p>
        ) : null}
      </>
    );
  } else if (step === 'confirmA') {
    heading = t('settings.wizard.confirmATitle', { name });
    confirmTestId = `wizard-confirm-a-${key}`;
    confirmLabel = t('settings.wizard.confirmAButton');
    billedNow = t('settings.wizard.confirmABilledNow', { button: t('settings.wizard.confirmAButton') });
    body = (
      <>
        <p className="settings-status">{t('settings.wizard.confirmABilled')}</p>
        <p className="settings-status">{t('settings.wizard.confirmANothing')}</p>
        <label className="settings-source-checkbox">
          <input type="checkbox" checked={ack} data-testid={`wizard-ack-${key}`} onChange={(e) => setAck(e.target.checked)} />
          <span>{t('settings.wizard.confirmAAck')}</span>
        </label>
        {costDetails}
      </>
    );
  } else if (step === 'version') {
    heading = t('settings.wizard.versionTitle', { name });
    body = (
      <>
        <p className="settings-status settings-wizard-help" data-wizard-help="true">{t('settings.wizard.versionHelp')}</p>
        <fieldset className="settings-wizard-choice" role="radiogroup" data-testid={`version-select-${key}`}>
          <legend className="visually-hidden">{heading}</legend>
          <label className="settings-wizard-option">
            <input type="radio" name={`wizard-${key}-version`} checked={version === LATEST} data-testid={`wizard-version-latest-${key}`} onChange={() => setVersion(LATEST)} />
            <span>{needBytes != null ? t('settings.wizard.versionLatestSize', { gb: fmtGb(needBytes) }) : t('settings.wizard.versionLatest')}</span>
          </label>
          {localVersions.map((v) => (
            <label className="settings-wizard-option" key={v.version_id}>
              <input type="radio" name={`wizard-${key}-version`} checked={version === v.version_id} data-testid={`wizard-version-${v.version_id}`} onChange={() => setVersion(v.version_id)} />
              <span>{versionLabel(v)}</span>
            </label>
          ))}
        </fieldset>
        {olderSeen.length ? (
          <>
            <button type="button" className="settings-probe-button" aria-expanded={showOlder} data-testid={`version-history-${key}`} onClick={() => setShowOlder((v) => !v)}>
              {t('settings.wizard.showOlder')}
            </button>
            {showOlder ? (
              <ul className="settings-version-list" data-testid={`version-history-list-${key}`}>
                {olderSeen.map((v) => (
                  <li key={v.version_id}>{t('settings.versionHistoryRow', { date: day(v.version_date ?? v.updatetime) ?? '—', location: v.upstream_location ?? '' })}</li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null}
      </>
    );
  } else if (step === 'confirmCopy') {
    heading = t('settings.wizard.confirmCopyTitle', { date: chosenVersion ? (day(chosenVersion.version_date ?? chosenVersion.updatetime ?? chosenVersion.copied_at) ?? '—') : '—' });
    confirmTestId = `version-use-${key}`;
    confirmLabel = t('settings.wizard.confirmCopyButton');
    body = <p className="settings-status">{t('settings.wizard.confirmCopyBody')}</p>;
  } else if (step === 'dest') {
    heading = t('settings.wizard.destTitle');
    nextDisabled = !destOk;
    nextReason = destReason;
    body = (
      <>
        <p className="settings-status settings-wizard-help" data-wizard-help="true">{t('settings.wizard.destHelp')}</p>
        <DirectoryPicker value={destination} onChange={(dir) => void onDestination(dir)} label={t('settings.wizard.destLabel')} testId={`download-dest-${key}`} />
        <p className="settings-status" data-testid={`download-preflight-${key}`}>
          {needBytes != null ? t('settings.downloadNeeds', { gb: fmtGb(needBytes) }) : t('settings.downloadNeedsUnknown')}{' '}
          {preflight ? (preflight.free_bytes != null ? t('settings.downloadFree', { gb: fmtGb(preflight.free_bytes) }) : t('settings.downloadFreeUnknown')) : ''}
        </p>
        {needBytes == null && source.source_kind === 's3' ? (
          <p className="settings-status">
            <button type="button" className="settings-probe-button" disabled={sizeBusy} data-testid={`size-check-${key}`} onClick={() => void checkSize()}>
              {billed(t('settings.sizeCheck'))}
            </button>{' '}
            <span className="settings-source-warning">{t('settings.sizeBilledNote')}</span>
          </p>
        ) : null}
        {sizeError ? <p className="settings-error" role="alert">{sizeError}</p> : null}
      </>
    );
  } else if (step === 'confirmB') {
    heading = needBytes != null ? t('settings.wizard.confirmBTitle', { gb: fmtGb(needBytes) }) : t('settings.wizard.confirmBTitleUnknown', { name });
    confirmTestId = `download-start-${key}`;
    confirmLabel = t('settings.wizard.confirmBButton');
    billedNow = t('settings.wizard.confirmBBilledNow', { button: t('settings.wizard.confirmBButton') });
    body = (
      <>
        <p className="settings-status">{t('settings.wizard.confirmBOneTime')}</p>
        <p className="settings-status">{t('settings.wizard.confirmBMeanwhile')}</p>
        <label className="settings-source-checkbox">
          <input type="checkbox" checked={ack} data-testid={`download-ack-${key}`} onChange={(e) => setAck(e.target.checked)} />
          <span>{t('settings.wizard.confirmBAck')}</span>
        </label>
        {costDetails}
      </>
    );
  } else if (step === 'folder') {
    heading = t('settings.wizard.folderTitle');
    nextDisabled = !folder.trim();
    nextReason = folder.trim() ? '' : t('settings.wizard.folderNeeded');
    body = (
      <>
        <p className="settings-status settings-wizard-help" data-wizard-help="true">{t('settings.wizard.folderHelp')}</p>
        <DirectoryPicker
          value={folder}
          onChange={setFolder}
          label={t('settings.wizard.folderLabel')}
          testId={`adopt-path-${key}`}
          annotateOutsideRoots
          scope="read"
          startDir={parentFolder(folder)}
        />
      </>
    );
  } else if (step === 'link') {
    heading = t('settings.wizard.linkTitle');
    const canLink = Boolean(source.manifest_entry_name);
    body = (
      <fieldset className="settings-wizard-choice" role="radiogroup" data-testid={`wizard-link-${key}`}>
        <legend className="visually-hidden">{heading}</legend>
        {option(`wiz-${key}-link-yes`, link && canLink, () => setLink(true), t('settings.wizard.linkYes', { name }), canLink ? t('settings.wizard.linkYesHelp') : t('settings.wizard.linkYesUnavailable'), { disabled: !canLink, testId: `adopt-link-${key}` })}
        {option(`wiz-${key}-link-no`, !(link && canLink), () => setLink(false), t('settings.wizard.linkNo'), t('settings.wizard.linkNoHelp'), { testId: `adopt-nolink-${key}` })}
      </fieldset>
    );
  } else if (step === 'confirmC') {
    heading = t('settings.wizard.confirmCTitle', { name });
    confirmTestId = `adopt-confirm-${key}`;
    confirmLabel = t('settings.wizard.confirmCButton');
    body = <p className="settings-status">{t('settings.wizard.confirmCBody')}</p>;
  }

  const isConfirm = Boolean(confirmLabel);
  const needsAck = step === 'confirmA' || step === 'confirmB';
  const confirmDisabled = busy || (needsAck && !ack);
  // no count until a path is picked, nor while a billing path waits for the key check (its step count depends on it)
  const stepText = step === 'choose' && (path === null || (path !== 'C' && credOk === null))
    ? ''
    : t('settings.wizard.stepOf', { n: stepIndex + 1, total: steps.length });

  return (
    // the step heading takes focus on open and on every step change (it names the step)
    <SettingsDialog
      labelledBy={`wizard-name-${key} wizard-step-${key} wizard-heading-${key}`}
      testId={`wizard-${key}`}
      onClose={onClose}
      headingRef={headingRef}
      focusKey={downloadRunning ? 'read-only' : step}
      data={{ step: downloadRunning ? 'read-only' : step, path: path ?? '' }}
    >
        <div className="settings-wizard-top">
          <strong id={`wizard-name-${key}`}>{name}</strong>
          <button type="button" className="settings-wizard-x" aria-label={t('settings.wizard.close')} data-testid={`wizard-close-${key}`} onClick={onClose}>×</button>
        </div>
        {!downloadRunning ? (
          <p className="settings-status" id={`wizard-step-${key}`} aria-live="polite" data-testid={`wizard-step-count-${key}`}>{stepText}</p>
        ) : null}
        <h2 id={`wizard-heading-${key}`} ref={headingRef} tabIndex={-1} data-testid={`wizard-heading-${key}`}>{heading}</h2>
        {body}
        {error ? (
          <div className="settings-error" role="alert" data-testid={`wizard-error-${key}`}>
            <p>{error}</p>
            {probeFailure ? (
              <p className="settings-status" data-testid={`probe-detail-${key}`}>
                {t('settings.probeDetail', {
                  uri: probeFailure.probed_uri || '—',
                  region: probeFailure.region || t('settings.regionUnknown'),
                  payer: probeFailure.request_payer_sent ? t('settings.probePayerSent') : t('settings.probePayerNotSent'),
                  code: probeFailure.aws_error_code || '—',
                })}
              </p>
            ) : null}
          </div>
        ) : null}
        {!downloadRunning && billedNow ? (
          <p className="settings-status" data-testid={`wizard-billed-now-${key}`}>{billedNow}</p>
        ) : null}
        <div className="settings-wizard-actions">
          {!downloadRunning && stepIndex > 0 ? (
            <button type="button" data-testid={`wizard-back-${key}`} disabled={busy} onClick={() => go(-1)}>{t('settings.wizard.back')}</button>
          ) : null}
          <button type="button" data-testid={`wizard-cancel-${key}`} onClick={onClose}>{downloadRunning ? t('settings.wizard.close') : t('settings.wizard.cancel')}</button>
          {/* step 1 shows only Cancel until an option is picked */}
          {!downloadRunning && !isConfirm && !(step === 'choose' && path === null) ? (
            <button type="button" data-testid={`wizard-next-${key}`} disabled={nextDisabled} aria-describedby={nextReason ? `wizard-reason-${key}` : undefined} onClick={() => go(1)}>
              {nextLabel}
            </button>
          ) : null}
          {!downloadRunning && isConfirm ? (
            <button type="button" data-testid={confirmTestId} disabled={confirmDisabled} aria-describedby={needsAck && !ack ? `wizard-reason-${key}` : undefined} onClick={() => void confirm()}>
              {busy ? t('settings.wizard.working') : confirmLabel}
            </button>
          ) : null}
        </div>
        {!downloadRunning && ((nextDisabled && nextReason) || (needsAck && !ack)) ? (
          <p className="settings-status" id={`wizard-reason-${key}`} data-testid={`wizard-reason-${key}`}>
            {needsAck && !ack ? t('settings.wizard.ackMissing') : nextReason}
          </p>
        ) : null}
    </SettingsDialog>
  );
};

export default SourceWizard;
