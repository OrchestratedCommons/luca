// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { readStyleCss, requireRule } from './MapLayers.css.testSupport';

const css = readStyleCss('LossYearsSelector.css');

function rule(selector: string): string {
  return requireRule(css, selector);
}

describe('loss-year All chip witnesses', () => {
  it('gives the unselected All chip an Ink outline, Ink text and surface fill', () => {
    const button = rule('.selector-action-button');
    expect(button).toMatch(/border:\s*1px\s+solid\s+var\(--oc-ink\)\s*;/);
    expect(button).toMatch(/border-radius:\s*1rem\s*;/);
    expect(button).toMatch(/color:\s*var\(--oc-ink\)\s*;/);
    expect(button).toMatch(/background-color:\s*var\(--luc-surface\)\s*;/);
  });

  it('gives the selected All chip an Ink fill, Ink border and on-ink text', () => {
    const active = rule('.selector-action-button.active');
    expect(active).toMatch(/background-color:\s*var\(--oc-ink\)\s*;/);
    expect(active).toMatch(/border-color:\s*var\(--oc-ink\)\s*;/);
    expect(active).toMatch(/color:\s*var\(--luc-on-ink\)\s*;/);
  });

  it('keeps the selected year chip on Ink with on-ink text', () => {
    const active = rule('.year-chip.active');
    expect(active).toMatch(/background-color:\s*var\(--oc-ink\)\s*;/);
    expect(active).toMatch(/color:\s*var\(--luc-on-ink\)\s*;/);
  });

  it('uses tokens instead of a literal white in the four chip rules', () => {
    const chipRules = [
      rule('.year-chip'),
      rule('.year-chip.active'),
      rule('.selector-action-button'),
      rule('.selector-action-button.active'),
    ];
    for (const block of chipRules) expect(block).not.toMatch(/\bwhite\b/i);
  });
});
