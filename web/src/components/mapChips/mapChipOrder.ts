// SPDX-License-Identifier: Apache-2.0
//
// Canonical chip order. The sequence is written in the order the zones read:
//   tl (layers, time, datasets, clear) -> tr (basemap) -> br (style, config) -> bl (no sheet chips)
// i.e. layers -> time -> datasets -> clear -> basemap -> style -> config.
//
// This constant is THE SINGLE SOURCE of both the aria-owns order and the keyboard traversal order,
// and it is the SORT KEY every zone renders through, so arrow keys and the eye cannot disagree inside
// a zone. A test asserts it against the expected literal sequence written out independently, so this
// constant cannot silently change while every check that derives its expectation from it stays green.

import type { SheetId } from './types';

export const MAP_CHIP_ORDER: readonly SheetId[] = [
  'layers',
  'time',
  'datasets',
  'clear',
  'basemap',
  'style',
  'config',
] as const;

// Keyboard order and visual order must agree inside one block. If two chips from different zones are
// folded into one visual block, a hand-ordered membership can put them left-to-right in the opposite
// order from traversal (which reads MAP_CHIP_ORDER), so Right-arrow would move focus LEFTWARDS. Across
// zones the canonical sequence IS the zone reading order, which is correct; within one block
// left-to-right and arrow-key order are the same question. Ordering THROUGH MAP_CHIP_ORDER, rather than
// re-typing a literal in the right order, makes the disagreement unrepresentable for every zone: a
// hand-ordered membership is correct until the next edit and then fails silently, since arrow keys are
// not something anyone checks by looking at a screenshot.
export function inCanonicalOrder(members: readonly SheetId[]): readonly SheetId[] {
  return [...members].sort((a, b) => MAP_CHIP_ORDER.indexOf(a) - MAP_CHIP_ORDER.indexOf(b));
}
