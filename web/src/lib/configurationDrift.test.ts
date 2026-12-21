// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { configurationDrift, type DriftReader } from './configurationDrift';
import { readGroupState } from './groupState';
import { DEFAULT_STROKE_STYLE } from './mapStrokeStyles';
import { DEFAULT_THEME_PACK } from './palette';
import { MAP_KEY_TEMPLATE_KIND, MAP_KEY_TEMPLATE_VERSION, type MapKeyTemplateFile } from './mapKeyTemplate';
import type { SavedMapKeyTemplate } from './savedMapKeyTemplates';

const PARITY = 'post2020_w2_validated';
const state = (g: 'post2020_alerts' | 'ef') => readGroupState(g, PARITY);

const reader = (over: Partial<ReturnType<DriftReader['look']>> = {}, ef = state('ef')): DriftReader => ({
  group: (g) => (g === 'ef' ? ef : state('post2020_alerts')),
  look: () => ({ color: {}, stroke: { ...DEFAULT_STROKE_STYLE }, theme: [...DEFAULT_THEME_PACK], showPixelBoundaries: false, ...over }),
});

const entry = (over: Partial<MapKeyTemplateFile> = {}): SavedMapKeyTemplate => {
  const post = state('post2020_alerts');
  return {
    name: 'a.mpky',
    payload: {
      kind: MAP_KEY_TEMPLATE_KIND, version: MAP_KEY_TEMPLATE_VERSION, name: 'a',
      visible: post.visible, opacity: post.opacity, showPixelBoundaries: false, color: {},
      covers: ['post2020_alerts', 'ef'], sections: { ef: state('ef') },
      ...over,
    } as MapKeyTemplateFile,
  };
};

describe('configurationDrift', () => {
  it('equal state has no drift', () => {
    expect(configurationDrift(entry(), reader(), PARITY)).toEqual([]);
  });
  it('an EF toggle drifts ef', () => {
    const ef = state('ef');
    expect(configurationDrift(entry(), reader({}, { ...ef, visible: { ...ef.visible, 'pixel-eftcl': !ef.visible['pixel-eftcl'] } }), PARITY)).toEqual(['ef']);
  });
  it('a colour change drifts look', () => {
    const e = entry({ color: { parcels: '#123456' } });
    expect(configurationDrift(e, reader({ color: { parcels: '#abcdef' } }), PARITY)).toEqual(['look']);
  });
  it('a zoom change is not compared', () => {
    expect(configurationDrift(entry({ zoom: 9 }), reader(), PARITY)).toEqual([]);
  });
  it('a section missing a registry id never differs', () => {
    const e = entry({ covers: ['post2020_alerts', 'ef'], sections: { ef: { visible: {}, opacity: {} } } });
    expect(configurationDrift(e, reader(), PARITY)).toEqual([]);
  });
});
