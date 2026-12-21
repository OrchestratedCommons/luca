// SPDX-License-Identifier: Apache-2.0

import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import type { Resource } from 'i18next';
import { getLanguage, setLanguage } from './prefs';

export const defaultNS = 'common';

type CatalogModule = { default: Record<string, unknown> } | Record<string, unknown>;

const modules = import.meta.glob('../locales/*/*.json', { eager: true }) as Record<string, CatalogModule>;

const resourcesBuild: Resource = {};
for (const [path, moduleValue] of Object.entries(modules)) {
  const matches = /\/locales\/([^/]+)\/([^/]+)\.json$/.exec(path);
  if (!matches) continue;

  const [, language, namespace] = matches;
  const catalog = ((moduleValue as any).default ?? moduleValue) as Record<string, unknown>;

  if (!resourcesBuild[language]) {
    resourcesBuild[language] = {};
  }
  resourcesBuild[language]![namespace] = catalog;
}

export const resources = resourcesBuild;
export const supportedLngs = Object.keys(resources);

const namespaces = Array.from(
  new Set(
    Object.values(resources).flatMap((byNamespace) => Object.keys(byNamespace ?? {})),
  ),
);
if (!namespaces.includes(defaultNS)) {
  namespaces.unshift(defaultNS);
}

function onMissingKey(_lngs: readonly string[] | string, namespace: string, key: string): void {
  // eslint-disable-next-line no-console
  console.warn(`[i18n] missing key: ${namespace}:${key}`);
}

if (!i18n.isInitialized) {
  i18n.use(initReactI18next).init({
    resources,
    lng: 'en',
    fallbackLng: 'en',
    supportedLngs,
    defaultNS,
    ns: namespaces,
    // Static eager resources make init synchronous; if this option is superseded
    // in a future i18next major, keep the same sync contract with the replacement flag.
    initImmediate: false,
    interpolation: { escapeValue: false },
    returnNull: false,
    returnEmptyString: false,
    saveMissing: import.meta.env.DEV,
    missingKeyHandler: import.meta.env.DEV ? onMissingKey : undefined,
    react: { useSuspense: false },
  });
}

const stored = getLanguage();
if (stored && supportedLngs.includes(stored) && i18n.language !== stored) {
  void i18n.changeLanguage(stored);
}

/** The language cookie the server reads (app/i18n.py) so the pages and files it renders itself (the access-key
 *  pages, the CSV attribution block, GET /api/attribution) follow the language chosen here. */
export const LANGUAGE_COOKIE = 'luc_lang';

function writeLanguageCookie(lng: string): void {
  try {
    document.cookie = `${LANGUAGE_COOKIE}=${encodeURIComponent(lng)}; path=/; max-age=31536000; SameSite=Strict`;
  } catch {
    /* cookies disabled: the server falls back to Accept-Language */
  }
}

if (typeof document !== 'undefined') {
  document.documentElement.lang = i18n.language || 'en';
  writeLanguageCookie(i18n.language || 'en');
  i18n.on('languageChanged', (lng) => {
    document.documentElement.lang = lng;
    writeLanguageCookie(lng);
    setLanguage(lng);
  });
}

export function getLocale(): string {
  return i18n.language || 'en';
}

export default i18n;
