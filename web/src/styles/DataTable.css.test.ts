// SPDX-License-Identifier: Apache-2.0

import { readFileSync, readdirSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('DataTable.css error-row', () => {
  it('.error-row does NOT contain red (#fce4e4) and DOES contain neutral (#f8f9fa)', () => {
    const css = readFileSync(resolve(__dirname, 'DataTable.css'), 'utf-8');
    // Extract the .data-row.error-row block
    const match = css.match(/\.data-row\.error-row\s*\{([^}]+)\}/);
    expect(match).toBeTruthy();
    const block = match![1];
    // Must NOT contain the old red value
    expect(block).not.toContain('#fce4e4');
    // Must contain the neutral value
    expect(block).toContain('#f8f9fa');
  });

  it('.value-cell shared geometry class exists with right-align, tabular-nums, and padding', () => {
    const css = readFileSync(resolve(__dirname, 'DataTable.css'), 'utf-8');
    const blockMatch = css.match(/\.value-cell\s*\{([\s\S]*?)\}/);
    expect(blockMatch).toBeTruthy();

    const block = blockMatch![1];
    expect(block).toMatch(/text-align:\s*right;/);
    expect(block).toMatch(/font-variant-numeric:\s*tabular-nums;/);
    expect(block).toMatch(/padding:\s*0\.25rem 0\.5rem;/);
  });
});

// The app ships one global stylesheet, so a bare `.row-actions` rule written for any other
// surface reaches the results tables' DETAILS/MAP pair (the defect: a ListsTable.css
// `.row-actions { width: 60px }` squeezed the actions column to 84 px and pushed MAP past the
// visible edge at 1600 px). The class belongs to RowActions: DataTable.css is its only stylesheet.
describe('the row-actions class has one stylesheet', () => {
  it('no stylesheet under web/src other than styles/DataTable.css selects .row-actions', () => {
    // every .css file under web/src (recursive: a sheet anywhere in the source tree lands in the one global bundle)
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? walk(resolve(dir, entry.name)) : entry.name.endsWith('.css') ? [resolve(dir, entry.name)] : [],
      );
    const srcRoot = resolve(__dirname, '..');
    const sheets = walk(srcRoot);
    expect(sheets.length, 'the walk found the stylesheets').toBeGreaterThan(20);
    const offenders: string[] = [];
    for (const file of sheets) {
      if (file === resolve(__dirname, 'DataTable.css')) continue;
      const css = readFileSync(file, 'utf-8');
      if (/(^|[^\w-])\.row-actions(?![\w-])/m.test(css)) offenders.push(file.slice(srcRoot.length + 1));
    }
    expect(offenders, 'stylesheets selecting .row-actions outside styles/DataTable.css').toEqual([]);
  });

  it('the results tables’ pair owns its width: width auto, buttons never shrink, actions cells never wrap', () => {
    const css = readFileSync(resolve(__dirname, 'DataTable.css'), 'utf-8');
    expect(css).toMatch(/\.data-table \.row-actions\s*\{[^}]*width:\s*auto;/);
    expect(css).toMatch(/\.data-table \.row-actions \.action-button\s*\{[^}]*flex:\s*0 0 auto;[^}]*white-space:[\s]*nowrap;/);
    expect(css).toMatch(/\.data-table \.data-cell--actions,\s*\.data-table \.header-cell--actions\s*\{[^}]*white-space:[\s]*nowrap;/);
  });
});
