// SPDX-License-Identifier: Apache-2.0
//
// The two languages carry one grid wire shape, and this test keeps them joined, plus one
// coherence contract: the languages must agree not just on the set of names but on which
// combinations are legal. A drift between the languages leaves a client branching on a
// member the server will never send: no error, no warning, a branch that is simply dead.
// This extends the existing parity idiom (renderBandsConfig.parity.test.ts) and reuses
// its positive-control rigour: each parser must be shown to find a known member, so a
// parser that silently matches nothing (and compares two empty sets as equal) cannot pass.
//
// The coherence check is not another membership check: it reads the discriminated
// GridCellsResponse union on the TS side and Python's SERVED/NON_SERVED partition on the
// Python side, and asserts the two sides agree on which states may carry aggregation values.
// A `within` payload with null aggs is rejected by Python (see
// tests/api/test_grid_wire_schema.py::test_rejects_within_with_both_aggs_null), so the TS type
// follows Python's verdict, never the other way round.
//
// It is a .ts (no JSX) so the parity lane never drags in a .tsx parse path.

import { readFileSync } from 'node:fs';
import { readPyModule } from '../test/pyModule';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const WEB_ROOT = process.cwd();
const REPO_ROOT = resolve(WEB_ROOT, '..');

/** Pull the comma-separated quoted members from a `Literal[...]`/union block. */
function membersOf(block: string): string[] {
  const out: string[] = [];
  // Matches `'name'` (TS) or `"name"` (PY) tokens anywhere in the extracted block.
  const re = /(["'])([^"']+)\1/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(block)) !== null) out.push(m[2]);
  return out;
}

/** Extract the `state: Literal[...]` members of GridCellsResponse in schemas.py. */
function pythonGridState(): string[] {
  const src = readPyModule(REPO_ROOT, 'app/api/schemas.py');
  const gridClass = src.slice(src.indexOf('class GridCellsResponse'));
  // The first `state: Literal[` inside the class is the response's state carrier.
  const start = gridClass.indexOf('state: Literal[');
  const end = gridClass.indexOf(']', start);
  return membersOf(gridClass.slice(start + 'state: Literal['.length, end));
}

/** Extract the members of the `UnservableReason = Literal[...]` in schemas.py. */
function pythonUnservableReason(): string[] {
  const src = readPyModule(REPO_ROOT, 'app/api/schemas.py');
  const start = src.indexOf('UnservableReason = Literal[');
  const end = src.indexOf(']', start);
  return membersOf(src.slice(start + 'UnservableReason = Literal['.length, end));
}

/** Extract the members of the `BindingTerm = Literal[...]` in schemas.py. */
function pythonBindingTerm(): string[] {
  const src = readPyModule(REPO_ROOT, 'app/api/schemas.py');
  const start = src.indexOf('BindingTerm = Literal[');
  const end = src.indexOf(']', start);
  return membersOf(src.slice(start + 'BindingTerm = Literal['.length, end));
}

/** Extract the four wire fields declared in the GridCellsResponse class. */
function pythonGridWireFields(): string[] {
  const src = readPyModule(REPO_ROOT, 'app/api/schemas.py');
  const gridClass = src.slice(src.indexOf('class GridCellsResponse'));
  return ['render_budget_bytes', 'binding_term', 'binding_cells', 'est_render_cells'].filter(
    (f) => new RegExp(`^\\s*${f}\\s*:`, 'm').test(gridClass),
  );
}

/** Extract the members of `SERVED_GRID_STATES = (...)` in schemas.py. */
function pythonServedStates(): string[] {
  const src = readPyModule(REPO_ROOT, 'app/api/schemas.py');
  const start = src.indexOf('SERVED_GRID_STATES = (');
  const end = src.indexOf(')', start);
  return membersOf(src.slice(start + 'SERVED_GRID_STATES = ('.length, end));
}

/** Extract the members of `NON_SERVED_GRID_STATES = (...)` in schemas.py. */
function pythonNonServedStates(): string[] {
  const src = readPyModule(REPO_ROOT, 'app/api/schemas.py');
  const start = src.indexOf('NON_SERVED_GRID_STATES = (');
  const end = src.indexOf(')', start);
  return membersOf(src.slice(start + 'NON_SERVED_GRID_STATES = ('.length, end));
}

/** Extract the `GridState` union members from results.ts. */
function tsGridState(): string[] {
  const src = readFileSync(resolve(WEB_ROOT, 'src/types/results.ts'), 'utf-8');
  const decl = src.slice(src.indexOf('export type GridState ='));
  const end = decl.indexOf(';');
  return membersOf(decl.slice(0, end));
}

/** Extract the `UnservableReason` union members from results.ts (multi-line union). */
function tsUnservableReason(): string[] {
  const src = readFileSync(resolve(WEB_ROOT, 'src/types/results.ts'), 'utf-8');
  const decl = src.slice(src.indexOf('export type UnservableReason ='));
  const end = decl.indexOf(';');
  return membersOf(decl.slice(0, end));
}

/** Extract the `BindingTerm` union members from results.ts. */
function tsBindingTerm(): string[] {
  const src = readFileSync(resolve(WEB_ROOT, 'src/types/results.ts'), 'utf-8');
  const decl = src.slice(src.indexOf('export type BindingTerm ='));
  const end = decl.indexOf(';');
  return membersOf(decl.slice(0, end));
}

interface TsGridArm {
  /** The `state:` members this arm declares (inline literal union). */
  states: string[];
  /** The declared `requested_agg` field type token, e.g. `number`, `null`, `number | null`. */
  requestedAgg: string;
  /** The declared `served_agg` field type token. */
  servedAgg: string;
}

/**
 * Parse the TS `GridCellsResponse` discriminated union into its arms. Returns an empty
 * array when the alias is absent (a plain-interface shape), which makes every
 * coherence assertion below fail.
 */
function tsGridArms(): TsGridArm[] {
  const src = readFileSync(resolve(WEB_ROOT, 'src/types/results.ts'), 'utf-8');
  const alias = src.match(/export\s+type\s+GridCellsResponse\s*=\s*([^;]+)/);
  if (!alias) return [];
  const rhs = alias[1];
  const names = Array.from(
    new Set(
      [...rhs.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\b/g)]
        .map((m) => m[1])
        .filter((n) => n !== 'GridCellsResponse'),
    ),
  );
  const arms: TsGridArm[] = [];
  for (const name of names) {
    const marker = `export interface ${name}`;
    const start = src.indexOf(marker);
    if (start < 0) continue;
    const brace = src.indexOf('{', start);
    let depth = 0;
    let end = -1;
    for (let i = brace; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    const body = src.slice(brace + 1, end);
    const stateField = body.match(/state:[\s]*([^;\n]+)/);
    const requestedAgg = body.match(/requested_agg:\s*([^;\n]+)/);
    const servedAgg = body.match(/served_agg:\s*([^;\n]+)/);
    arms.push({
      states: stateField ? membersOf(stateField[1]) : [],
      requestedAgg: (requestedAgg?.[1] ?? '').trim(),
      servedAgg: (servedAgg?.[1] ?? '').trim(),
    });
  }
  return arms;
}

/** The states whose union arm declares `requested_agg` of the given type token. */
function tsStatesWithAggType(aggType: string): string[] {
  return tsGridArms()
    .filter((a) => a.requestedAgg === aggType)
    .flatMap((a) => a.states);
}

/** The arm (if any) that declares the given state. */
function tsArmFor(state: string): TsGridArm | undefined {
  return tsGridArms().find((a) => a.states.includes(state));
}

describe('the wire vocabulary is one shape in both languages', () => {
  it('the positive controls: each parser demonstrably finds a known member', () => {
    expect(pythonGridState()).toContain('within');
    expect(pythonGridState()).toContain('unservable');
    expect(tsGridState()).toContain('within');
    expect(tsGridState()).toContain('unservable');
    expect(pythonUnservableReason()).toContain('budget_exceeded');
    expect(pythonUnservableReason()).toContain('zoom_out_of_domain');
    expect(tsUnservableReason()).toContain('budget_exceeded');
    expect(tsUnservableReason()).toContain('zoom_out_of_domain');
    // The coherence parsers must demonstrably find a known member too.
    expect(pythonServedStates()).toContain('within');
    expect(pythonNonServedStates()).toContain('computing');
  });

  it('GridState PY↔TS is SET-EQUAL (the GridCellsResponse state carrier)', () => {
    expect(new Set(tsGridState())).toEqual(new Set(pythonGridState()));
    expect(new Set(pythonGridState())).toEqual(new Set(tsGridState()));
    // The refusal member exists on BOTH sides — removing it from either must go red.
    expect(pythonGridState()).toContain('unservable');
    expect(tsGridState()).toContain('unservable');
  });

  it('UnservableReason PY↔TS is SET-EQUAL', () => {
    expect(new Set(tsUnservableReason())).toEqual(new Set(pythonUnservableReason()));
    expect(new Set(pythonUnservableReason())).toEqual(new Set(tsUnservableReason()));
    // A member that exists in only one language must go red.
    expect(pythonUnservableReason()).toContain('zoom_out_of_domain');
    expect(tsUnservableReason()).toContain('zoom_out_of_domain');
  });

  it('BindingTerm PY↔TS is SET-EQUAL and pinned at FOUR, beside UnservableReason at EIGHT', () => {
    // The two vocabularies are pinned independently: UnservableReason stays at exactly
    // eight while binding_term is exactly four; neither drifts into the other.
    expect(new Set(tsBindingTerm())).toEqual(new Set(pythonBindingTerm()));
    expect(new Set(pythonBindingTerm())).toEqual(new Set(tsBindingTerm()));
    expect(new Set(pythonBindingTerm())).toEqual(
      new Set(['analysis_working_set', 'native_render', 'max_cells', 'zoom_curve']),
    );
    expect(new Set(tsBindingTerm())).toEqual(
      new Set(['analysis_working_set', 'native_render', 'max_cells', 'zoom_curve']),
    );
    expect(new Set(pythonUnservableReason())).toHaveLength(8);
    expect(new Set(pythonBindingTerm())).toHaveLength(4);
    // The positive controls — each parser demonstrably finds a member.
    expect(pythonBindingTerm()).toContain('zoom_curve');
    expect(tsBindingTerm()).toContain('zoom_curve');
  });

  it('the four wire fields are declared on the PY GridCellsResponse', () => {
    expect(pythonGridWireFields()).toEqual(
      ['render_budget_bytes', 'binding_term', 'binding_cells', 'est_render_cells'],
    );
  });
});

describe('the two languages agree on WHICH combinations are legal', () => {
  it('the served/non-served agg partition agrees, and every state is in an arm', () => {
    // Python declares the partition: served states must carry non-null aggs (V1), all
    // others null aggs (V3). The TS union must mirror it arm-for-arm.
    expect(new Set(tsStatesWithAggType('number'))).toEqual(new Set(pythonServedStates()));
    expect(new Set(tsStatesWithAggType('null'))).toEqual(new Set(pythonNonServedStates()));
    // Completeness: every GridState member is accounted for by exactly one union arm.
    const all = tsGridArms().flatMap((a) => a.states);
    expect(new Set(all)).toEqual(new Set(tsGridState()));
    // served_agg mirrors requested_agg on both the served and the non-served side.
    expect(tsArmFor('within')?.servedAgg).toBe('number');
    expect(tsArmFor('computing')?.servedAgg).toBe('null');
  });

});

// The negative check for `within` with null aggregation fields lives in the compile
// medium, because parsing results.ts as text cannot prove a compile rejection:
// web/test/gridWireNegative/ contains a fixture constructing `state:'within'` with null
// aggregation fields (a payload Python rejects) under strict-null pinned in its own
// tsconfig, and gridWireNegativeFixture.test.ts drives the real compiler and asserts it
// must fail, with a positive control under the same settings. Python's own rejection is
// covered by tests/api/test_grid_wire_schema.py::test_rejects_within_with_both_aggs_null.
