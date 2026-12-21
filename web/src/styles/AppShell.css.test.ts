// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(__dirname, 'AppShell.css'), 'utf-8');

describe('AppShell.css — nav-brand-wordmark', () => {
  it('does not fill the mark with a tile background', () => {
    expect(css).toMatch(/\.nav-brand-wordmark\s*\{[^}]*background-color:\s*transparent/s);
  });

  it('uses Ink text', () => {
    expect(css).toMatch(/\.nav-brand-wordmark\s*\{[^}]*color:\s*var\(--oc-ink\)/s);
  });

  it('has no tile border-radius', () => {
    expect(css).toMatch(/\.nav-brand-wordmark\s*\{[^}]*border-radius:\s*0/s);
  });

  it('has no tile padding', () => {
    expect(css).toMatch(/\.nav-brand-wordmark\s*\{[^}]*padding:\s*0/s);
  });

  it('lays the mark out beside the text (flex-direction: row)', () => {
    expect(css).toMatch(/\.nav-brand-wordmark\s*\{[^}]*flex-direction:\s*row/s);
  });

  it('applies Sora 700 15px / 1.15', () => {
    expect(css).toMatch(/\.nav-brand-wordmark\s*\{[^}]*font-family:\s*'Sora',\s*var\(--luc-font\)/s);
    expect(css).toMatch(/\.nav-brand-wordmark\s*\{[^}]*font-weight:\s*700/s);
    expect(css).toMatch(/\.nav-brand-wordmark\s*\{[^}]*font-size:[\s]*15px/s);
    expect(css).toMatch(/\.nav-brand-wordmark\s*\{[^}]*line-height:\s*1\.15/s);
  });

  it('does NOT introduce a raw chrome hex (reuse token)', () => {
    expect(css).not.toMatch(/#1b4dd1/i);
    expect(css).not.toMatch(/#1A6E7F/i);
  });
});

describe('AppShell.css — active top-nav item', () => {
  it('uses Ink text, weight 600 and a 3px Ink underline', () => {
    expect(css).toMatch(/\.nav-link\.active\s*\{[^}]*color:\s*var\(--oc-ink\)/s);
    expect(css).toMatch(/\.nav-link\.active\s*\{[^}]*font-weight:\s*600/s);
    expect(css).toMatch(/\.nav-link\.active\s*\{[^}]*border-bottom:\s*3px\s+solid\s+var\(--oc-ink\)/s);
  });
});
