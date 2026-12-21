// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { selectorBlocks } from './MapLayers.css.testSupport';

const __dirname = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(__dirname, 'MapView.css'), 'utf-8');

function selectorBlock(source: string, selector: string): string {
  const match = source.match(new RegExp(`${selector}\\s*\\{([\\s\\S]*?)\\}`));
  expect(match, `Missing selector block: ${selector}`).toBeTruthy();
  return match![1];
}

describe('imagery sheet rules', () => {
  it('the date readout under the slider is hidden inside the Basemap & comparison sheet only', () => {
    expect(css).toMatch(/\.basemap-sheet \.temporal-basemap-picker-current\s*\{[^}]*display:\s*none\s*;/);
    // Negative control: no rule hides the readout OUTSIDE the sheet.
    expect(css).not.toMatch(/(^|\n)\.temporal-basemap-picker-current\s*\{[^}]*display:\s*none/);
  });

  it('with no date chosen the slider is drawn muted', () => {
    expect(css).toMatch(/\.temporal-basemap-picker\[data-selection="absent"\] \.temporal-basemap-slider\s*\{[^}]*opacity:\s*0\.4\s*;/);
  });

  it('in compare mode the picker label is visually hidden inside a slot (the slot heading names the control)', () => {
    const block = selectorBlock(css, '\\.basemap-compare-slot \\.temporal-basemap-picker-label');
    expect(block).toMatch(/clip-path:\s*inset\(50%\)\s*;/);
    expect(block).toMatch(/position:\s*absolute\s*;/);
    expect(block).not.toMatch(/display:\s*none/);
  });
});

describe('MapView.css — map modal header wrap guards', () => {
  it('adds wrapped header defaults below desktop widths', () => {
    const headerBlock = selectorBlock(css, '\\.map-header');
    const titleBlock = selectorBlock(css, '\\.map-header h2');
    const controlsBlock = selectorBlock(css, '\\.map-header-controls');

    expect(headerBlock).toMatch(/flex-wrap:\s*wrap\s*;/);
    expect(headerBlock).toMatch(/align-items:\s*flex-start\s*;/);
    expect(headerBlock).toMatch(/gap:\s*0\.75rem\s*;/);
    expect(headerBlock).toMatch(/position:\s*relative\s*;/);
    expect(headerBlock).toMatch(/z-index:\s*var\(--mapview-z-modal-chrome\)\s*;/);

    expect(titleBlock).toMatch(/flex:\s*1\s+0\s+100%\s*;/);

    expect(controlsBlock).toMatch(/justify-content:\s*flex-end\s*;/);
    expect(controlsBlock).toMatch(/min-width:\s*0\s*;/);
    expect(controlsBlock).toMatch(/width:\s*100%\s*;/);
  });

  it('no map-header-subject rule remains (its only renderer, the old header strip, is retired)', () => {
    expect(css).not.toMatch(/\.map-header-subject\b/);
  });

  it('a title-and-close header keeps both on one row below desktop, and both dialogs use it', () => {
    const header = selectorBlock(css, '\\.map-header--title-close');
    expect(header).toMatch(/flex-wrap:\s*nowrap\s*;/);
    expect(css).toMatch(/\.map-header--title-close > h2,\s*\.map-header--title-close > h3\s*\{[^}]*flex:\s*1\s+1\s+auto\s*;[^}]*min-width:\s*0\s*;/);
    expect(css).toMatch(/\.map-header--title-close > \.map-header-controls\s*\{[^}]*width:\s*auto\s*;/);
    // The list dialog's title is an h3: the modifier zeroes the heading margin (otherwise the list header measures 93px).
    expect(css).toMatch(/\.map-header--title-close > h2,\s*\.map-header--title-close > h3\s*\{[^}]*margin:\s*0\s*;/);
    // The modifier comes AFTER the base rules it overrides (same specificity, so source order decides).
    expect(css.indexOf('.map-header--title-close {')).toBeGreaterThan(css.indexOf('.map-header-controls {'));
    const view = readFileSync(resolve(__dirname, '../components/MapView.tsx'), 'utf-8');
    expect(view.match(/className="map-header map-header--title-close"/g) ?? []).toHaveLength(2);
  });

  it('restores desktop layout at min-width 720px', () => {
    expect(css).toMatch(
      /@media\s*\(min-width:\s*720px\)\s*\{[\s\S]*\.map-header\s*\{[\s\S]*flex-wrap:\s*nowrap\s*;[\s\S]*align-items:\s*center\s*;[\s\S]*\}[\s\S]*\.map-header h2\s*\{[\s\S]*flex:\s*0\s+0\s+auto\s*;[\s\S]*\}[\s\S]*\.map-header-controls\s*\{[\s\S]*width:\s*auto\s*;[\s\S]*\}[\s\S]*\}/,
    );
  });
});

// The clip/strip guards were retired together with the strip.

function ruleFor(selector: string): string {
  const blocks = selectorBlocks(css, selector);
  expect(blocks.length, `Missing selector: ${selector}`).toBeGreaterThan(0);
  return blocks[0];
}

function expectRing(block: string): void {
  expect(block).toMatch(/outline:\s*none\s*;/);
  expect(block).toMatch(/box-shadow:\s*0 0 0 2px #fff,\s*0 0 0 4px var\(--luc-chrome\)/);
}

describe('Phase 2 Teal chrome on map controls', () => {
  it('the selected chip zone uses the chrome token without a fallback', () => {
    const block = ruleFor('.map-chip-zone [role="tab"][aria-selected="true"]');
    expect(block).toMatch(/background:\s*var\(--luc-chrome\)\s*;/);
    expect(block).toMatch(/border-color:\s*var\(--luc-chrome\)\s*;/);
    expect(block).toMatch(/color:\s*#fff\s*;/);
    expect(css).not.toContain('#125c4b');
  });

  it('listed focus rings use the two-layer chrome ring', () => {
    expectRing(ruleFor('.map-swipe-grip:focus-visible'));
    expectRing(ruleFor('.map-rail-btn:focus-visible'));
    expectRing(ruleFor('.map-chip-zone [role="tab"]:focus-visible'));
    expectRing(ruleFor('.sheet-host__close:focus-visible'));
  });

  it('the warning chip keeps its original focus outline (negative control)', () => {
    const block = ruleFor('.map-chip-zone > button.cell-detail-warning:focus-visible');
    expect(block).toMatch(/outline:\s*2px solid var\(--luc-warn-ink\)\s*;/);
    expect(block).not.toMatch(/box-shadow/);
  });

  it('the listed rings keep a visible outline in forced-colors mode', () => {
    const at = css.indexOf('@media (forced-colors: active)');
    expect(at).toBeGreaterThan(-1);
    const block = css.slice(at);
    for (const selector of [
      '.map-swipe-grip:focus-visible',
      '.map-rail-btn:focus-visible',
      '.map-chip-zone [role="tab"]:focus-visible',
      '.map-chip-zone > [aria-pressed]:focus-visible',
      '.map-chip-zone > [aria-expanded]:focus-visible',
      '.sheet-host__close:focus-visible',
    ]) {
      expect(block, selector).toContain(selector);
    }
    expect(block).toMatch(/outline:\s*2px solid CanvasText\s*;/);
  });
});
