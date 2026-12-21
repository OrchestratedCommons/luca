// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const filterCss = readFileSync(join(process.cwd(), 'src/styles/ListTableFilterBar.css'), 'utf-8');
const filterCssNoComments = filterCss.replace(/\/\*[\s\S]*?\*\//g, '');
const tokensCss = readFileSync(join(process.cwd(), 'src/styles/tokens.css'), 'utf-8');

const TOKENS_USED_BY_FILTER_BAR = [
  '--luc-border',
  '--luc-surface',
  '--luc-ink',
  '--luc-mid',
  '--luc-chrome',
  '--luc-radius',
] as const;

describe('ListTableFilterBar.css token wiring', () => {
  it('uses only declared --luc-* tokens for this slice (no raw hex fallback)', () => {
    for (const token of TOKENS_USED_BY_FILTER_BAR) {
      expect(filterCss).toContain(`var(${token})`);
    }

    expect(filterCssNoComments).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(filterCssNoComments).not.toMatch(/var\(\s*--luc-[^)]+,\s*[^)]+\)/);
  });

  it('asserts presence of every referenced token in tokens.css (non-build gate)', () => {
    for (const token of TOKENS_USED_BY_FILTER_BAR) {
      expect(tokensCss).toMatch(new RegExp(`${token}\\s*:`));
    }
  });

  it('carries the chip idiom of the review page (aria-pressed on the active chip)', () => {
    expect(filterCssNoComments).toContain(".list-filter-chip[aria-pressed='true']");
  });
});
