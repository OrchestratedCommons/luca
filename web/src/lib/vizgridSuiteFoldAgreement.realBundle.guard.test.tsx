// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

// ── The real bundle entry, loaded with no injection ─────────────────────────────────────────────────────────────────────
//
// Why this file exists: the harness's injection seam (`__setVizgridWireForTests`, used by
// `vizgridSuiteFoldAgreement.guard.test.tsx`) can only ever prove the fold against the names the injecting file
// happened to list. An esbuild entry (`bundleWebModules`) that fails to re-export `vizgridCellCssPx` from
// `renderBands.ts` (or points the readiness import at a path that does not exist) would make the fold throw
// 'vizgridCellCssPx is not a function' on the first Max entry of a SERVED run, failing every global-route folded step
// with exit 1, while these guards, injected, stayed green. So this file LOADS THE REAL ENTRY with NO injection and
// requires every name the harness destructures from it to be there.
//
// The load runs in a CHILD node process (`--input-type=module -e`), because jsdom cannot host the esbuild loader.
// The child calls the harness's OWN `loadVizgridWire()` (the real `bundleWebModules`, the same entry the suites get) and prints the namespace's
// names and their typeof. If the entry cannot resolve a module the child exits non-zero, and the static entry scan
// below also reports any name the entry does not re-export.

/** `web/src/lib` -> the repository root, from this file's own location (never `process.cwd()`). */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const HARNESS_REL = 'tests/e2e/vizgridWire.mjs';

/**
 * THE NAMES THE HARNESS DESTRUCTURES FROM THE LOADED BUNDLE, read from its source: ONE list, derived, never a
 * restatement (a hand-kept list here would drift from the fold exactly as an entry can). Handles both the
 * single-line and the multi-line `const { ... } = await loadVizgridWire();` forms.
 */
function wireNamesDestructured(src: string): string[] {
  const names = new Set<string>();
  for (const m of src.matchAll(/const\s*\{([^}]*)\}\s*=\s*await\s+loadVizgridWire\(\)/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(':')[0].trim();
      if (name) names.add(name);
    }
  }
  return [...names].sort();
}

/** The names the esbuild entry re-exports, read from the harness's own `export { ... } from ...;` entry lines. */
function bundleEntryExports(src: string): string[] {
  const names = new Set<string>();
  for (const m of src.matchAll(/export\s*\{([^}]*)\}\s*from/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(':')[0].trim();
      if (name) names.add(name);
    }
  }
  return [...names].sort();
}

/** The destructured names the given namespace (name -> typeof) does not carry as a defined value. */
function missingFromBundle(names: string[], ns: Record<string, string>): string[] {
  return names.filter((n) => ns[n] === undefined || ns[n] === 'undefined');
}

const REAL_BUNDLE_LOADER = `
const { pathToFileURL } = await import('node:url');
const mod = await import(pathToFileURL(process.env.LUCA_HARNESS_ABS).href);
const ns = await mod.loadVizgridWire();
const out = {};
for (const k of Object.keys(ns)) out[k] = typeof ns[k];
process.stdout.write(JSON.stringify(out));
`;

/** Load the REAL bundle entry (no injection) in a child node process and return its namespace's name -> typeof. */
function loadRealBundleNamespace(): Record<string, string> {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', REAL_BUNDLE_LOADER], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
    env: { ...process.env, LUCA_HARNESS_ABS: resolve(REPO_ROOT, HARNESS_REL) },
    timeout: 180000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return JSON.parse(out) as Record<string, string>;
}

describe('the REAL bundle entry exports every name the harness destructures', () => {
  const HARNESS_SRC = readFileSync(resolve(REPO_ROOT, HARNESS_REL), 'utf-8');
  const DESTRUCTURED = wireNamesDestructured(HARNESS_SRC);
  const ENTRY_EXPORTS = bundleEntryExports(HARNESS_SRC);

  it('the esbuild entry re-exports every destructured name, and the REAL bundle (no injection) carries each', () => {
    // NON-VACUITY: the scan really found the harness's destructuring, and the FOLD's own list is in it.
    expect(DESTRUCTURED.length, 'the harness destructures names from the bundle').toBeGreaterThan(5);
    expect(DESTRUCTURED, 'the fold destructures vizgridCellCssPx').toContain('vizgridCellCssPx');
    expect(DESTRUCTURED).toContain('readinessFactor');
    expect(DESTRUCTURED).toContain('readinessZoom');

    // STATIC: the entry's own export list carries every name the harness destructures. A missing re-export is
    // reported by name.
    expect(
      DESTRUCTURED.filter((n) => !ENTRY_EXPORTS.includes(n)),
      'the esbuild entry must re-export every name the harness destructures',
    ).toEqual([]);

    // DYNAMIC: the REAL bundle entry (no `__setVizgridWireForTests`) builds and carries each name as a defined
    // value. If the entry cannot resolve a module the child cannot even build it and this throws esbuild's
    // "Could not resolve" error.
    const ns = loadRealBundleNamespace();
    expect(
      missingFromBundle(DESTRUCTURED, ns),
      `the REAL bundle entry must carry every destructured name (namespace: ${JSON.stringify(ns)})`,
    ).toEqual([]);
    for (const n of ['vizgridFactorForZoom', 'nativeFactorOf', 'vizgridCellCssPx', 'SUB_PIXEL_PITCH_DEVICE_PX']) {
      expect(ns[n], `${n} in the real bundle`).not.toBeUndefined();
    }

    // SYNTHETIC OFFENDERS: each rule above is shown able to FAIL. The first is an entry line
    // without `vizgridCellCssPx`, so the static rule reports it; the second and third are namespaces without the name,
    // so the dynamic rule reports it.
    const r1Entry = "export { LATTICE_PITCH_DEG, windowLatLngBounds, vizgridFactorForZoom, nativeFactorOf } from 'renderBands.ts';";
    expect(bundleEntryExports(r1Entry), 'the r1 entry had no vizgridCellCssPx').not.toContain('vizgridCellCssPx');
    expect(missingFromBundle(['vizgridCellCssPx'], { ...ns, vizgridCellCssPx: 'undefined' })).toEqual(['vizgridCellCssPx']);
    expect(missingFromBundle(['vizgridCellCssPx'], { vizgridFactorForZoom: 'function' })).toEqual(['vizgridCellCssPx']);
    // POSITIVE CONTROL: the real namespace satisfies the same rule.
    expect(missingFromBundle(['vizgridCellCssPx'], ns)).toEqual([]);
  }, 180000);
});
