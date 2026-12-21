// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { readStyleCss, requireRule } from './MapLayers.css.testSupport';

const css = readStyleCss('HelpMenu.css');

function rule(selector: string): string {
  return requireRule(css, selector);
}

describe('guide body link colour witnesses', () => {
  it('uses underlined chrome Teal for guide body links', () => {
    const link = rule('.guide-body a');
    expect(link).toMatch(/color:\s*var\(--luc-chrome\)\s*;/);
    expect(link).toMatch(/text-decoration:\s*underline\s*;/);
  });

  it('keeps the same chrome Teal when visited', () => {
    const visited = rule('.guide-body a:visited');
    expect(visited).toMatch(/color:\s*var\(--luc-chrome\)\s*;/);
  });

  it('uses the strong chrome Teal on hover', () => {
    const hover = rule('.guide-body a:hover');
    expect(hover).toMatch(/color:\s*var\(--luc-chrome-strong\)\s*;/);
  });

  it('keeps a visible keyboard focus indicator', () => {
    expect(rule('.guide-body a:focus-visible')).toMatch(/outline:\s*[^;]+;/);
  });

  it('does not fall back to purple or a hex literal in the guide body link rules', () => {
    const linkRules = [
      rule('.guide-body a'),
      rule('.guide-body a:visited'),
      rule('.guide-body a:hover'),
    ].join('\n');
    expect(linkRules).not.toMatch(/purple/i);
    expect(linkRules).not.toMatch(/#[0-9a-f]{3,8}/i);
  });
});
