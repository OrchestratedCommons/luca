// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { readStyleCss, requireRule } from './MapLayers.css.testSupport';

const css = readStyleCss('ResultsShell.css');

function rule(selector: string): string {
  return requireRule(css, selector);
}

describe('results tabs active-style witnesses', () => {
  it('gives the active tab the Ink text, weight and underline of the active top-nav item', () => {
    const active = rule('.tab.active');
    expect(active).toMatch(/color:\s*var\(--oc-ink\)\s*;/);
    expect(active).toMatch(/font-weight:\s*600\s*;/);
    expect(active).toMatch(/border-bottom:\s*3px\s+solid\s+var\(--oc-ink\)\s*;/);
  });

  it('keeps inactive tabs on the muted token', () => {
    expect(rule('.tab')).toMatch(/color:\s*var\(--luc-muted\)\s*;/);
  });
});
