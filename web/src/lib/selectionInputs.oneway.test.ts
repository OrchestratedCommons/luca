// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_PATH = resolve(__dirname, './selectionInputs.ts');
const SRC = readFileSync(SRC_PATH, 'utf-8');

describe('selectionInputs one-way boundary', () => {
  it('imports only shared wire types and names no downstream symbols', () => {
    const imports = [...SRC.matchAll(/^import\s+[^;]+from\s+['"]([^'"]+)['"];$/gm)].map((m) => m[1]);
    expect(imports.length).toBeGreaterThan(0);
    expect(imports).toEqual(['../types/results']);

    expect(SRC).not.toContain("from './geomSelection'");
    expect(SRC).not.toContain("from './crsDeclaration'");

    const exportedText = SRC.split('\n').filter((line) => line.includes('export ')).join('\n');
    for (const forbidden of [
      'GeometryArm',
      'SelectionProvenance',
      'RawFieldMapState',
      'LiveFieldMapState',
      'GeometrySelection',
      'GeometrySubject',
      'FieldMapAction',
      'fieldMapReducer',
      'liveState',
      'CrsDeclaration',
      'CrsEvent',
      'crsDeclarationReducer',
    ]) {
      expect(exportedText).not.toContain(forbidden);
    }
  });
});

describe('selectionInputs source-shape guards', () => {
  it('contains no client-side default CRS literals', () => {
    expect(SRC).not.toContain('EPSG:');
  });

  it('contains no client-side magnitude arithmetic over samples', () => {
    expect(SRC).not.toContain('sample_rows');
    expect(SRC).not.toContain('parseFloat(');
    expect(SRC).not.toContain('Math.abs');
    expect(SRC).not.toContain('1000000');
    expect(SRC).not.toContain('1_000_000');
    expect(SRC).not.toContain('360');
  });

  it('centralizes CRS refusal codes and applicability definition exactly once', () => {
    expect(SRC).toMatch(
      /export const CRS_REFUSAL_CODES = \['SOURCE_CRS_REQUIRED', 'SOURCE_CRS_INVALID', 'SHAPEFILE_PRJ_MISSING'\] as const;/,
    );

    expect((SRC.match(/'SOURCE_CRS_REQUIRED'/g) ?? []).length).toBe(1);
    expect((SRC.match(/'SOURCE_CRS_INVALID'/g) ?? []).length).toBe(1);
    expect((SRC.match(/'SHAPEFILE_PRJ_MISSING'/g) ?? []).length).toBe(1);

    const definitions = (SRC.match(/export const crsQuestionApplies\s*=/g) ?? []).length;
    expect(definitions).toBe(1);

    const mentions = (SRC.match(/\bcrsQuestionApplies\b/g) ?? []).length;
    expect(mentions - definitions).toBeGreaterThanOrEqual(2);
  });
});
