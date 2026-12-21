// SPDX-License-Identifier: Apache-2.0
//
// The Lists page at phone width (390 px CSS). Two properties keep it usable, and both are CSS:
//   - the table owns its horizontal overflow (`.lists-table-container` scrolls sideways), so the
//     PAGE never scrolls sideways;
//   - the Name column is sticky at the left edge of that scroll container, so the list's name stays
//     visible while the remaining columns scroll under it.
// jsdom applies no CSS, so this asserts the sheet itself (the repo's css test pattern).

import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(__dirname, 'ListsTable.css'), 'utf-8');

const block = (selector: string): string => {
  const match = css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([\\s\\S]*?)\\}`));
  expect(match, `the sheet has a ${selector} block`).toBeTruthy();
  return match![1];
};

describe('ListsTable.css phone-width table overflow', () => {
  it('.lists-table-container owns the horizontal scroll (overflow-x: auto)', () => {
    expect(block('.lists-table-container')).toMatch(/overflow-x:\s*auto;/);
  });

  it('.lists-table-container never pins a page-wide overflow: no overflow-x: visible', () => {
    expect(block('.lists-table-container')).not.toMatch(/overflow-x:\s*visible/);
  });
});

describe('ListsTable.css sticky Name column', () => {
  it('the first column of header and data cells is sticky at the left edge', () => {
    const rule = css.match(/\.lists-table th:first-child,\s*\.lists-table td:first-child\s*\{([\s\S]*?)\}/);
    expect(rule, 'the sticky first-column rule exists').toBeTruthy();
    expect(rule![1]).toMatch(/position:\s*sticky;/);
    expect(rule![1]).toMatch(/left:\s*0;/);
  });

  it('the sticky cells carry an opaque background so scrolling columns do not show through', () => {
    const rule = css.match(/\.lists-table th:first-child,\s*\.lists-table td:first-child\s*\{([\s\S]*?)\}/)![1];
    expect(rule).toMatch(/background-color:\s*var\(--luc-surface\)/);
    // the header cell keeps the header's own background, stacked above the data cells
    expect(block('.lists-table th:first-child')).toMatch(/background-color:\s*var\(--luc-bg\)/);
  });
});

describe('ListsTable.css row menu is not positioned inside the table any more', () => {
  it('.row-menu is fixed (placed from the anchor rect by RowMenu), never absolute in the row', () => {
    const rule = block('.row-menu');
    expect(rule).toMatch(/position:\s*fixed;/);
    expect(rule).not.toMatch(/position:\s*absolute;/);
  });

  it('.row-menu stacks above the Details drawer and the map modal it can be anchored in (the PDF choice menu)', () => {
    const z = (sheet: string, selector: string): number => {
      const text = readFileSync(resolve(__dirname, sheet), 'utf-8');
      const m = text.match(new RegExp(`${selector.replace(/[.]/g, '\\$&')}\\s*\\{[^}]*?z-index:\\s*(\\d+);`));
      expect(m, `${sheet} ${selector} has a z-index`).toBeTruthy();
      return Number(m![1]);
    };
    const menu = z('ListsTable.css', '.row-menu');
    expect(menu).toBeGreaterThan(z('LocationDetailDrawer.css', '.drawer-overlay'));
    expect(menu).toBeGreaterThan(z('MapView.css', '.map-overlay'));
  });

  it('the page header wraps instead of overflowing at phone width', () => {
    expect(block('.lists-header-block')).toMatch(/flex-wrap:\s*wrap;/);
  });
});
