// SPDX-License-Identifier: Apache-2.0
//
// The ring order of the chips is the left-to-right, zone-by-zone reading order (arrow keys must not move focus leftwards).

import { describe, it, expect } from 'vitest';
import { MAP_CHIP_ORDER, inCanonicalOrder } from './mapChipOrder';
import type { SheetId } from './types';
import { CHIP_ZONES } from './mapChipZones';

describe('inCanonicalOrder', () => {
  it('puts a zone membership into MAP_CHIP_ORDER, whatever order it was declared in', () => {
    // The negative control is the input itself: this list is reversed, so an identity function returns it
    // unchanged and fails here.
    const reversed = [...MAP_CHIP_ORDER].reverse();
    expect(reversed, 'the input must NOT already be in canonical order or this test proves nothing')
      .not.toEqual([...MAP_CHIP_ORDER]);
    expect(inCanonicalOrder(reversed)).toEqual([...MAP_CHIP_ORDER]);
  });

  it('orders the real TL membership layers-before-time-before-datasets-before-clear, matching arrow-key traversal', () => {
    // Several chips share one block, declared here in a reversed order: left-to-right and arrow-key order are the
    // same question once several chips share a block, and this function makes them agree.
    const declared: SheetId[] = ['clear', 'datasets', 'time', 'layers'];
    expect(inCanonicalOrder(declared)).toEqual(['layers', 'time', 'datasets', 'clear']);
  });

  it('does not mutate its input — the declaration stays the declaration', () => {
    const declared: SheetId[] = ['layers', 'time'];
    inCanonicalOrder(declared);
    expect(declared).toEqual(['layers', 'time']);
  });

  it('leaves a single-member zone alone and preserves membership exactly', () => {
    expect(inCanonicalOrder(['config'])).toEqual(['config']);
    const all = inCanonicalOrder([...MAP_CHIP_ORDER].reverse());
    expect([...all].sort(), 'ordering must never add or drop a member')
      .toEqual([...MAP_CHIP_ORDER].sort());
  });
});

// Order and membership, written out by hand independently of MAP_CHIP_ORDER and CHIP_ZONES: a check that
// derives its expectation from its subject checks nothing.
describe('the canonical order is the order the red boxes read the zones', () => {
  it('MAP_CHIP_ORDER is exactly layers, time, datasets, clear, basemap, style, config', () => {
    expect(MAP_CHIP_ORDER).toEqual(['layers', 'time', 'datasets', 'clear', 'basemap', 'style', 'config']);
    // The new member is real and singular: a duplicated or missing id would make the ring target a tab twice
    // (or never), and arrow-key behaviour is not something anyone checks by looking at a screenshot.
    expect(new Set(MAP_CHIP_ORDER).size).toBe(MAP_CHIP_ORDER.length);
  });

  it('the four zones hold exactly their set membership, and the canonical order reads them in zone order', () => {
    // The membership, hand-written: TL Layers, Date periods, Datasets, Clear; TR Basemap & comparison only;
    // BR Style then Configuration; BL no sheet chips (its controls are slots, not SheetIds).
    expect(CHIP_ZONES.tl).toEqual(['layers', 'time', 'datasets', 'clear']);
    expect(CHIP_ZONES.tr).toEqual(['basemap']);
    expect(CHIP_ZONES.br).toEqual(['style', 'config']);
    expect(CHIP_ZONES.bl).toEqual([]);
    // The canonical order is the concatenation of the zones, in zone order. That makes the ring and the eye
    // agree across corners as well as inside one: a chip added to a zone without a place in the order (or the
    // reverse) is a keyboard hop that jumps backwards.
    expect([...MAP_CHIP_ORDER]).toEqual((['tl', 'tr', 'br', 'bl'] as const).flatMap((z) => CHIP_ZONES[z]));
  });
});
