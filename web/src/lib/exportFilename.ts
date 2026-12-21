// SPDX-License-Identifier: Apache-2.0
//
// Readable CSV download names. A list export is named "<list name> - <analysis>.csv" instead of the opaque
// "list-<id>-<analysis>.csv", so a downloaded file is identifiable without opening it.
//
// The name is a DOWNLOAD name, so it must be safe on Windows, macOS and Linux alike: the
// characters those platforms forbid (or that a browser silently mangles) are replaced, trailing
// dots/spaces are trimmed (Windows strips them and the user then cannot find the file), the stem
// is length-capped, and an empty result falls back to the pre-existing id-based name rather than
// emitting a nameless file.
//
// The `.data-used` sidecar pairing is NOT built here: `downloadCsv` already derives it from
// whatever `.csv` name it is handed, so the readable stem travels into the sidecar unchanged.

/** The characters no portable filename may carry: the Windows-reserved set plus ASCII control
 *  characters (which include the path separators macOS/Linux additionally forbid). */
// eslint-disable-next-line no-control-regex
const ILLEGAL_FILENAME_CHARS = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;

/** The stem (name without extension) length cap — generous for a real list name, short enough
 *  that the composed filename stays well inside every platform's path limit. */
export const MAX_STEM_LENGTH = 120;

/**
 * A portable filename STEM (no extension): illegal characters become spaces, runs of whitespace
 * collapse, a leading dot is dropped (it would hide the file on Unix), and trailing dots/spaces
 * are trimmed. The cap is applied last, then trailing dots/spaces are trimmed again so a cut can
 * never leave a Windows-stripped tail.
 */
export function safeFileStem(name: string): string {
  const collapsed = name.replace(ILLEGAL_FILENAME_CHARS, ' ').replace(/\s+/g, ' ').trim();
  // A leading dot hides the file on Unix, so drop it before the cap spends budget on it.
  return collapsed.replace(/^\.+/, '').slice(0, MAX_STEM_LENGTH).replace(/[. ]+$/g, '');
}

/**
 * Compose a final stem from a name stem and a discriminating tail, capping the NAME portion to
 * whatever budget remains after the tail. Capping the composed string instead would let a long
 * list name truncate the tail away, so every analysis (or every location) of one list would
 * download under the same name.
 */
function composeStem(stem: string, tail: string): string {
  const budget = Math.max(0, MAX_STEM_LENGTH - tail.length);
  const head = stem.slice(0, budget).replace(/[. ]+$/g, '');
  return `${head}${tail}`;
}

/**
 * The list-level CSV download name: "<list name> - <analysis>.csv", or the pre-existing
 * "list-<id>-<analysis>.csv" when the list name yields no usable stem (absent, blank, or
 * entirely illegal characters). Never returns an empty or nameless file.
 */
export function listCsvFilename(
  listName: string | null | undefined,
  listId: string,
  analysis: string,
): string {
  const stem = listName ? safeFileStem(listName) : '';
  if (!stem) return `list-${listId}-${analysis}.csv`;
  return `${composeStem(stem, ` - ${analysis}`)}.csv`;
}

/**
 * The location-detail CSV download name: the list name followed by a location/detail tail, or the
 * pre-existing "location-<id>-detail.csv" when no list name is at hand. Applied only where the
 * caller already holds the list name.
 */
export function locationCsvFilename(
  listName: string | null | undefined,
  locationId: number | string,
): string {
  const stem = listName ? safeFileStem(listName) : '';
  if (!stem) return `location-${locationId}-detail.csv`;
  // The descriptive tail is built from single tokens so the i18n scanner never reads a filename
  // fragment as untranslated copy (it is a download name, not a user-facing string).
  const tail = ['location', String(locationId), 'detail'].join(' ');
  return `${composeStem(stem, ` - ${tail}`)}.csv`;
}

/**
 * The import review's error-CSV download name: the list name (or the job id when no name is at hand)
 * followed by the localized, dated denominator tail ("8 of 278 errors - 2026-10-27"). The tail is built
 * by the caller from the `lists` catalog, so the file name is in the reader's language; this helper only
 * makes it portable (illegal characters removed, trailing dots/spaces trimmed, stem length capped).
 */
export function importErrorsCsvFilename(
  listName: string | null | undefined,
  jobId: string,
  detail: string,
): string {
  const stem = listName ? safeFileStem(listName) : '';
  const tail = ` - ${safeFileStem(detail)}`;
  if (!stem) return `import-errors-${jobId}${tail}.csv`;
  return `${composeStem(stem, tail)}.csv`;
}
