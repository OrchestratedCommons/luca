// SPDX-License-Identifier: Apache-2.0
//
// Map control hover labels are legible over the dark satellite basemap.
//
// The label is a FloatingHint with `className="map-control-hint"` (MapRail.tsx icon rail,
// mapChips/MapChipTab.tsx chip tabs). No stylesheet used to define that class, so it fell back to
// the bare `.floating-hint` surface: plain black text with no background, unreadable over the map.
// The fix is a white halo on the glyphs (text-shadow), not a box, and it must stay on the
// `.map-control-hint` combination so `.floating-hint` itself (RowMenu, map pop-ups) is untouched.
//
// jsdom applies no CSS, so the oracle is the stylesheet text, read here exactly as the
// mobileTemplateFilename style test reads MapLayers.css.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = () =>
  readFileSync(join(process.cwd(), 'src/styles/FloatingHint.css'), 'utf-8');

/** The declaration body of the single rule whose selector is exactly `selector`. */
const ruleBody = (selector: string): string => {
  const cssText = css();
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = cssText.match(new RegExp(`(^|[},\\s])${escaped}\\s*\\{`));
  expect(match, `FloatingHint.css has no rule for ${selector}`).toBeTruthy();
  const start = match!.index! + match![0].length;
  // Balance braces: a rule body may itself hold `{}` (e.g. a nested block) in general.
  let depth = 1;
  let i = start;
  for (; i < cssText.length && depth > 0; i++) {
    if (cssText[i] === '{') depth++;
    else if (cssText[i] === '}') depth--;
  }
  expect(depth, `unbalanced rule for ${selector}`).toBe(0);
  return cssText.slice(start, i - 1);
};

describe('map control hover labels', () => {
  it('halo the glyphs in white instead of drawing a box', () => {
    const body = ruleBody('.floating-hint.map-control-hint');
    const shadow = body.match(/text-shadow\s*:\s*([^;]+);/);
    expect(shadow, 'the map-control-hint rule declares no text-shadow').toBeTruthy();
    expect(shadow![1]).toContain('#fff');
    expect(body).not.toMatch(/(^|[;{\s])background(-color)?\s*:/);
    expect(body).not.toMatch(/(^|[;{\s])border(-[a-z]+)?\s*:/);
  });

  it('leaves the shared .floating-hint rule without a halo', () => {
    expect(ruleBody('.floating-hint')).not.toMatch(/(^|[;{\s])text-shadow\s*:/);
  });
});
