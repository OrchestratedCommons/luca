// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { requireRule } from './MapLayers.css.testSupport';

describe('requireRule', () => {
  it('matches the anchored .tab rule and not the .x .tab descendant rule', () => {
    const css = '.x .tab { color: blue; }\n.tab { color: red; }';
    expect(requireRule(css, '.tab')).toContain('color: red;');
    expect(requireRule(css, '.tab')).not.toContain('color: blue;');
  });

  it('finds a selector in a comma-separated selector list', () => {
    const css = '.b, .a { color: green; }';
    expect(requireRule(css, '.a')).toContain('color: green;');
  });

  it('fails on a missing selector', () => {
    const css = '.tab { color: red; }';
    expect(() => requireRule(css, '.nope')).toThrow('Missing rule: .nope');
  });
});
