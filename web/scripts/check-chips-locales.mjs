// SPDX-License-Identifier: Apache-2.0
//
// The map-chip locale check: it reads the locale files themselves.
//
// PRESENCE: it fails when any of the seven chips keys is missing from any of the five shipped locales
// (en es fr id pt). A chip value that is still the English value is detector K of scripts/check-i18n.mjs,
// which checks every catalog key against the one allowlist (scripts/i18n-allowlist.json "sameWord").
//
// Its bound: this check does not certify translation correctness; a wrong but different string passes it.

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = resolve(HERE, '..');
const LOCALES = ['en', 'es', 'fr', 'id', 'pt'];
const CHIPS_KEYS = ['title', 'config', 'style', 'basemap', 'time', 'layers', 'status'];

function loadMap(locale) {
  return JSON.parse(readFileSync(join(WEB_ROOT, 'src', 'locales', locale, 'map.json'), 'utf-8'));
}

const failures = [];

// (a) PRESENCE — every key in every locale.
for (const locale of LOCALES) {
  const map = loadMap(locale);
  const chips = map.chips;
  if (!chips) {
    failures.push(`[${locale}] missing "chips" block entirely`);
    continue;
  }
  for (const key of CHIPS_KEYS) {
    if (!(key in chips)) {
      failures.push(`[${locale}] missing chips.${key}`);
    }
  }
}

if (failures.length > 0) {
  console.error('[chips locales] FAILED');
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}

console.log('[chips locales] OK — 7 chips keys present in all 5 locales.');
process.exit(0);
