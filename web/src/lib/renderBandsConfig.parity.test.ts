// SPDX-License-Identifier: Apache-2.0
//
// The config parity suite. The line-oriented `ui:` block parser and positive-control idiom
// originated in the (since retired) presence-floor config parity suite and live on here.
//
//   - config.example.yaml's ui.render_bands / ui.hysteresis_zoom / ui.projection_m_per_px_z0 equal
//     RENDER_BAND_DEFAULTS / HYSTERESIS_ZOOM_DEFAULT / PROJECTION_M_PER_PX_Z0_DEFAULT
//     field-for-field, with a positive control (a deliberately wrong value must go red).
//   - the config-editor warning comment ships in config.example.yaml immediately above
//     ui.render_bands.
//   - the cross-runtime parity arm: read the authoritative Python declarations from source and
//     assert the TS mirrors equal them, failing the build on divergence, each with a one-sided
//     perturbation witness that proves the equality check can actually fail (an equality check
//     nobody has seen fail is indistinguishable from one that cannot).
//   - the TS per-layer census arm: exactly one PROJECTION_M_PER_PX_Z0_DEFAULT declaration in
//     web/src, with positive and negative controls in the same invocation over the same population.
import { filesContaining, listRepoFiles } from '../test/repoFiles';
import { readPyModule } from '../test/pyModule';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COARSEN_STEP,
  EDGE_TOL_PX,
  FOOTPRINT_SNAP_FACTOR,
  HYSTERESIS_ZOOM_DEFAULT,
  NATIVE_RESOLUTION_M,
  PROJECTION_M_PER_PX_Z0_DEFAULT,
  RENDER_BAND_DEFAULTS,
  SUPPORTED_ZOOM_DOMAIN,
  TIER_FACTOR_LADDER_DEFAULT,
  coarsestEnabledTier,
  effectiveAggForBand,
  enabledAggs,
} from './renderBands';
import { VIZGRID_CHUNK } from './vizgridWire';
import { SUB_PIXEL_PITCH_DEVICE_PX } from './subPixelPresence';

const WEB_ROOT = process.cwd();
const REPO_ROOT = resolve(WEB_ROOT, '..');

function readRepo(rel: string): string {
  return rel.endsWith('.py') ? readPyModule(REPO_ROOT, rel) : readFileSync(resolve(REPO_ROOT, rel), 'utf-8');
}

/** Extract `name = value` from a Python source line (value is a number or a tuple). */
function pyScalar(src: string, name: string): string {
  // The declaration may carry a type annotation (`name: float = 156543.03`).
  const re = new RegExp(`^${name}\\s*(?::\\s*[^=]+)?\\s*=\\s*([^\\s#]+)`, 'm');
  const m = src.match(re);
  if (!m) throw new Error(`PY declaration ${name} not found in source`);
  return m[1];
}

function pyFloat(src: string, name: string): number {
  // Python numeric literals may carry `_` thousand separators (111_320.0) — JS
  // parseFloat stops at the underscore, so strip them.
  return Number.parseFloat(pyScalar(src, name).replace(/_/g, ''));
}

function pyInt(src: string, name: string): number {
  return Number.parseInt(pyScalar(src, name).replace(/_/g, ''), 10);
}

/** Extract the RENDER_BAND_DEFAULTS list of dicts from app/config.py. */
function pyRenderBands(src: string): Array<Record<string, number>> {
  const decl = /RENDER_BAND_DEFAULTS(?::[^=\n]*)?\s*=\s*\[/.exec(src);
  expect(decl, 'RENDER_BAND_DEFAULTS must be declared in app/config.py (or a config_*.py sibling)').not.toBeNull();
  const start = decl!.index;
  const brace = src.indexOf('{', start);
  const bracket = src.indexOf(']', brace);
  const block = src.slice(brace, bracket + 1);
  const rows = [...block.matchAll(/\{\s*"zoom_min":\s*(\d+),\s*"zoom_max":\s*(\d+),\s*"agg":\s*(\d+),\s*"cell_px":\s*(\d+)\s*\}/g)];
  return rows.map((m) => ({
    zoom_min: Number.parseInt(m[1], 10),
    zoom_max: Number.parseInt(m[2], 10),
    agg: Number.parseInt(m[3], 10),
    cell_px: Number.parseInt(m[4], 10),
  }));
}

/** Extract the `analysis.tier_factor_ladder` default list from app/config.py (the
 * `default_factory=lambda: [...]` literal). Anchored on the field name because the
 * file carries many other `default_factory=lambda:` defaults. */
function pyLadderDefault(src: string): number[] {
  const idx = src.indexOf('tier_factor_ladder');
  if (idx < 0) throw new Error('analysis.tier_factor_ladder not found in app/config.py');
  const tail = src.slice(idx);
  const m = tail.match(/default_factory=lambda:\s*\[([^\]]*)\]/);
  if (!m) throw new Error('analysis.tier_factor_ladder default (lambda list) not found in app/config.py');
  return m[1]
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => Number.parseInt(s, 10));
}

/** Line-oriented ui: block parser (config-parity idiom), extended for band rows. */
interface ParsedUi {
  scalars: Map<string, string>;
  renderBands: Array<Record<string, number>>;
  block: string;
}
function parseUiBlock(text: string): ParsedUi {
  const out = new ParsedUiShim();
  const lines = text.split(/\r?\n/);
  let inUi = false;
  for (const line of lines) {
    if (/^ui:\s*$/.test(line)) {
      inUi = true;
      continue;
    }
    if (!inUi) continue;
    if (/^[^\s#]/.test(line) && line !== '') break;
    const band = line.match(/^\s*-\s*\{\s*zoom_min:\s*(\d+),\s*zoom_max:\s*(\d+),\s*agg:\s*(\d+),\s*cell_px:\s*(\d+)\s*\}/);
    if (band) {
      out.renderBands.push({
        zoom_min: Number.parseInt(band[1], 10),
        zoom_max: Number.parseInt(band[2], 10),
        agg: Number.parseInt(band[3], 10),
        cell_px: Number.parseInt(band[4], 10),
      });
      continue;
    }
    const m = line.match(/^\s{2}([a-zA-Z0-9_]+):\s*(\S+)/);
    if (m) out.scalars.set(m[1], m[2].split('#')[0].trim());
    out.block += line + '\n';
  }
  return { scalars: out.scalars, renderBands: out.renderBands, block: out.block };
}
class ParsedUiShim {
  scalars = new Map<string, string>();
  renderBands: Array<Record<string, number>> = [];
  block = '';
}

// ── cross-runtime parity helpers ───────────────────────────────────────────────
function pySrc(pyRel: string): string {
  return readRepo(pyRel);
}

const PY_CONFIG = pySrc('app/config.py');
const PY_TIER = pySrc('app/tier_contract.py');
const PY_FOOTPRINT = pySrc('app/core/footprint.py');
const PY_VIZGRID = pySrc('app/core/vizgrid.py');
const YAML = readRepo('config.example.yaml');

describe('one declaration per number, proven by a two-sided join (YAML ↔ TS, with positive control)', () => {
  const ui = parseUiBlock(YAML);

  it('POSITIVE CONTROL: the parser finds a known key with a known value', () => {
    expect(ui.scalars.has('show_eudr_badge')).toBe(true);
    expect(ui.scalars.get('show_eudr_badge')).toBe('false');
  });

  it('ui.render_bands equals RENDER_BAND_DEFAULTS field-for-field', () => {
    expect(ui.renderBands).toEqual(
      RENDER_BAND_DEFAULTS.map((b) => ({ zoom_min: b.zoom_min, zoom_max: b.zoom_max, agg: b.agg, cell_px: b.cell_px })),
    );
  });

  it('ui.hysteresis_zoom equals HYSTERESIS_ZOOM_DEFAULT', () => {
    expect(ui.scalars.has('hysteresis_zoom')).toBe(true);
    expect(Number(ui.scalars.get('hysteresis_zoom'))).toBe(HYSTERESIS_ZOOM_DEFAULT);
  });

  it('ui.projection_m_per_px_z0 equals PROJECTION_M_PER_PX_Z0_DEFAULT', () => {
    expect(ui.scalars.has('projection_m_per_px_z0')).toBe(true);
    expect(Number(ui.scalars.get('projection_m_per_px_z0'))).toBe(PROJECTION_M_PER_PX_Z0_DEFAULT);
  });
});

describe('the cell_px config-editor warning ships in config.example.yaml immediately above ui.render_bands', () => {
  it('the warning comment block is present and names cell_px', () => {
    const idx = YAML.indexOf('render_bands:');
    expect(idx, 'ui.render_bands must be present in config.example.yaml').toBeGreaterThan(0);
    const before = YAML.slice(0, idx);
    expect(before).toMatch(/CONFIG-EDITOR WARNING/);
    expect(before).toMatch(/cell_px/);
    // It must be INSIDE the ui: block (after the ui: line), not above it.
    expect(before.lastIndexOf('ui:')).toBeGreaterThanOrEqual(0);
    expect(before.slice(before.lastIndexOf('ui:'))).toMatch(/CONFIG-EDITOR WARNING/);
  });
});

describe('CROSS-RUNTIME PARITY: the TS mirrors equal the authoritative PY declarations, and each equality can FAIL', () => {
  // assertPyMirror: the equality check both arms of the cross-runtime mechanism run. It returns
  // the failure message (or null) so a witness can prove it can fail by perturbing one
  // side only, never by reading the same file twice.
  function assertPyMirror(label: string, tsValue: unknown, pyValue: unknown): string | null {
    if (JSON.stringify(tsValue) === JSON.stringify(pyValue)) return null;
    return `${label}: TS mirror ${JSON.stringify(tsValue)} != PY declaration ${JSON.stringify(pyValue)} — one side diverged and the build MUST fail`;
  }

  function mustFail(witness: string | null, label: string) {
    expect(witness, `${label}: the equality check must be able to fail — this witness must NOT pass`).not.toBeNull();
  }

  it('COARSEN_STEP — TS mirror equals app/tier_contract.py, with a one-sided perturbation witness', () => {
    const py = pyInt(PY_TIER, 'COARSEN_STEP');
    expect(COARSEN_STEP).toBe(py);
    mustFail(assertPyMirror('COARSEN_STEP', COARSEN_STEP + 1, py), 'COARSEN_STEP');
  });

  it('NATIVE_RESOLUTION_M — TS mirror equals app/core/footprint.py RESOLUTION_M, with a one-sided perturbation witness', () => {
    const py = pyFloat(PY_FOOTPRINT, 'RESOLUTION_M');
    expect(NATIVE_RESOLUTION_M).toBe(py);
    mustFail(assertPyMirror('NATIVE_RESOLUTION_M', NATIVE_RESOLUTION_M + 1, py), 'NATIVE_RESOLUTION_M');
  });

  it('PROJECTION_M_PER_PX_Z0_DEFAULT — TS mirror equals app/config.py, with a one-sided perturbation witness', () => {
    const py = pyFloat(PY_CONFIG, 'PROJECTION_M_PER_PX_Z0_DEFAULT');
    expect(PROJECTION_M_PER_PX_Z0_DEFAULT).toBe(py);
    mustFail(assertPyMirror('PROJECTION_M_PER_PX_Z0_DEFAULT', PROJECTION_M_PER_PX_Z0_DEFAULT + 1, py), 'PROJECTION_M_PER_PX_Z0_DEFAULT');
  });

  it('HYSTERESIS_ZOOM_DEFAULT — TS mirror equals app/config.py, with a one-sided perturbation witness', () => {
    const py = pyFloat(PY_CONFIG, 'HYSTERESIS_ZOOM_DEFAULT');
    expect(HYSTERESIS_ZOOM_DEFAULT).toBe(py);
    mustFail(assertPyMirror('HYSTERESIS_ZOOM_DEFAULT', HYSTERESIS_ZOOM_DEFAULT + 1, py), 'HYSTERESIS_ZOOM_DEFAULT');
  });

  it('SUPPORTED_ZOOM_DOMAIN — TS mirror equals app/config.py, with a one-sided perturbation witness', () => {
    const py = PY_CONFIG.match(/SUPPORTED_ZOOM_DOMAIN:\s*tuple\[int, int\]\s*=\s*\((\d+),\s*(\d+)\)/);
    expect(py, 'SUPPORTED_ZOOM_DOMAIN must be declared once in app/config.py').not.toBeNull();
    const pyDomain = [Number.parseInt(py![1], 10), Number.parseInt(py![2], 10)];
    expect([...SUPPORTED_ZOOM_DOMAIN]).toEqual(pyDomain);
    mustFail(assertPyMirror('SUPPORTED_ZOOM_DOMAIN', [SUPPORTED_ZOOM_DOMAIN[0], SUPPORTED_ZOOM_DOMAIN[1] + 1], pyDomain), 'SUPPORTED_ZOOM_DOMAIN');
  });

  it('RENDER_BAND_DEFAULTS — TS table equals app/config.py, with a one-sided perturbation witness', () => {
    const py = pyRenderBands(PY_CONFIG);
    expect(py).toEqual(RENDER_BAND_DEFAULTS.map((b) => ({ zoom_min: b.zoom_min, zoom_max: b.zoom_max, agg: b.agg, cell_px: b.cell_px })));
    const perturbed = py.map((r, i) => (i === 0 ? { ...r, agg: r.agg + 4 } : r));
    mustFail(assertPyMirror('RENDER_BAND_DEFAULTS', perturbed, py), 'RENDER_BAND_DEFAULTS');
  });

  it('FOOTPRINT_SNAP_FACTOR — TS mirror equals app/tier_contract.py, with a one-sided perturbation witness', () => {
    const py = pyInt(PY_TIER, 'FOOTPRINT_SNAP_FACTOR');
    expect(FOOTPRINT_SNAP_FACTOR).toBe(py);
    mustFail(assertPyMirror('FOOTPRINT_SNAP_FACTOR', FOOTPRINT_SNAP_FACTOR + 1, py), 'FOOTPRINT_SNAP_FACTOR');
  });

  it('EDGE_TOL_PX — TS mirror equals app/tier_contract.py, with a one-sided perturbation witness', () => {
    const py = pyFloat(PY_TIER, 'EDGE_TOL_PX');
    expect(EDGE_TOL_PX).toBe(py);
    mustFail(assertPyMirror('EDGE_TOL_PX', EDGE_TOL_PX * 10, py), 'EDGE_TOL_PX');
  });

  // The server's mirror of the one device pixel is covered by the same arm: the client's
  // `SUB_PIXEL_PITCH_DEVICE_PX` (which the threshold MAX, the forced factor and the PDF note all
  // read) and the server's admission floor must be the same number, or the map would draw what
  // the route refuses. The witness perturbs one side only.
  it('SUB_PIXEL_PITCH_DEVICE_PX — TS declaration equals app/tier_contract.py, with a one-sided perturbation witness', () => {
    const py = pyFloat(PY_TIER, 'SUB_PIXEL_PITCH_DEVICE_PX');
    expect(SUB_PIXEL_PITCH_DEVICE_PX).toBe(py);
    mustFail(assertPyMirror('SUB_PIXEL_PITCH_DEVICE_PX', SUB_PIXEL_PITCH_DEVICE_PX + 1, py), 'SUB_PIXEL_PITCH_DEVICE_PX');
  });

  it('VIZGRID_CHUNK — TS mirror equals app/core/vizgrid.py, with a one-sided perturbation witness', () => {
    const py = pyInt(PY_VIZGRID, 'CHUNK');
    expect(VIZGRID_CHUNK).toBe(py);
    mustFail(assertPyMirror('VIZGRID_CHUNK', VIZGRID_CHUNK + 1, py), 'VIZGRID_CHUNK');
  });
});

describe('TS per-layer census arm: exactly ONE PROJECTION_M_PER_PX_Z0_DEFAULT declaration in web/src', () => {
  it('exactly one declaration in web/src (non-test), with positive and negative controls in the same invocation', () => {
    // Population: web/src, EXCLUDING test files (mirrors and tests reference the symbol).
    const files = listRepoFiles(REPO_ROOT, 'web/src');
    let declarations = 0;
    const hits: string[] = [];
    for (const f of files) {
      if (f.endsWith('.test.ts') || f.endsWith('.test.tsx') || f.includes('.test-d.ts')) continue;
      const src = readFileSync(resolve(REPO_ROOT, f), 'utf-8');
      // A DECLARATION is `export const PROJECTION_M_PER_PX_Z0_DEFAULT = ...` — an import
      // or read reference is `PROJECTION_M_PER_PX_Z0_DEFAULT` without the `export const`.
      for (const line of src.split('\n')) {
        if (/^export const PROJECTION_M_PER_PX_Z0_DEFAULT\s*=/.test(line.trim())) {
          declarations++;
          hits.push(f);
        }
      }
    }
    expect(declarations, `exactly one TS declaration, got ${declarations} in ${hits.join(', ')}`).toBe(1);
    expect(hits[0]).toBe('web/src/lib/renderBands.ts');

    // POSITIVE CONTROL (same invocation, same population): a token known to be present
    // must match — the renderer's projection primitive lives in web/src.
    const pc = filesContaining(REPO_ROOT, 'web/src', 'cellDeviceFootprintPx');
    expect(pc.length).toBeGreaterThan(0);
    // NEGATIVE CONTROL: a token that must never appear (git grep exits rc=1 on no
    // match — that IS the expected outcome, so swallow it and assert zero lines). The
    // literal is assembled so the sweep target never appears in this file's source.
    const neg = 'ZZZ_MUST_BE_' + 'ZERO';
    expect(filesContaining(REPO_ROOT, 'web/src', neg)).toEqual([]);
  }, 30000);
});

describe('the DISPLAY partition (7 rows) vs the ENABLED ladder default (4 factors), and the collapse rule', () => {
  const LADDER = pyLadderDefault(PY_CONFIG);
  const RULED = [1, 8, 16, 125, 960, 7500, 60000];

  it('the agg column of RENDER_BAND_DEFAULTS equals the FULL set (the display partition is unchanged)', () => {
    const aggCol = RENDER_BAND_DEFAULTS.map((b) => b.agg);
    expect(aggCol).toEqual(RULED);
  });

  it('negative control: mutating ONE agg by ONE element must go RED', () => {
    const aggCol = RENDER_BAND_DEFAULTS.map((b) => b.agg);
    const mutated = RULED.map((v, i) => (i === 0 ? v + 4 : v));
    expect(aggCol).not.toEqual(mutated);
  });

  it('the PY ladder default is the four finest factors, and the TS mirror equals it', () => {
    expect(LADDER).toEqual([1, 8, 16, 125]);
    expect([...TIER_FACTOR_LADDER_DEFAULT]).toEqual(LADDER);
  });

  it('negative control: the ladder default is a strict subset of the full set (the three large are opt-in)', () => {
    expect(RULED.length).toBe(7);
    expect(LADDER.length).toBe(4);
    const ladderSet = new Set(LADDER);
    const optIn = RULED.filter((f) => !ladderSet.has(f));
    expect(optIn).toEqual([960, 7500, 60000]);
  });

  it('the display partition has seven rows, one per factor (as a COMPARISON not two literals)', () => {
    expect(RENDER_BAND_DEFAULTS.length).toBe(RULED.length);
    expect(RENDER_BAND_DEFAULTS.length).toBe(7);
  });

  it('COLLAPSE RULE: a band whose tier is not enabled resolves to the COARSEST ENABLED tier', () => {
    const enabled = [...TIER_FACTOR_LADDER_DEFAULT];
    expect(coarsestEnabledTier(enabled)).toBe(125);
    const z08 = RENDER_BAND_DEFAULTS.find((b) => b.agg === 960);
    const z35 = RENDER_BAND_DEFAULTS.find((b) => b.agg === 7500);
    const z02 = RENDER_BAND_DEFAULTS.find((b) => b.agg === 60000);
    expect(z08 && effectiveAggForBand(z08, enabled)).toBe(125);
    expect(z35 && effectiveAggForBand(z35, enabled)).toBe(125);
    expect(z02 && effectiveAggForBand(z02, enabled)).toBe(125);
    // an ENABLED band renders at its own agg, unchanged
    const z9 = RENDER_BAND_DEFAULTS.find((b) => b.agg === 125);
    expect(z9 && effectiveAggForBand(z9, enabled)).toBe(125);
  });

  it('server-derived collapse: disabled flags from /api/meta drive the collapse', () => {
    // Simulate the /api/meta band table with the per-band disabled flag the server sets
    // for opt-in coarse tiers under the default ladder [1,8,16,125].
    const withDisabled = RENDER_BAND_DEFAULTS.map((b) => ({
      ...b,
      disabled: b.agg > 125,
    }));
    const enabled = enabledAggs(withDisabled);
    expect(enabled).toEqual([1, 8, 16, 125]);
    const z08 = withDisabled.find((b) => b.agg === 960)!;
    const z35 = withDisabled.find((b) => b.agg === 7500)!;
    const z02 = withDisabled.find((b) => b.agg === 60000)!;
    const z9 = withDisabled.find((b) => b.agg === 125)!;
    const z13 = withDisabled.find((b) => b.agg === 8)!;
    // disabled bands collapse to the coarsest ENABLED tier, derived from the server
    expect(effectiveAggForBand(z08, enabled)).toBe(125);
    expect(effectiveAggForBand(z35, enabled)).toBe(125);
    expect(effectiveAggForBand(z02, enabled)).toBe(125);
    // enabled bands render at their own agg
    expect(effectiveAggForBand(z9, enabled)).toBe(125);
    expect(effectiveAggForBand(z13, enabled)).toBe(8);
  });
});
