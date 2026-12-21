// SPDX-License-Identifier: Apache-2.0
// One .mpky holds one or several groups' settings: covers + sections, the one reader, the storage round trip.
import { beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseTemplate, MAP_KEY_TEMPLATE_KIND } from './mapKeyTemplate';
import { templateSections } from './mapKeyTemplateSections';
import { getSavedMapKeyTemplates } from './savedMapKeyTemplates';
import { addSavedMapKeyTemplateForTest } from '../test/mapConfigurationServer';

const base = {
  kind: MAP_KEY_TEMPLATE_KIND, version: 1, name: 'f.mpky', savedAt: '', showPixelBoundaries: false,
};
const post = { visible: { 'pixel-jrc': true }, opacity: { 'pixel-jrc': 0.5 } };
const efBody = { visible: { 'pixel-eftcl': true }, opacity: { 'pixel-eftcl': 0.7 }, basemap: 'light' };
const twoGroup = { ...base, ...post, covers: ['post2020_alerts', 'ef'], sections: { ef: efBody } };
const code = (o: unknown) => { const r = parseTemplate(JSON.stringify(o)); return r.ok ? 'ok' : r.code; };

beforeEach(() => localStorage.clear());

describe('sections', () => {
  it('the v1 fixture reads as one Post section', () => {
    const raw = fs.readFileSync(path.resolve(__dirname, '../test/fixtures/mapKeyTemplate/v1-before-change.mpky'), 'utf-8');
    const r = parseTemplate(raw);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Object.keys(templateSections(r.template))).toEqual(['post2020_alerts']);
  });

  it('an untagged payload with pixel-eftcl infers ef', () => {
    const r = parseTemplate(JSON.stringify({ ...base, visible: { 'pixel-eftcl': true }, opacity: {} }));
    expect(r.ok && Object.keys(templateSections(r.template))).toEqual(['ef']);
  });

  it('a two-group file round-trips both sections through the storage path', () => {
    const r = parseTemplate(JSON.stringify(twoGroup));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    addSavedMapKeyTemplateForTest({ name: 'farm.mpky', payload: r.template });
    const [entry] = getSavedMapKeyTemplates();
    expect(entry.payload.covers).toEqual(['post2020_alerts', 'ef']);
    expect(templateSections(entry.payload)).toEqual({
      post2020_alerts: { visible: post.visible, opacity: post.opacity },
      ef: efBody,
    });
  });

  it('rejects: covers [ef] with a non-empty top level', () => {
    expect(code({ ...base, ...post, covers: ['ef'], sections: { ef: efBody } })).toBe('covers-invalid');
  });
  it('accepts an EF-only file with an empty top level', () => {
    expect(code({ ...base, visible: {}, opacity: {}, covers: ['ef'], sections: { ef: efBody } })).toBe('ok');
  });
  it('rejects: a section with opacity 2', () => {
    const bad = { ...efBody, opacity: { 'pixel-eftcl': 2 } };
    expect(code({ ...twoGroup, sections: { ef: bad } })).toBe('sections-invalid');
  });
  it('rejects: covers without a section body', () => {
    expect(code({ ...twoGroup, sections: {} })).toBe('covers-invalid');
  });
  it('rejects: an unknown group id', () => {
    expect(code({ ...twoGroup, covers: ['post2020_alerts', 'mars'] })).toBe('covers-invalid');
  });
});
