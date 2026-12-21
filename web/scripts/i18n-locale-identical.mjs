// SPDX-License-Identifier: Apache-2.0
//
// Detector K of scripts/check-i18n.mjs: a translated catalog value that is still the English value.
// It reads every web catalog (web/src/locales/<lang>/<ns>.json) and the server catalog
// (app/locales/<lang>.json), and for each key that es/fr/id/pt share with en it fails when
//   - the value is byte-equal to the en value and still has words once names, codes and units are removed,
//     unless the allowlist lists that exact key and value under "sameWord" with a reason; or
//   - the {{placeholders}} (web) or {placeholders} (server) or <tags> differ from en.
// A "sameWord" entry that no longer matches both catalogs is stale and also fails, so the list cannot rot.
// Key parity (a key missing in one language) is owned by src/lib/i18n.parity.test.ts and the server's
// tests/api/test_server_i18n.py; it is not repeated here.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const TARGET_LANGS = ['es', 'fr', 'id', 'pt'];

/** Flatten a parsed catalog to { 'a.b.c': value } for string leaves, skipping `_meta`. */
export function flattenCatalog(node, prefix = '', out = {}) {
  for (const [key, value] of Object.entries(node ?? {})) {
    if (prefix === '' && key === '_meta') continue;
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') out[path] = value;
    else if (value && typeof value === 'object') flattenCatalog(value, path, out);
  }
  return out;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf-8'));
}

/** Every catalog as { lang: { 'ns:key': value } }. Server keys use the namespace `server`. */
export function loadCatalogs({ webLocalesDir, serverLocalesDir }) {
  const catalogs = {};
  for (const lang of ['en', ...TARGET_LANGS]) {
    const flat = {};
    const dir = join(webLocalesDir, lang);
    if (existsSync(dir)) {
      for (const name of readdirSync(dir).sort()) {
        if (!name.endsWith('.json')) continue;
        const ns = name.slice(0, -'.json'.length);
        for (const [key, value] of Object.entries(flattenCatalog(readJson(join(dir, name))))) flat[`${ns}:${key}`] = value;
      }
    }
    const serverFile = serverLocalesDir ? join(serverLocalesDir, `${lang}.json`) : null;
    if (serverFile && existsSync(serverFile)) {
      for (const [key, value] of Object.entries(flattenCatalog(readJson(serverFile)))) flat[`server:${key}`] = value;
    }
    catalogs[lang] = flat;
  }
  return catalogs;
}

/** The placeholders and tags of a value, sorted: {{x}}, {x} (server), <tag>, $t(...) nesting. */
export function placeholderSignature(value) {
  const tokens = String(value).match(/\{\{[^{}]+\}\}|\{[A-Za-z_][\w]*\}|<\/?[A-Za-z][\w-]*[^>]*>|\$t\([^)]*\)/g) || [];
  return tokens.map((token) => token.replace(/\s+/g, '')).sort();
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Unit symbols and abbreviations that are the same in every language here.
const UNIT_RE = /\b(?:px|ha|km²?|m²?|m|GB|MB|KB|TB|ms|s|°|z)\b/g;

/**
 * What is left of a value once the parts that are never translated are removed: placeholders, tags,
 * entities, URLs, file names, dotted config identifiers, CamelCase codes (AccessDenied), units, numbers
 * and the names the allowlist lists (app name, product names, acronyms). Returns the words that remain.
 * Date masks such as YYYY.MM are words here: each language writes them with its own letters.
 */
export function residueWords(value, names) {
  let text = String(value);
  text = text.replace(/\{\{[^{}]+\}\}|\{[A-Za-z_][\w]*\}|\$t\([^)]*\)/g, ' ');
  text = text.replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, ' ');
  text = text.replace(/\bhttps?:\/\/\S+/g, ' ');
  text = text.replace(/\b[\w-]+\.(?:md|csv|pdf|json|yaml|yml|zip|kml|geojson|xlsx|gpkg|shp)\b/gi, ' ');
  text = text.replace(/\b[a-z][\w]*(?:\.[a-z_][\w]*)+\b/g, ' ');
  text = text.replace(/\b[A-Z][a-z]+[A-Z]\w*\b/g, ' ');
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    text = text.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(name)}(?=$|[^\\p{L}\\p{N}])`, 'gu'), '$1 ');
  }
  text = text.replace(UNIT_RE, ' ');
  return text.match(/\p{L}{2,}/gu) || [];
}

/**
 * Detector K. `allowlist` is the parsed scripts/i18n-allowlist.json ("names" and "sameWord" sections).
 * Returns { findings: [{ lang, key, message }], config: [messages] }; config problems are rc 2.
 */
export function identicalValueFindings({ webLocalesDir, serverLocalesDir, allowlist }) {
  const config = [];
  const names = [];
  for (const entry of allowlist.names ?? []) {
    if (!entry || typeof entry.text !== 'string' || typeof entry.reason !== 'string' || entry.reason.trim() === '') {
      config.push(`allowlist "names" entry without text and reason: ${JSON.stringify(entry)}`);
      continue;
    }
    names.push(entry.text);
  }
  const sameWord = allowlist.sameWord ?? {};
  for (const [lang, entries] of Object.entries(sameWord)) {
    for (const [key, entry] of Object.entries(entries ?? {})) {
      if (!entry || typeof entry.value !== 'string' || typeof entry.reason !== 'string' || entry.reason.trim() === '') {
        config.push(`allowlist "sameWord" ${lang} ${key} needs a value and a reason`);
      }
    }
  }

  const catalogs = loadCatalogs({ webLocalesDir, serverLocalesDir });
  const en = catalogs.en;
  const findings = [];
  for (const lang of TARGET_LANGS) {
    const cat = catalogs[lang] ?? {};
    for (const [key, enValue] of Object.entries(en)) {
      if (!(key in cat)) continue;
      const value = cat[key];
      const enSig = placeholderSignature(enValue).join(' ');
      const sig = placeholderSignature(value).join(' ');
      if (enSig !== sig) {
        findings.push({ lang, key, message: `placeholders differ from en: [${sig}] vs en [${enSig}]` });
      }
      if (value !== enValue) continue;
      if (residueWords(value, names).length === 0) continue;
      const allowed = sameWord[lang]?.[key];
      if (allowed && allowed.value === value) continue;
      findings.push({ lang, key, message: `identical to en: ${JSON.stringify(value)}` });
    }
    for (const [key, entry] of Object.entries(sameWord[lang] ?? {})) {
      if (!entry || typeof entry.value !== 'string') continue;
      if (cat[key] !== entry.value || en[key] !== entry.value) {
        findings.push({ lang, key, message: `stale allowlist entry: sameWord value ${JSON.stringify(entry.value)} no longer equals both en and ${lang}` });
      }
    }
  }
  for (const lang of Object.keys(sameWord)) {
    if (!TARGET_LANGS.includes(lang)) config.push(`allowlist "sameWord" has an unknown language: ${lang}`);
  }
  return { findings, config };
}
