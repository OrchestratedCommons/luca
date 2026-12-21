// SPDX-License-Identifier: Apache-2.0

import React, { useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import {
  advanceTemplateSeq,
  currentTemplateFileName,
  downloadBlob,
  normalizeTemplateFileName,
  parseTemplate,
  serializeTemplateFile,
  type MapKeyTemplateFile,
  type MapKeyTemplatePatch,
  type TemplateExtras,
} from '../lib/mapKeyTemplate';
import type { StrokeStyle } from '../lib/mapStrokeStyles';
import { getActiveMapKeyTemplate, clearActiveMapKeyTemplate, getMapLayer, getStoredMapLayer } from '../lib/prefs';
import {
  clearBrowserSavedMapKeyTemplates,
  deleteMapConfiguration,
  getBrowserSavedMapKeyTemplates,
  getMapConfigurationStoreSnapshot,
  getSavedMapKeyTemplate,
  getSavedMapKeyTemplates,
  refreshSavedMapKeyTemplates,
  renameMapConfiguration,
  saveMapConfiguration,
  subscribeSavedMapKeyTemplates,
  type SavedMapKeyTemplate,
} from '../lib/savedMapKeyTemplates';
import { markConfigurationInUse, renameConfigurationInUse } from '../lib/applyConfiguration';
import { applySavedTemplate } from '../lib/applySavedTemplate';
import { DEFAULT_MAP_GROUP, MAP_GROUP_PROFILES, type MapGroupId } from '../lib/mapGroups';
import { useSavedTemplates } from '../lib/useSavedTemplates';
import { buildSaveSections } from '../lib/mapKeyTemplateSave';
import { useActiveMapKeyTemplate, useConfigurationDrift } from '../lib/useActiveMapKeyTemplate';
import InfoChip from './InfoChip';

/**
 * The Configuration panel: the saved configurations and what can be done with them.
 *
 * A saved configuration is ONE `.mpky` FILE IN ONE FOLDER on the app server, and the list shown here is that folder
 * (lib/savedMapKeyTemplates). Save, Save as new, Rename and Delete change the file in the folder; the panel names the
 * folder. "Download a copy" and "Add from this computer" move a file between this device and the folder.
 *
 * Every configuration holds the settings of every map group. The configuration IN USE on this map is the pointer
 * (`useActiveMapKeyTemplate`); a save makes the saved configuration the one in use.
 *
 * Questions (replace? delete?) are asked INSIDE the panel, never in a browser pop-up, and no step waits on a file
 * window between the click and the write.
 */
interface MapKeyTemplateBarProps {
  visible: Record<string, boolean>;
  opacity: Record<string, number>;
  showPixelBoundaries: boolean;
  color: Record<string, string>;
  layerIds: string[];
  opacityLayerIds: string[];
  colorLayerIds: string[];
  onLoad: (patch: MapKeyTemplatePatch) => void;
  /** The current basemap / loss-years / alert-range for SAVE, supplied by the owning mount that
   *  owns those dimensions (MapLayers passes it through from MapView). Optional — a mount that
   *  owns no temporal filters supplies none and the save-time resolution ladder falls back to the
   *  active record / getMapLayer, ending in honest field omission. */
  extras?: TemplateExtras;
  /** The stroke choices and theme pack a save writes (both, or neither). */
  stroke?: StrokeStyle;
  theme?: readonly string[];
  /** The analysis group this map belongs to; absent = Post-2020 & Alerts. */
  group?: MapGroupId;
  /** The parity state the group's layer ids are built for. */
  parityState?: string;
}

const ERROR_KEY_BY_CODE: Record<string, string> = {
  'not-json': 'key.template.errorNotJson',
  'wrong-kind': 'key.template.errorWrongKind',
  'wrong-version': 'key.template.errorWrongVersion',
  'visible-not-record': 'key.template.errorVisible',
  'visible-non-boolean': 'key.template.errorVisible',
  'opacity-not-record': 'key.template.errorOpacity',
  'opacity-invalid': 'key.template.errorOpacity',
  'show-pixel-boundaries-not-boolean': 'key.template.errorBoundaries',
  'stroke-invalid': 'key.template.errorGeneric',
  'theme-invalid': 'key.template.errorGeneric',
  'basemap-invalid': 'key.template.errorGeneric',
  'loss-years-invalid': 'key.template.errorGeneric',
  'alert-range-invalid': 'key.template.errorGeneric',
  'imagery-invalid': 'key.template.errorGeneric',
  'zoom-invalid': 'key.template.errorGeneric',
  'covers-invalid': 'key.template.errorCovers',
  'sections-invalid': 'key.template.errorSections',
};

/** The question the panel is asking, if any. One at a time; each has its own Cancel. */
type Ask =
  | { kind: 'new'; name: string }
  | { kind: 'replace'; name: string }
  | { kind: 'rename'; from: string; name: string }
  | { kind: 'delete'; name: string }
  | { kind: 'add-replace'; entry: SavedMapKeyTemplate };

const ALL_GROUPS = Object.keys(MAP_GROUP_PROFILES) as MapGroupId[];

const MapKeyTemplateBar: React.FC<MapKeyTemplateBarProps> = ({
  visible,
  opacity,
  showPixelBoundaries,
  color,
  layerIds,
  opacityLayerIds,
  colorLayerIds,
  onLoad,
  extras,
  stroke,
  theme,
  group = DEFAULT_MAP_GROUP,
  parityState = 'post2020_w2_validated',
}) => {
  const { t } = useTranslation('map');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  // What an older version left in this browser's storage; read again after a move.
  const [browserOnly, setBrowserOnly] = useState<SavedMapKeyTemplate[]>(() => getBrowserSavedMapKeyTemplates());

  // The folder's list and where the folder is: one snapshot for every mount.
  const saved = useSavedTemplates();
  const store = useSyncExternalStore(subscribeSavedMapKeyTemplates, getMapConfigurationStoreSnapshot, getMapConfigurationStoreSnapshot);
  // The configuration in use on this map, and whether the map has moved off it.
  const activeName = useActiveMapKeyTemplate(group)?.name ?? '';
  const { entry: activeEntry, drift } = useConfigurationDrift(group, parityState);
  // The row the buttons act on. It starts on the configuration in use and follows a save, a use and an add.
  const [selectedName, setSelectedName] = useState<string>(() => getActiveMapKeyTemplate(group)?.name ?? '');
  const selectedEntry = saved.find((e) => e.name === selectedName) ?? null;

  const groupLabels = (groups: readonly MapGroupId[]) => groups.map((g) => t(MAP_GROUP_PROFILES[g].labelKey)).join(', ');
  const defaultName = () => currentTemplateFileName();
  const shownFolder = store.folderWindows ?? store.folder;
  const pathOf = (name: string) => (shownFolder === null ? name : `${shownFolder}${store.folderWindows ? '\\' : '/'}${name}`);
  const clock = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const when = (iso?: string) => {
    const date = iso ? new Date(iso) : null;
    return date && !Number.isNaN(date.getTime())
      ? date.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
      : '';
  };

  const say = (text: string) => { setNote(text); setErrorKey(null); };
  const fail = (key: string) => { setErrorKey(key); setNote(null); };

  /** The current maps as a `.mpky` document named `name`: this map from live state, every other group from what it
   *  remembers. Every configuration covers every group. */
  const currentPayload = (name: string): MapKeyTemplateFile => {
    // Resolution order per dimension: the `extras` prop the owning mount supplied; else the persisted active-template
    // record; else, for basemap only, `getMapLayer(group)` (always resolvable); else the field is OMITTED, and an
    // omitted field means "unchanged", which is exactly true of a dimension this mount does not own.
    const activeRecord = getActiveMapKeyTemplate(group);
    // `alertRange` must distinguish an EXPLICIT null (this map is viewing NO alert filter) from an ABSENT one (the
    // mount does not own the dimension): presence decides, never `??`.
    const resolvedExtras: TemplateExtras = {
      basemap: extras?.basemap ?? activeRecord?.basemap ?? getMapLayer(group),
      lossYears: extras?.lossYears ?? activeRecord?.lossYears,
      alertRange: extras && 'alertRange' in extras ? extras.alertRange : activeRecord?.alertRange,
      // The imagery period and the zoom come ONLY from a mount with a live map; there is no persisted fallback.
      imagery: extras?.imagery,
      imageryB: extras?.imageryB,
      zoom: extras?.zoom,
    };
    const sections = buildSaveSections(
      group, { visible, opacity, ...(resolvedExtras.basemap ? { basemap: resolvedExtras.basemap } : {}) }, ALL_GROUPS, parityState,
    );
    // The file-level basemap, loss years and alert range are the Post group's: on another group's map they come from Post's own records.
    if (group !== DEFAULT_MAP_GROUP) {
      const postRecord = getActiveMapKeyTemplate(DEFAULT_MAP_GROUP);
      const postBasemap = getStoredMapLayer(DEFAULT_MAP_GROUP);
      delete resolvedExtras.basemap;
      delete resolvedExtras.lossYears;
      delete resolvedExtras.alertRange;
      if (postBasemap) resolvedExtras.basemap = postBasemap;
      if (postRecord?.lossYears !== undefined) resolvedExtras.lossYears = postRecord.lossYears;
      if (postRecord?.alertRange !== undefined) resolvedExtras.alertRange = postRecord.alertRange;
    }
    return JSON.parse(serializeTemplateFile(
      visible, opacity, showPixelBoundaries, name, color, resolvedExtras, stroke && theme ? { stroke, theme } : undefined, sections,
    )) as MapKeyTemplateFile;
  };

  /** Write the current maps to `name` in the folder. A name already in the folder is asked about unless `overwrite`. */
  const saveAs = async (rawName: string, overwrite: boolean) => {
    const name = normalizeTemplateFileName(rawName);
    if (name === null) { fail('key.template.errorNameInvalid'); return; }
    const wasDefault = name === defaultName();
    setBusy(true);
    const entry = { name, payload: currentPayload(name) };
    const outcome = await saveMapConfiguration(entry, { overwrite });
    setBusy(false);
    if (outcome === 'name-taken') { setAsk({ kind: 'replace', name }); setErrorKey(null); return; }
    if (outcome === 'name-invalid') { fail('key.template.errorNameInvalid'); return; }
    if (outcome !== 'saved') { fail('key.template.errorSave'); return; }
    // The counter advances only when the default name was the one used: a typed name burns no number.
    if (wasDefault) advanceTemplateSeq();
    // What was saved is what the maps show, so it is the configuration in use; nothing is applied.
    markConfigurationInUse(getSavedMapKeyTemplate(name) ?? entry);
    setSelectedName(name);
    setAsk(null);
    say(t('key.template.savedAt', { name, time: clock() }));
  };

  const applySaved = (entry: SavedMapKeyTemplate) => {
    const covered = applySavedTemplate(entry, onLoad, { layerIds, opacityLayerIds, colorLayerIds }, group, parityState);
    setSelectedName(entry.name);
    // A file from an older version may hold one map only: say so instead of looking applied here.
    say(covered.includes(group)
      ? t('key.template.loaded', { name: entry.name, groups: groupLabels(covered) })
      : t('key.template.notForThisMap', { name: entry.name, groups: groupLabels(covered) }));
  };

  const doRename = async (from: string, rawName: string) => {
    const name = normalizeTemplateFileName(rawName);
    if (name === null) { fail('key.template.errorNameInvalid'); return; }
    if (name === from) { setAsk(null); return; }
    setBusy(true);
    const outcome = await renameMapConfiguration(from, name);
    setBusy(false);
    if (outcome === 'name-taken') { fail('key.template.errorNameTaken'); return; }
    if (outcome === 'name-invalid') { fail('key.template.errorNameInvalid'); return; }
    if (outcome !== 'renamed') { fail('key.template.errorRename'); return; }
    renameConfigurationInUse(from, name);
    setSelectedName(name);
    setAsk(null);
    say(t('key.template.renamed', { name }));
  };

  const doDelete = async (name: string) => {
    setBusy(true);
    const outcome = await deleteMapConfiguration(name);
    setBusy(false);
    if (outcome !== 'deleted') { fail('key.template.errorDelete'); return; }
    // The pointer is a separate record, READ AT DELETE TIME: every group's pointer naming the deleted file is cleared
    // through the one clearer of that key, so no surface is left naming a configuration that is gone. The maps keep
    // their current settings.
    for (const g of ALL_GROUPS) {
      if (getActiveMapKeyTemplate(g)?.name === name) clearActiveMapKeyTemplate(g);
    }
    const activeNow = getActiveMapKeyTemplate(group)?.name ?? '';
    const remaining = getSavedMapKeyTemplates();
    setSelectedName(remaining.some((e) => e.name === activeNow) ? activeNow : (remaining[0]?.name ?? ''));
    setAsk(null);
    say(t('key.template.deleted', { name }));
  };

  /** Copy a file from this device into the folder, then use it. */
  const addEntry = async (entry: SavedMapKeyTemplate) => {
    setBusy(true);
    const outcome = await saveMapConfiguration(entry, { overwrite: true });
    setBusy(false);
    if (outcome === 'name-invalid') { fail('key.template.errorNameInvalid'); return; }
    if (outcome !== 'saved') { fail('key.template.errorSave'); return; }
    setAsk(null);
    applySaved(getSavedMapKeyTemplate(entry.name) ?? entry);
  };

  const readFileText = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(reader.error ?? new Error('file read failed'));
      reader.readAsText(file);
    });

  const handleFile = async (file: File): Promise<void> => {
    let text: string;
    try {
      text = await readFileText(file);
    } catch {
      fail('key.template.errorGeneric');
      return;
    }
    // Any file name is admitted: the content is the check.
    const result = parseTemplate(text);
    if (!result.ok) {
      fail(ERROR_KEY_BY_CODE[result.code] ?? 'key.template.errorGeneric');
      return;
    }
    const name = normalizeTemplateFileName(file.name) ?? normalizeTemplateFileName(result.template.name);
    if (name === null) { fail('key.template.errorNameInvalid'); return; }
    const entry: SavedMapKeyTemplate = { name, payload: result.template };
    // The folder may have changed since the panel last read it: look again before deciding whether this replaces a file.
    await refreshSavedMapKeyTemplates();
    const existing = getSavedMapKeyTemplate(name);
    if (existing !== null && JSON.stringify(existing.payload) !== JSON.stringify(entry.payload)) {
      setAsk({ kind: 'add-replace', entry });
      setErrorKey(null);
      return;
    }
    await addEntry(entry);
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Reset the input so re-selecting the same file fires change again.
    event.target.value = '';
    if (!file) return;
    void handleFile(file);
  };

  const handleDownload = () => {
    if (selectedEntry === null) return;
    if (!downloadBlob(selectedEntry.name, `${JSON.stringify(selectedEntry.payload, null, 2)}\n`)) fail('key.template.errorDownload');
    else say(t('key.template.downloaded', { name: selectedEntry.name }));
  };

  const handleCopyFolder = async () => {
    if (shownFolder === null) return;
    try {
      await navigator.clipboard.writeText(shownFolder);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  /** Move what an older version kept in this browser into the folder. A name already in the folder with other
   *  settings is kept, and the browser's one goes in beside it under a numbered name. */
  const moveBrowserOnly = async () => {
    setBusy(true);
    await refreshSavedMapKeyTemplates();
    let moved = 0;
    let failed = false;
    for (const entry of browserOnly) {
      let name = entry.name;
      const same = (n: string) => JSON.stringify(getSavedMapKeyTemplate(n)?.payload) === JSON.stringify(entry.payload);
      for (let i = 2; getSavedMapKeyTemplate(name) !== null && !same(name); i += 1) {
        name = entry.name.replace(/\.mpky$/i, `-${i}.mpky`);
      }
      if (getSavedMapKeyTemplate(name) !== null) { moved += 1; continue; }
      if ((await saveMapConfiguration({ name, payload: entry.payload }, { overwrite: false })) === 'saved') moved += 1;
      else failed = true;
    }
    setBusy(false);
    if (failed) { fail('key.template.errorSave'); return; }
    clearBrowserSavedMapKeyTemplates();
    setBrowserOnly([]);
    say(t('key.template.browserMoved', { count: moved }));
  };

  const askName = (value: string, onChange: (next: string) => void, label: string, onSubmit: () => void) => (
    <input
      type="text"
      className="map-key-template-filename-input"
      value={value}
      autoFocus
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => { if (event.key === 'Enter') onSubmit(); }}
      aria-label={label}
    />
  );
  const cancel = (
    <button type="button" className="map-key-template-ask-cancel" onClick={() => { setAsk(null); setErrorKey(null); }}>
      {t('key.template.cancel')}
    </button>
  );

  return (
    <div className="map-key-template-row">
      <span className="map-key-template-saved-title">
        {t('key.template.title')} <InfoChip id="map_config_storage" />
      </span>
      {store.status === 'unreachable' && (
        <div className="map-key-template-error" role="alert">
          {t('key.template.errorList')}{' '}
          <button type="button" className="map-key-template-retry" onClick={() => void refreshSavedMapKeyTemplates()}>
            {t('key.template.retry')}
          </button>
        </div>
      )}
      {saved.length === 0 && store.status === 'ready' && (
        <div className="map-key-template-empty">{t('key.template.listEmpty')}</div>
      )}
      {saved.length > 0 && (
        <ul className="map-key-template-list" role="radiogroup" aria-label={t('key.template.title')} data-testid="map-key-template-list">
          {saved.map((entry) => (
            <li key={entry.name}>
              <label
                className={`map-key-template-item${entry.name === selectedName ? ' is-selected' : ''}`}
                title={pathOf(entry.name)}
                onDoubleClick={() => applySaved(entry)}
              >
                <input
                  type="radio"
                  name="map-key-template-selected"
                  value={entry.name}
                  checked={entry.name === selectedName}
                  onChange={() => setSelectedName(entry.name)}
                />
                <span className="map-key-template-item-name">{entry.name}</span>
                <span className="map-key-template-item-when">{when(entry.savedAt)}</span>
                {entry.name === activeName && (
                  <span className="map-key-template-item-in-use">
                    {t(drift.length > 0 ? 'key.template.inUseChanged' : 'key.template.inUse')}
                  </span>
                )}
              </label>
            </li>
          ))}
        </ul>
      )}
      {saved.length > 0 && (
        <div className="map-key-template-saved-controls">
          <button type="button" className="map-key-template-saved-apply" onClick={() => selectedEntry && applySaved(selectedEntry)} disabled={selectedEntry === null || busy}>
            {t('key.template.apply')}
          </button>
          <button type="button" className="map-key-template-saved-rename" onClick={() => selectedEntry && setAsk({ kind: 'rename', from: selectedEntry.name, name: selectedEntry.name })} disabled={selectedEntry === null || busy}>
            {t('key.template.rename')}
          </button>
          <button type="button" className="map-key-template-saved-delete" onClick={() => selectedEntry && setAsk({ kind: 'delete', name: selectedEntry.name })} disabled={selectedEntry === null || busy}>
            {t('key.template.delete')}
          </button>
        </div>
      )}
      <div className="map-key-template-controls">
        {activeEntry !== null && (
          <button type="button" className="map-key-template-save" onClick={() => void saveAs(activeEntry.name, true)} disabled={busy}>
            {t('key.template.saveChanges', { name: activeEntry.name })}
          </button>
        )}
        <button type="button" className="map-key-template-save-new" onClick={() => { setAsk({ kind: 'new', name: defaultName() }); setErrorKey(null); }} disabled={busy}>
          {t('key.template.saveAsNew')}
        </button>
      </div>
      {ask !== null && (
        <div className="map-key-template-ask" role="group" data-testid="map-key-template-ask">
          {ask.kind === 'new' && (
            <>
              <span>{t('key.template.newNameLabel')}</span>
              {askName(ask.name, (name) => setAsk({ kind: 'new', name }), t('key.template.newNameLabel'), () => void saveAs(ask.name, false))}
              <button type="button" className="map-key-template-ask-ok" onClick={() => void saveAs(ask.name, false)} disabled={busy || normalizeTemplateFileName(ask.name) === null}>
                {t('key.template.save')}
              </button>
            </>
          )}
          {ask.kind === 'replace' && (
            <>
              <span>{t('key.template.replaceAsk', { name: ask.name })}</span>
              <button type="button" className="map-key-template-ask-ok" onClick={() => void saveAs(ask.name, true)} disabled={busy}>
                {t('key.template.replace')}
              </button>
            </>
          )}
          {ask.kind === 'rename' && (
            <>
              <span>{t('key.template.renameLabel', { name: ask.from })}</span>
              {askName(ask.name, (name) => setAsk({ kind: 'rename', from: ask.from, name }), t('key.template.renameLabel', { name: ask.from }), () => void doRename(ask.from, ask.name))}
              <button type="button" className="map-key-template-ask-ok" onClick={() => void doRename(ask.from, ask.name)} disabled={busy || normalizeTemplateFileName(ask.name) === null}>
                {t('key.template.rename')}
              </button>
            </>
          )}
          {ask.kind === 'delete' && (
            <>
              <span>{t('key.template.deleteAsk', { path: pathOf(ask.name) })}</span>
              <button type="button" className="map-key-template-ask-ok" onClick={() => void doDelete(ask.name)} disabled={busy}>
                {t('key.template.delete')}
              </button>
            </>
          )}
          {ask.kind === 'add-replace' && (
            <>
              <span>{t('key.template.addReplaceAsk', { name: ask.entry.name })}</span>
              <button type="button" className="map-key-template-ask-ok" onClick={() => void addEntry(ask.entry)} disabled={busy}>
                {t('key.template.replace')}
              </button>
            </>
          )}
          {cancel}
        </div>
      )}
      {note && !errorKey && (
        <div className="map-key-template-note" role="status">
          {note}
        </div>
      )}
      {errorKey && (
        <div className="map-key-template-error" role="alert">
          {t(errorKey)}
        </div>
      )}
      {shownFolder !== null && (
        <div className="map-key-template-folder" title={store.folderWindows && store.folder ? `${store.folderWindows}\n${store.folder}` : shownFolder}>
          <span className="map-key-template-folder-label">{t('key.template.folderLabel')}</span>
          <span className="map-key-template-folder-path" data-testid="map-key-template-folder">{shownFolder}</span>
          <button type="button" className="map-key-template-folder-copy" onClick={() => void handleCopyFolder()}>
            {t(copied ? 'key.template.folderCopied' : 'key.template.folderCopy')}
          </button>
        </div>
      )}
      <div className="map-key-template-files">
        <button type="button" className="map-key-template-download" onClick={handleDownload} disabled={selectedEntry === null}>
          {t('key.template.download')}
        </button>
        <button type="button" className="map-key-template-load" onClick={() => fileInputRef.current?.click()} disabled={busy}>
          {t('key.template.add')}
        </button>
        <input
          ref={fileInputRef}
          className="map-key-template-file-input"
          type="file"
          accept=".mpky"
          onChange={handleFileChange}
          aria-label={t('key.template.addAriaLabel')}
          tabIndex={-1}
        />
      </div>
      {browserOnly.length > 0 && store.status === 'ready' && (
        <div className="map-key-template-browser-only">
          <span>{t('key.template.browserOnly', { count: browserOnly.length })}</span>
          <button type="button" className="map-key-template-browser-move" onClick={() => void moveBrowserOnly()} disabled={busy}>
            {t('key.template.browserMove')}
          </button>
        </div>
      )}
    </div>
  );
};

export default MapKeyTemplateBar;
