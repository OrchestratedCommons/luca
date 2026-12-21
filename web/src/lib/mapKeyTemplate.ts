// SPDX-License-Identifier: Apache-2.0

import {
  getMapKeyTemplateSeq,
  setMapKeyTemplateSeq,
} from './prefs';
import { DEFAULT_THEME_PACK, isHexColor, isThemePack } from './palette';
import { isStrokeStyle, type StrokeStyle } from './mapStrokeStyles';
import type { BasemapId } from './basemaps';
import type { TemporalGranularity } from './temporalGranularity';
import { DEFAULT_MAP_GROUP, MAP_GROUP_PROFILES, type MapGroupId } from './mapGroups';
import { parseSections, type GroupSection, type SectionsRejectCode, type TemplateSections } from './mapKeyTemplateSections';

/**
 * Map-key templates — a simple `mapkey_####.mpky` JSON document saved
 * and loaded locally (the extension is `.mpky` because browsers block
 * downloading `.cfg`; legacy `.cfg` files still import). This module is the
 * pure core: file-format constants,
 * serialization, fail-closed parsing/validation, sequence helpers, and a small
 * portable download helper. The UI lives in `MapKeyTemplateBar.tsx`.
 *
 * This file is a lib source scanned by the i18n guard, so it must carry no
 * user-facing copy literals — it has none: every string here is a file-format
 * constant, a rejected-reason code, or a filename.
 */

export const MAP_KEY_TEMPLATE_KIND = 'lucanalytics.mapkey.template';
export const MAP_KEY_TEMPLATE_VERSION = 1;
export const MAP_KEY_TEMPLATE_SEQ_START = 1;
export const MAP_KEY_TEMPLATE_SEQ_MAX = 9999;

export interface MapKeyTemplateFile {
  kind: typeof MAP_KEY_TEMPLATE_KIND;
  version: typeof MAP_KEY_TEMPLATE_VERSION;
  name: string;
  savedAt: string;
  visible: Record<string, boolean>;
  opacity: Record<string, number>;
  showPixelBoundaries: boolean;
  /** Per-layer stroke colors. Optional for backward compat with
   * templates saved before colors were part of the config snapshot. */
  color?: Record<string, string>;
  /** The Style sheet's stroke choices. Optional; absent means "keep the current choices". */
  stroke?: StrokeStyle;
  /** The quick-pick theme pack, THEME_PACK_SIZE colours. Optional; a template
   *  without one loads with the DEFAULT pack, never rejected. */
  theme?: string[];
  /** Basemap id (one of the five at basemaps.ts:11). Optional for
   * backward compat — absent means "keep the current app value". */
  basemap?: BasemapId;
  /** Loss-years range — finite integers; [] is MEANINGFUL ("all
   * years"). Optional for backward compat (absent ⇒ current app value). */
  lossYears?: number[];
  /** Alert-date range, 'YYYY-MM-DD', start <= end. Optional for
   * backward compat (absent ⇒ current app value). */
  alertRange?: { start: string; end: string };
  /** The imagery period with its granularity. Optional; absent = unchanged. */
  imagery?: TemplateImagery;
  /** The map zoom. Optional; absent = unchanged. The map clamps it to its own limits. */
  zoom?: number;
  /** The second date of a swipe comparison; only beside `imagery`, same granularity. */
  imageryB?: TemplateImagery;
  /** The groups this file holds settings for; absent = one group, told apart by its layer ids. */
  covers?: MapGroupId[];
  /** The settings of every covered group other than the top-level (Post) one. */
  sections?: TemplateSections;
}

/**
 * The three newer dimensions a template can carry, as a patch/extra set.
 * Every member is OPTIONAL; an ABSENT member means "unchanged / current app
 * value" — never a default constant. This is the shape both the patch
 * forward (MapLayers → MapView) and the per-save extras (MapKeyTemplateBar →
 * serializeTemplateFile) use. `basemap` is a BasemapId (never invented);
 * lossYears/alertRange are the temporal dimensions.
 */
export interface TemplateExtras {
  basemap?: BasemapId;
  lossYears?: number[];
  alertRange?: { start: string; end: string } | null;
  /** Only a mount with a live temporal basemap resolves one. */
  imagery?: TemplateImagery;
  /** Only a mount with a live map resolves one. */
  zoom?: number;
  /** Only while a swipe comparison is open with both dates. */
  imageryB?: TemplateImagery;
}

/** An imagery period and the granularity it is written in ('YYYY', 'YYYY-MM' or 'YYYY-MM-DD'). */
export interface TemplateImagery {
  granularity: TemporalGranularity;
  value: string;
}

export type TemplateRejectCode =
  | 'not-json'
  | 'wrong-kind'
  | 'wrong-version'
  | 'visible-not-record'
  | 'visible-non-boolean'
  | 'opacity-not-record'
  | 'opacity-invalid'
  | 'show-pixel-boundaries-not-boolean'
  | 'color-not-record'
  | 'color-invalid'
  | 'stroke-invalid'
  | 'theme-invalid'
  | 'basemap-invalid'
  | 'loss-years-invalid'
  | 'alert-range-invalid'
  | 'imagery-invalid'
  | 'zoom-invalid'
  | SectionsRejectCode;

export type ParseTemplateResult =
  | { ok: true; template: MapKeyTemplateFile }
  | { ok: false; code: TemplateRejectCode };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function isValidVisible(value: unknown): value is Record<string, boolean> {
  return isRecord(value) && Object.values(value).every((v) => typeof v === 'boolean');
}

export function isValidOpacity(value: unknown): value is Record<string, number> {
  return (
    isRecord(value)
    && Object.values(value).every(
      (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1,
    )
  );
}

function isValidColor(value: unknown): value is Record<string, string> {
  return (
    isRecord(value)
    && Object.entries(value).every(
      ([, v]) => isHexColor(v),
    )
  );
}

/** The only legal `basemap` values — the ids at basemaps.ts:11 (config over
 * hardcoding). No new enum, no copy at a call site. */
const BASEMAP_IDS: ReadonlySet<string> = new Set<string>([
  'osm',
  'satellite',
  'google',
  'google-satellite',
  'planet',
  'cdse',
  'light',
]);

/** A `basemap` value is one of the ids above. */
export function isValidBasemap(value: unknown): value is BasemapId {
  return typeof value === 'string' && BASEMAP_IDS.has(value);
}

function isValidLossYears(value: unknown): value is number[] {
  return (
    Array.isArray(value)
    && value.every((v) => typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v))
  );
}

/** strict 'YYYY-MM-DD' date (not just a string, not just a format match) */
function isValidDateString(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const yr = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12) return false;
  const daysInMonth = new Date(Date.UTC(yr, month, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) return false;
  return true;
}

function isValidAlertRange(value: unknown): value is { start: string; end: string } {
  if (!isRecord(value)) return false;
  if (!isValidDateString(value.start) || !isValidDateString(value.end)) return false;
  // ISO date strings compare lexicographically ⇒ 'YYYY-MM-DD' start <= end.
  return value.start <= value.end;
}

/** A period value is valid for ITS granularity only. */
function isValidImagery(value: unknown): value is TemplateImagery {
  if (!isRecord(value) || typeof value.value !== 'string') return false;
  if (value.granularity === 'year') return /^\d{4}$/.test(value.value);
  if (value.granularity === 'month') return /^\d{4}-(0[1-9]|1[0-2])$/.test(value.value);
  if (value.granularity === 'day') return isValidDateString(value.value);
  return false;
}

/** A zoom is a finite, non-negative number; the map clamps it to its own range on load. */
function isValidZoom(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * Fail-closed parser: the file is rejected whole unless it meets every
 * requirement. Unknown top-level fields are ignored (forward-compatible).
 * An opacity value that is out of range OR a non-finite number OR a non-number
 * string is rejected — nothing is clamped, never partial-applied.
 */
export function parseTemplate(raw: string): ParseTemplateResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: 'not-json' };
  }

  if (!isRecord(parsed)) return { ok: false, code: 'not-json' };

  if (parsed.kind !== MAP_KEY_TEMPLATE_KIND) return { ok: false, code: 'wrong-kind' };
  if (parsed.version !== MAP_KEY_TEMPLATE_VERSION) return { ok: false, code: 'wrong-version' };

  if (!('visible' in parsed)) return { ok: false, code: 'visible-not-record' };
  if (!isRecord(parsed.visible)) return { ok: false, code: 'visible-not-record' };
  if (!isValidVisible(parsed.visible)) return { ok: false, code: 'visible-non-boolean' };

  if (!('opacity' in parsed)) return { ok: false, code: 'opacity-not-record' };
  if (!isRecord(parsed.opacity)) return { ok: false, code: 'opacity-not-record' };
  if (!isValidOpacity(parsed.opacity)) return { ok: false, code: 'opacity-invalid' };

  if (typeof parsed.showPixelBoundaries !== 'boolean') {
    return { ok: false, code: 'show-pixel-boundaries-not-boolean' };
  }

  let color: Record<string, string> = {};
  if ('color' in parsed) {
    if (!isRecord(parsed.color)) return { ok: false, code: 'color-not-record' };
    if (!isValidColor(parsed.color)) return { ok: false, code: 'color-invalid' };
    color = parsed.color;
  }

  // The stroke choices and the theme pack follow the rule below. ABSENT is compatibility (omitted from the
  // parsed template); PRESENT-but-malformed rejects the whole file.
  let stroke: StrokeStyle | undefined;
  if ('stroke' in parsed) {
    if (!isStrokeStyle(parsed.stroke)) return { ok: false, code: 'stroke-invalid' };
    stroke = { boundaryWidth: parsed.stroke.boundaryWidth, haloWidth: parsed.stroke.haloWidth, haloOpacity: parsed.stroke.haloOpacity };
  }

  let theme: string[] | undefined;
  if ('theme' in parsed) {
    if (!isThemePack(parsed.theme)) return { ok: false, code: 'theme-invalid' };
    theme = [...parsed.theme];
  }

  // The three newer dimensions. ABSENT ≠ INVALID: absent is a
  // compatibility case and the field is omitted from the parsed template; a
  // PRESENT-but-malformed value is a corruption case and rejects the WHOLE
  // file (never a silent default — the absent branch and the invalid branch
  // share no code). `basemap` is validated against BasemapId only.
  let basemap: BasemapId | undefined;
  if ('basemap' in parsed) {
    if (typeof parsed.basemap !== 'string' || !BASEMAP_IDS.has(parsed.basemap)) {
      return { ok: false, code: 'basemap-invalid' };
    }
    basemap = parsed.basemap as BasemapId;
  }

  let lossYears: number[] | undefined;
  if ('lossYears' in parsed) {
    if (!isValidLossYears(parsed.lossYears)) {
      return { ok: false, code: 'loss-years-invalid' };
    }
    lossYears = parsed.lossYears;
  }

  let alertRange: { start: string; end: string } | undefined;
  if ('alertRange' in parsed) {
    if (!isValidAlertRange(parsed.alertRange)) {
      return { ok: false, code: 'alert-range-invalid' };
    }
    alertRange = parsed.alertRange;
  }

  // The same ABSENT-vs-INVALID rule for the imagery period and the zoom.
  let imagery: TemplateImagery | undefined;
  if ('imagery' in parsed) {
    if (!isValidImagery(parsed.imagery)) return { ok: false, code: 'imagery-invalid' };
    imagery = { granularity: parsed.imagery.granularity, value: parsed.imagery.value };
  }
  // The second date of a swipe comparison exists only beside a first date of the SAME granularity.
  let imageryB: TemplateImagery | undefined;
  if ('imageryB' in parsed) {
    if (!imagery || !isValidImagery(parsed.imageryB) || parsed.imageryB.granularity !== imagery.granularity) {
      return { ok: false, code: 'imagery-invalid' };
    }
    imageryB = { granularity: parsed.imageryB.granularity, value: parsed.imageryB.value };
  }

  let zoom: number | undefined;
  if ('zoom' in parsed) {
    if (!isValidZoom(parsed.zoom)) return { ok: false, code: 'zoom-invalid' };
    zoom = parsed.zoom;
  }

  const sectioned = parseSections(parsed);
  if (!sectioned.ok) return sectioned;

  const template: MapKeyTemplateFile = {
    kind: MAP_KEY_TEMPLATE_KIND,
    version: MAP_KEY_TEMPLATE_VERSION,
    name: typeof parsed.name === 'string' ? parsed.name : '',
    savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : '',
    visible: parsed.visible,
    opacity: parsed.opacity,
    showPixelBoundaries: parsed.showPixelBoundaries,
    color,
  };
  // Omit absent fields from the parsed template so "absent" stays observable
  // only the dimensions we actually carry become members of the return object.
  if (basemap !== undefined) template.basemap = basemap;
  if (lossYears !== undefined) template.lossYears = lossYears;
  if (alertRange !== undefined) template.alertRange = alertRange;
  if (stroke !== undefined) template.stroke = stroke;
  if (theme !== undefined) template.theme = theme;
  if (imagery !== undefined) template.imagery = imagery;
  if (zoom !== undefined) template.zoom = zoom;
  if (imageryB !== undefined) template.imageryB = imageryB;
  if (sectioned.covers) template.covers = sectioned.covers;
  if (sectioned.sections) template.sections = sectioned.sections;

  return { ok: true, template };
}

/**
 * Application semantics: layers not present in the caller-provided id sets
 * are ignored (a template is a patch over live state, never a truncation).
 * `visibleIds` and `opacityIds` enumerate the known/active layer id space the
 * caller supplies from its layer registry. Only the ids present in those sets
 * are carried into the patch.
 */
export interface MapKeyTemplatePatch extends TemplateExtras {
  visible: Record<string, boolean>;
  opacity: Record<string, number>;
  showPixelBoundaries: boolean;
  color: Record<string, string>;
  /** Present only when the template carried stroke choices (absent = keep the current choices). */
  stroke?: StrokeStyle;
  /** Always present: the template's pack, or the DEFAULT pack for a template saved without one. */
  theme: string[];
}

export function resolveTemplatePatch(
  template: Pick<MapKeyTemplateFile, 'visible' | 'opacity' | 'showPixelBoundaries' | 'color' | 'stroke' | 'theme' | 'basemap' | 'lossYears' | 'alertRange' | 'imagery' | 'imageryB' | 'zoom'>,
  visibleIds: readonly string[],
  opacityIds: readonly string[],
  colorIds: readonly string[],
): MapKeyTemplatePatch {
  const visible: Record<string, boolean> = {};
  for (const id of visibleIds) {
    if (id in template.visible) visible[id] = template.visible[id];
  }

  const opacity: Record<string, number> = {};
  for (const id of opacityIds) {
    if (id in template.opacity) opacity[id] = template.opacity[id];
  }

  const color: Record<string, string> = {};
  for (const id of colorIds) {
    const value = template.color?.[id];
    if (isHexColor(value)) color[id] = value;
  }

  const patch: MapKeyTemplatePatch = {
    visible,
    opacity,
    showPixelBoundaries: template.showPixelBoundaries,
    color,
    theme: template.theme ? [...template.theme] : [...DEFAULT_THEME_PACK],
  };
  if (template.stroke) patch.stroke = { ...template.stroke };
  // Carry the three newer dimensions ONLY when the template carries them.
  // Absence never becomes a value: `'basemap' in patch` is false for an
  // old-format file, which is precisely how "missing = current default" is
  // made structural rather than remembered.
  if ('basemap' in template) patch.basemap = template.basemap;
  if ('lossYears' in template) patch.lossYears = template.lossYears;
  if ('alertRange' in template) patch.alertRange = template.alertRange;
  if ('imagery' in template) patch.imagery = template.imagery;
  if ('zoom' in template) patch.zoom = template.zoom;
  if ('imageryB' in template) patch.imageryB = template.imageryB;
  return patch;
}

/** Zero-padded 4-digit `mapkey_####` from a raw integer sequence (1..9999). */
export function formatTemplateName(seq: number): string {
  const clamped = Math.max(MAP_KEY_TEMPLATE_SEQ_START, Math.min(MAP_KEY_TEMPLATE_SEQ_MAX, seq));
  return `mapkey_${String(clamped).padStart(4, '0')}`;
}

export function formatTemplateFileName(seq: number): string {
  return `${formatTemplateName(seq)}.mpky`;
}

/**
 * The default file name for a file covering `covers`: `mapkey_####.mpky` for the Post group alone (today's name), else
 * `mapkey_####_<tags>.mpky` with each covered group's profile `fileTag` joined by `_` in profile order.
 */
export function formatTemplateFileNameFor(seq: number, covers: readonly MapGroupId[]): string {
  if (covers.length === 0 || (covers.length === 1 && covers[0] === DEFAULT_MAP_GROUP)) return formatTemplateFileName(seq);
  const tags = (Object.keys(MAP_GROUP_PROFILES) as MapGroupId[])
    .filter((g) => covers.includes(g))
    .map((g) => MAP_GROUP_PROFILES[g].fileTag);
  return `${formatTemplateName(seq)}_${tags.join('_')}.mpky`;
}

/** The sequence to use for the NEXT save. */
export function currentTemplateFileName(): string {
  return formatTemplateFileName(getMapKeyTemplateSeq());
}

/**
 * Save-side filename normalizer. Returns a safe download basename
 * ending in `.mpky`, or `null` when the input normalizes to empty (the
 * Save control is disabled in that case, never silently substituted).
 *
 * The normalizer strips:
 *  - surrounding whitespace (leading/trailing),
 *  - path separators and control characters, which the browser's
 *    `download` attribute silently mangles (the user would receive a file
 *    named something they did not choose and cannot find),
 *  - leading/trailing dots (hidden-file / traversal shapes),
 * and normalizes the extension: a trailing `.mpky` (case
 * insensitive) is preserved, a trailing legacy `.cfg` is REWRITTEN to `.mpky`
 * (emitting a user-typed `.cfg` would defeat the whole change, which exists to
 * stop the browser block), and any other/no extension has `.mpky` appended.
 * Everything else is preserved as the user typed it — this is a
 * safe-charset guard and extension-label rewrite, not an opinionated rewrite
 * of the user's chosen name.
 */
export function normalizeTemplateFileName(input: string): string | null {
  let name = input.trim();
  if (name.length === 0) return null;

  name = name.replace(/[\u0000-\u001f\u007f/\\]/g, '');
  name = name.replace(/^\.+|\.+$/g, '');

  if (name.length === 0) return null;

  const lower = name.toLowerCase();
  if (lower.endsWith('.mpky')) {
    // Keep the canonical extension as typed (case preserved).
  } else if (lower.endsWith('.cfg')) {
    // Rewrite a legacy .cfg label to .mpky — the save exists to stop the
    // browser block, so a user-typed .cfg would defeat the entire change.
    name = `${name.slice(0, -4)}.mpky`;
  } else {
    // Any other (or absent) extension gains `.mpky` appended — e.g.
    // `foo.json` becomes `foo.json.mpky`. No extension whitelist.
    name = `${name}.mpky`;
  }
  return name;
}

export function nextTemplateSeq(seq: number): number {
  return seq >= MAP_KEY_TEMPLATE_SEQ_MAX ? MAP_KEY_TEMPLATE_SEQ_START : seq + 1;
}

/** Persist the advanced sequence. Called only after a successful save. */
export function advanceTemplateSeq(): void {
  setMapKeyTemplateSeq(nextTemplateSeq(getMapKeyTemplateSeq()));
}

/**
 * Serializes the live template state into the `.mpky` JSON document. `filename`
 * is the resolved save filename: the file self-describes, carrying the
 * user's chosen basename (the trailing `.mpky` OR legacy `.cfg` extension is
 * stripped) in its `name` field instead of the default
 * `formatTemplateName(seq)`. `parseTemplate` already accepts any string for
 * `name`, so acceptance semantics are unchanged.
 */
export function serializeTemplateFile(
  visible: Record<string, boolean>,
  opacity: Record<string, number>,
  showPixelBoundaries: boolean,
  filename: string,
  color: Record<string, string> = {},
  extras?: TemplateExtras,
  look?: { stroke: StrokeStyle; theme: readonly string[] },
  sections?: { covers: readonly MapGroupId[]; bodies: TemplateSections; top?: GroupSection },
): string {
  const file: MapKeyTemplateFile & Record<string, unknown> = {
    kind: MAP_KEY_TEMPLATE_KIND,
    version: MAP_KEY_TEMPLATE_VERSION,
    name: filename.replace(/\.(?:mpky|cfg)$/i, ''),
    savedAt: new Date().toISOString(),
    visible,
    opacity,
    showPixelBoundaries,
    color,
  };
  // A file covering more than the Post group (or not the Post group) names its groups and carries the others' bodies. The
  // top level is the Post section: a file without Post leaves it empty and writes none of Post's own fields.
  const coversPost = !sections || sections.covers.includes(DEFAULT_MAP_GROUP);
  if (sections?.top && coversPost) {
    file.visible = sections.top.visible;
    file.opacity = sections.top.opacity;
  }
  if (sections && !(sections.covers.length === 1 && coversPost)) {
    file.covers = [...sections.covers];
    file.sections = sections.bodies;
  }
  if (!coversPost) {
    file.visible = {};
    file.opacity = {};
  }
  // The stroke choices and the theme pack travel with the saved configuration.
  if (look) {
    file.stroke = { ...look.stroke };
    file.theme = [...look.theme];
  }
  // Write the three dimensions ONLY when the caller resolved them
  // (extras member present). An absent member is omitted from the document, so
  // a save from a mount that owns fewer dimensions honestly stays "unchanged"
  // for the ones it does not own. `lossYears: []` (all years) must round-trip,
  // so presence is tested with `in`, never truthiness.
  if (extras) {
    if (coversPost && 'basemap' in extras) file.basemap = extras.basemap as BasemapId;
    if (coversPost && 'lossYears' in extras) file.lossYears = extras.lossYears;
    // `null` alert-range means "no filter" ⇒ honest omission (an omitted field
    // is the file-format's "unchanged" — there is no valid `null` alertRange
    // in the schema, which fail-closes on present-but-malformed).
    if (coversPost && 'alertRange' in extras && extras.alertRange != null) {
      file.alertRange = extras.alertRange as { start: string; end: string };
    }
    // Written only when the owning mount resolved a value.
    if (extras.imagery != null) file.imagery = { granularity: extras.imagery.granularity, value: extras.imagery.value };
    if (extras.zoom != null && Number.isFinite(extras.zoom)) file.zoom = extras.zoom;
    // The second date is written only beside a first date of the same granularity.
    if (extras.imagery != null && extras.imageryB != null && extras.imageryB.granularity === extras.imagery.granularity) {
      file.imageryB = { granularity: extras.imageryB.granularity, value: extras.imageryB.value };
    }
  }
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * Portable object-URL download (the same idiom the export pipeline uses at
 * endpoints.ts: downloadCsv). The browser creates a blob URL, clicks a
 * synthetic link, then revokes it. No backend, no File System Access API.
 *
 * Returns `true` when the download was set up and dispatched without throwing,
 * `false` on any failure (blob/URL creation, anchor creation, click, append).
 * The caller (map-key save) must only advance the template sequence when this
 * returns true, so a failed save never burns a `mapkey_####` number.
 */
export function downloadBlob(filename: string, contents: string, mimeType = 'application/json'): boolean {
  let href: string | null = null;
  try {
    const blob = new Blob([contents], { type: mimeType });
    href = URL.createObjectURL(blob);
  } catch {
    return false;
  }
  try {
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return true;
  } catch {
    return false;
  } finally {
    if (href !== null) URL.revokeObjectURL(href);
  }
}
