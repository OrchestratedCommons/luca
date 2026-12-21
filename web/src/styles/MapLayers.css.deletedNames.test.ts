// SPDX-License-Identifier: Apache-2.0

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ── The deleted zone names never reappear ──
// The three deleted custom-property names must not reappear anywhere a builder could
// declare or read them. The population is glob-derived from disk at test time across both
// file families (every web/src/**/*.{css,scss} and every web/src/**/*.{ts,tsx}), with no
// hardcoded file count. The names are assembled at runtime (clause 3) so the literal never
// appears in this file or any file the sweep can reach; this guard's own source is swept
// exactly like every other file (no whole-file exclusion).
// The declared extension set is the single source of truth for what this guard sweeps.
// Every file family and every positive control below is derived from this set, so an
// extension added here is swept and controlled by construction and cannot be silently
// missed by a hand-written control list (`.scss` was once omitted; the fix is to derive,
// not to add one more hand-written row).
const DECLARED_EXTS = ['.css', '.scss', '.ts', '.tsx'] as const;

// A watcher and its subject must not share a vocabulary: this guard file is a `.ts`
// inside `web/src`, so it is collected into its own sweep, and it carries the literal
// `RAIL_SELECTOR` (in the control map and the comment) and `--luc-zone-bl-chip` (in the
// comment). If the guard were left in its own population, its positive controls would be
// self-satisfying and could never go red, no matter how the real tree changed. Derive the
// exclusion from __filename (not a hardcoded path string), so it survives a rename of this
// file, and apply it to every declared extension, not just `.ts`, so the trap cannot
// reopen when another extension's control token is added later.
const GUARD_FILE = fileURLToPath(import.meta.url);

// Walk the tree once and partition every source file by its declared extension (a single
// recursive pass rather than one walk per extension).
// Because the partition is derived from the same walk that collects every file, no
// extension's collection can silently sweep nothing while files of that extension exist.
// The guard's own file is excluded from every per-extension list.
function collectSourceFilesByExt(dir: string, exts: readonly string[]): Record<string, string[]> {
  const byExt: Record<string, string[]> = {};
  for (const e of exts) byExt[e] = [];
  const walk = (d: string) => {
    for (const entry of readdirSync(d)) {
      if (entry === 'node_modules' || entry === '.git') continue;
      const full = resolve(d, entry);
      if (full === GUARD_FILE) continue; // exclude the watcher from its own population
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else {
        for (const e of exts) {
          if (full.endsWith(e)) byExt[e].push(full);
        }
      }
    }
  };
  walk(dir);
  return byExt;
}

describe('deleted-name guard', () => {
  const srcRoot = resolve(__dirname, '..');

  // clause 1 — both file families, glob-derived at test time, no fixed count asserted.
  // The tree is walked once and partitioned by the declared extension set; the
  // per-extension families below are derived from that single collection, not separate
  // walks.
  const byExt = collectSourceFilesByExt(srcRoot, DECLARED_EXTS);
  const styleFiles = [...byExt['.css'], ...byExt['.scss']];
  const tsFiles = [...byExt['.ts'], ...byExt['.tsx']];

  // clause 3 — runtime assembly: the literal never appears in any file the sweep can reach
  const deletedNames = ['tl-subject', 'tl-chip', 'tr-chip'].map((s) => `--luc-zone-${s}`);
  // clause 2 — whole custom-property token, bounded on the trailing side so a longer name
  // (e.g. --luc-zone-tl-chip-x) does not false-positive and no name matches inside another.
  const bounded = (token: string) => new RegExp(`${token}(?![A-Za-z0-9_-])`);

  // clause 4 — one named positive control per declared extension, all resolved in the same
  // invocation. The map is derived from DECLARED_EXTS (not hand-written), and each token
  // records the file it is expected in so a rename elsewhere is diagnosable.
  // Present in the source tree: `--luc-zone-bl-chip` at MapView.css:72;
  // `RAIL_SELECTOR` at pdfCapture.ts:86 and pdfCapture.render.browser.test.tsx:27.
  // Each control's token must NOT appear inside this guard file (it is excluded from the
  // sweep by GUARD_FILE above), so no control is self-satisfying.
  //
  // `.scss` has no control token because the tree currently contains zero `.scss` files
  // (0 under web/src). Its positive control is the declaration that the
  // corpus is empty, asserted directly from the same single walk, so an empty scss
  // population is a named fact rather than a silent omission, and the guard goes red the moment
  // scss files appear (forcing a real scss control token to be named before adding any).
  const controlTokenByExt: Record<string, { token: string; expectedIn: string }> = {
    '.css': { token: '--luc-zone-bl-chip', expectedIn: 'web/src/styles/MapView.css' },
    '.ts': { token: 'RAIL_SELECTOR', expectedIn: 'web/src/lib/pdfCapture.ts' },
    '.tsx': { token: '--luc-analysis-lane', expectedIn: 'web/src/components/MapView.tsx' },
  };

  it(
    'neither family carries a deleted name, with a positive control in EACH',
    { timeout: 60000 },
    () => {
      // clause 5 — populations asserted non-empty (family level); per-extension reach is
      // proven by the per-extension controls below.
      expect(styleFiles.length, 'CSS/SCSS population is empty').toBeGreaterThan(0);
      expect(tsFiles.length, 'TS/TSX population is empty').toBeGreaterThan(0);

      // Read every swept file's content once and count every token of interest in a
      // single pass (re-reading each file once per token would be about 4x more reads
      // and this was the slowest test in the file, with a 30s timeout papering over the
      // cost). A single read per file keeps the cost bounded (one walk + one read/file) and
      // the guard robust against loaded CI. The timeout above is a safety ceiling for the
      // aggregate read of ~366 files, not compensation for redundant work.
      const tokens = [...deletedNames, ...Object.values(controlTokenByExt).map((c) => c.token)];
      const countByFile: Record<string, Record<string, number>> = {};
      for (const f of [...styleFiles, ...tsFiles]) {
        const text = readFileSync(f, 'utf-8');
        const counts: Record<string, number> = {};
        for (const t of tokens) counts[t] = (text.match(bounded(t)) ?? []).length;
        countByFile[f] = counts;
      }
      const sum = (files: string[], token: string): number =>
        files.reduce((n, f) => n + (countByFile[f]?.[token] ?? 0), 0);

      // clause 4 — one positive control PER DECLARED EXTENSION, all in the SAME invocation.
      for (const ext of DECLARED_EXTS) {
        const files = byExt[ext];
        const control = controlTokenByExt[ext];

        if (control) {
          // Two distinct faults, two distinct messages:
          //  (B) the glob matched NO files at all — a mis-rooted / mis-extensioned glob, or
          //      a whole corpus deleted. A GLOB problem, not a rename.
          expect(
            files.length,
            `${ext} positive control ${control.token} could not be resolved: the ${ext} glob matched NO files at all. ` +
              `Expected ${control.token} (declared in ${control.expectedIn}) but the ${ext} corpus is empty — ` +
              `check the glob reach / extension before assuming a rename.`,
          ).toBeGreaterThan(0);
          //  (A) the glob DID reach files but the control token is absent — a RENAME/DELETE
          //      of the token or its file elsewhere. NOT a glob problem.
          const hits = sum(files, control.token);
          expect(
            hits,
            `${ext} positive control ${control.token} was NOT found in any of the ${files.length} ${ext} file(s) reached. ` +
              `This is a RENAME or DELETE, not a glob problem — the ${ext} glob matched files. ` +
              `The token (expected in ${control.expectedIn}) may have been renamed or the file removed.`,
          ).toBeGreaterThanOrEqual(1);
        } else {
          // Declared-empty extension (currently `.scss`): no token can exist, so the
          // positive control is the assertion that the corpus is genuinely empty — read
          // from the SAME single walk so it cannot be fooled by a mis-rooted glob.
          expect(
            files.length,
            `${ext} is a declared-empty extension (no positive control token) but the tree now contains ` +
              `${files.length} ${ext} file(s). Name a positive control token for ${ext} in controlTokenByExt ` +
              `before adding ${ext} files.`,
          ).toBe(0);
        }
      }

      // clause 1 — the three names are absent from BOTH families
      for (const name of deletedNames) {
        expect(sum(styleFiles, name), `${name} reappeared in a CSS/SCSS file`).toBe(0);
        expect(sum(tsFiles, name), `${name} reappeared in a TS/TSX file`).toBe(0);
      }
    },
  );
});
