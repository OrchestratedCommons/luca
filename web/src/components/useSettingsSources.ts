// SPDX-License-Identifier: Apache-2.0

import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getSourceSettings, probeSourceSetting, putSourceSetting, readUpstreamManifest } from '../api/endpoints';
import type { SourceConfigItem, SourceKind, SourceProbeRequest, SourceProbeResult } from '../types/results';
import { getLocale } from '../lib/i18n';
import { probeMessage as sourceProbeMessage } from '../lib/sourceCard';
import { SourceFormState, locationOf, locationProblem, sourceFormSeed } from './settingsForm';

export const useSettingsSources = (setCredentialsTick: React.Dispatch<React.SetStateAction<number>>) => {
  const { t } = useTranslation('common');
  const [sources, setSources] = useState<SourceConfigItem[]>([]);
  const [sourceForms, setSourceForms] = useState<Record<string, SourceFormState>>({});
  const [sourceSaving, setSourceSaving] = useState<Record<string, boolean>>({});
  const [sourceErrors, setSourceErrors] = useState<Record<string, string>>({});
  const [sourceProbes, setSourceProbes] = useState<Record<string, SourceProbeResult | null>>({});
  const [sourceProbing, setSourceProbing] = useState<Record<string, boolean>>({});
  const [sourceProbeErrors, setSourceProbeErrors] = useState<Record<string, string>>({});
  // Per source: the form on screen is what the API persisted (set after a successful save,
  // cleared by the next edit); the card says so in words.
  const [sourceSaved, setSourceSaved] = useState<Record<string, boolean>>({});
  // the cards' own loading / endpoint-error rows
  const [sourcesState, setSourcesState] = useState<'loading' | 'ready' | 'error'>('loading');

  // the previous persisted list, so a source the server re-pointed (a completed download switched it to
  // the local copy) re-seeds its form instead of the card keeping the stale kind
  const sourcesRef = useRef<SourceConfigItem[]>([]);
  const refreshSources = async () => {
    let data;
    try {
      data = await getSourceSettings();
    } catch (err) {
      setSourcesState((prev) => (prev === 'ready' ? prev : 'error'));
      throw err;
    }
    setSourcesState('ready');
    const next = data.sources || [];
    const previous = sourcesRef.current;
    sourcesRef.current = next;
    setSources(next);
    setCredentialsTick((n) => n + 1);
    setSourceForms((prev) => {
      const seeded = { ...prev };
      for (const source of next) {
        const before = previous.find((p) => p.cfg_key === source.cfg_key);
        const repointed = before !== undefined && (before.source_kind !== source.source_kind || before.location !== source.location);
        if (!seeded[source.cfg_key] || repointed) seeded[source.cfg_key] = sourceFormSeed(source);
      }
      return seeded;
    });
  };

  const sourceFormFor = (source: SourceConfigItem): SourceFormState =>
    sourceForms[source.cfg_key] || sourceFormSeed(source);

  // Merged into the latest form state (a functional update), so an async result (the manifest fill) can
  // never revert what was typed while it was in flight; `patch` may be computed from that latest state.
  const setSourceField = (
    source: SourceConfigItem,
    patch: Partial<SourceFormState> | ((current: SourceFormState) => Partial<SourceFormState>),
  ) => {
    setSourceForms((prev) => {
      const current = prev[source.cfg_key] || sourceFormSeed(source);
      return { ...prev, [source.cfg_key]: { ...current, ...(typeof patch === 'function' ? patch(current) : patch) } };
    });
    // an edit makes the form differ from what is persisted: the "saved" line goes until the next save
    setSourceSaved((prev) => ({ ...prev, [source.cfg_key]: false }));
  };

  // the per-probe-outcome message keys live in lib/sourceCard (shared with the wizard's confirm step).
  const probeMessage = (result: SourceProbeResult): string => sourceProbeMessage(t, result);

  // "Test connection" and "Save source" are separate. The test probes the form's values through the probe
  // body (opened as typed, never persisted) and reports "Connection OK" or "Connection failed: <reason>"
  // inline. The Advanced row carries no key fields (the one shared AWS key is typed in the wizard's
  // credential step or the AWS card), so every probe and save uses the credential in use.
  const probeBodyFor = (state: SourceFormState): SourceProbeRequest => {
    const body: SourceProbeRequest = { source_kind: state.source_kind, location: locationOf(state).trim() };
    if (state.source_kind === 's3') body.requester_pays = state.requester_pays;
    return body;
  };
  /** A refusal is rendered by name: the API's own refusal text, never one mute generic line. */
  const refusalText = (err: unknown): string =>
    t('settings.probeRefused', { detail: err instanceof Error && err.message ? err.message : String(err) });

  const runProbe = async (source: SourceConfigItem) => {
    if (sourceProbing[source.cfg_key]) return;
    const state = sourceFormFor(source);
    const body = probeBodyFor(state);
    // the client-side preconditions name the missing or mis-shaped field (no request is made)
    const problem = locationProblem(state);
    if (problem) {
      setSourceProbeErrors((prev) => ({ ...prev, [source.cfg_key]: t(problem) }));
      return;
    }
    setSourceProbing((prev) => ({ ...prev, [source.cfg_key]: true }));
    setSourceProbeErrors((prev) => ({ ...prev, [source.cfg_key]: '' }));
    setSourceProbes((prev) => ({ ...prev, [source.cfg_key]: null }));
    try {
      // the probe body carries the form values: the user tests what is typed, and nothing is saved by testing
      const result = await probeSourceSetting(source.cfg_key, body);
      setSourceProbes((prev) => ({ ...prev, [source.cfg_key]: result }));
    } catch (err: unknown) {
      setSourceProbeErrors((prev) => ({ ...prev, [source.cfg_key]: refusalText(err) }));
    } finally {
      setSourceProbing((prev) => ({ ...prev, [source.cfg_key]: false }));
    }
  };

  // The WRI manifest: one billed GET on a requester-pays bucket. "Use manifest path $" (a row, requester
  // pays ticked) fills that row's S3 location and refreshes the cards (the read is recorded server-side).
  const [manifestBusy, setManifestBusy] = useState<Record<string, boolean>>({});
  const [manifestNotes, setManifestNotes] = useState<Record<string, { ok: boolean; text: string }>>({});
  const readManifestFor = async (source: SourceConfigItem) => {
    if (manifestBusy[source.cfg_key]) return;
    if (!source.manifest_entry_name) {
      // a published location (a dataset WRI's manifest does not list) fills the field with no read, nothing billed
      const published = source.published_location;
      if (published) setSourceField(source, (current) => ({ locations: { ...current.locations, s3: published } }));
      return;
    }
    setManifestBusy((prev) => ({ ...prev, [source.cfg_key]: true }));
    setManifestNotes((prev) => ({ ...prev, [source.cfg_key]: { ok: true, text: '' } }));
    try {
      const result = await readUpstreamManifest({ acknowledge_requester_pays: true });
      if (!result.ok) {
        const cause = t(`settings.upstreamCause.${result.cause ?? 'unknown'}`, { code: result.aws_error_code || '', defaultValue: result.cause ?? '' });
        setManifestNotes((prev) => ({ ...prev, [source.cfg_key]: { ok: false, text: t('settings.manifestReadFailed', { cause }) } }));
      } else {
        const entry = result.entries.find((e) => e.cfg_key === source.cfg_key);
        if (entry?.location) {
          const filled = entry.location;
          setSourceField(source, (current) => ({ locations: { ...current.locations, s3: filled } }));
          const readAt = result.read_at ? new Date(result.read_at).toLocaleString(getLocale()) : '—';
          setManifestNotes((prev) => ({ ...prev, [source.cfg_key]: { ok: true, text: t('settings.manifestFilled', { entry: entry.entry_name, readAt }) } }));
        } else {
          setManifestNotes((prev) => ({ ...prev, [source.cfg_key]: { ok: false, text: t('settings.manifestEntryMissing', { entry: entry?.entry_name ?? source.manifest_entry_name ?? source.cfg_key }) } }));
        }
      }
      await refreshSources();
    } catch (err: unknown) {
      setManifestNotes((prev) => ({ ...prev, [source.cfg_key]: { ok: false, text: refusalText(err) } }));
    } finally {
      setManifestBusy((prev) => ({ ...prev, [source.cfg_key]: false }));
    }
  };

  // The S3 form lives only in this component's state, and Test connection probes the form's values and
  // saves nothing, so leaving the page drops an unsaved form and the card comes back showing the stored kind.
  // "Save source" is the only writer and reports "Source saved." on success (the connection test never saves).
  const saveSource = async (source: SourceConfigItem) => {
    if (sourceSaving[source.cfg_key]) return;
    const state = sourceFormFor(source);
    if (state.source_kind === 'https') {
      setSourceErrors((prev) => ({ ...prev, [source.cfg_key]: t('settings.httpsUnsupportedReason') }));
      return;
    }
    const problem = locationProblem(state);
    if (problem) {
      setSourceErrors((prev) => ({ ...prev, [source.cfg_key]: t(problem) }));
      return;
    }

    setSourceSaving((prev) => ({ ...prev, [source.cfg_key]: true }));
    setSourceErrors((prev) => ({ ...prev, [source.cfg_key]: '' }));

    try {
      const body: { source_kind: SourceKind; location: string; requester_pays?: boolean } = {
        source_kind: state.source_kind,
        location: locationOf(state).trim(),
      };
      if (state.source_kind === 's3') body.requester_pays = state.requester_pays;

      await putSourceSetting(source.cfg_key, body);
      // the form on screen is what was persisted: the location as sent (trimmed)
      setSourceForms((prev) => ({
        ...prev,
        [source.cfg_key]: { ...state, locations: { ...state.locations, [state.source_kind]: body.location } },
      }));
      await refreshSources();
      setSourceSaved((prev) => ({ ...prev, [source.cfg_key]: true }));
    } catch (err: unknown) {
      setSourceErrors((prev) => ({
        ...prev,
        [source.cfg_key]: err instanceof Error ? err.message : t('settings.saveFailed'),
      }));
    } finally {
      setSourceSaving((prev) => ({ ...prev, [source.cfg_key]: false }));
    }
  };

  return {
    sources,
    sourcesState,
    refreshSources,
    sourceFormFor,
    setSourceField,
    sourceSaving,
    sourceErrors,
    sourceProbes,
    setSourceProbes,
    sourceProbing,
    sourceProbeErrors,
    setSourceProbeErrors,
    sourceSaved,
    manifestBusy,
    manifestNotes,
    probeMessage,
    runProbe,
    readManifestFor,
    saveSource,
  };
};

export type SettingsSourcesCtl = ReturnType<typeof useSettingsSources>;
