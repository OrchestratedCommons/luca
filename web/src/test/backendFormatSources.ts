// SPDX-License-Identifier: Apache-2.0

import { readPyModule } from './pyModule';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '../../..');

function pySource(rel: string): string {
  return readPyModule(REPO_ROOT, rel);
}

function required(match: RegExpMatchArray | null, what: string): RegExpMatchArray {
  if (!match) throw new Error(`${what} not found — the derivation source moved`);
  return match;
}

export function backendUploadExtensions(): string[] {
  const src = pySource('app/ingest/readers/__init__.py');
  const block = required(
    src.match(/_EXTENSIONS\s*:[^=]*=\s*\{([\s\S]*?)^\}/m),
    '_EXTENSIONS in app/ingest/readers/__init__.py',
  );
  const exts = [...block[1].matchAll(/["'](\.[a-z0-9]+)["']/gi)].map((m) => m[1].toLowerCase());
  if (exts.length === 0) {
    throw new Error('_EXTENSIONS parsed but no extensions were found');
  }
  return Array.from(new Set(exts)).sort();
}
