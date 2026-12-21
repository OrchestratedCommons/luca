// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import {
  MAP_KEY_TEMPLATE_KIND,
  MAP_KEY_TEMPLATE_VERSION,
  parseTemplate,
  resolveTemplatePatch,
  serializeTemplateFile,
} from './mapKeyTemplate';
import { DEFAULT_THEME_PACK } from './palette';
import { getSavedMapKeyTemplates } from './savedMapKeyTemplates';
import { addSavedMapKeyTemplateForTest } from '../test/mapConfigurationServer';
import { DEFAULT_STROKE_STYLE } from './mapStrokeStyles';

// Template load accepts any colour, and the eight quick-pick hexes are configurable as a "theme" pack that goes with the saved config.
const doc = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    kind: MAP_KEY_TEMPLATE_KIND,
    version: MAP_KEY_TEMPLATE_VERSION,
    name: 'mine',
    savedAt: '2026-09-11T17:40:00.000Z',
    visible: { parcels: true, selection: true },
    opacity: {},
    showPixelBoundaries: false,
    ...overrides,
  });
const IDS = ['parcels', 'selection'];

describe('the template carries free colours, the stroke choices and the theme pack', () => {
  it('a FREE colour (none of the old eight) parses and reaches the patch', () => {
    const result = parseTemplate(doc({ color: { parcels: '#1f7a5a', selection: '#7dd3fc' } }));
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(resolveTemplatePatch(result.template, IDS, [], IDS).color).toEqual({ parcels: '#1f7a5a', selection: '#7dd3fc' });
  });

  it('save -> load: a custom pack and the stroke choices come back identical', () => {
    const pack = ['#123456', '#abcdef', '#ffffff', '#000000', '#f97316', '#b45309', '#7dd3fc', '#0ea5e9'];
    const stroke = { boundaryWidth: 3, haloWidth: 10, haloOpacity: 0.6 };
    const saved = serializeTemplateFile({ parcels: true }, {}, false, 'mine.mpky', { parcels: '#1f7a5a' }, undefined, { stroke, theme: pack });
    expect(JSON.stringify(JSON.parse(saved).theme), 'the pack is written byte-for-byte').toBe(JSON.stringify(pack));
    const result = parseTemplate(saved);
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    const patch = resolveTemplatePatch(result.template, IDS, [], IDS);
    expect(patch.theme).toEqual(pack);
    expect(patch.stroke).toEqual(stroke);
    expect(patch.color).toEqual({ parcels: '#1f7a5a' });
  });

  it('an OLD template with no theme loads with the DEFAULT pack, and carries no stroke member (keep current)', () => {
    const result = parseTemplate(doc());
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    const patch = resolveTemplatePatch(result.template, IDS, [], IDS);
    expect(patch.theme).toEqual([...DEFAULT_THEME_PACK]);
    expect('stroke' in patch).toBe(false);
  });

  it('the in-app saved-config registry keeps the pack and the stroke choices', () => {
    localStorage.clear();
    const pack = ['#123456', '#abcdef', '#ffffff', '#000000', '#f97316', '#b45309', '#7dd3fc', '#0ea5e9'];
    const stroke = { boundaryWidth: 1, haloWidth: 3, haloOpacity: 0.25 };
    const saved = serializeTemplateFile({ parcels: true }, {}, false, 'mine.mpky', { parcels: '#1f7a5a' }, undefined, { stroke, theme: pack });
    addSavedMapKeyTemplateForTest({ name: 'mine.mpky', payload: JSON.parse(saved) });
    const entry = getSavedMapKeyTemplates().find((e) => e.name === 'mine.mpky');
    expect(entry, 'positive control: the saved config is in the registry').toBeTruthy();
    const patch = resolveTemplatePatch(entry!.payload, IDS, [], IDS);
    expect(patch.theme).toEqual(pack);
    expect(patch.stroke).toEqual(stroke);
    localStorage.clear();
  });

  it('a present-but-malformed theme or stroke rejects the WHOLE file; a malformed colour still does', () => {
    expect(parseTemplate(doc({ theme: ['#fff'] }))).toEqual({ ok: false, code: 'theme-invalid' });
    expect(parseTemplate(doc({ theme: DEFAULT_THEME_PACK.slice(0, 7) }))).toEqual({ ok: false, code: 'theme-invalid' });
    expect(parseTemplate(doc({ stroke: { ...DEFAULT_STROKE_STYLE, boundaryWidth: 5 } }))).toEqual({ ok: false, code: 'stroke-invalid' });
    expect(parseTemplate(doc({ stroke: { ...DEFAULT_STROKE_STYLE, haloOpacity: 0.5 } }))).toEqual({ ok: false, code: 'stroke-invalid' });
    expect(parseTemplate(doc({ color: { parcels: 'red' } }))).toEqual({ ok: false, code: 'color-invalid' });
  });
});
