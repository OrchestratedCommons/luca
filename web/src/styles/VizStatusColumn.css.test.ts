// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('VizStatusColumn.css token usage', () => {
  it('uses tokens and no raw hex colors', () => {
    const css = readFileSync(resolve(__dirname, './VizStatusColumn.css'), 'utf-8');

    expect(css).toMatch(/var\(--luc-muted\)/);
    expect(css).toMatch(/var\(--luc-bg\)/);
    expect(css).toMatch(/var\(--luc-border\)/);
    expect(css).toMatch(/var\(--luc-chrome\)/);
    expect(css).toMatch(/var\(--luc-chrome-soft\)/);
    expect(css).toMatch(/var\(--luc-chrome-soft-strong\)/);
    expect(css).toMatch(/var\(--luc-info\)/);
    expect(css).toMatch(/var\(--luc-info-bg\)/);
    expect(css).toMatch(/var\(--luc-ok\)/);
    expect(css).toMatch(/var\(--luc-ok-bg\)/);
    expect(css).toMatch(/var\(--luc-err\)/);
    expect(css).toMatch(/var\(--luc-err-bg\)/);
    expect(css).toMatch(/var\(--luc-err-border\)/);

    expect(css).not.toMatch(/#[0-9a-fA-F]{6}/);
    expect(css).toMatch(/\.viz-badge--complete\s*\{[\s\S]*background:\s*var\(--luc-ok-bg\);/);
    expect(css).not.toMatch(/\.viz-badge--complete\s*\{[\s\S]*background:\s*var\(--luc-info-bg\);/);
  });

  it('keeps processing animation glyph-only with reduced-motion override', () => {
    const css = readFileSync(resolve(__dirname, './VizStatusColumn.css'), 'utf-8');

    expect(css).toMatch(/\.viz-badge--processing \.viz-badge__icon\s*\{[\s\S]*animation:\s*viz-processing-spin/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(css).toMatch(/\.viz-badge--processing \.viz-badge__icon\s*\{[\s\S]*animation:\s*none/);
  });
});
