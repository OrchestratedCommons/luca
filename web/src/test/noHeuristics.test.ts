// SPDX-License-Identifier: Apache-2.0

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = join(process.cwd(), 'src');

const walk = (dir: string): string[] => {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      out.push(...walk(path));
      continue;
    }
    if (!/\.(ts|tsx)$/.test(name)) continue;
    if (/\.test\.(ts|tsx)$/.test(name)) continue;
    out.push(path);
  }
  return out;
};

describe('field-map resolver ownership', () => {
  it('web/src has no second column-name matcher heuristics', () => {
    const patterns = [
      /['\"](?:area_ha|radius_km|hectares)['\"]/i,
    ];

    const filesToScan = [
      join(SRC_ROOT, 'components/FieldMapSurface.tsx'),
      join(SRC_ROOT, 'components/NewListShell.tsx'),
    ];

    const offenders: string[] = [];
    for (const file of filesToScan) {
      const source = readFileSync(file, 'utf-8');
      if (patterns.some((pattern) => pattern.test(source))) offenders.push(file);
    }

    expect(offenders).toEqual([]);
  });

  it('web/src contains no drag-and-drop mapping hooks', () => {
    const pattern = /draggable|onDrag|\bdnd\b/i;
    const offenders: string[] = [];
    for (const file of walk(SRC_ROOT)) {
      const source = readFileSync(file, 'utf-8');
      if (pattern.test(source)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});
