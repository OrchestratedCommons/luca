// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DATA_LAYER_HUES,
  DEFAULT_THEME_PACK,
  THEME_PACK_SIZE,
  ciede2000Lab,
  deltaE2000,
  isHexColor,
  isThemePack,
  nearDataHue,
  pickSeparationFailures,
} from './palette';
import { LAYER_HUE } from './layerRegistry';

// The eight hexes of the earlier closed palette. Six of them ARE data-layer hues.
const OLD_EIGHT = ['#c6ec6a', '#ffd400', '#177e4e', '#6366f1', '#c0299b', '#a3134f', '#ffffff', '#000000'];

// The intended palette values, written as literals so a source
// copy that drifts fails the equality below.
const OPERATOR = { tcl: '#ff1db4', alerts: '#c92a6d', high: '#dc6699', density: '#cf2f74' };

describe('any colour, and a quick-pick theme pack whose default stays clear of the data layers', () => {
  it('isHexColor accepts any #rrggbb colour and rejects everything else', () => {
    for (const hex of ['#123456', '#1f7a5a', '#ABCDEF', '#000000']) expect(isHexColor(hex), hex).toBe(true);
    for (const bad of ['', '#12345', '#1234567', '123456', '#c6ec6a ', '#gggggg', 7, null, undefined]) {
      expect(isHexColor(bad), String(bad)).toBe(false);
    }
  });

  it('CIEDE2000 reproduces the Sharma, Wu & Dalal (2005) reference pair, with identity and black/white controls', () => {
    expect(ciede2000Lab([50, 2.6772, -79.7751], [50, 0, -82.7485])).toBeCloseTo(2.0425, 4);
    expect(deltaE2000('#177e4e', '#177e4e')).toBe(0);
    expect(deltaE2000('#000000', '#ffffff')).toBeCloseTo(100, 0);
  });

  it('DATA_LAYER_HUES is exactly the tokens.css --luc-data-* layer set (sbtn, jrc, tcl, the alerts ramp) and agrees with LAYER_HUE', () => {
    const css = readFileSync(resolve(__dirname, '../styles/tokens.css'), 'utf8');
    const fromCss = [...css.matchAll(/--luc-data-(?:sbtn|jrc|tcl|alert-highest|alert-mid[0-9]|alert-low):\s*(#[0-9a-fA-F]{6})/g)].map((m) => m[1].toLowerCase());
    expect(fromCss.length, 'positive control: the token block was read').toBe(8);
    expect([...DATA_LAYER_HUES].sort()).toEqual([...fromCss].sort());
    for (const hue of [LAYER_HUE.sbtn, LAYER_HUE.jrc, LAYER_HUE.tcl, LAYER_HUE.alerts]) expect(DATA_LAYER_HUES).toContain(hue);
    expect(LAYER_HUE.tcl).toBe(OPERATOR.tcl);
    expect(LAYER_HUE.alerts).toBe(OPERATOR.alerts);
    // The two non-layer Alerts values have their own tokens; DATA_LAYER_HUES is the LAYER
    // set only, so it carries neither high nor density.
    expect(DATA_LAYER_HUES).not.toContain(OPERATOR.high);
    expect(DATA_LAYER_HUES).not.toContain(OPERATOR.density);
  });

  it('RED CONTROL: the old closed eight FAIL the separation rule, so the rule can fire', () => {
    const failures = pickSeparationFailures(OLD_EIGHT);
    expect(failures.length).toBeGreaterThan(0);
    expect(failures.some((f) => f.includes('#177e4e'))).toBe(true);
  });

  it('the DEFAULT pack clears the data layers: CIEDE2000 >= 20, >= 9 under deutan and protan simulation, >= 12 pairwise', () => {
    expect(DEFAULT_THEME_PACK).toHaveLength(THEME_PACK_SIZE);
    expect(DEFAULT_THEME_PACK.every((hex) => isHexColor(hex))).toBe(true);
    expect(pickSeparationFailures(DEFAULT_THEME_PACK)).toEqual([]);
    expect(DEFAULT_THEME_PACK.slice(0, 2), 'slots 1-2 are the boundary and halo defaults').toEqual([LAYER_HUE.parcels, LAYER_HUE.selection]);
  });

  it('nearDataHue names the data hue a chosen colour sits too close to, and nothing for a separated colour', () => {
    // The default boundary colour: the collision with a layer hue that the palette separation rules guard against.
    expect(nearDataHue('#1f7a5a')).toBe('#177e4e');
    expect(nearDataHue('#ffd400')).toBeNull();
  });

  it('isThemePack: exactly eight #rrggbb colours', () => {
    expect(isThemePack([...DEFAULT_THEME_PACK])).toBe(true);
    expect(isThemePack(DEFAULT_THEME_PACK.slice(0, 7))).toBe(false);
    expect(isThemePack([...DEFAULT_THEME_PACK.slice(0, 7), 'red'])).toBe(false);
    expect(isThemePack('#ffffff')).toBe(false);
  });
});
