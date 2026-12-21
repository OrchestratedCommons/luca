// SPDX-License-Identifier: Apache-2.0

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { scanFile, scanText, isUserFacingCopy } from '../../scripts/check-i18n.mjs';
import { WEB_ROOT } from './i18nGuard.testSupport';

function makeEmptyAllowlist(): string {
  const dir = mkdtempSync(join(tmpdir(), 'i18n-allow-'));
  const file = join(dir, 'allowlist.json');
  writeFileSync(file, '{}\n', 'utf-8');
  return file;
}

// ---------------------------------------------------------------------------
// Failing negative controls.
// Every assertion below pins the EXACT emitted text (toEqual / toContain on the
// text array), not a `.length > 0` smoke check, so a detector that fires on the
// wrong substring fails.
// ---------------------------------------------------------------------------
describe('Class-1 code string/template literals (negative controls)', () => {
  it('flags an assigned user-facing string literal', () => {
    expect(scanText("const label = 'Filter Loss Years:';").map((f) => f.text)).toEqual([
      'Filter Loss Years:',
    ]);
  });

  it('flags both branches of a UI-var ternary (the exact 3-line shape)', () => {
    const source = [
      'const label = years.length',
      '  ? `Filter Loss Years (${years[0]}-${years[years.length - 1]}):`',
      "  : 'Filter Loss Years:';",
    ].join('\n');

    const found = scanText(source);
    expect(found.map((f) => f.text)).toEqual(['Filter Loss Years ( - ):', 'Filter Loss Years:']);
    expect(found.map((f) => f.line)).toEqual([2, 3]);
  });

  it('flags a returned UI literal and a UI-named template', () => {
    expect(scanText("return message = 'Upload failed. Try again.';").map((f) => f.text)).toEqual([
      'Upload failed. Try again.',
    ]);
    expect(scanText('const tooltip = `Toggle ${layer.label}`;').map((f) => f.text)).toEqual(['Toggle']);
  });

  it('flags a template literal in a JSX attr {} binding', () => {
    expect(scanText('aria-label={`Toggle ${layer.label}`}').map((f) => f.text)).toEqual(['Toggle']);
  });

  it('flags an em-dash attr-binding template with exact collapsed text', () => {
    expect(scanText('title={`Tile budget reached for ${o.label} — see Settings`}').map((f) => f.text)).toEqual([
      'Tile budget reached for — see Settings',
    ]);
  });

  it('flags a single-quoted {}-bound placeholder attribute', () => {
    expect(scanText("<input placeholder={'Search lists'} />").map((f) => f.text)).toEqual(['Search lists']);
  });
});

describe('Class-2 TS-data-structure label strings (negative controls)', () => {
  it('flags a data label, not id/type on the same line', () => {
    expect(scanText("{ id: 'pixel-jrc', label: 'JRC pixel window', type: 'pixel-window' },").map((f) => f.text))
      .toEqual(['JRC pixel window']);
  });

  it('flags header:/title:/label: data labels', () => {
    expect(scanText("header: 'Location Name',").map((f) => f.text)).toEqual(['Location Name']);
    expect(scanText("title: 'Drivers of temporary disturbances',").map((f) => f.text)).toEqual([
      'Drivers of temporary disturbances',
    ]);
    expect(scanText("label: 'Parcel boundaries',").map((f) => f.text)).toEqual(['Parcel boundaries']);
  });

  it('flags an INDENTED own-line data label (the real layerRegistry.ts layout)', () => {
    expect(scanText("      label: 'JRC pixel window',").map((f) => f.text)).toEqual(['JRC pixel window']);
    expect(scanText("  label: 'Parcel boundaries',").map((f) => f.text)).toEqual(['Parcel boundaries']);
  });

  it('flags a single-cap-word label in property context', () => {
    expect(scanText("      label: 'Satellite',").map((f) => f.text)).toEqual(['Satellite']);
  });

  // This case pins the six English labels in a FIXTURE reproducing layerRegistry.ts's byte-for-byte
  // layout (6-space indent, own-line `label:` inside an array of object literals), scanned through
  // the same on-disk scanFile() path; the real src/lib/layerRegistry.ts no longer holds those
  // literals. The same 6 exact texts, still `toContain` per label, plus an exact-count
  // assertion (`toEqual` on the full list): the fixture has no other content, so the
  // count is pinned exactly rather than bounded below.
  it('detects the provenance labels through the on-disk scanner path (fixture-pointed)', () => {
    const provenanceLabels = [
      'JRC pixel window',
      'SBTN pixel window',
      'Alerts pixel window',
      'TCL pixel window',
      'Parcel boundaries',
      'Selection halo',
    ];

    const dir = mkdtempSync(join(tmpdir(), 'i18n-dl4-'));
    const fixture = join(dir, 'layerRegistryShape.ts');
    writeFileSync(
      fixture,
      [
        'export function buildLayerRegistry(parityState: string) {',
        '  const layers = [',
        ...provenanceLabels.flatMap((label, i) => [
          '    {',
          `      id: 'layer-${i}',`,
          `      label: '${label}',`,
          "      type: 'pixel-window',",
          "      hue: '#6366f1',",
          '    },',
        ]),
        '  ];',
        '  return layers;',
        '}',
        '',
      ].join('\n'),
      'utf-8',
    );

    const found = scanFile(fixture).map((f) => f.text);
    rmSync(dir, { recursive: true, force: true });

    for (const label of provenanceLabels) {
      expect(found).toContain(label);
    }
    expect(found).toEqual(provenanceLabels);
  });

  // The real layerRegistry.ts must now be CLEAN. This is the other half of
  // the fixture case: the detector is still live (above), and the real file no
  // longer trips it.
  it('the REAL layerRegistry.ts now yields zero findings (drain control)', () => {
    expect(scanFile(join(WEB_ROOT, 'src', 'lib', 'layerRegistry.ts'))).toEqual([]);
  });
});

describe('zero-false-positive guardrails (every case MUST be empty)', () => {
  it('does NOT flag id/type/kind enum properties', () => {
    expect(scanText("{ id: 'pixel-jrc', type: 'pixel-window', kind: 'api' }")).toEqual([]);
  });

  it('does NOT flag className composition templates', () => {
    expect(scanText("className={`year-chip ${isSelected ? 'active' : ''}`}")).toEqual([]);
    expect(scanText('className="loss-years-selector-container"')).toEqual([]);
  });

  it('does NOT flag key/id/testid templates', () => {
    expect(scanText('key={`cell-${c.index}`}')).toEqual([]);
    expect(scanText('id={`${idPrefix}-start`}')).toEqual([]);
    expect(scanText('data-testid={`${idPrefix}-year`}')).toEqual([]);
  });

  it('does NOT flag hex colors', () => {
    expect(scanText("{ id: 'x', hue: '#6366f1' }")).toEqual([]);
  });

  it('does NOT flag URLs / API paths', () => {
    expect(scanText("source: { kind: 'api', value: '/api/lists/:list_id/render' }")).toEqual([]);
    expect(scanText("const host = 'http://app.local';")).toEqual([]);
  });

  it('does NOT flag enum/union/config token literals', () => {
    expect(scanText("type LayerType = 'vector' | 'pixel-window' | 'tile-service';")).toEqual([]);
    expect(scanText("const DRAG_EVENTS = 'mousedown touchstart pointerdown';")).toEqual([]);
    expect(scanText("const ACCEPT = '.zip,.geojson,.json,.csv';")).toEqual([]);
  });

  it('does NOT flag i18n keys or key-shaped values', () => {
    expect(scanText("{t('actions.all')}")).toEqual([]);
    expect(scanText("t('dateRange.postTcl', { ns: 'common' })")).toEqual([]);
    expect(scanText("const label = t('actions.all');")).toEqual([]);
    expect(scanText("title: t('map.jrc.title')")).toEqual([]);
    expect(scanText("labelKey: 'viz.status.idle',")).toEqual([]);
  });

  it('does NOT flag a t()-bound JSX attribute', () => {
    expect(scanText("aria-label={t('a11y.toggle')}")).toEqual([]);
  });

  it('does NOT flag t()-wrapped COPY-shaped args — the t()-skip is STRUCTURAL', () => {
    // These prove the skip is `(?!t\()` structural, NOT key-shape sniffing: the
    // args here are prose that WOULD pass the copy gate if it were inspected.
    expect(scanText("const label = t('Save Changes');")).toEqual([]);
    expect(scanText("const title = t('Filter Loss Years');")).toEqual([]);
  });

  it('does NOT flag a bare identifier RHS', () => {
    expect(scanText(['const label = someValue', 'return label'].join('\n'))).toEqual([]);
  });

  it('does NOT flag a single lowercase word slot value', () => {
    expect(scanText("label: 'active'")).toEqual([]);
  });

  it('does NOT flag id-helper templates on a non-UI var', () => {
    expect(scanText('const bodyId = `${uid}-body`;')).toEqual([]);
    expect(scanText("const paneName = (id) => `luc-${id}`;")).toEqual([]);
  });

  it('does NOT flag non-copy body:/text: values', () => {
    expect(scanText('body: JSON.stringify(payload)')).toEqual([]);
    expect(scanText("{ body: 'application/json', text: someVar }")).toEqual([]);
  });

  it('does NOT flag TS generics/comparisons', () => {
    expect(scanText('const m: Map<string, Foo> = new Map();')).toEqual([]);
    expect(scanText('type R = Record<K, V>;')).toEqual([]);
    expect(scanText('if (a > b && c < d) return;')).toEqual([]);
  });

  it('does NOT flag TS type/interface member literal-TYPES', () => {
    expect(scanText("type Props = { label: 'Save Changes' }")).toEqual([]);
    expect(scanText("interface X { title: 'Filter Loss Years' }")).toEqual([]);
    expect(scanText(['interface Y {', "  header: 'Location Name'", '}'].join('\n'))).toEqual([]);
  });

  it('does NOT flag enum-key literals used as record keys', () => {
    expect(scanText("const STATUS_ORDER: Record<string, number> = { 'viz_ready': 1 };")).toEqual([]);
    expect(scanText("case 'Filter Loss Years':")).toEqual([]);
  });

  it('does NOT over-flag a stale armed name over an unrelated ternary', () => {
    const source = ['const label = compute()', '  ? doThing()', '  : otherThing();'].join('\n');
    expect(scanText(source)).toEqual([]);
  });
});

describe('isUserFacingCopy chokepoint', () => {
  it('accepts prose in a UI slot', () => {
    expect(isUserFacingCopy('Parcel boundaries', { kind: 'property', propertyName: 'label' })).toBe(true);
    expect(isUserFacingCopy('Filter Loss Years:', { kind: 'assignment' })).toBe(true);
    expect(isUserFacingCopy('Satellite', { kind: 'property', propertyName: 'label', strongUiContext: true })).toBe(true);
  });

  it('rejects non-UI values and non-UI slots', () => {
    expect(isUserFacingCopy('pixel-window', { kind: 'property', propertyName: 'type' })).toBe(false);
    expect(isUserFacingCopy('#6366f1', {})).toBe(false);
    expect(isUserFacingCopy('/api/x', {})).toBe(false);
    expect(isUserFacingCopy('actions.all', {})).toBe(false);
    expect(isUserFacingCopy('JRC pixel window', { kind: 'property', propertyName: 'id' })).toBe(false);
    expect(isUserFacingCopy('Satellite', {})).toBe(false);
  });
});

describe('scope widening + CLI integration', () => {
  it('CLI flags a data label in a .ts file (integration)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'i18n-guard-ts-'));
    writeFileSync(
      join(dir, 'reg.ts'),
      "export const R = [\n  { id: 'a', label: 'Parcel boundaries' },\n];\n",
      'utf-8',
    );
    const allowlistPath = makeEmptyAllowlist();

    const result = spawnSync(process.execPath, ['scripts/check-i18n.mjs'], {
      cwd: WEB_ROOT,
      encoding: 'utf-8',
      env: { ...process.env, I18N_SCAN_DIR: dir, I18N_ALLOWLIST_PATH: allowlistPath },
    });
    rmSync(dir, { recursive: true, force: true });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('Parcel boundaries');
  });

  it('I18N_SCAN_DIR override scans exactly that dir (single-dir semantics)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'i18n-guard-only-'));
    writeFileSync(join(dir, 'only.ts'), "export const L = { label: 'Only This One' };\n", 'utf-8');

    const previous = process.env.I18N_SCAN_DIR;
    process.env.I18N_SCAN_DIR = dir;
    const result = spawnSync(process.execPath, ['scripts/check-i18n.mjs'], {
      cwd: WEB_ROOT,
      encoding: 'utf-8',
      env: { ...process.env, I18N_SCAN_DIR: dir, I18N_ALLOWLIST_PATH: makeEmptyAllowlist() },
    });
    if (previous === undefined) delete process.env.I18N_SCAN_DIR;
    else process.env.I18N_SCAN_DIR = previous;
    rmSync(dir, { recursive: true, force: true });

    expect(result.stdout).toContain('Only This One');
    // Scoping proof: a real-tree literal must NOT appear. Uses `OpenStreetMap`,
    // which the real tree still emits.
    expect(result.stdout).not.toContain('OpenStreetMap');
  });

  it('CLI exits 0 when I18N_SCAN_DIR points at a missing dir', () => {
    const result = spawnSync(process.execPath, ['scripts/check-i18n.mjs'], {
      cwd: WEB_ROOT,
      encoding: 'utf-8',
      env: {
        ...process.env,
        I18N_SCAN_DIR: join(tmpdir(), 'nope-does-not-exist-12345'),
        I18N_ALLOWLIST_PATH: makeEmptyAllowlist(),
      },
    });

    expect(result.status).toBe(0);
  });
});

describe('robustness', () => {
  it('handles nested ${} braces deterministically', () => {
    let out: Array<{ line: number; text: string }> = [];
    expect(() => {
      out = scanText('const message = `Value ${obj.fn({a:1})} end`');
    }).not.toThrow();
    expect(out.map((f) => f.text)).toContain('Value )} end');
  });

  it('handles pathological large lines promptly (ReDoS guard)', () => {
    const big = "label: '" + 'a '.repeat(25000) + "'";
    const many = '{' + Array.from({ length: 3000 }, (_, i) => `a${i}:'b',`).join('') + '}';

    // Time ONLY the scans (not fixture construction), and bound generously: this
    // guards against catastrophic backtracking, which blows up by orders of
    // magnitude, so a loose ceiling still catches it without flaking under load.
    const start = performance.now();
    expect(() => scanText(big)).not.toThrow();
    expect(() => scanText(many)).not.toThrow();
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it('normalizes CRLF line endings', () => {
    expect(scanText("      label: 'JRC pixel window',\r\n").map((f) => f.text)).toEqual(['JRC pixel window']);
  });

  it('respects // i18n-ignore for the new detectors too', () => {
    expect(scanText("// i18n-ignore\nconst label = 'Filter Loss Years:';")).toEqual([]);
    expect(scanText("      label: 'JRC pixel window', // i18n-ignore")).toEqual([]);
  });
});
