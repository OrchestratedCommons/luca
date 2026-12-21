// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { readStyleCss, requireRule } from './MapLayers.css.testSupport';

describe('base.css root witnesses', () => {
  it('gives native controls the chrome Teal accent', () => {
    const root = requireRule(readStyleCss('base.css'), ':root');
    expect(root).toMatch(/accent-color:\s*var\(--luc-chrome\)\s*;/);
  });
});
