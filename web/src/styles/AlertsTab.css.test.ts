// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const getAlertsCellPresentBlockBody = (css: string): string => {
  const standaloneRule = css.match(/(?:^|\n)\s*\.alerts-cell--present\s*\{/);
  expect(standaloneRule).toBeTruthy();

  const blockStart = standaloneRule!.index! + standaloneRule![0].length;
  const blockEnd = css.indexOf('}', blockStart);
  expect(blockEnd).toBeGreaterThan(blockStart);

  return css.slice(blockStart, blockEnd);
};

describe('AlertsTab.css alignment classes', () => {
  it('adds alerts-cell-value as AlertsTab-only additive alignment class', () => {
    const css = readFileSync(join(process.cwd(), 'src/styles/AlertsTab.css'), 'utf-8');

    expect(css).toMatch(/\.alerts-tab \.alerts-cell-value\s*\{[\s\S]*text-align:\s*right;[\s\S]*font-variant-numeric:\s*tabular-nums;[\s\S]*padding:\s*0\.25rem 0\.5rem;/);
    expect(css).toMatch(/\.alerts-tab \.alerts-cell-value\.alerts-cell--present\s*\{[\s\S]*font-weight:\s*inherit;/);
  });

  it('.alerts-cell--present block has NO padding: declaration', () => {
    const css = readFileSync(join(process.cwd(), 'src/styles/AlertsTab.css'), 'utf-8');
    const block = getAlertsCellPresentBlockBody(css);

    expect(block).not.toMatch(/\bpadding\s*:/);
  });

  it('.alerts-cell--present block has NO display: declaration', () => {
    const css = readFileSync(join(process.cwd(), 'src/styles/AlertsTab.css'), 'utf-8');
    const block = getAlertsCellPresentBlockBody(css);

    expect(block).not.toMatch(/\bdisplay\s*:/);
  });

  it('defines a mobile bottom-sheet override for .window-picker-popover (negative control)', () => {
    const css = readFileSync(join(process.cwd(), 'src/styles/AlertsTab.css'), 'utf-8');

    expect(css).toMatch(/@media\s*\(max-width:\s*480px\)[\s\S]*\.window-picker-popover\s*\{[\s\S]*position:\s*fixed;[\s\S]*bottom:\s*0;[\s\S]*max-height:\s*\d+vh;[\s\S]*overflow-y:\s*auto;/);
  });

  it('AlertsWindowChip imports AlertsTab.css so the shared popover styles load', () => {
    const src = readFileSync(join(process.cwd(), 'src/components/AlertsWindowChip.tsx'), 'utf-8');

    expect(src).toMatch(/import\s+['"][^'"]*AlertsTab\.css['"]/);
  });
});
