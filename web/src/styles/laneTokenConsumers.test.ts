// SPDX-License-Identifier: Apache-2.0

// Lane-token consumer census.
//
// Why this exists: eleven `--luc-zone-*` lane tokens were rewritten to consume the measured
// attribution-bar height, and every declaration was updated, but four of those tokens were
// declared and read by nothing. The Overview banner, a data-integrity disclosure, sat at a
// literal `bottom: 40px` and did not move clear of the credits; a wrapped bar would overlap it and
// no test would fail.
//
// A token with no consumer is indistinguishable from a working one by inspecting the
// declaration alone. A write evidences the write, never the read. This test reads the other end.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(__dirname, '..');
const DECL_FILE = resolve(__dirname, 'MapView.css');
const declCss = readFileSync(DECL_FILE, 'utf-8');

/** Every `--luc-zone-bl-*` / `--luc-zone-br-bottom` lane token DECLARED in MapView.css. */
function declaredLaneTokens(): string[] {
  const out = new Set<string>();
  const re = /(--luc-zone-(?:bl-[a-z-]+|br-bottom))\s*:/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(declCss)) !== null) out.add(m[1]);
  return [...out].sort();
}

/** Walk production sources: .css and .tsx, EXCLUDING test files. */
function productionFiles(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === 'node_modules' || name === '__screenshots__') continue;
      productionFiles(p, acc);
    } else if (/\.(css|tsx|ts)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) {
      acc.push(p);
    }
  }
  return acc;
}

const FILES = productionFiles(SRC);

// Read the corpus once: re-reading every production file for every token (11 tokens x ~1000
// files) passes in isolation but times out at the suite's 5s default, and an O(files x tokens)
// census only works when nobody else is running.
// Strip comments before counting. Counting textual occurrences across whole files would let a
// comment mentioning var(--some-token) satisfy the census, letting exactly the regression this
// test exists to catch pass unnoticed. Only real declarations may count.
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')   // CSS + JS block comments
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 '); // JS line comments, not the // in a URL
}

const CORPUS = stripComments(FILES.map((f) => readFileSync(f, 'utf-8')).join('\n'));

/**
 * Count `var(--token)` reads in production sources. Declarations do not count.
 *
 * The boundary is a negative lookahead, not `\b`. `-` is a non-word character, so
 * `\b` matches at a hyphen and a read of a longer hyphenated token (var(--luc-zone-bl-base-alt))
 * would be counted as a consumer of --luc-zone-bl-base. The census would then report a genuinely
 * unwired token as consumed, the exact class it was built to catch. A prefix is not
 * a name.
 */
function consumerCount(token: string): number {
  const re = new RegExp(`var\\(\\s*${token}(?![\\w-])`, 'g');
  return (CORPUS.match(re) ?? []).length;
}

// Tokens knowingly declared-but-unwired, each with the reason and the lane that closes it.
// This list must only ever shrink. An entry here is a debt with a named owner, not a pass.
// `--luc-zone-bl-readout` has been deleted along with its declaration, so it is no longer a
// declared-but-unwired debt and is not listed.
const DEFERRED: Record<string, string> = {
  '--luc-zone-bl-base': 'F5 (BL inversion) wires .map-layers-empty',
  '--luc-zone-bl-palette': 'F5 (BL inversion) wires .map-key-palette',
};

describe('lane-token consumer census', () => {
  it('POSITIVE CONTROL — the census finds tokens and finds reads', () => {
    const tokens = declaredLaneTokens();
    expect(tokens.length, 'no lane tokens found — the declaration scan is broken').toBeGreaterThan(5);
    expect(FILES.length, 'no production files walked — the file walk is broken').toBeGreaterThan(20);
    // At least one token must be demonstrably consumed, or `consumerCount` is dead.
    const consumed = tokens.filter((t) => consumerCount(t) > 0);
    expect(consumed.length, 'no lane token has any consumer — consumerCount is broken').toBeGreaterThan(0);
  });

  it('NEGATIVE CONTROL — a token nothing reads is reported as unconsumed', () => {
    // If this ever returns > 0 the matcher is matching something it should not, and every
    // green result above is meaningless.
    expect(consumerCount('--luc-zone-bl-does-not-exist-synthetic')).toBe(0);
  });

  it('NEGATIVE CONTROL — a longer hyphenated token is NOT counted as its prefix', () => {
    const probe = stripComments('a { bottom: var(--luc-zone-bl-base-alt); }');
    const re = new RegExp(`var\\(\\s*--luc-zone-bl-base(?![\\w-])`, 'g');
    expect(
      (probe.match(re) ?? []).length,
      'var(--luc-zone-bl-base-alt) must NOT register as a read of --luc-zone-bl-base',
    ).toBe(0);
  });

  it('NEGATIVE CONTROL — a token mentioned only in a comment is not a consumer', () => {
    expect(stripComments('/* see var(--luc-zone-bl-base) */'), 'block comment must be stripped')
      .not.toMatch(/var\(/);
    expect(stripComments('// see var(--luc-zone-bl-base)'), 'line comment must be stripped')
      .not.toMatch(/var\(/);
  });

  it('every declared lane token is READ by production code, or is explicitly deferred', () => {
    const unconsumed = declaredLaneTokens().filter((t) => consumerCount(t) === 0);
    const unexpected = unconsumed.filter((t) => !(t in DEFERRED));
    expect(
      unexpected,
      `these lane tokens are declared but NOTHING reads them, and they are not on the deferred list: ${unexpected.join(', ')}. ` +
        'Either wire a production rule to var(<token>), or add it to DEFERRED with the lane that closes it.',
    ).toEqual([]);
  });

  it('the deferred list has not gone stale — a wired token must be removed from it', () => {
    const wiredButStillDeferred = Object.keys(DEFERRED).filter((t) => consumerCount(t) > 0);
    expect(
      wiredButStillDeferred,
      `these tokens are now consumed and must be removed from DEFERRED: ${wiredButStillDeferred.join(', ')}`,
    ).toEqual([]);
  });

  it('the Overview banner consumes its lane token', () => {
    const layers = readFileSync(resolve(__dirname, 'MapLayers.css'), 'utf-8');
    const block = layers.match(/\.map-composite-downsampled\s*\{([\s\S]*?)\}/);
    expect(block, 'missing .map-composite-downsampled rule').toBeTruthy();
    expect(
      block![1],
      'the Overview banner must position from --luc-zone-bl-downsampled, not a literal — ' +
        'a data-integrity disclosure pinned to a constant does not clear a wrapped attribution bar',
    ).toMatch(/bottom:\s*var\(\s*--luc-zone-bl-downsampled/);
  });
});
