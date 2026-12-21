// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(__dirname, 'Settings.css'), 'utf-8');

describe('settings sources narrow-viewport CSS witnesses', () => {
  it('adds a 390px media breakpoint and stacks source cards to one column', () => {
    expect(css).toMatch(/@media\s*\(max-width:\s*390px\)\s*\{/);
    expect(css).toMatch(
      /@media\s*\(max-width:\s*390px\)\s*\{[\s\S]*\.settings-sources-grid\s*\{[\s\S]*grid-template-columns:\s*1fr\s*;/,
    );
  });

  it('keeps the existing provider grid auto-fit contract unchanged', () => {
    expect(css).toMatch(/\.settings-grid\s*\{[\s\S]*repeat\(auto-fit,\s*minmax\(260px,\s*1fr\)\)/);
  });

  it('declares 44px touch-target minima for source controls', () => {
    expect(css).toMatch(/\.settings-source-checkbox\s*\{[\s\S]*min-height:\s*44px\s*;/);
    expect(css).toMatch(
      /@media\s*\(max-width:\s*390px\)\s*\{[\s\S]*\.settings-source-card input,[\s\S]*\.settings-source-card select,[\s\S]*\.settings-source-card button\s*\{[\s\S]*min-height:\s*44px\s*;/,
    );
  });

  it('adds an overflow-x guard at 390px (rule witness only)', () => {
    // This asserts rule presence/cascade only. It does NOT prove runtime geometry,
    // occlusion, hit-testing, or horizontal-scroll behavior under real layout.
    expect(css).toMatch(
      /@media\s*\(max-width:\s*390px\)\s*\{[\s\S]*\.settings-page\s*\{[\s\S]*overflow-x:\s*hidden\s*;/,
    );
  });
});

describe('settings version toggle', () => {
  it('uses the chrome token for the toggle text', () => {
    expect(css).toMatch(/\.settings-version-toggle\s*\{[^}]*color:\s*var\(--luc-chrome\)/);
  });
});

describe('settings credential table layout (rule witnesses only)', () => {
  // These assert rule presence only. They do NOT prove rendered geometry, contrast in either theme, or that the
  // text actually wraps at the Settings width; the component tests assert the cell structure that the rules apply to.
  it('tints each credential header row from theme tokens', () => {
    expect(css).toMatch(
      /\.settings-credential-group-head\s*>\s*th,[\s\S]*?\.settings-credential-group-head\s*>\s*td\s*\{[\s\S]*?background-color:\s*var\(--luc-chrome-soft\)\s*;/,
    );
    expect(css).toMatch(/\.settings-credential-group-head\s*>\s*th\s*\{[\s\S]*?border-left:\s*3px\s+solid\s+var\(--luc-chrome-soft-strong\)\s*;/);
  });

  it('stacks the header status lines and right-aligns the action cells', () => {
    expect(css).toMatch(/\.settings-credential-status\s*>\s*\.settings-status\s*\{[\s\S]*?display:\s*block\s*;/);
    expect(css).toMatch(
      /\.settings-credential-group-actions,[\s\S]*?\.settings-credential-actions\s*\{[\s\S]*?text-align:\s*right\s*;/,
    );
  });

  it('lays the name editor out as separated columns that wrap', () => {
    expect(css).toMatch(/\.settings-credential-name-field\s*\{[\s\S]*?display:\s*grid\s*;[\s\S]*?grid-template-columns:/);
    expect(css).toMatch(/\.settings-credential-name-actions\s*\{[\s\S]*?flex-wrap:\s*wrap\s*;/);
  });
});
