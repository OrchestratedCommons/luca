// SPDX-License-Identifier: Apache-2.0

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const SKIP = new Set(['node_modules', 'dist', '.git', '__pycache__', '.pytest_cache', '.vitest-attachments', 'coverage']);

/** Repo-relative POSIX paths of every file under `rel` (a folder or one file), like `git ls-files <rel>`
 *  but read from the working tree, so tests work in a plain source tree with no git metadata. */
export function listRepoFiles(repoRoot: string, rel: string): string[] {
  const start = resolve(repoRoot, rel);
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name)) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else out.push(relative(repoRoot, path).split('\\').join('/'));
    }
  };
  if (statSync(start).isDirectory()) walk(start);
  else out.push(relative(repoRoot, start).split('\\').join('/'));
  return out.sort();
}

/** Files under `rel` whose text contains `needle`, like `git grep -l <needle> -- <rel>`. */
export function filesContaining(repoRoot: string, rel: string, needle: string): string[] {
  return listRepoFiles(repoRoot, rel).filter((f) => {
    try {
      return readFileSync(resolve(repoRoot, f), 'utf-8').includes(needle);
    } catch {
      return false;
    }
  });
}
