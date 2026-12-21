// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { readPyModule } from '../test/pyModule';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import i18n, { resources, supportedLngs } from './i18n';
import {
  UPLOAD_TAXONOMY_CODES,
  UPLOAD_RUNTIME_CODES,
  UPLOAD_CLIENT_CODES,
  UPLOAD_ERROR_MESSAGES,
  UPLOAD_ERROR_FALLBACK,
  UPLOAD_ERROR_CLIENT_FALLBACK,
  getUploadErrorMessage,
  getUploadErrorCopy,
} from './uploadErrors';

// YIELD_IMPORT_* codes are yield-dialog refusals (lists.json yieldImport.refusal), not upload errors.
const YIELD_IMPORT_PREFIX = 'YIELD_IMPORT_';

const extractContractCodes = (): string[] => {
  const src = readPyModule(resolve(process.cwd(), '..'), 'app/ingest/contract.py');
  const matches = [...src.matchAll(/^\s*code\s*(?::\s*str)?\s*=\s*"([A-Z0-9_]+)"/gm)];
  return matches.map((m) => m[1]);
};

describe('uploadErrors map coverage', () => {
  it.each(UPLOAD_TAXONOMY_CODES)('maps taxonomy code %s to non-empty friendly copy', (code) => {
    const msg = getUploadErrorMessage(code);
    expect(msg).toBeTruthy();
    expect(msg).toBe(UPLOAD_ERROR_MESSAGES[code]);
    expect(msg).not.toBe(code);
  });

  it('maps NETWORK_ERROR to dedicated friendly copy', () => {
    expect(getUploadErrorMessage('NETWORK_ERROR')).toBe(UPLOAD_ERROR_MESSAGES.NETWORK_ERROR);
  });

  it('map keys are exactly taxonomy + client synthesized codes (coverage hardening)', () => {
    const expected = [...UPLOAD_TAXONOMY_CODES, ...UPLOAD_CLIENT_CODES].sort();
    const actual = Object.keys(UPLOAD_ERROR_MESSAGES).sort();
    expect(actual).toEqual(expected);
  });

  it('cross-language guard: backend IngestError codes stay in sync with frontend taxonomy keys', () => {
    const backendCodes = extractContractCodes()
      .filter((c) => !c.startsWith(YIELD_IMPORT_PREFIX))
      .sort();
    const frontendCodes = [...UPLOAD_TAXONOMY_CODES].sort();
    expect(frontendCodes).toEqual(backendCodes);
  });

  it('cross-language guard: every backend YIELD_IMPORT_* code has non-empty refusal copy in every locale', () => {
    const yieldCodes = extractContractCodes().filter((c) => c.startsWith(YIELD_IMPORT_PREFIX));
    expect(yieldCodes.length).toBeGreaterThan(0);
    expect(yieldCodes).toContain('YIELD_IMPORT_UNREADABLE');
    expect(supportedLngs.length).toBeGreaterThan(0);
    for (const lng of supportedLngs) {
      const refusal = (resources[lng]?.lists as any)?.yieldImport?.refusal ?? {};
      for (const code of yieldCodes) {
        expect(typeof refusal[code], `${lng}:${code}`).toBe('string');
        expect(refusal[code].trim(), `${lng}:${code}`).not.toBe('');
      }
    }
  });

  it('every mapped code resolves to a real catalog body, not the raw i18n key', () => {
    for (const code of [
      ...UPLOAD_TAXONOMY_CODES,
      ...UPLOAD_RUNTIME_CODES,
      ...UPLOAD_CLIENT_CODES,
    ]) {
      const msg = getUploadErrorMessage(code);
      expect(msg).toBeTruthy();
      expect(msg).not.toBe(`errors.${code}.body`);
    }
  });

  it('localized user-facing copy resolves title/body/action and never echoes raw error code', () => {
    for (const code of [
      ...UPLOAD_TAXONOMY_CODES,
      ...UPLOAD_RUNTIME_CODES,
      ...UPLOAD_CLIENT_CODES,
      'HTTP_524',
      'HTTP_429',
      'WHATEVER_XYZ',
    ]) {
      const copy = getUploadErrorCopy(code);
      expect(copy.title).toBeTruthy();
      expect(copy.body).toBeTruthy();
      expect(copy.action).toBeTruthy();
      expect(`${copy.title} ${copy.body} ${copy.action}`).not.toContain(code);
    }
  });

  it('EN catalog bodies match the pre-extraction copy (lossless extraction)', () => {
    expect(i18n.t('errors.UNSUPPORTED_FORMAT.body', { ns: 'upload', lng: 'en' }))
      .toBe('That file type isn’t supported. Upload a CSV, Excel workbook (.xlsx), GeoJSON, KML, or a zipped shapefile.');
    expect(i18n.t('errors._fallback5xx.body', { ns: 'upload', lng: 'en' }))
      .toBe('The server took too long or was unreachable — try a smaller list or retry.');
    expect(i18n.t('errors._fallback4xx.body', { ns: 'upload', lng: 'en' }))
      .toBe('We couldn’t process that upload request. Check the file and try again.');
    expect(i18n.t('errors._fallback5xx.body', { ns: 'upload', lng: 'en' })).toContain('—');
  });
});

describe('getUploadErrorMessage fallback grouping', () => {
  it.each(['HTTP_500', 'HTTP_502', 'HTTP_503', 'HTTP_524'])(
    'gateway/server code %s → server fallback',
    (code) => {
      expect(getUploadErrorMessage(code)).toBe(UPLOAD_ERROR_FALLBACK);
    },
  );

  it.each(['HTTP_400', 'HTTP_401', 'HTTP_404', 'HTTP_429'])(
    'non-taxonomy client code %s → 4xx friendly fallback',
    (code) => {
      expect(getUploadErrorMessage(code)).toBe(UPLOAD_ERROR_CLIENT_FALLBACK);
    },
  );

  it('unknown code → generic fallback', () => {
    expect(getUploadErrorMessage('WHATEVER_XYZ')).toBe(UPLOAD_ERROR_FALLBACK);
  });

  it('empty code → generic fallback', () => {
    expect(getUploadErrorMessage('')).toBe(UPLOAD_ERROR_FALLBACK);
  });

  it('cross-language casing guard: lowercase codes still resolve correctly', () => {
    expect(getUploadErrorMessage('network_error')).toBe(UPLOAD_ERROR_MESSAGES.NETWORK_ERROR);
    expect(getUploadErrorMessage('http_524')).toBe(UPLOAD_ERROR_FALLBACK);
    expect(getUploadErrorMessage('http_404')).toBe(UPLOAD_ERROR_CLIENT_FALLBACK);
  });

  it('negative control: primary fallback copy does not expose raw transport code tokens', () => {
    expect(getUploadErrorMessage('HTTP_524')).not.toContain('HTTP_524');
    expect(getUploadErrorMessage('HTTP_404')).not.toContain('HTTP_404');
  });
});

// ── the two source-CRS codes are real taxonomy members ─────────────────────────
// The `uploadErrors.ts` mirror contract says these keys mirror
// app/ingest/contract.py IngestError.code values. The cross-language guard above
// already fails if the backend and frontend sets diverge; this case additionally
// pins that both new codes resolve to real, localized, non-fallback copy in all
// five shipped locales, so a code registered without copy cannot pass.
describe("source-CRS taxonomy codes", () => {
  const A3_CODES = ["SOURCE_CRS_REQUIRED", "SOURCE_CRS_INVALID"] as const;
  const LOCALES = ["en", "es", "fr", "id", "pt"] as const;

  it.each(A3_CODES)("%s is registered in UPLOAD_TAXONOMY_CODES", (code) => {
    expect((UPLOAD_TAXONOMY_CODES as readonly string[])).toContain(code);
  });

  it.each(A3_CODES)("%s resolves to non-fallback copy in every locale", (code) => {
    for (const lng of LOCALES) {
      for (const field of ["title", "body", "action"] as const) {
        const key = `errors.${code}.${field}`;
        const text = i18n.t(key, { ns: "upload", lng });
        expect(text).toBeTruthy();
        expect(text).not.toBe(key);          // not the raw i18n key
        expect(text).not.toContain(code);    // never echoes the raw error code
      }
      // and it is genuinely distinct copy, not the generic 4xx fallback
      expect(i18n.t(`errors.${code}.body`, { ns: "upload", lng })).not.toBe(
        i18n.t("errors._fallback4xx.body", { ns: "upload", lng }),
      );
    }
  });
});

// ── source-CRS copy ──────────────────────────────────────────────────────────
// The two SOURCE_CRS_REQUIRED surfaces render byte-exact copy in EN. The assertions run against
// the rendered string (not the source literal) so the straight apostrophe in "aren't", the spaced
// ASCII hyphen, and the ampersand in "upload &" are locked exactly. The challenge copy does not
// end with "We never guess it."
describe("SOURCE_CRS_REQUIRED rendered copy", () => {
  const BODY =
    "These coordinates aren't in expected WGS 84 latitude and longitude - they look like a projected map (for example Web Mercator, EPSG:3857). Tell us which projection the file uses and click the upload & analyze button again.";
  const ACTION = "Tell us which projection the file uses.";

  it("body renders byte-exactly (rendered + i18n paths)", () => {
    expect(getUploadErrorCopy("SOURCE_CRS_REQUIRED").body).toBe(BODY);
    expect(i18n.t("errors.SOURCE_CRS_REQUIRED.body", { ns: "upload", lng: "en" })).toBe(BODY);
  });

  it("action renders byte-exactly; no rendered string begins with 'and'", () => {
    expect(getUploadErrorCopy("SOURCE_CRS_REQUIRED").action).toBe(ACTION);
    expect(i18n.t("errors.SOURCE_CRS_REQUIRED.action", { ns: "upload", lng: "en" })).toBe(ACTION);
    expect(getUploadErrorCopy("SOURCE_CRS_REQUIRED").action.startsWith("and")).toBe(false);
  });

  it("every EN sentence is whole and terminated; body ends at the fix point", () => {
    const copy = getUploadErrorCopy("SOURCE_CRS_REQUIRED");
    // body is exactly two '.',-terminated sentences and ends at the fix point
    expect(copy.body.match(/\./g)?.length).toBe(2);
    expect(copy.body.endsWith("upload & analyze button again.")).toBe(true);
    // action is exactly one terminated sentence
    expect(copy.action.match(/\./g)?.length).toBe(1);
    // the removed trailing sentence must not creep back
    expect(copy.body).not.toContain("We never guess");
    // neither is empty nor a fragment
    expect(copy.body).not.toBe("");
    expect(copy.action).not.toBe("");
  });

  it("the sentences are complete with the hint ABSENT (copy carries no interpolation)", () => {
    // getUploadErrorCopy takes only a code: no detail, no hint. If a hint were
    // ever wired into this copy path, body/action would drift from the copy asserted below.
    expect(getUploadErrorCopy("SOURCE_CRS_REQUIRED").body).toBe(BODY);
    expect(getUploadErrorCopy("SOURCE_CRS_REQUIRED").action).toBe(ACTION);
    // both render to full terminated sentences with nothing depending on a hint value
    expect(getUploadErrorCopy("SOURCE_CRS_REQUIRED").body.endsWith("again.")).toBe(true);
    expect(getUploadErrorCopy("SOURCE_CRS_REQUIRED").action.endsWith("uses.")).toBe(true);
  });

  it("no other copy in the same surface changed (title and operation copy intact)", () => {
    const copy = getUploadErrorCopy("SOURCE_CRS_REQUIRED");
    expect(copy.title).toBe("Which map projection?");
    expect(i18n.t("errors.SOURCE_CRS_INVALID.body", { ns: "upload", lng: "en" })).toBe(
      "We don’t recognize that map projection, or it can’t be used for this file type. Pick one from the list and try again.",
    );
  });
});

// ── five-locale completeness + protected near-miss helper ───────────────────────
// A changed EN string with stale translations is a four-locale regression, so
// this closes the loop for all five locales on SOURCE_CRS_REQUIRED. The separate
// 'upload.sourceCrs.help' helper line (lists.json) shares the words "never guess"
// with the sentence removed from the challenge copy and must stay as it is.
describe("five-locale SOURCE_CRS_REQUIRED copy + protected helper", () => {
  const LOCALES = ["en", "es", "fr", "id", "pt"] as const;
  const REMOVED: Record<string, string> = {
    en: "We never guess",
    es: "Nunca la suponemos.",
    fr: "Nous ne la devinons jamais.",
    id: "Kami tidak pernah menebaknya.",
    pt: "Nunca a adivinhamos.",
  };

  it.each(LOCALES)("%s SOURCE_CRS_REQUIRED copy resolves to real, terminated copy", (lng) => {
    for (const field of ["title", "body", "action"] as const) {
      const key = `errors.SOURCE_CRS_REQUIRED.${field}`;
      const text = i18n.t(key, { ns: "upload", lng });
      expect(text).toBeTruthy();
      expect(text).not.toBe(key); // not the raw i18n key
      expect(text).not.toContain("SOURCE_CRS_REQUIRED"); // never echoes the code
      expect(text).not.toBe(i18n.t("errors._fallback4xx.body", { ns: "upload", lng }));
      if (field !== "title") {
        expect(text.endsWith(".")).toBe(true); // body/action end in a sentence terminator
      }
    }
    // no body in any locale still carries the removed sentence
    expect(i18n.t("errors.SOURCE_CRS_REQUIRED.body", { ns: "upload", lng })).not.toContain(
      REMOVED[lng],
    );
  });

  it.each(LOCALES)("%s protected helper upload.sourceCrs.help is byte-identical", (lng) => {
    const help = i18n.t("upload.sourceCrs.help", { ns: "lists", lng });
    // the rendered helper must be byte-identical to the value in the on-disk
    // lists.json catalog (this file is not in the changed set)
    const catalog = JSON.parse(
      readFileSync(resolve(process.cwd(), `src/locales/${lng}/lists.json`), "utf-8"),
    );
    expect(help).toBe(catalog.upload.sourceCrs.help);
    // EN retains the exact protected bytes (the near-miss line, not the challenge)
    if (lng === "en") {
      expect(help).toBe(
        "We use your choice only for this upload. We never guess the projection.",
      );
    }
  });
});
