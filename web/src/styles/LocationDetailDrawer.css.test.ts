// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('LocationDetailDrawer.css dataset colors', () => {
  const css = readFileSync(resolve(__dirname, 'LocationDetailDrawer.css'), 'utf-8');

  it('.loss-bar--sbtn block resolves to var(--luc-data-sbtn)', () => {
    const match = css.match(/\.loss-bar--sbtn\s*\{([^}]+)\}/);
    expect(match).toBeTruthy();
    const block = match![1];
    expect(block).toContain('var(--luc-data-sbtn)');
    expect(block).not.toContain('#007bff');
    expect(block).not.toContain('#28a745');
  });

  it('.loss-bar--jrc block resolves to var(--luc-data-jrc)', () => {
    const match = css.match(/\.loss-bar--jrc\s*\{([^}]+)\}/);
    expect(match).toBeTruthy();
    const block = match![1];
    expect(block).toContain('var(--luc-data-jrc)');
    expect(block).not.toContain('#28a745');
    expect(block).not.toContain('#007bff');
  });

  it('contains no hardcoded as-built design language action-blue colors', () => {
    expect(css).not.toContain('#007bff');
    expect(css).not.toContain('#1a73e8');
  });
});
