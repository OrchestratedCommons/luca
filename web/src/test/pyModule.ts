// SPDX-License-Identifier: Apache-2.0

import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

/**
 * The source text of a Python module together with its split siblings (`settings.py` plus
 * `settings_sources.py`, `settings_map.py`, ...), parent first. Cross-language parity tests read a
 * declaration "in app/x.py"; when a large module is split into siblings the declaration may live in
 * one of them, and this keeps those tests reading the whole module.
 */
export function readPyModule(repoRoot: string, rel: string): string {
  const path = resolve(repoRoot, rel);
  const dir = dirname(path);
  const stem = basename(path, '.py');
  const siblings = readdirSync(dir)
    .filter((name) => name.startsWith(`${stem}_`) && name.endsWith('.py'))
    .sort()
    .map((name) => readFileSync(resolve(dir, name), 'utf-8'));
  return [readFileSync(path, 'utf-8'), ...siblings].join('\n');
}
