// SPDX-License-Identifier: Apache-2.0

/**
 * The i18n allowlist is minimal, enumerated and value-locked.
 *
 * CI runs `i18n:check` as a blocking step against exactly this allowlist. It has three sections, and every
 * entry carries a reason (the CLI exits 2 on an entry without one):
 *   - files:    source literals that stay as they are: the app name, product names, and one language's own name;
 *   - names:    removed from catalog values before the identical-to-English check (detector K): the app name,
 *               product names, acronyms;
 *   - sameWord: a translation spelled exactly like the English word (fr "Latitude", id "Status").
 *
 * The tests deep-equal each section, value-lock the note, and run the real CLI as failing negative controls:
 * dropping one file key surfaces that file's findings only; an English value planted in a copy of the es
 * catalog fails detector K; a stale sameWord entry fails; a literal only the AST detector (J) can see fails.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

const WEB_ROOT = process.cwd();
const ALLOWLIST_REL = 'scripts/i18n-allowlist.json';

const NOTE =
  'The only text check-i18n.mjs lets stay untranslated, each entry with its reason, value-locked by '
  + 'i18nAllowlistMinimal.test.ts. files: source literals that are names (app name, product names) or a '
  + "language's own name. names: removed from catalog values before the identical-to-English check (app name, "
  + 'product names, acronyms). sameWord: a translation spelled exactly like the English word; each one needs '
  + "the operator's acceptance. No // i18n-ignore comments: this file is the single reviewable surface.";

type Entry = { text: string; reason: string };

const PRODUCT = 'product name';

/** The exact source-literal section. */
const EXPECTED_FILES: Record<string, Entry[]> = {
  'src/components/AppShell.tsx': [
    { text: 'LUC Analytics', reason: 'app name' },
    { text: 'LUC', reason: 'app name (wordmark, first line)' },
    { text: 'Analytics', reason: 'app name (wordmark, second line)' },
  ],
  'src/components/LanguageSelector.tsx': [
    { text: 'Bahasa Indonesia', reason: 'language name in its own language (endonym), the same in every language' },
  ],
  'src/lib/basemaps.ts': [
    { text: 'Google Maps', reason: PRODUCT },
    { text: 'Google Satellite', reason: PRODUCT },
    { text: 'Planet', reason: PRODUCT },
    { text: 'Sentinel-2 (Copernicus Data Space)', reason: PRODUCT },
    { text: '© Google', reason: 'product name (copyright line the provider requires)' },
    { text: '© Planet', reason: 'product name (copyright line the provider requires)' },
  ],
  'src/lib/googleMaps.ts': [
    { text: 'Google Maps', reason: PRODUCT },
    { text: 'Google Satellite', reason: PRODUCT },
    { text: 'Planet', reason: PRODUCT },
  ],
};

/** The exact names section. */
const EXPECTED_NAMES: Entry[] = [
  { text: 'LUC Analytics', reason: 'app name' },
  { text: 'LUCA', reason: 'app name (short form)' },
  { text: 'LUC', reason: 'app name (wordmark, first line)' },
  { text: 'Analytics', reason: 'app name (wordmark, second line)' },
  { text: 'OpenStreetMap', reason: PRODUCT },
  { text: 'OSM', reason: 'product name (OpenStreetMap)' },
  { text: 'Google Maps', reason: PRODUCT },
  { text: 'Google Satellite', reason: PRODUCT },
  { text: 'Google', reason: PRODUCT },
  { text: 'Planet', reason: PRODUCT },
  { text: 'Sentinel-2', reason: PRODUCT },
  { text: 'Copernicus Data Space', reason: PRODUCT },
  { text: 'Copernicus', reason: 'product name (Copernicus Data Space)' },
  { text: 'CDSE', reason: 'product name (Copernicus Data Space Ecosystem)' },
  { text: 'AWS STS', reason: PRODUCT },
  { text: 'AWS', reason: PRODUCT },
  { text: 'S3', reason: PRODUCT },
  { text: 'SBTN', reason: 'acronym' },
  { text: 'JRC', reason: 'acronym' },
  { text: 'TCL', reason: 'acronym' },
  { text: 'GLAD-L', reason: 'component name (acronym)' },
  { text: 'GLAD-S2', reason: 'component name (acronym)' },
  { text: 'RADD', reason: 'component name (acronym)' },
  { text: 'DIST-ALERT', reason: 'component name (acronym)' },
];

/** The exact sameWord section as lang -> key -> value (the reason is "same word in <lang> (...)"). */
const EXPECTED_SAME_WORD: Record<string, Record<string, string>> = {
  es: {
    'common:state.error': 'Error',
    'common:settings.memoryAppMinProvisional': 'provisional',
    'common:enums.status.error': 'Error',
    'common:dataUsed.local': 'local',
  },
  fr: {
    'common:format.hectares': 'HECTARES',
    'common:analysisTags.post2020': 'POST-2020',
    'lists:table.colAnalyses': 'Analyses',
    'lists:table.colActions': 'Actions',
    'lists:upload.manual.latLabel': 'Latitude',
    'lists:upload.manual.lonLabel': 'Longitude',
    'lists:upload.size.unit.ha': 'hectares (ha)',
    'map:chips.config': 'Configuration',
  },
  id: {
    'lists:upload.table.status': 'Status',
  },
  pt: {
    'common:format.hectares': 'HECTARES',
    'common:dataUsed.local': 'local',
    'lists:upload.manual.latLabel': 'Latitude',
    'lists:upload.manual.lonLabel': 'Longitude',
    'lists:upload.size.unit.ha': 'hectares (ha)',
  },
};

type Allowlist = {
  note: string;
  files: Record<string, Entry[]>;
  names: Entry[];
  sameWord: Record<string, Record<string, { value: string; reason: string }>>;
};

function readAllowlist(): Allowlist {
  return JSON.parse(readFileSync(join(WEB_ROOT, ALLOWLIST_REL), 'utf-8')) as Allowlist;
}

function runCli(env: Record<string, string>) {
  const result = spawnSync(process.execPath, ['scripts/check-i18n.mjs'], {
    cwd: WEB_ROOT,
    encoding: 'utf-8',
    env: { ...process.env, ...env },
  });
  return { status: result.status, lines: result.stdout.split('\n').filter((l) => l.trim() !== ''), stderr: result.stderr };
}

const byText = (a: Entry, b: Entry) => a.text.localeCompare(b.text);

describe('allowlist is minimal and value-locked', () => {
  it('files deep-equals the enumerated set — 4 files / 13 texts, each with its reason', () => {
    const { files } = readAllowlist();
    expect(Object.keys(files).sort()).toEqual(Object.keys(EXPECTED_FILES).sort());
    for (const [path, expected] of Object.entries(EXPECTED_FILES)) {
      expect([...files[path]].sort(byText), path).toEqual([...expected].sort(byText));
    }
    expect(Object.values(files).flat().length).toBe(13);
  });

  it('names deep-equals the enumerated set: the app name, product names and acronyms only', () => {
    expect([...readAllowlist().names].sort(byText)).toEqual([...EXPECTED_NAMES].sort(byText));
  });

  it('sameWord deep-equals the enumerated set — 18 values, each "same word in <lang>"', () => {
    const { sameWord } = readAllowlist();
    const values = Object.fromEntries(
      Object.entries(sameWord).map(([lang, entries]) => [
        lang,
        Object.fromEntries(Object.entries(entries).map(([key, entry]) => [key, entry.value])),
      ]),
    );
    expect(values).toEqual(EXPECTED_SAME_WORD);
    for (const [lang, entries] of Object.entries(sameWord)) {
      for (const [key, entry] of Object.entries(entries)) {
        expect(entry.reason, `${lang} ${key}`).toMatch(new RegExp(`^same word in ${lang} \\(`));
      }
    }
    expect(Object.values(sameWord).flatMap((e) => Object.keys(e)).length).toBe(18);
  });

  it('negative control (failing, file-isolated): dropping the basemaps.ts key surfaces basemaps.ts findings ONLY', () => {
    // `Sentinel-2 (Copernicus Data Space)` is emitted by exactly one finding in the whole real-tree run (in
    // basemaps.ts; the line is not pinned) and is not among googleMaps.ts's findings, so it discriminates a
    // working per-file allowlist from a broken one.
    const parsed = readAllowlist();
    delete parsed.files['src/lib/basemaps.ts'];

    const dir = mkdtempSync(join(tmpdir(), 'i18n-al3-'));
    const copy = join(dir, 'allowlist-no-basemaps.json');
    writeFileSync(copy, JSON.stringify(parsed, null, 2), 'utf-8');
    const { status, lines } = runCli({ I18N_ALLOWLIST_PATH: copy });
    rmSync(dir, { recursive: true, force: true });

    expect(status).toBe(1);
    const anchor = lines.filter(
      (l) => /^src\/lib\/basemaps\.ts:\d+: un-externalized literal: "Sentinel-2 \(Copernicus Data Space\)"$/.test(l),
    );
    expect(anchor).toHaveLength(1);
    expect(lines.every((l) => l.startsWith('src/lib/basemaps.ts:'))).toBe(true);
  });

  it('negative control (detector K): an English value planted in a copy of the es catalog fails, naming the key', () => {
    const dir = mkdtempSync(join(tmpdir(), 'i18n-k-'));
    try {
      cpSync(join(WEB_ROOT, 'src', 'locales'), dir, { recursive: true });
      const mapPath = join(dir, 'es', 'map.json');
      const esMap = JSON.parse(readFileSync(mapPath, 'utf-8'));
      const enMap = JSON.parse(readFileSync(join(dir, 'en', 'map.json'), 'utf-8'));
      esMap.filters.collapse = enMap.filters.collapse;
      writeFileSync(mapPath, JSON.stringify(esMap, null, 2), 'utf-8');

      const { status, lines } = runCli({ I18N_LOCALES_DIR: dir });
      expect(status).toBe(1);
      expect(lines).toEqual(['locale es map:filters.collapse: identical to en: "Collapse time filters"']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('negative control (detector K): a sameWord entry that no longer matches is stale and fails', () => {
    const parsed = readAllowlist();
    parsed.sameWord.fr['map:chips.layers'] = { value: 'Layers', reason: 'same word in fr (French)' };
    const dir = mkdtempSync(join(tmpdir(), 'i18n-k-stale-'));
    const copy = join(dir, 'allowlist-stale.json');
    writeFileSync(copy, JSON.stringify(parsed, null, 2), 'utf-8');
    const { status, lines } = runCli({ I18N_ALLOWLIST_PATH: copy });
    rmSync(dir, { recursive: true, force: true });

    expect(status).toBe(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^locale fr map:chips\.layers: stale allowlist entry/);
  });

  it('negative control (detector J): a literal in a shape no line detector knows fails', () => {
    // `text:` is not a UI slot name for detector F, so only the AST detector sees this literal.
    const dir = mkdtempSync(join(tmpdir(), 'i18n-j-'));
    try {
      writeFileSync(join(dir, 'notify.ts'), "export const done = () => notify({ text: 'Upload finished.' });\n", 'utf-8');
      const { status, lines } = runCli({ I18N_SCAN_DIR: dir });
      expect(status).toBe(1);
      expect(lines.filter((l) => l.includes('un-externalized literal'))).toEqual([
        expect.stringMatching(/notify\.ts:1: un-externalized literal: "Upload finished\."$/),
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('an entry without a reason is a configuration failure (rc 2), never a silent exemption', () => {
    const parsed = readAllowlist() as unknown as { files: Record<string, Array<Partial<Entry>>> };
    delete parsed.files['src/lib/googleMaps.ts'][0].reason;
    const dir = mkdtempSync(join(tmpdir(), 'i18n-noreason-'));
    const copy = join(dir, 'allowlist-no-reason.json');
    writeFileSync(copy, JSON.stringify(parsed, null, 2), 'utf-8');
    const { status, stderr } = runCli({ I18N_ALLOWLIST_PATH: copy });
    rmSync(dir, { recursive: true, force: true });

    expect(status).toBe(2);
    expect(stderr).toMatch(/needs text and reason/);
  });

  it('allowlist note value-locks to the terminal-state text', () => {
    expect(readAllowlist().note).toBe(NOTE);
  });
});
