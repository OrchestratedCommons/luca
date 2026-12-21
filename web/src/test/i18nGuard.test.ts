// SPDX-License-Identifier: Apache-2.0

import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  scanText,
  scanFile,
  isIgnorable,
  listScannedFiles,
  britishSpellingsInText,
  britishSpellingsInEnValues,
  SOURCE_EXCLUDE_SUFFIXES,
} from '../../scripts/check-i18n.mjs';
import { EXPECTED_LEAKS } from './i18nInventoryBaseline';
import { WEB_ROOT } from './i18nGuard.testSupport';

// Recompute the expected scanned set using the SAME rule as collectSourceFiles.
// SOURCE_EXCLUDE_SUFFIXES is imported from the scanner so the filter cannot drift.
function expectedScannedSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...expectedScannedSourceFiles(abs));
      continue;
    }
    const name = entry.name;
    const isSource = name.endsWith('.ts') || name.endsWith('.tsx');
    const isExcluded = SOURCE_EXCLUDE_SUFFIXES.some((suffix) => name.endsWith(suffix));
    if (isSource && !isExcluded) {
      out.push(relative(WEB_ROOT, abs).split('\\').join('/'));
    }
  }
  return out;
}

interface LeakFinding {
  file: string;
  line: number;
  text: string;
}

function realTreeFindings(): LeakFinding[] {
  return listScannedFiles()
    .flatMap((rel) => scanFile(join(WEB_ROOT, rel)))
    .map((finding) => ({
      file: relative(WEB_ROOT, finding.file).split('\\').join('/'),
      line: finding.line,
      text: finding.text,
    }));
}

// Baseline entries are `${file}: ${text}`; file paths contain no ': ', so split on the first one.
function splitBaselineEntry(entry: string): { file: string; text: string } {
  const at = entry.indexOf(': ');
  return { file: entry.slice(0, at), text: entry.slice(at + 2) };
}

// THE one baseline comparison: (file, text) multiset, order- and line-insensitive. Returns the
// added/removed pairs (added carry their current line numbers); both empty means a match.
function compareToBaseline(findings: LeakFinding[], baseline: string[]): { added: string[]; removed: string[] } {
  const remaining = new Map<string, number>();
  for (const entry of baseline) remaining.set(entry, (remaining.get(entry) ?? 0) + 1);
  const added: string[] = [];
  for (const { file, line, text } of findings) {
    const key = `${file}: ${text}`;
    const left = remaining.get(key) ?? 0;
    if (left > 0) remaining.set(key, left - 1);
    else added.push(`${key} (line ${line})`);
  }
  const removed = [...remaining].flatMap(([key, n]) => Array<string>(n).fill(key));
  return { added: added.sort(), removed: removed.sort() };
}

function describeMismatch(diff: { added: string[]; removed: string[] }): string {
  return `added (not in baseline): ${JSON.stringify(diff.added)}; removed (baseline entry not found): ${JSON.stringify(diff.removed)}`;
}

describe('i18n extraction guard', () => {
  it('flags a bare JSX text literal (negative-control — must catch the bug)', () => {
    expect(scanText('const C = () => <div>Hardcoded Label</div>;').length).toBeGreaterThan(0);
  });

  it('flags plain dynamic/interpolated JSX literals used in neg-control fixtures', () => {
    expect(scanText('const C = () => <span>Tile budget reached for X — see Settings</span>;').length).toBeGreaterThan(0);
    expect(scanText('const C = () => <span>Drivers of deforestation</span>;').length).toBeGreaterThan(0);
  });

  it('flags inline text glued to child-tag start (}>Hello<Bar/> shape)', () => {
    const found = scanText('}>Hello<Bar/>');
    expect(found.map((finding) => finding.text)).toEqual(['Hello']);
  });

  it('flags a multi-line bare JSX text node (negative-control)', () => {
    const source = [
      '<button type="submit" className="new-list-submit" disabled={!file}>',
      '  Upload &amp; analyse',
      '</button>',
    ].join('\n');

    const found = scanText(source);
    expect(found.length).toBeGreaterThan(0);
    expect(found.some((finding) => finding.text === 'Upload &amp; analyse')).toBe(true);
  });

  it('flags a multi-line bare JSX paragraph (negative-control)', () => {
    const source = [
      '<p className="new-list-shell-note">',
      '  Upload a shapefile (.zip), GeoJSON, or CSV of locations. The file is validated and analysed on upload.',
      '</p>',
    ].join('\n');

    const found = scanText(source);
    expect(found.length).toBeGreaterThan(0);
    expect(found[0].text).toContain('Upload a shapefile');
  });

  it('flags all adjacent lines in a multi-line bare JSX text node', () => {
    const source = [
      '<p className="hint">',
      '  First bare sentence in the same JSX node.',
      '  Second bare sentence in the same JSX node.',
      '</p>',
    ].join('\n');

    const found = scanText(source).map((finding) => finding.text);
    expect(found).toEqual([
      'First bare sentence in the same JSX node.',
      'Second bare sentence in the same JSX node.',
    ]);
  });

  it('flags text after a standalone tag-close line (FormatToggle-style)', () => {
    const source = ['<button', '  className="toggle-button"', '>', '  SUMMARY', '</button>'].join('\n');
    const found = scanText(source);
    expect(found.some((finding) => finding.text === 'SUMMARY')).toBe(true);
  });

  it('flags a bare user-facing attribute literal', () => {
    expect(scanText('const C = () => <input placeholder="Search lists" />;').length).toBeGreaterThan(0);
  });

  it('does NOT flag t()-routed nodes (existential)', () => {
    const multiline = scanText(['<p>', "  {t('k')}", '</p>'].join('\n'));
    const multilineNs = scanText(['<p>', "  {t('k', { ns: 'x' })}", '</p>'].join('\n'));
    const inline = scanText(["<p>{t('k', { ns: 'x' })}</p>"].join('\n'));

    expect(multiline.length).toBe(0);
    expect(multilineNs.length).toBe(0);
    expect(inline.length).toBe(0);
  });

  it('does NOT flag an arrow-fn boundary + call continuation', () => {
    const source = [
      'const [visible, setVisible] = useState<Record<string, boolean>>(() =>',
      '  Object.fromEntries(',
      '    entries.map(([k]) => [k, true]),',
      '  ),',
      ');',
    ].join('\n');

    expect(scanText(source).length).toBe(0);
  });

  it('does NOT flag a call-with-args line after a tag close', () => {
    const source = [
      '<div className="x">',
      '  Sample label',
      '</div>',
      'Object.fromEntries(entries.map(([k]) => [k, true]))',
    ].join('\n');

    const findings = scanText(source);
    expect(findings.map((finding) => finding.text)).toEqual(['Sample label']);
  });

  it('does NOT flag bare generic type syntax ending in >', () => {
    const singleLine = ['const x: Foo<Bar>', 'This should never be treated as UI copy'].join('\n');
    const multiLine = ['const x: Foo<Bar', '>', 'This should still never be treated as UI copy'].join('\n');

    expect(scanText(singleLine).length).toBe(0);
    expect(scanText(multiLine).length).toBe(0);
  });

  it('does NOT flag vizStatusColumn generic signatures that previously false-positived in this slice', () => {
    const lines = [
      'export function makeVizStatusColumn<T extends HasLocationId>(deps: VizColumnDeps): ColumnDef<T> {',
      'sortingFn: (a: Row<T>, b: Row<T>) => {',
    ];

    lines.forEach((line) => {
      expect(scanText(line)).toEqual([]);
    });
  });

  it('does NOT flag plain code with no JSX-tag anchor above it', () => {
    const source = ['const label = someValue', 'return label'].join('\n');
    expect(scanText(source).length).toBe(0);
  });

  it('does NOT flag multi-line expression text with braces', () => {
    const source = ['<p>', '  {done} / {total} plots analysed', '</p>'].join('\n');
    expect(scanText(source).length).toBe(0);
  });

  it('ignores punctuation/emoji-only literals', () => {
    expect(isIgnorable('⚙')).toBe(true);
    expect(scanText('const C = () => <span>⚙</span>;').length).toBe(0);
  });

  it('does not ignore an em-dash-bearing footnote string with letters', () => {
    const footnote = '* cell sizes — see the data source';
    expect(isIgnorable(footnote)).toBe(false);
    expect(scanText(`const C = () => <span>${footnote}</span>;`).length).toBeGreaterThan(0);
  });

  it('respects an inline i18n-ignore comment', () => {
    expect(scanText('// i18n-ignore\nconst C = () => <div>Skip Me</div>;').length).toBe(0);
  });

  it('respects i18n-ignore with a blank line before bare text (two-tracker)', () => {
    const source = ['<p>', '  // i18n-ignore', '', '  Skip this bare line', '</p>'].join('\n');
    expect(scanText(source).length).toBe(0);
  });

  it('still flags bare text after a blank line without i18n-ignore (control)', () => {
    const source = ['<p className="x">', '', '  Real bare text here', '</p>'].join('\n');
    expect(scanText(source).length).toBeGreaterThan(0);
  });

  it('flags user-visible escaped-angle entity text', () => {
    const source = ['<code>', '  &lt;tag&gt; means an element', '</code>'].join('\n');
    expect(scanText(source).length).toBeGreaterThan(0);
  });

  it('scanFile reads from disk without fs ReferenceError', () => {
    const dir = mkdtempSync(join(tmpdir(), 'i18n-guard-'));
    const file = join(dir, 'fixture.tsx');
    writeFileSync(file, 'const C = () => <div>Disk Literal</div>;', 'utf-8');

    const findings = scanFile(file);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings[0].text).toBe('Disk Literal');

    rmSync(dir, { recursive: true, force: true });
  });

  it('scans the full component + lib + hooks + api source set, excluding tests/decls', () => {
    const scannedFiles = listScannedFiles();
    const expectedFiles = [
      ...expectedScannedSourceFiles(join(WEB_ROOT, 'src', 'components')),
      ...expectedScannedSourceFiles(join(WEB_ROOT, 'src', 'lib')),
      ...expectedScannedSourceFiles(join(WEB_ROOT, 'src', 'hooks')),
      ...expectedScannedSourceFiles(join(WEB_ROOT, 'src', 'api')),
    ];

    expect(scannedFiles).toEqual([...new Set(expectedFiles)].sort());
    expect(scannedFiles).toContain('src/components/MapKey.tsx');
    expect(scannedFiles).toContain('src/components/AppShell.tsx');
    expect(scannedFiles).toContain('src/components/StateViews.tsx');
    expect(scannedFiles).toContain('src/lib/layerRegistry.ts');
    expect(scannedFiles).toContain('src/lib/i18n.ts');
    expect(scannedFiles).toContain('src/hooks/useVizgridMap.ts');
    expect(scannedFiles).toContain('src/api/endpoints.ts');
    expect(scannedFiles.some((p) => p.includes('.test.'))).toBe(false);
    expect(scannedFiles.some((p) => p.endsWith('.d.ts'))).toBe(false);
  });

  it('consumes the allowlist format (files: path -> [{text, reason}])', () => {
    const dir = mkdtempSync(join(tmpdir(), 'i18n-allowlist-'));
    const scanDir = join(dir, 'scan');
    mkdirSync(scanDir, { recursive: true });

    const sourceFile = join(scanDir, 'Sample.tsx');
    writeFileSync(sourceFile, 'const C = () => <div>Allowlisted String</div>;', 'utf-8');

    const relKey = relative(process.cwd(), sourceFile).split('\\').join('/');
    const allowlistPath = join(dir, 'allowlist.json');
    writeFileSync(
      allowlistPath,
      JSON.stringify({ files: { [relKey]: [{ text: 'Allowlisted String', reason: 'test fixture' }] } }),
      'utf-8',
    );

    const result = spawnSync(process.execPath, ['scripts/check-i18n.mjs'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        I18N_SCAN_DIR: scanDir,
        I18N_ALLOWLIST_PATH: allowlistPath,
      },
      encoding: 'utf-8',
    });

    expect(result.status).toBe(0);
    rmSync(dir, { recursive: true, force: true });
  });

  it('returns runtime/config failure code for malformed allowlist', () => {
    const dir = mkdtempSync(join(tmpdir(), 'i18n-allowlist-bad-'));
    const scanDir = join(dir, 'scan');
    mkdirSync(scanDir, { recursive: true });
    writeFileSync(join(scanDir, 'Sample.tsx'), 'const C = () => <div>X</div>;', 'utf-8');

    const allowlistPath = join(dir, 'allowlist.json');
    writeFileSync(allowlistPath, '{not json', 'utf-8');

    const result = spawnSync(process.execPath, ['scripts/check-i18n.mjs'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        I18N_SCAN_DIR: scanDir,
        I18N_ALLOWLIST_PATH: allowlistPath,
      },
      encoding: 'utf-8',
    });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('[i18n-check] runtime failure');
    rmSync(dir, { recursive: true, force: true });
  });

  // The parallel consumer key-maps are gone, so pinning their NAMES would be backwards:
  // their absence is the property under test. The consumer must read the key OFF THE REGISTRY
  // (`t(entry.titleKey` / `t(layer.labelKey` / `t(group.titleKey`), the deleted
  // maps must be gone, and no consumer may carry a `defaultValue` (which would
  // re-admit English and recreate the duplicate source). LocationDetailDrawer is
  // covered as a third consumer. BasemapSelector assertion unchanged.
  it('registry consumers are t()-wired off the registry key, with no English default (scanner-blind class)', () => {
    const infoChip = readFileSync(join(WEB_ROOT, 'src/components/InfoChip.tsx'), 'utf-8');
    const mapKey = readFileSync(join(WEB_ROOT, 'src/components/MapKey.tsx'), 'utf-8');
    const drawer = readFileSync(join(WEB_ROOT, 'src/components/LocationDetailDrawer.tsx'), 'utf-8');
    const basemapSelector = readFileSync(join(WEB_ROOT, 'src/components/BasemapSelector.tsx'), 'utf-8');

    expect(infoChip).toContain('t(entry.titleKey');
    expect(infoChip).not.toContain('INFO_TITLE_KEY');

    expect(mapKey).toContain('t(layer.labelKey');
    expect(mapKey).not.toContain('LAYER_LABEL_KEY');

    expect(drawer).toContain('t(group.titleKey');

    // No `defaultValue` on the REGISTRY-KEY resolutions — a default would
    // re-admit English into the module and recreate the duplicate source.
    // its `defaultValue`, because the body keys are not part of this check.
    // Asserting a blanket absence here would assert scope that is not ours.
    expect(infoChip).toContain('t(entry.titleKey)');
    expect(infoChip).not.toContain('t(entry.titleKey,');
    expect(mapKey).toContain('t(layer.labelKey)');
    expect(drawer).toContain('t(group.titleKey)');

    for (const [name, source] of [['MapKey', mapKey], ['LocationDetailDrawer', drawer]] as const) {
      expect(source, `${name} must not carry a defaultValue`).not.toContain('defaultValue');
    }

    expect(basemapSelector).toContain("selector.tileBudget");
  });

  // The un-allowlisted inventory is zero, so the contract is rc 0 with no
  // findings (no stdout text is value-locked). Predicate, exactly:
  //   (1) status === 0
  //   (2) zero non-blank stdout lines
  //   (3) no line matches /: un-externalized literal: /
  //   (4) stderr carries no runtime failure
  // (2) and (3) are equivalent against the merged scanner — its only stdout
  // writer is the per-finding console.log; there is no banner/summary print and
  // the allowlist `note` is inert data. (3) is kept as the durable form should a
  // banner ever be added. Non-tautology is carried by the allowlist-removal case in
  // i18nAllowlistMinimal.test.ts, which proves the CLI still reports findings
  // when an allowlist entry is removed.
  it('real check-i18n.mjs reports ZERO un-allowlisted literals (rc 0)', () => {
    const result = spawnSync(process.execPath, ['scripts/check-i18n.mjs'], {
      cwd: WEB_ROOT,
      encoding: 'utf-8',
    });

    const lines = result.stdout.split('\n').filter((l) => l.trim() !== '');

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(lines).toHaveLength(0);
    expect(lines.filter((l) => /: un-externalized literal: /.test(l))).toEqual([]);
    expect(result.stderr).not.toContain('[i18n-check] runtime failure');
  });

  // A green scanner is not accepted as coverage evidence for the enum-value and
  // backend-string classes, because the scanner is structurally blind to
  // them. This guard covers what the scanner CAN see on the new mapping surface.
  it('test_field_map_step_has_no_unexternalized_literals', () => {
    const findings = [
      ...scanFile('src/components/NewListShell.tsx'),
      ...scanFile('src/components/FieldMapSurface.tsx'),
    ];
    expect(findings).toEqual([]);
  });

  it('field-map (c)-class enum words go through a lookup-map, never the raw token', () => {
    const source = readFileSync(join(WEB_ROOT, 'src/components/FieldMapSurface.tsx'), 'utf-8');
    // Method + target words are rendered by key, not by interpolating the raw method.
    expect(source).toContain('upload.fieldMap.method.');
    expect(source).toContain('upload.fieldMap.target.');
    // The bare token must never reach JSX.
    expect(source).not.toMatch(/>\s*\{\s*(row\.)?method\s*\}\s*</);
  });

  it('backend-served warning text is never rendered (d-class: telemetry only)', () => {
    // FIELD_MAP_APPLIED / _AMBIGUOUS / _UNMAPPED / _OVERRIDDEN carry English
    // `message` + `suggestion` from validators.py. Those are telemetry. The UI
    // conveys the same provenance through localized method words instead.
    const source = readFileSync(join(WEB_ROOT, 'src/components/NewListShell.tsx'), 'utf-8');
    expect(source).not.toMatch(/\.suggestion\b/);
    expect(source).not.toMatch(/warnings\s*\.\s*map/);
  });

  it('file-picker button copy is catalogued for all five locales', () => {
    const en = JSON.parse(
      readFileSync(join(WEB_ROOT, 'src/locales/en/lists.json'), 'utf-8'),
    ) as { upload: Record<string, string> };
    expect(en.upload.fieldFileAriaLabel).toBe('Upload file');
    expect(en.upload.chooseFile).toBe('Choose file');

    for (const lng of ['es', 'pt', 'fr', 'id']) {
      const locale = JSON.parse(
        readFileSync(join(WEB_ROOT, `src/locales/${lng}/lists.json`), 'utf-8'),
      ) as { upload: Record<string, string> };
      expect(locale.upload.chooseFile).toBeTruthy();
      expect(locale.upload.chooseFile).not.toBe(en.upload.chooseFile);
    }
  });

  // Coherence: the ratchet baseline and the allowlist must agree.
  // This is what makes the rc 0 case a PROPERTY rather than a coincidence: if a
  // finding ever appears that the allowlist does not cover, that case goes red and
  // this names the offender.
  it('INV-allowlist-coherence: every baseline finding is covered by the allowlist', () => {
    const { files } = JSON.parse(readFileSync(join(WEB_ROOT, 'scripts/i18n-allowlist.json'), 'utf-8')) as {
      files: Record<string, Array<{ text: string; reason: string }>>;
    };

    const uncovered = EXPECTED_LEAKS.filter((entry) => {
      const { file, text } = splitBaselineEntry(entry);
      return !(files[file] ?? []).some((allowed) => allowed.text === text);
    });
    expect(uncovered).toEqual([]);

    // The other direction keeps the allowlist minimal: an entry that matches no finding is stale.
    const stale = Object.entries(files).flatMap(([file, entries]) =>
      entries
        .filter(({ text }) => !EXPECTED_LEAKS.includes(`${file}: ${text}`))
        .map(({ text }) => `${file}: ${text}`),
    );
    expect(stale).toEqual([]);
  });

  it('allowlist note value-locks to the terminal-state text', () => {
    const raw = readFileSync(join(WEB_ROOT, 'scripts/i18n-allowlist.json'), 'utf-8');
    const parsed = JSON.parse(raw) as { note?: string };
    expect(parsed.note).toContain('each entry with its reason');
    expect(parsed.note).toContain('value-locked by i18nAllowlistMinimal.test.ts');
  });
});

describe('real-tree inventory', () => {
  it('the widened real-tree scan yields exactly the reviewed leak baseline', () => {
    const diff = compareToBaseline(realTreeFindings(), EXPECTED_LEAKS);
    expect(diff, describeMismatch(diff)).toEqual({ added: [], removed: [] });
  });

  // Moving a reviewed literal (an edit above it) is not a baseline change.
  it('a moved literal (every line +5) still matches the baseline', () => {
    const moved = realTreeFindings().map((finding) => ({ ...finding, line: finding.line + 5 }));
    expect(compareToBaseline(moved, EXPECTED_LEAKS)).toEqual({ added: [], removed: [] });
  });

  // Negative controls over the REAL findings, calling the SAME helper as the real-tree test.
  it('negative control: a NEW (file, text) is reported as added', () => {
    const findings = [...realTreeFindings(), { file: 'src/lib/basemaps.ts', line: 999, text: 'Brand New Leak' }];
    expect(compareToBaseline(findings, EXPECTED_LEAKS)).toEqual({
      added: ['src/lib/basemaps.ts: Brand New Leak (line 999)'],
      removed: [],
    });
  });

  it('negative control: a REMOVED reviewed entry is reported as removed', () => {
    const findings = realTreeFindings();
    const at = findings.findIndex((f) => f.file === 'src/lib/basemaps.ts' && f.text === 'Planet');
    expect(at).toBeGreaterThanOrEqual(0);
    findings.splice(at, 1);
    expect(compareToBaseline(findings, EXPECTED_LEAKS)).toEqual({ added: [], removed: ['src/lib/basemaps.ts: Planet'] });
  });

  it('negative control: a second/third copy of a reviewed entry is counted (multiset)', () => {
    const findings = [...realTreeFindings(), { file: 'src/lib/basemaps.ts', line: 998, text: '© Google' }];
    expect(EXPECTED_LEAKS.filter((e) => e === 'src/lib/basemaps.ts: © Google')).toHaveLength(2);
    expect(compareToBaseline(findings, EXPECTED_LEAKS)).toEqual({
      added: ['src/lib/basemaps.ts: © Google (line 998)'],
      removed: [],
    });
  });

  // The provenance anchors: a real file that must still appear and an exact-count pin on a text
  // emitted exactly once in the whole run (still exact-count, `toBe(1)`, never `> 0`).
  // Two inverted anchors check that the drained files (`src/lib/layerRegistry.ts`, and the
  // `JRC pixel window` literal) are absent, so this case also fails if they return.
  it('the baseline is non-empty and anchored on real provenance leaks (INV-anchor)', () => {
    // Guards against a vacuous baseline: an empty EXPECTED_LEAKS would make INV
    // pass trivially while proving nothing about the widened scan.
    expect(EXPECTED_LEAKS.length).toBeGreaterThan(0);
    expect(EXPECTED_LEAKS.some((entry) => entry.includes('src/lib/basemaps.ts'))).toBe(true);
    expect(EXPECTED_LEAKS.filter((entry) => entry.includes('Sentinel-2 (Copernicus Data Space)')).length).toBe(1);

    // Drain control: the Class-A registries are gone from the inventory.
    expect(EXPECTED_LEAKS.filter((entry) => entry.includes('src/lib/layerRegistry.ts'))).toEqual([]);
    expect(EXPECTED_LEAKS.filter((entry) => entry.includes('src/lib/infoRegistry.ts'))).toEqual([]);
    expect(EXPECTED_LEAKS.filter((entry) => entry.includes('JRC pixel window'))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// American English in en values.
//
// The check reads the VALUES of src/locales/en/*.json and flags a WHOLE-WORD British spelling after
// removing `{{...}}` interpolation names. Whole words matter: "analyses" is the valid US plural of
// analysis, and "Ticket"/"sticker" merely contain the letters of the "Tick the …" idiom. Interpolation
// names matter: `{{metres}}`/`{{kilometres}}` are identifiers the code reads by name, not copy.
// KEYS are not scanned — `colourAria`/`customColour`/`{{metres}}` are code identifiers, and renaming
// one is a code change, not a copy change.
// ---------------------------------------------------------------------------
describe('American English en values', () => {
  it('flags the British spellings, whole-word, in a VALUE', () => {
    expect(britishSpellingsInText('No colour inside it: neutral.')).toEqual(['colour']);
    expect(britishSpellingsInText('The ground area of each 10 m pixel, in square metres.')).toEqual(['metres']);
    expect(britishSpellingsInText('The location is reachable and authorised.')).toEqual(['authorised']);
    expect(britishSpellingsInText('Load one to analyse as if at an earlier moment.')).toEqual(['analyse']);
    expect(britishSpellingsInText('Cancelling after the current file…')).toEqual(['cancelling']);
    expect(britishSpellingsInText('cancelled by you')).toEqual(['cancelled']);
    expect(britishSpellingsInText('Tick the box above to go on.')).toEqual(['tick']);
  });

  it('does NOT flag the valid US plural, the "Ticket"/"sticker" substrings, or an interpolation name', () => {
    expect(britishSpellingsInText('Until a copy arrives, analyses read WRI online.')).toEqual([]);
    expect(britishSpellingsInText('Ticket')).toEqual([]);
    expect(britishSpellingsInText('sticker')).toEqual([]);
    expect(britishSpellingsInText('~{{metres}} m per screen pixel')).toEqual([]);
    expect(britishSpellingsInText('~{{kilometres}} km per screen pixel')).toEqual([]);
  });

  it('POSITIVE CONTROL: the collector flags a British value in a fixture locale tree', () => {
    const dir = mkdtempSync(join(tmpdir(), 'i18n-en-gb-'));
    writeFileSync(join(dir, 'fixture.json'), JSON.stringify({ key: { label: 'No colour here.' } }), 'utf-8');
    const findings = britishSpellingsInEnValues(dir);
    rmSync(dir, { recursive: true, force: true });
    expect(findings.map((f) => f.word)).toEqual(['colour']);
  });

  it('the REAL en locale values carry no British spelling', () => {
    expect(britishSpellingsInEnValues(join(WEB_ROOT, 'src', 'locales', 'en'))).toEqual([]);
  });

  it('the upload-canceled note is American English and comes from the catalog', () => {
    const source = readFileSync(join(WEB_ROOT, 'src', 'components', 'NewListShell.tsx'), 'utf-8');
    expect(source).toContain("t('upload.canceledNote')");
    expect(source).not.toMatch(/'Upload cancel+ed\.'/);
    const en = JSON.parse(readFileSync(join(WEB_ROOT, 'src/locales/en/lists.json'), 'utf-8')) as {
      upload: Record<string, string>;
    };
    expect(en.upload.canceledNote).toBe('Upload canceled.');
  });
});
