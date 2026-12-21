// SPDX-License-Identifier: Apache-2.0

// Parse the controlled vocabularies out of the REAL Python sources at test
// time. Shared by the coverage test and its failing negative control so both drive the
// same derivation (a fixture that re-asserts its own inputs would prove nothing).

import { readPyModule } from './pyModule';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { VocabSources } from '../lib/vocabCoverage';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '../../..');

function pySource(rel: string): string {
  return readPyModule(REPO_ROOT, rel);
}

function stringsIn(fragment: string): string[] {
  return [...fragment.matchAll(/["']([a-z0-9_]+)["']/g)].map((m) => m[1]);
}

function required(match: RegExpMatchArray | null, what: string): RegExpMatchArray {
  if (!match) throw new Error(`${what} not found — the derivation source moved`);
  return match;
}

/** app/results/drivers.py :: DRIVER_KEYS */
export function backendDriverKeys(): string[] {
  const m = required(
    pySource('app/results/drivers.py').match(/DRIVER_KEYS\s*=\s*\[([\s\S]*?)\]/),
    'DRIVER_KEYS in app/results/drivers.py',
  );
  return stringsIn(m[1]);
}

/** app/results/bridge.py :: analyses=(...) */
export function backendAnalysisTags(): string[] {
  const m = required(
    pySource('app/results/bridge.py').match(/analyses\s*=\s*\(([^)]*)\)/),
    'analyses=(...) in app/results/bridge.py',
  );
  return stringsIn(m[1]);
}

/** app/core/models.py :: <field>: Literal[...] */
export function backendLiteralMembers(field: string): string[] {
  const m = required(
    pySource('app/core/models.py').match(new RegExp(`${field}\\s*:\\s*Literal\\[([^\\]]*)\\]`)),
    `${field}: Literal[...] in app/core/models.py`,
  );
  return stringsIn(m[1]);
}

/** app/api/schemas.py :: BindingTerm = Literal[...] — the four members. */
export function backendBindingTerms(): string[] {
  const m = required(
    pySource('app/api/schemas.py').match(/BindingTerm\s*=\s*Literal\[([^\]]*)\]/),
    'BindingTerm = Literal[...] in app/api/schemas.py',
  );
  return stringsIn(m[1]);
}

/**
 * app/core/datasets.py :: RENDER_LAYER_DEFS — the served layer hue per grid layer id.
 * The Python copy must equal the TS single source
 * (`web/src/lib/layerRegistry.ts` LAYER_HUE), so the served /grid hue and the in-app
 * palette cannot drift apart. Parsed from the REAL source, not a fixture.
 */
export function backendRenderLayerHues(): Record<string, string> {
  const body = required(
    pySource('app/core/datasets.py').match(/RENDER_LAYER_DEFS\s*=\s*\[([\s\S]*?)\]/),
    'RENDER_LAYER_DEFS in app/core/datasets.py',
  );
  const out: Record<string, string> = {};
  const rows = [...body[1].matchAll(/\(\s*"([a-z0-9_]+)"\s*,\s*"[^"]*"\s*,\s*"[^"]*"\s*,\s*"(#[0-9a-fA-F]{6})"\s*\)/g)];
  for (const row of rows) out[row[1]] = row[2].toLowerCase();
  if (rows.length === 0) throw new Error('no RENDER_LAYER_DEFS rows parsed from app/core/datasets.py');
  return out;
}

export function backendVocabSources(): VocabSources {
  return {
    driverKeys: backendDriverKeys(),
    analysisTags: backendAnalysisTags(),
    phases: backendLiteralMembers('phase'),
    statuses: backendLiteralMembers('status'),
    bindingTerms: backendBindingTerms(),
  };
}
