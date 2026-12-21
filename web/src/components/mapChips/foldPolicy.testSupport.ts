// SPDX-License-Identifier: Apache-2.0
//
// Fold eligibility for map chips. Test support: nothing in the app imports it; its tests and the browser sweep do.
//
// This module enforces nothing. It declares which elements must never fold into a sheet and
// cites why. It is data not consumed by rendering, so an assertion made against it proves
// something about the declaration and nothing about the DOM. The browser sweep in
// AnalysisLayersToggleChip.layout.browser.test.tsx is the only enforcement.
//
// Deferrals are declared; justification is derived.
// A chip absent from DEFERRALS is not justified by declaration; it is undeclared, and the
// predicate reads the source to see whether that is allowed. Deriving the verdict rather than
// declaring it keeps the policy correct when the source changes: a declared `status: JUSTIFIED`
// string would keep reading JUSTIFIED after the source made it false.

import { MAP_CHIP_ORDER } from './mapChipOrder';
import type { SheetId } from './types';

/**
 * (A) NEVER_FOLD: elements whose folding destroys the workflow or the disclosure.
 * Each carries a rationale. Keyed by a stable DOM selector, because the browser sweep is the
 * enforcement and a selector is what it can look for.
 */
export interface NeverFoldEntry {
  readonly what: string;
  /**
   * `null` means there is no grounded selector yet; it does not mean the element is unprotected.
   * The browser sweep skips null entries and asserts a count of them, so a gap is named rather
   * than silently swept. A selector that matches nothing would keep the sweep green forever while
   * protecting nothing, so none is invented.
   */
  readonly selector: string | null;
  readonly groundedAt: string;
  /**
   * 'always': rendered whenever the map is mounted, so the sweep may demand it at every width.
   * 'state-conditional': rendered only in a data state the default fixture does not create (the
   * banner needs a downsampled composite; the imagery prompt needs a temporal basemap with no
   * period).
   *
   * "Absent" and "not folded" are different facts. With this field, an 'always' element that is
   * missing fails, and a 'state-conditional' one that is absent is reported absent by name and
   * swept only where the fixture actually mounts it.
   */
  readonly presence: 'always' | 'state-conditional';
  readonly reason: string;
}

export const NEVER_FOLD: readonly NeverFoldEntry[] = [
  {
    what: 'analysis-layers toggle chip',
    // The element, not the zone. A zone-scoped selector would match nothing once the chip is
    // relocated into a sheet, so "folded into a sheet" and "absent entirely" would look the
    // same. The element selector answers presence, and the `closest('.sheet-host')` limb of the
    // sweep answers not-folded.
    selector: '.zarr-master-chip',
    groundedAt: 'AnalysisLayersToggleChip.tsx — className="zarr-master-chip"',
    presence: 'always',
    reason: 'comparison control; rapid on/off is the PRIMARY workflow',
  },
  {
    what: 'cell-detail chip',
    // The element, not the zone, for the same reason as above: a zone-scoped selector makes
    // "folded into a sheet" and "absent entirely" indistinguishable.
    selector: '.cell-detail-chip',
    // No line number, on purpose: a line number cannot be checked without opening the file and
    // goes stale as the file changes. The quoted text can be checked on sight and is what a
    // content-resolving test can assert.
    groundedAt: 'CellDetailChip.tsx — className="cell-detail-chip"',
    // The chip renders wherever the surface renders the analysis grid, and both such surfaces mount it
    // unconditionally, so the sweep may demand it at every width.
    presence: 'always',
    reason:
      'the only always-visible statement of the ACHIEVED cell factor — folding it leaves the user unable to see '
      + 'what detail they are actually looking at, or to change it',
  },
  {
    what: 'Overview / coarseness banner',
    // The attribute, not the class: the code treats data-coarse-tier-disclosure as a stable
    // marker, which outlives a class name that styling may move.
    selector: '[data-coarse-tier-disclosure="true"]',
    groundedAt: 'MapLayers.tsx — data-coarse-tier-disclosure="true" on the role="status" banner',
    // Rendered only when the composite is downsampled; the default grid fixture is not.
    presence: 'state-conditional',
    reason:
      'data-integrity disclosure — "A DISCLOSURE THE USER MUST OPEN A SHEET TO SEE IS NOT A DISCLOSURE"',
  },
  {
    what: 'no-period imagery prompt',
    selector: '.map-imagery-prompt',
    groundedAt: 'ImageryPeriodPrompt.tsx — className="map-imagery-prompt"',
    // Rendered only for a temporal basemap with no period picked, and hidden while the Basemap & comparison sheet is open.
    presence: 'state-conditional',
    reason: 'disclosure — a temporal basemap with no period draws no imagery, and nothing else on the map says why',
  },
  {
    what: 'refusal message',
    // Not grounded: no matching element was found in the tree, and a selector is not invented
    // for it because an invented selector is a check that cannot fail. The row stays because the
    // declaration records that the refusal message is never-fold and why. The sweep reports it
    // as unswept by name.
    selector: null,
    groundedAt: 'NOT GROUNDED — element not located in the tree at the time of writing',
    presence: 'state-conditional',
    reason: 'disclosure, on-surface and ungated',
  },
] as const;

/**
 * (B) DEFERRALS: sparse. Only chips that are unjustified but excused, each with a named trigger.
 * A deferral without a trigger is not a valid state; the predicate rejects it.
 */
export interface DeferralEntry {
  readonly trigger: string;
}

export const DEFERRALS: Readonly<Partial<Record<SheetId, DeferralEntry>>> = {
  // Empty: every chip's sheet arm currently renders content, so `justified()` derives true from
  // the source. Add a row only for a chip whose arm is an unconditional note, with a trigger
  // naming the change that will give it content, and remove the row when that trigger fires. A
  // deferral kept after its trigger fired excuses a state that no longer exists.
} as const;

/**
 * The derived predicate: static, never runtime.
 *
 * A chip is justified iff its `activeSheet` arm in the supplied source is not unconditionally a
 * `sheet-host__note`.
 *
 * Static matters because of the `time` chip: its arm renders MapTimeFilterBar unless
 * `preflight?.state === 'beyond'`, in which case it renders the note. A runtime predicate would
 * fold the time chip whenever the AOI is `beyond`, so a high-frequency control would vanish and
 * return as the user pans.
 *
 * The source is an argument, not a read, so tests can run negative controls against synthetic
 * source strings in the same tree that ships the module.
 */
export function parseSheetArms(sourceText: string): Map<SheetId, string> {
  const arms = new Map<SheetId, string>();
  // Each arm opens with `activeSheet === '<id>' ? (` and runs to the next `) : activeSheet ===`
  // or to the trailing `) : (` default arm.
  const opener = /^([ 	]*)\{?\)? ?:? ?activeSheet === '([a-z]+)' \? \($/gm;
  // `at` is where the next arm's opener begins; `from` is where this arm's body begins. Slicing
  // to the next `at` rather than the next `from` keeps the next opener out of this body. That
  // opener contains `? (`, so including it would make every body look like it held an inner
  // conditional and every chip derive justified.
  const starts: Array<{ id: string; at: number; from: number; indent: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = opener.exec(sourceText)) !== null) {
    starts.push({ id: m[2], at: m.index, from: m.index + m[0].length, indent: m[1] });
  }
  for (let i = 0; i < starts.length; i += 1) {
    // The last arm has no successor to bound it. Running it to end-of-file would include the rest
    // of the module, including other `? (`, so `status` would derive justified while its arm is
    // an unconditional note. The last arm is bounded by the chain's terminator: the default arm
    // `) : (` at the openers' own indent. The indent distinguishes it from the `time` arm's inner
    // ternary else, which sits deeper.
    let end: number;
    if (i + 1 < starts.length) {
      end = starts[i + 1].at;
    } else {
      // A plain string, not a regex: every character of the marker `) : (` is a regex
      // metacharacter, and a literal search avoids an escaping layer.
      const marker = '\n' + starts[i].indent + ') : (';
      const rest = sourceText.slice(starts[i].from);
      const hit = rest.indexOf(marker);
      end = hit >= 0 ? starts[i].from + hit : sourceText.length;
    }
    const body = sourceText.slice(starts[i].from, end);
    if ((MAP_CHIP_ORDER as readonly string[]).includes(starts[i].id)) {
      arms.set(starts[i].id as SheetId, body);
    }
  }
  return arms;
}

/**
 * `justified(chip, sourceText)`: a pure function of the parsed sheet arm.
 *
 * Returns false when the arm is unconditionally a `sheet-host__note`. An arm that renders a note
 * only inside a conditional (the `time` shape) is justified: the body binding is substantive.
 *
 * Throws when the chip has no arm at all. A chip whose arm the parser cannot find must not
 * quietly derive `false`, which would report a parser failure as a policy finding.
 */
/**
 * An arm's commentary is not what it renders. One stripper, shared by both predicates; a second
 * copy would be a duplicate oracle that could silently disagree with the first.
 */
function stripComments(body: string): string {
  return body
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, ' ') // {/* JSX comments */}
    .replace(/\/\*[\s\S]*?\*\//g, ' ') //     /* block comments */
    .replace(/\/\/[^\n]*/g, ' '); //          // line comments
}

export function justified(chip: SheetId, sourceText: string): boolean {
  const arms = parseSheetArms(sourceText);
  const body = arms.get(chip);
  if (body === undefined) {
    throw new Error(
      `foldPolicy: no activeSheet arm found for chip '${chip}'. This is a PARSER failure, not a ` +
        `policy verdict — deriving false here would report a broken instrument as an unjustified chip.`,
    );
  }
  // Ask whether the arm renders anything that is not a note. Testing for a `? (` would be a
  // proxy: it would derive justified for an inner ternary that renders a note in both branches,
  // and for an arm whose only `? (` sits inside a comment. Comments are stripped first, because
  // an arm's commentary is not what it renders.
  const code = stripComments(body);

  // Every JSX element the arm opens, note-paragraphs excluded. `<p className="sheet-host__note"`
  // is matched as a unit so a note never counts as substantive content.
  const withoutNotes = code.replace(/<p\s+className="sheet-host__note"[\s\S]*?<\/p>/g, ' ');
  const rendersSomethingElse = /<[A-Za-z][A-Za-z0-9]*[\s/>]/.test(withoutNotes);
  return rendersSomethingElse;
}

export interface PolicyViolation {
  readonly chip: SheetId;
  readonly why: string;
}

/**
 * The rule: `justified(chip) || chip in DEFERRALS` for every member of MAP_CHIP_ORDER.
 * No chip may be unjustified and undeclared: justify, or carry a named trigger, or leave the row.
 */
export function foldPolicyViolations(
  sourceText: string,
  deferrals: Readonly<Partial<Record<SheetId, DeferralEntry>>> = DEFERRALS,
): PolicyViolation[] {
  const out: PolicyViolation[] = [];
  for (const chip of MAP_CHIP_ORDER) {
    // Every chip is covered: justified, or carrying a named trigger.
    const entry = deferrals[chip];
    if (entry !== undefined) {
      // A deferral without a trigger is not a valid state.
      if (!entry.trigger || !entry.trigger.trim()) {
        out.push({ chip, why: `deferred with an EMPTY trigger — a deferral without a trigger is not a state` });
      }
      continue;
    }
    if (!justified(chip, sourceText)) {
      out.push({
        chip,
        why: `UNJUSTIFIED AND UNDECLARED — its activeSheet arm is unconditionally a sheet-host__note and it carries no DEFERRALS entry`,
      });
    }
  }
  return out;
}
