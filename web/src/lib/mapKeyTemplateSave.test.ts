// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it } from 'vitest';
import { buildSaveSections, groupHasUserState } from './mapKeyTemplateSave';
import { formatTemplateFileName, formatTemplateFileNameFor, parseTemplate, serializeTemplateFile } from './mapKeyTemplate';
import { templateSections } from './mapKeyTemplateSections';
import { readGroupState } from './groupState';
import { setLayerOpacity, setLayerVisibility, setMapLayer } from './prefs';

const PARITY = 'post2020_w2_validated';
const live = { visible: { 'pixel-jrc': true, parcels: false }, opacity: { 'pixel-jrc': 0.5 } };

beforeEach(() => localStorage.clear());

function roundTrip(covers: Parameters<typeof buildSaveSections>[2], mounted: 'post2020_alerts' | 'ef' = 'post2020_alerts') {
  const sections = buildSaveSections(mounted, mounted === 'ef' ? readGroupState('ef', PARITY) : live, covers, PARITY);
  const text = serializeTemplateFile(live.visible, live.opacity, false, 'x.mpky', {}, undefined, undefined, sections);
  const parsed = parseTemplate(text);
  if (!parsed.ok) throw new Error(`rejected ${parsed.code}`);
  return { sections, text, template: parsed.template };
}

describe('buildSaveSections + serializeTemplateFile', () => {
  it('a two-group save parses back to both sections equal to the inputs', () => {
    setLayerVisibility('pixel-tcl', true, 'ef');
    const { sections, template } = roundTrip(['post2020_alerts', 'ef']);
    const read = templateSections(template);
    expect(read.post2020_alerts).toEqual(sections.top);
    expect(read.ef).toEqual(sections.bodies.ef);
    expect(read.ef).toEqual(readGroupState('ef', PARITY));
    expect(template.covers).toEqual(['post2020_alerts', 'ef']);
  });

  it('an EF-only save is accepted (covers-valid) with an empty top level', () => {
    const { template } = roundTrip(['ef'], 'ef');
    expect(template.covers).toEqual(['ef']);
    expect(template.visible).toEqual({});
    expect(template.opacity).toEqual({});
    expect('basemap' in template).toBe(false);
  });

  it('a Post-only save is byte-identical to today and has no covers', () => {
    const sections = buildSaveSections('post2020_alerts', live, ['post2020_alerts'], PARITY);
    const withSections = serializeTemplateFile(live.visible, live.opacity, false, 'x.mpky', {}, undefined, undefined, sections);
    const today = serializeTemplateFile(live.visible, live.opacity, false, 'x.mpky', {});
    const strip = (s: string) => s.replace(/"savedAt": "[^"]*"/, '');
    expect(strip(withSections)).toBe(strip(today));
    expect(withSections).not.toContain('"covers"');
  });
});

describe('groupHasUserState', () => {
  it('reads presence only', () => {
    expect(groupHasUserState('ef')).toBe(false);
    setLayerOpacity('pixel-tcl', 0.4, 'ef');
    expect(groupHasUserState('ef')).toBe(true);
    expect(groupHasUserState('post2020_alerts')).toBe(false);
    setMapLayer('osm');
    expect(groupHasUserState('post2020_alerts')).toBe(true);
  });
});

describe('group-aware default file name', () => {
  it('tags follow the profile carrier in profile order', () => {
    expect(formatTemplateFileNameFor(3, ['post2020_alerts'])).toBe('mapkey_0003.mpky');
    expect(formatTemplateFileNameFor(3, ['post2020_alerts'])).toBe(formatTemplateFileName(3));
    expect(formatTemplateFileNameFor(3, ['ef'])).toBe('mapkey_0003_ef.mpky');
    expect(formatTemplateFileNameFor(3, ['ef', 'post2020_alerts'])).toBe('mapkey_0003_post-alerts_ef.mpky');
  });
});
