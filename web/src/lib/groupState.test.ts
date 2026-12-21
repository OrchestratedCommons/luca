// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it } from 'vitest';
import { applySectionToGroupPrefs, readGroupState } from './groupState';
import { getLayerVisibilities } from './prefs';

beforeEach(() => localStorage.clear());

const section = (visible: Record<string, boolean>, opacity: Record<string, number> = {}, basemap?: 'light') => ({
  visible, opacity, showPixelBoundaries: false, theme: [], ...(basemap ? { basemap } : {}),
}) as any;

describe('groupState', () => {
  it('readGroupState(ef) with no prefs is the profile', () => {
    const s = readGroupState('ef', 'production');
    expect(s.visible).toEqual({ 'pixel-eftcl': true, parcels: true, selection: true });
    expect(s.basemap).toBeUndefined();
  });
  it('after applySectionToGroupPrefs(ef) the next read shows the section; a jrc key is dropped', () => {
    applySectionToGroupPrefs(section({ 'pixel-eftcl': false, 'pixel-jrc': false }, { 'pixel-eftcl': 0.4 }, 'light'), 'ef', 'production');
    const s = readGroupState('ef', 'production');
    expect(s.visible['pixel-eftcl']).toBe(false);
    expect(s.opacity['pixel-eftcl']).toBe(0.4);
    expect(s.basemap).toBe('light');
    expect('pixel-jrc' in s.visible).toBe(false);
    expect(getLayerVisibilities('ef')).toEqual({ 'pixel-eftcl': false });
    expect(getLayerVisibilities()).toEqual({});
  });
});
