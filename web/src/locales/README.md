<!-- SPDX-License-Identifier: Apache-2.0 -->

# Localization catalogs (`web/src/locales`)

## Structure

- One directory per language: `web/src/locales/<lng>/`
- One JSON file per namespace: `web/src/locales/<lng>/<namespace>.json`
- Active namespaces:
  - `common`
  - `map`
  - `alerts`
  - `lists`
  - `upload`

## MT provenance sentinel (`_meta`)

Every non-English catalog file carries a single top-level provenance object:

```json
{
  "_meta": {
    "mt": true,
    "provenance": "llm-mt-firstpass-2026-07"
  }
}
```

Rules:
- Keep `_meta` top-level only.
- Keep translated key structure identical to `en/<namespace>.json` (except `_meta`).
- Human refinement is swappable per key: reviewers can replace any translated leaf and update `_meta` when review is complete.
- Keep every `{{placeholder}}` and `<tag>` of the English value; `npm run i18n:check` fails on a missing or extra one.
- A non-English value may not equal the English value. `npm run i18n:check` fails on it unless it is only the app name, product
  names and acronyms (`names` in `web/scripts/i18n-allowlist.json`), or the key is in `sameWord` there with a reason (a word
  that is spelled the same in that language, for example French "Latitude").
- Server text (access-key pages, error pages, CSV and PDF attribution) is in `app/locales/<lng>.json`. The server picks the
  language from `?lang=`, then the `luc_lang` cookie the web app sets, then `Accept-Language`, then English.

## Adding locales and namespaces

`web/src/lib/i18n.ts` discovers catalogs with Vite `import.meta.glob('../locales/*/*.json', { eager: true })`.

- Add a locale: create `web/src/locales/<new-lng>/<namespace>.json` files.
- Add a namespace: create `web/src/locales/<lng>/<new-namespace>.json`.

No i18n loader code changes are required for discovery.

## Locale-format seam (wired)

Locale formatting is now wired to the active i18n locale:

- `web/src/lib/format.ts`
  - `HA(v, locale?)`
  - `fmtISODate(iso, locale?)`
- Default locale source: `getLocale()` from `web/src/lib/i18n.ts`
- Component-level date formatting wired via `getLocale()` in:
  - `web/src/components/ListsTable.tsx`
  - `web/src/components/ResultsShell.tsx`

## Future population sources

Later extraction waves can migrate remaining registries into catalogs:

- `web/src/lib/uploadErrors.ts` (`UPLOAD_ERROR_MESSAGES`)
- `web/src/lib/infoRegistry.ts` (`INFO_REGISTRY`)
