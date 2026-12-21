// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const resumeCss = readFileSync(join(process.cwd(), 'src/styles/ResumeUploadBanner.css'), 'utf-8');
const resumeCssNoComments = resumeCss.replace(/\/\*[\s\S]*?\*\//g, '');
const tokensCss = readFileSync(join(process.cwd(), 'src/styles/tokens.css'), 'utf-8');

const TOKENS_USED_BY_RESUME_BANNER = [
  '--luc-radius',
  '--luc-info',
  '--luc-info-bg',
  '--luc-ink',
  '--luc-chrome',
  '--luc-surface',
  '--luc-chrome-strong',
  '--luc-warn-bg',
  '--luc-warn-ink',
] as const;

describe('ResumeUploadBanner.css token wiring', () => {
  it('uses only declared --luc-* tokens for this slice (no raw hex fallback)', () => {
    for (const token of TOKENS_USED_BY_RESUME_BANNER) {
      expect(resumeCss).toContain(`var(${token})`);
    }

    expect(resumeCssNoComments).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(resumeCssNoComments).not.toMatch(/var\(\s*--luc-[^)]+,\s*[^)]+\)/);
  });

  it('asserts presence of every referenced token in tokens.css (non-build gate)', () => {
    for (const token of TOKENS_USED_BY_RESUME_BANNER) {
      expect(tokensCss).toMatch(new RegExp(`${token}\\s*:`));
    }
  });
});
