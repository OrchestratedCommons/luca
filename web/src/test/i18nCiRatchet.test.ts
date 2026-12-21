// SPDX-License-Identifier: Apache-2.0

/**
 * CI i18n:check ratchet-lock: the check is blocking, not advisory.
 *
 * The scanner (`web/scripts/check-i18n.mjs`) fails closed
 * (rc 1 = findings, rc 2 = runtime/config failure). What was once advisory was the
 * CI wiring: the `web-tests` i18n step wrapped the run in `set +e` and
 * converted rc 1 into `exit 0` with a `::warning::`. The step no longer swallows the
 * result, and the allowlist is frozen at its terminal set.
 *
 *  - the real ci.yml step is blocking (+ negative control
 *    against the verbatim former advisory block);
 *  - the real tree is clean, so blocking is safe;
 *  - an injected un-externalized literal fails the real CLI;
 *  - the allowlist's source-literal section is value-locked at 4 files / 13 texts
 *    (+ growth-guard negative control).
 *
 * The allowlist lock is a deliberate duplicate of `i18nAllowlistMinimal.test.ts`:
 * the ratchet's safety must not depend on another test file surviving.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

/** vitest runs with cwd = `web/`. */
const WEB_ROOT = process.cwd();
const CI_YML = join(WEB_ROOT, '..', '.github', 'workflows', 'ci.yml');
const ALLOWLIST_REL = 'scripts/i18n-allowlist.json';

// ---------------------------------------------------------------------------
// Step-block helper: line-oriented, no YAML parser (none is a `web/` dependency and
// none may be added). Deliberately conservative: if the step cannot be located
// at all we return ok:false, so a deleted step fails the check rather than
// silently passing.
// ---------------------------------------------------------------------------

/** Substrings that, inside the step block, mean the guard result is swallowed. */
const SWALLOW_TOKENS = ['set +e', 'rc=$?', 'exit 0', '|| true', '::warning::'];
/** Keys that, on the step block, would neutralise a non-zero rc. */
const NEUTRALISING_KEYS = ['continue-on-error', 'if:'];

export function assertBlockingI18nStep(workflowYamlText: string): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const lines = workflowYamlText.split('\n');

  const runIdx = lines.findIndex((l) => l.includes('npm run i18n:check'));
  if (runIdx === -1) return { ok: false, reasons: ['step-not-found'] };

  // Walk back to the `- name:` (or bare `- `) line that opens this step.
  let startIdx = -1;
  for (let i = runIdx; i >= 0; i -= 1) {
    if (/^\s*-\s/.test(lines[i])) {
      startIdx = i;
      break;
    }
  }
  if (startIdx === -1) return { ok: false, reasons: ['step-not-found'] };

  // The step block ends at the next line with the same `- ` indentation, at any
  // shallower non-blank line (next job/key), or at EOF.
  const dashIndent = lines[startIdx].search(/\S/);
  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') continue;
    const indent = line.search(/\S/);
    if (indent < dashIndent || (indent === dashIndent && /^\s*-\s/.test(line))) {
      endIdx = i;
      break;
    }
  }

  const block = lines.slice(startIdx, endIdx);
  const blockText = block.join('\n');

  for (const token of SWALLOW_TOKENS) {
    if (blockText.includes(token)) reasons.push(`swallow: ${token}`);
  }
  for (const key of NEUTRALISING_KEYS) {
    if (block.some((l) => l.trim().startsWith(key))) reasons.push(`neutralising key: ${key.replace(/:$/, '')}`);
  }

  const nameLine = block.find((l) => /^\s*-?\s*name:/.test(l)) ?? '';
  if (/advisory/i.test(nameLine)) reasons.push('step name says advisory');

  return { ok: reasons.length === 0, reasons };
}

/**
 * Fixture: the verbatim former advisory block from ci.yml.
 * A helper that returned ok:true unconditionally would pass the blocking check and fail here.
 */
const PRE_125_ADVISORY_BLOCK = [
  '      - name: i18n extraction guard (advisory findings only)',
  '        run: |',
  '          set +e',
  '          npm run i18n:check',
  '          rc=$?',
  '          if [ "$rc" -eq 0 ]; then',
  '            exit 0',
  '          fi',
  '          if [ "$rc" -eq 1 ]; then',
  '            echo "::warning::i18n guard found un-externalized literals (advisory in S1)"',
  '            exit 0',
  '          fi',
  '          echo "::error::i18n guard runtime/config failure (exit ${rc})"',
  '          exit "$rc"',
  '',
].join('\n');

/** The frozen allowlist constant (independent of the copy in i18nAllowlistMinimal.test.ts). */
const FROZEN_ALLOWLIST: Record<string, string[]> = {
  'src/components/AppShell.tsx': ['LUC Analytics', 'LUC', 'Analytics'],
  'src/components/LanguageSelector.tsx': ['Bahasa Indonesia'],
  'src/lib/basemaps.ts': ['Google Maps', 'Google Satellite', 'Planet', 'Sentinel-2 (Copernicus Data Space)', '© Google', '© Planet'],
  'src/lib/googleMaps.ts': ['Google Maps', 'Google Satellite', 'Planet'],
};

/** The source-literal section ("files") as path -> texts; every entry also carries a reason (checked by the CLI). */
function readAllowlistFiles(): Record<string, string[]> {
  const parsed = JSON.parse(readFileSync(join(WEB_ROOT, ALLOWLIST_REL), 'utf-8')) as {
    files: Record<string, Array<{ text: string; reason: string }>>;
  };
  return Object.fromEntries(Object.entries(parsed.files).map(([path, entries]) => [path, entries.map((e) => e.text)]));
}

/** The lock itself, factored out so the growth-guard negative control can drive it against mutated input. */
function matchesFrozenAllowlist(files: Record<string, string[]>): boolean {
  const keys = Object.keys(files).sort();
  if (keys.length !== 4) return false;
  if (JSON.stringify(keys) !== JSON.stringify(Object.keys(FROZEN_ALLOWLIST).sort())) return false;
  if (Object.values(files).flatMap((v) => v).length !== 13) return false;
  for (const [path, expected] of Object.entries(FROZEN_ALLOWLIST)) {
    const actual = files[path];
    if (!Array.isArray(actual)) return false;
    if (actual.length !== expected.length) return false;
    if (JSON.stringify([...actual].sort()) !== JSON.stringify([...expected].sort())) return false;
  }
  return true;
}

describe('the CI i18n step is blocking', () => {
  it('the real .github/workflows/ci.yml i18n step swallows nothing', () => {
    const { ok, reasons } = assertBlockingI18nStep(readFileSync(CI_YML, 'utf-8'));
    expect(reasons).toEqual([]);
    expect(ok).toBe(true);
  });

  it('negative control: the verbatim earlier advisory block is rejected, naming the swallow', () => {
    const { ok, reasons } = assertBlockingI18nStep(PRE_125_ADVISORY_BLOCK);
    expect(ok).toBe(false);
    expect(reasons).toContain('swallow: set +e');
    expect(reasons).toContain('swallow: exit 0');
    expect(reasons).toContain('swallow: ::warning::');
    expect(reasons).toContain('step name says advisory');
  });

  it('negative control: a deleted step fails as step-not-found, never silently passes', () => {
    expect(assertBlockingI18nStep('jobs:\n  web-tests:\n    steps:\n      - run: npm test\n')).toEqual({
      ok: false,
      reasons: ['step-not-found'],
    });
  });
});

describe('the real tree is clean, so blocking is safe', () => {
  it('the real CLI over the real tree exits 0 with zero findings', () => {
    const result = spawnSync(process.execPath, ['scripts/check-i18n.mjs'], {
      cwd: WEB_ROOT,
      encoding: 'utf-8',
    });
    expect(result.stdout.split('\n').filter((l) => l.includes('un-externalized literal:'))).toEqual([]);
    expect(result.status).toBe(0);
  });
});

describe('a newly introduced literal fails the guard', () => {
  it('injected defect, real code path: an un-externalized JSX text node exits 1 and is named', () => {
    const dir = mkdtempSync(join(tmpdir(), 'i18n-rt3-'));
    try {
      writeFileSync(
        join(dir, 'Widget.tsx'),
        'export function Widget() {\n  return <button>Download report</button>;\n}\n',
        'utf-8',
      );

      const result = spawnSync(process.execPath, ['scripts/check-i18n.mjs'], {
        cwd: WEB_ROOT,
        encoding: 'utf-8',
        env: {
          ...process.env,
          I18N_SCAN_DIR: dir,
          I18N_ALLOWLIST_PATH: join(WEB_ROOT, ALLOWLIST_REL),
        },
      });

      const literalLines = result.stdout.split('\n').filter((l) => l.includes('un-externalized literal:'));
      expect(literalLines.some((l) => l.includes('Widget.tsx') && l.includes('"Download report"'))).toBe(true);
      expect(result.status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the allowlist is frozen at the drained set', () => {
  it('the real allowlist deep-equals the frozen set — 4 files / 13 texts', () => {
    const files = readAllowlistFiles();
    expect(Object.keys(files).sort()).toEqual(Object.keys(FROZEN_ALLOWLIST).sort());
    for (const [path, expected] of Object.entries(FROZEN_ALLOWLIST)) {
      expect([...files[path]].sort(), path).toEqual([...expected].sort());
      expect(files[path].length, `${path} entry count`).toBe(expected.length);
    }
    expect(Object.keys(files).length).toBe(4);
    expect(Object.values(files).flatMap((v) => v).length).toBe(13);
    expect(matchesFrozenAllowlist(files)).toBe(true);
  });

  it('growth-guard negative control: an added file key is rejected', () => {
    const grown = { ...readAllowlistFiles(), 'src/components/Sneaky.tsx': ['Download report'] };
    expect(matchesFrozenAllowlist(grown)).toBe(false);
  });

  it('growth-guard negative control: an extra text under an existing key is rejected', () => {
    const base = readAllowlistFiles();
    const grown = { ...base, 'src/lib/basemaps.ts': [...base['src/lib/basemaps.ts'], 'Download report'] };
    expect(matchesFrozenAllowlist(grown)).toBe(false);
  });
});
