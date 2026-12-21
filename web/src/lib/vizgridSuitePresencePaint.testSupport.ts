// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** `web/src/lib` -> the repository root, from the test file's own location (never `process.cwd()`). */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const SUITE = 'tests/e2e/presence-paint.e2e.mjs';
export const HARNESS = 'tests/e2e/vizgridWire.mjs';

export const read = (rel: string): string => readFileSync(resolve(REPO_ROOT, rel), 'utf-8');
export const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');

/** Every `expect(...)` call in the source, with its FULL argument text (balanced parentheses, across newlines). */
export function expectCalls(src: string): string[] {
  const stripped = stripComments(src);
  const out: string[] = [];
  const re = /\bexpect\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped))) {
    const start = m.index;
    let depth = 0;
    let i = m.index + m[0].length - 1;
    for (; i < stripped.length; i++) {
      const c = stripped[i];
      if (c === '(') depth += 1;
      else if (c === ')') {
        depth -= 1;
        if (depth === 0) {
          out.push(stripped.slice(start, i + 1));
          break;
        }
      }
    }
  }
  return out;
}
