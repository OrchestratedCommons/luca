// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { mapLayersCss, mapViewCss, selectorBlocks } from './MapLayers.css.testSupport';


// The old measured-px bottom-left lane table is replaced by the named-zone contract: each BL
// bottom lane is a CSS custom property (--luc-zone-bl-*) owned once on .map-content in MapView.css. The
// bottom-left overlay lanes are a property, not a set of bare constants. The defect this guards is the
// .map-grid-* toast family sharing the downsampled family's bottom lane (toast at 2.5rem
// == 40px, downsampled at 40px), a lane collision at the same pixel. Assert disjointness
// of the resolved bottom anchors across every zone lane family, not the numbers themselves
// (a test that only pins the new constant re-creates the defect one lane over).
function lengthToPx(value: string): number {
  // Accept an optional fallback inside the var(): the Overview banner
  // reads `var(--luc-zone-bl-downsampled, 40px)`. A pattern requiring a bare
  // `var(--name)` would let a fallback fall through every branch below and throw
  // "bottom is not a plain px/rem length". Resolve to the declared value, not the
  // fallback: the declaration is what applies whenever the token is defined, and it is.
  const resolved = value.trim().replace(/^var\((--[\w-]+)(?:\s*,\s*[^)]+)?\)$/, (_, name) => {
    const m = mapViewCss.match(new RegExp(`${name}\\s*:\\s*([^;]+);`));
    if (!m) throw new Error(`custom property ${name} not found in MapView.css`);
    return m[1].trim();
  });
  // The BL lane tokens are `calc(var(--luc-attribution-height, 0px) +
  // <offset>)`. The named-zone contract keeps the lane geometry: with the measured bar
  // height unset (the fallback 0px, the geometry this helper parses, a bare CSS text
  // with no element), each lane resolves to exactly its declared `<offset>`, so the
  // disjointness the suite guards is preserved. Resolve the calc to (fallback + offset).
  // The five disclosure lanes additionally add
  // `+ var(--luc-zone-bl-panel-shift, 0px)` inside the calc (before its closing `)`),
  // which resolves to 0px when the panel is closed (the fallback, the geometry this
  // helper parses). The regex tolerates that optional in-calc suffix so the
  // disjointness suite keeps guarding the declared offsets.
  const calc = resolved.match(/^calc\(var\(--[\w-]+,\s*([\d.]+)(px|rem)\)\s*\+\s*([\d.]+)(px|rem)(?:\s*\+\s*var\(--luc-zone-bl-panel-shift\s*,\s*0px\))?\)$/);
  if (calc) {
    const toPx = (n: string, unit: string) => unit === 'rem' ? Number(n) * 16 : Number(n);
    return toPx(calc[1], calc[2]) + toPx(calc[3], calc[4]);
  }
  const rem = resolved.match(/^([\d.]+)rem$/);
  if (rem) return Number(rem[1]) * 16;
  const px = resolved.match(/^([\d.]+)px$/);
  if (px) return Number(px[1]);
  throw new Error(`bottom is not a plain px/rem length: "${value}"`);
}

function bottomPx(source: string, selector: string): number {
  const block = selectorBlocks(source, selector).find((b) => /bottom:/i.test(b));
  expect(block, `no block containing a bottom: for ${selector}`).toBeTruthy();
  const match = block!.match(/bottom:\s*([^;]+);/);
  expect(match, `no bottom: declaration in the ${selector} block`).toBeTruthy();
  return lengthToPx(match![1].trim());
}

describe('bottom-left zone lane disjointness (named-zone contract)', () => {
  // Every bottom-left-anchored family named in the lane table. The toast family
  // itself is asserted separately against this whole set.
  const laneTable: Array<[string, string]> = [
    ['MapLayers.css', '.map-layers-empty'],
    ['MapLayers.css', '.map-composite-downsampled'],
    ['MapLayers.css', '.map-composite-downsampled-restore'],
    ['MapView.css', '.basemap-tile-error'],
  ];
  const sourceFor = (file: string) => (file === 'MapLayers.css' ? mapLayersCss : mapViewCss);

  it('every lane-table family resolves to a concrete bottom px', () => {
    for (const [file, selector] of laneTable) {
      expect(Number.isFinite(bottomPx(sourceFor(file), selector))).toBe(true);
    }
  });

  it('the toast family occupies a bottom lane no other lane-table family occupies', () => {
    const toastBottom = bottomPx(mapViewCss, '.map-grid-status');
    const occupied = laneTable.map(([file, selector]) => bottomPx(sourceFor(file), selector));
    for (const other of occupied) {
      expect(toastBottom, `toast lane ${toastBottom}px collides with ${other}px`).not.toBe(other);
    }
  });

  it('the toast family no longer shares the downsampled family lane (the original 40px collision)', () => {
    const toastBottom = bottomPx(mapViewCss, '.map-grid-status');
    const downsampledBottom = bottomPx(mapLayersCss, '.map-composite-downsampled');
    expect(toastBottom).not.toBe(downsampledBottom);
  });
});

// ── The BL lane tokens are the ladder; assert the ladder itself (six lanes) ──
// The suite above enumerates four selectors but never enumerates the lane tokens, so a
// full set of colliding token values would pass it. This block is the oracle that
// checks the tokens themselves.
describe('the BL lane tokens form a strict ascending ladder (LADDER is the denominator)', () => {
  // Declaration order in the file is not stack position; these are listed in stack
  // order, bottom-up. The live-zoom indicator lane no longer exists (the live zoom lives in
  // the BL chip row), so the ladder is the six persistent/transient lanes below.
  const LADDER = [
    '--luc-zone-bl-chip',
    '--luc-zone-bl-downsampled',
    '--luc-zone-bl-toast',
    '--luc-zone-bl-google-error',
    '--luc-zone-bl-tile-error',
    // The no-period imagery prompt, at the top of the ladder so no existing offset moves.
    '--luc-zone-bl-imagery-prompt',
  ] as const;

  // Named exclusion, not a silent one. These two are declared-but-unwired with zero
  // production consumers (laneTokenConsumers.test.ts DEFERRED). They are not lanes in this
  // ladder, and --luc-zone-bl-base deliberately shares the chip offset (see the note in
  // MapView.css). Excluding them by name so the population is a stated fact, not an accident.
  // `--luc-zone-bl-panel-shift` is the panel-displacement variable the
  // shift rule sets under [data-bl-panel-open]; it is not a lane (no element reads it as a
  // bottom offset directly, the lanes read it as an additive operand), so it is excluded
  // here by name.
  // `--luc-zone-bl-block-extra` is a measurement published by MapView (how
  // much taller the BL chip block is than a single chip row, so a wrapped block lifts the
  // lanes). It is not a lane: nothing reads it as a bottom offset, the lanes consume it only
  // through the shift. Excluded by name so the population stays a stated fact.
  // `--luc-zone-bl-block-extra` is deliberately not listed: it is published from JS and never
  // declared in this stylesheet, so naming it here would make the oracle's `phantom` limb fail;
  // that limb exists precisely to catch a name this file claims but the CSS does not declare.
  const NOT_LANES = ['--luc-zone-bl-base', '--luc-zone-bl-palette', '--luc-zone-bl-panel-shift'];

  const offsetOf = (token: string): number => {
    // The base lane (--luc-zone-bl-chip) carries no shift operand; the five disclosure
    // lanes above it add `+ var(--luc-zone-bl-panel-shift, 0px)`. The
    // resolver reads the leading offset (the first `+ Npx`) and is tolerant of the
    // optional shift suffix so it keeps working whether or not a lane displaces.
    const m = new RegExp(
      `${token}:\\s*calc\\(\\s*var\\(--luc-attribution-height\\s*,\\s*0px\\s*\\)\\s*\\+\\s*(-?[\\d.]+)px`
    ).exec(mapViewCss);
    if (!m) throw new Error(`${token} is not declared as calc(var(--luc-attribution-height, 0px) + Npx)`);
    return Number(m[1]);
  };

  it('every lane keeps its attribution-height wrapper in px (the wrapper must not be undone)', () => {
    for (const token of LADDER) {
      expect(Number.isFinite(offsetOf(token)), `${token} must resolve to a finite px offset`).toBe(true);
    }
    // POSITIVE CONTROL: a token that is NOT wrapped must throw, or this resolver proves nothing.
    expect(() => offsetOf('--luc-zone-rail-left')).toThrow();
  });

  // Completeness. The two lists above are a hardcoded population, and a
  // population that is not tied back to the source would let an
  // eighth --luc-zone-bl-* token land in neither list and be checked for neither
  // collision nor ordering, silently. This asserts the lists and the CSS agree both ways.
  it('the shift subtracts EXACTLY the lowest lane offset — the two 56s may never drift apart', () => {
    // The shift places lane 0 one pitch above the panel's measured top:
    //   shift = panelTop + <stack gap> - attributionHeight - <lowest lane offset>
    // That last term must equal the downsampled lane's own declared offset (the lowest disclosure
    // lane), or every displaced
    // lane lands wrong by the difference, silently, because both numbers look plausible alone.
    // A shared token would express this, but the ladder oracle correctly refuses a
    // token it does not list (its "account for every token" clause is a denominator). So the relationship is
    // derived from the CSS instead of named in it: read both numbers, require equality.
    const src = mapViewCss;

    const laneM = src.match(/--luc-zone-bl-downsampled:\s*calc\(var\(--luc-attribution-height,\s*0px\)\s*\+\s*([\d.]+)px/);
    expect(laneM, 'could not read the downsampled lane offset — the oracle must fail, not skip').toBeTruthy();

    const shiftM = src.match(/--luc-zone-bl-panel-shift:\s*calc\([\s\S]*?-\s*var\(--luc-attribution-height,\s*0px\)\s*-\s*([\d.]+)px[\s\S]*?\)/);
    expect(shiftM, 'could not read the shift subtrahend — the oracle must fail, not skip').toBeTruthy();

    expect(Number(shiftM![1]), 'the shift subtrahend must equal the lowest lane offset')
      .toBe(Number(laneM![1]));

    // The fallback shift adds the stack gap, read from the one token the measured stack also reads,
    // so the fallback and the measurement cannot disagree about the spacing.
    const gapUseRe = /--luc-zone-bl-panel-shift:\s*calc\(\s*var\(--luc-zone-bl-panel-top,\s*0px\)\s*\+\s*var\(--luc-bl-stack-gap,\s*([\d.]+)px\)/;
    const gapUseM = src.match(gapUseRe);
    expect(gapUseM, 'the fallback shift must add var(--luc-bl-stack-gap), not a literal pitch').toBeTruthy();
    const gapDecls = [...src.matchAll(/--luc-bl-stack-gap:\s*([\d.]+)px;/g)];
    expect(gapDecls.length, '--luc-bl-stack-gap must be declared exactly once').toBe(1);
    expect(Number(gapDecls[0][1]), 'the RULED stack gap is 8px').toBe(8);
    expect(Number(gapUseM![1]), 'the var() fallback must equal the declared gap').toBe(Number(gapDecls[0][1]));
    // The retired literal form must NOT satisfy the oracle.
    const retired = src.replace(/var\(--luc-zone-bl-panel-top,\s*0px\)\s*\+\s*var\(--luc-bl-stack-gap,\s*[\d.]+px\)/, 'var(--luc-zone-bl-panel-top, 0px) + 48px');
    expect(retired === src, 'red-first setup: the replacement must actually change the source').toBe(false);
    expect(retired.match(gapUseRe), 'red-first: a literal +48px shift must fail the stack-gap oracle').toBeNull();
  });

  it('the ladder plus the named exclusions account for EVERY --luc-zone-bl-* token in the CSS', () => {
    const declared = new Set(
      [...mapViewCss.matchAll(/(--luc-zone-bl-[\w-]+)\s*:/g)].map((m) => m[1])
    );
    const accounted = new Set<string>([...LADDER, ...NOT_LANES]);
    const unaccounted = [...declared].filter((t) => !accounted.has(t));
    const phantom = [...accounted].filter((t) => !declared.has(t));
    expect(unaccounted, `BL token(s) in the CSS that this oracle does not check: ${unaccounted.join(', ')}`).toEqual([]);
    expect(phantom, `token(s) this oracle names but the CSS does not declare: ${phantom.join(', ')}`).toEqual([]);
  });

  // Re-declaration. offsetOf uses exec() and therefore reads only the
  // first declaration; a later override (media query, theme block) at a colliding value would
  // be invisible to every assertion here. A lane must be declared exactly once.
  //
  // This is scoped to the ladder, deliberately: the hazard it names is that `offsetOf` reads only
  // the first declaration, and offsetOf is only ever called on ladder tokens. Applied to NOT_LANES it
  // would forbid something wider than its own justification: a base value with a more-specific
  // override, which is what the CSS cascade is for. `--luc-zone-bl-panel-shift` has exactly that shape
  // (a closed-state base plus the [data-bl-panel-open] override), which for a non-lane is not a hazard.
  // The assertion below pins the cascade shape rather than merely tolerating it: exactly two
  // declarations, and the second one must be the panel-open override. A third, or an unguarded second, still fails.
  it('no LADDER token is declared more than once', () => {
    for (const token of LADDER) {
      const count = [...mapViewCss.matchAll(new RegExp(`${token}\\s*:`, 'g'))].length;
      expect(count, `${token} is declared ${count} times; a re-declaration is invisible to offsetOf`).toBe(1);
    }
    // Non-lane inputs: still exactly once, except the shift, pinned below.
    for (const token of NOT_LANES.filter((t) => t !== '--luc-zone-bl-panel-shift')) {
      const count = [...mapViewCss.matchAll(new RegExp(`${token}\\s*:`, 'g'))].length;
      expect(count, `${token} is declared ${count} times`).toBe(1);
    }
  });

  it('the panel shift has EXACTLY a base and a panel-open override — not a third, not an unguarded second', () => {
    const decls = [...mapViewCss.matchAll(/--luc-zone-bl-panel-shift\s*:/g)];
    expect(decls.length, 'a base (wrapped-block) value and the [data-bl-panel-open] override').toBe(2);
    // The second one must live under the panel-open selector; if the override ever stops being
    // guarded, the open-state geometry would apply while the panel is closed.
    // Anchor to the rule, not to any mention of it: indexOf would match
    // the selector inside a comment that documents the rule, so the check
    // would compare a declaration against a sentence about a declaration and fail on correct CSS.
    // The prose describing a selector contains the
    // selector. Match it at the start of a line, followed by its opening brace.
    const openRule = /^\.map-content\[data-bl-panel-open\]\s*\{/m.exec(mapViewCss);
    expect(openRule, 'the panel-open RULE (not a mention of it) must exist').not.toBeNull();
    const openRuleIdx = openRule!.index;
    expect(decls[1].index!, 'the SECOND declaration must be the panel-open override').toBeGreaterThan(openRuleIdx);
    expect(decls[0].index!, 'the FIRST declaration must be the unguarded base').toBeLessThan(openRuleIdx);
  });

  it('no two lanes share an offset', () => {
    const seen = new Map<number, string>();
    for (const token of LADDER) {
      const px = offsetOf(token);
      const prior = seen.get(px);
      expect(prior, `${token} collides with ${prior} at ${px}px`).toBeUndefined();
      seen.set(px, token);
    }
  });

  it('the lanes ascend in the specified stack order', () => {
    const offsets = LADDER.map(offsetOf);
    for (let i = 1; i < offsets.length; i++) {
      expect(offsets[i], `${LADDER[i]} (${offsets[i]}px) must sit above ${LADDER[i - 1]} (${offsets[i - 1]}px)`)
        .toBeGreaterThan(offsets[i - 1]);
    }
  });

  // Geometry, not just order. `ascend` and `no two share` would both pass on a
  // ladder of 8/9/10/11/12/13/14px, so the pitch would be asserted nowhere and a later
  // "tighten the stack" edit would leave this file green while the surfaces visually overlap.
  // Semantic guard: every gap must be big enough to hold its element. Deliberately a minimum
  // and not the exact pitch, so an individual lane can be re-pitched by measurement
  // without fighting this test.
  const MIN_PITCH_PX = 40;
  it('every adjacent pair of lanes is at least MIN_PITCH_PX apart', () => {
    const offsets = LADDER.map(offsetOf);
    for (let i = 1; i < offsets.length; i++) {
      const gap = offsets[i] - offsets[i - 1];
      expect(gap, `${LADDER[i - 1]} -> ${LADDER[i]} gap is ${gap}px, under the ${MIN_PITCH_PX}px floor an element needs`)
        .toBeGreaterThanOrEqual(MIN_PITCH_PX);
    }
  });

  // Golden values: the ladder as merged. This is a change detector, not a
  // law: if a lane moves on purpose, update this list in the same commit and the
  // diff shows the geometry changed. Its job is to make a silent compression impossible.
  // The below-floor lane (56) is retired with the on-screen
  // presence notice; the downsampled lane takes its 56px offset (the offset the banner already
  // occupied whenever the notice was absent), so nothing the user sees moves. The 104 slot
  // is vacated, not compressed: the lanes above keep their offsets.
  it('the ladder matches the specified offsets as merged', () => {
    expect(LADDER.map(offsetOf)).toEqual([8, 56, 152, 200, 248, 296]);
  });

  // Regression surface: --luc-zone-br-bottom is the token whose missing wrapper caused an earlier
  // defect, and it is not a BL lane so nothing above covers it.
  it('--luc-zone-br-bottom still carries the attribution-height wrapper (the regression surface)', () => {
    expect(mapViewCss).toMatch(/--luc-zone-br-bottom:\s*calc\(\s*var\(--luc-attribution-height\s*,\s*0px\s*\)\s*\+\s*8px\s*\)/);
  });

  it('the FILED tokens are excluded BY NAME and remain unwired', () => {
    for (const token of NOT_LANES) {
      expect(mapViewCss, `${token} must still be declared`).toContain(`${token}:`);
      expect(LADDER as readonly string[]).not.toContain(token);
    }
  });
});

// ── Named-zone placement contract ──────

describe('mobile-map-edge-zones §1 zone taxonomy', () => {
  const allMapCss = `${mapLayersCss}\n${mapViewCss}`;

  it('no map-surface rule anchors to the viewport centre', () => {
    // A grep for `left: 50%` / `translateX(-50%)` over map chrome returns ZERO.
    expect(allMapCss).not.toMatch(/left:\s*50%/);
    expect(allMapCss).not.toMatch(/translateX\(\s*-50%\s*\)/);
  });

  it('the google-error rule is re-zoned (no centre anchor, names a BL lane)', () => {
    const blocks = selectorBlocks(mapViewCss, '.map-google-error');
    expect(blocks.length).toBeGreaterThan(0);
    const block = blocks[0];
    expect(block).not.toMatch(/left:\s*50%/);
    expect(block).not.toMatch(/translateX/);
    expect(block).toMatch(/bottom:\s*var\(--luc-zone-bl-google-error\)/);
  });

  it('the measured-px lane-table token is gone from web/src/styles', () => {
    expect(allMapCss).not.toContain('bug5-toast-lane-collision');
  });

  it('BL bottom lanes are named custom properties owned once on .map-content', () => {
    const contentBlocks = selectorBlocks(mapViewCss, '.map-content');
    expect(contentBlocks.length).toBeGreaterThan(0);
    for (const name of [
      '--luc-zone-bl-base',
      '--luc-zone-bl-toast',
      '--luc-zone-bl-tile-error',
      '--luc-zone-bl-google-error',
    ]) {
      expect(contentBlocks[0]).toContain(name);
    }
    // Every bottom-left chrome family reads a named zone instead of a bare literal.
    expect(selectorBlocks(mapViewCss, '.map-grid-status')[0]).toMatch(/bottom:\s*var\(--luc-zone-bl-toast\)/);
    expect(selectorBlocks(mapViewCss, '.basemap-tile-error')[0]).toMatch(/bottom:\s*var\(--luc-zone-bl-tile-error\)/);
  });
});
