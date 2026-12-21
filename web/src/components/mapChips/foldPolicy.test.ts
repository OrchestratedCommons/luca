// SPDX-License-Identifier: Apache-2.0
//
// Fold policy: every chip's sheet arm in MapView.tsx is either substantive (derived from the source) or listed in
// DEFERRALS, and the declarations are tied back to their source in both directions.
//
// Each check must go red if the wiring is wrong in the most boring way (a stale list, a regex that matches nothing,
// a default). The positive control exists because a source-parsing check is otherwise vacuous: a parser that matches
// nothing derives nothing, and every assertion over an empty set passes.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  DEFERRALS,
  NEVER_FOLD,
  foldPolicyViolations,
  justified,
  parseSheetArms,
} from './foldPolicy.testSupport';
import { MAP_CHIP_ORDER } from './mapChipOrder';
import { ZONES } from './mapChipFixture';
import type { SheetId } from './types';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAPVIEW = path.resolve(HERE, '..', 'MapView.tsx');
const SOURCE = readFileSync(MAPVIEW, 'utf8');

/**
 * A synthetic source in the shape of MapView.tsx's sheet-arm chain. The predicate takes its source as an argument
 * so the red controls can be constructed here.
 */
function syntheticSource(overrides: Partial<Record<SheetId, string>> = {}): string {
  const NOTE = `<p className="sheet-host__note">{t('sheet.notPopulated')}</p>`;
  const bodies: Record<SheetId, string> = {
    config: NOTE,
    style: NOTE,
    basemap: `<BasemapSelector options={o} />`,
    time: `preflight?.state !== 'beyond' ? (\n  <MapTimeFilterBar />\n) : (\n  ${NOTE}\n)`,
    layers: NOTE,
    // The Datasets sheet's body is the real sheet body in MapView.tsx (a portal node, so it is substantive).
    datasets: `<div ref={setKeySheetNode} className="sheet-host__portal" data-sheet-portal="datasets" />`,
    // The Clear chip's arm renders the panel component, so it is substantive like `datasets`.
    clear: `<MapClearPanel clear={vizClear} testId="mapview-vizgrid" />`,
    ...overrides,
  };
  return MAP_CHIP_ORDER.map((c) => `) : activeSheet === '${c}' ? (\n  ${bodies[c]}\n`).join('');
}

describe('no chip is unjustified and undeclared', () => {
  it('POSITIVE CONTROL: the parser finds exactly 5 arms in the REAL MapView.tsx and derives at least one true and one false', () => {
    const arms = parseSheetArms(SOURCE);
    // Without this, a regex that matched nothing would make every green below meaningless.
    expect(arms.size, `the parser must find all ${MAP_CHIP_ORDER.length} sheet arms in the real MapView.tsx; found ${arms.size}`)
      .toBe(MAP_CHIP_ORDER.length);
    const derived = MAP_CHIP_ORDER.map((c) => justified(c, SOURCE));
    expect(derived.some((d) => d === true), 'at least one chip must derive JUSTIFIED, else the predicate is stuck false').toBe(true);
    // Every real arm renders content, so the real tree cannot show that the predicate is not stuck true. The
    // discrimination uses a source of the same shape in which an arm IS an unconditional note.
    expect(justified('layers', syntheticSource()), 'a note-only arm must derive UNJUSTIFIED, else the predicate is stuck true').toBe(false);
    // eslint-disable-next-line no-console
    console.log('[F6 AC-F6.1] derived census at HEAD:',
      Object.fromEntries(MAP_CHIP_ORDER.map((c) => [c, justified(c, SOURCE)])));
  });

  it('the rule holds against the REAL MapView.tsx: justified(chip) || chip in DEFERRALS, for every member of MAP_CHIP_ORDER', () => {
    const violations = foldPolicyViolations(SOURCE);
    expect(violations, `chips unjustified and undeclared: ${JSON.stringify(violations)}`).toEqual([]);
  });

  // The "chip absent from DEFERRALS" control runs against synthetic source. The real tree derives each chip's
  // verdict from its arm, so a declared verdict cannot silently go stale: when an arm changes from a note to a
  // live panel (or back), the derivation flips and this file goes red.

  it('RED (synthetic): an arm rewritten to an unconditional note, chip ABSENT from DEFERRALS, FAILS and names that chip', () => {
    const src = syntheticSource({ basemap: `<p className="sheet-host__note">{t('sheet.notPopulated')}</p>` });
    const violations = foldPolicyViolations(src, DEFERRALS);
    expect(violations.map((v) => v.chip)).toContain('basemap');
  });

  it('GREEN: the SAME synthetic arm with the chip PRESENT in DEFERRALS with a non-empty trigger PASSES — so the RED case failed for the right reason', () => {
    const src = syntheticSource({ basemap: `<p className="sheet-host__note">{t('sheet.notPopulated')}</p>` });
    const withBasemap = { ...DEFERRALS, basemap: { trigger: 'a named future move' } };
    const violations = foldPolicyViolations(src, withBasemap);
    expect(violations.map((v) => v.chip)).not.toContain('basemap');
  });

  it('RED: a DEFERRALS entry whose trigger is EMPTY FAILS — a deferral without a trigger is not a state', () => {
    const src = syntheticSource();
    const emptyTrigger = { ...DEFERRALS, config: { trigger: '   ' } };
    const violations = foldPolicyViolations(src, emptyTrigger);
    expect(violations.map((v) => v.chip)).toContain('config');
    expect(violations.find((v) => v.chip === 'config')?.why).toMatch(/EMPTY trigger/);
  });

  it('a chip with NO arm at all THROWS rather than deriving false — a parser failure must not be reported as a policy verdict', () => {
    expect(() => justified('layers', '/* no arms here */')).toThrow(/PARSER failure/);
  });

  // Controls for the predicate. A check for "does this arm contain a `? (`" is a proxy for the question, not the
  // question: both inputs below are unconditional notes wearing a conditional's punctuation.
  it('an inner ternary that renders a NOTE IN BOTH BRANCHES derives UNJUSTIFIED — a conditional between two notes is still just a note', () => {
    const NOTE = `<p className="sheet-host__note">{t('sheet.notPopulated')}</p>`;
    const src = syntheticSource({ basemap: `someFlag ? (\n  ${NOTE}\n) : (\n  ${NOTE}\n)` });
    expect(justified('basemap', src)).toBe(false);
    expect(foldPolicyViolations(src, DEFERRALS).map((v) => v.chip)).toContain('basemap');
  });

  it("a `? (` that appears only inside a COMMENT does not make an unconditional note justified", () => {
    const src = syntheticSource({
      basemap: `{/* a comment mentioning cond ? ( x ) : ( y ) */}\n<p className="sheet-host__note">{t('sheet.notPopulated')}</p>`,
    });
    expect(justified('basemap', src)).toBe(false);
  });

  it('an arm that renders a real component alongside a note still derives JUSTIFIED', () => {
    const src = syntheticSource({
      basemap: `cond ? (\n  <BasemapSelector />\n) : (\n  <p className="sheet-host__note">{t('sheet.notPopulated')}</p>\n)`,
    });
    expect(justified('basemap', src)).toBe(true);
  });
});

describe('the static/runtime distinction holds', () => {
  it("justified('time') derives TRUE against the real source even though its arm renders a note when preflight is 'beyond'", () => {
    expect(justified('time', SOURCE)).toBe(true);
  });

  // Negative control: without this arm a "simplification" to runtime evaluation passes the justification checks and makes the
  // time chip flicker, so the control vanishes and returns as the user pans.
  it('NEGATIVE CONTROL: a RUNTIME-style predicate (what the sheet shows when beyond) derives FALSE for time — which is the regression this AC forbids', () => {
    const arms = parseSheetArms(SOURCE);
    const timeArm = arms.get('time')!;
    // Simulate evaluating the arm with preflight.state === 'beyond': take only the else-branch.
    const elseBranch = timeArm.slice(timeArm.lastIndexOf(') : ('));
    const runtimeJustified = !/className="sheet-host__note"/.test(elseBranch);
    expect(runtimeJustified, 'a runtime predicate MUST derive false here; if this ever derives true the control has stopped discriminating').toBe(false);
    expect(justified('time', SOURCE), 'the STATIC predicate must disagree with the runtime one — that disagreement IS the AC').toBe(true);
  });
});

describe('the declarations are tied back to their source, both ways', () => {
  it('every key of DEFERRALS is a member of MAP_CHIP_ORDER — a deferral naming a chip that no longer exists must FAIL', () => {
    for (const key of Object.keys(DEFERRALS)) {
      expect(MAP_CHIP_ORDER as readonly string[], `DEFERRALS names '${key}', which is not a chip`).toContain(key);
    }
  });

  it('NEVER_FOLD is non-empty and every entry carries a reason and an explicit grounding note', () => {
    expect(NEVER_FOLD.length).toBeGreaterThan(0);
    for (const e of NEVER_FOLD) {
      expect(e.reason, `${e.what} needs a reason`).toBeTruthy();
      // groundedAt is required even when selector is null: that is the row where a reader most needs to know
      // the selector is absent on purpose.
      expect(e.groundedAt, `${e.what} must say where its selector is grounded, or that it is not`).toBeTruthy();
    }
  });

  it('DECLARED-vs-SWEPT is stated, not implied: the ungrounded NEVER_FOLD rows are named', () => {
    const ungrounded = NEVER_FOLD.filter((e) => e.selector === null);
    const swept = NEVER_FOLD.filter((e) => e.selector !== null);
    expect(swept.length, 'at least one NEVER_FOLD row must be sweepable, else the browser lane enforces nothing').toBeGreaterThan(0);
    // eslint-disable-next-line no-console
    console.log(`[fold policy] NEVER_FOLD DENOMINATOR: ${NEVER_FOLD.length} declared, ${swept.length} swept, ` +
      `${ungrounded.length} UNSWEPT: ${JSON.stringify(ungrounded.map((e) => e.what))}`);
    // A row whose selector is null must SAY it is ungrounded, so the gap cannot read as a normal row.
    for (const e of ungrounded) {
      expect(e.groundedAt).toMatch(/NOT GROUNDED/);
    }
  });

  it("mapChipFixture's ZONES covers exactly MAP_CHIP_ORDER — a second hand-written population of the same set", () => {
    const inZones = Object.values(ZONES).flat().sort();
    expect(inZones).toEqual([...MAP_CHIP_ORDER].sort());
  });
});
