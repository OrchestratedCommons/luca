// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BL_SHEET_BOTTOM_TOKEN, BL_STACK_LANES, BL_STACK_MEMBER_CLASSES, BL_STACK_PANEL_SELECTOR } from './blStack';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STYLES = resolve(__dirname, '../styles');
const CSS = ['MapView.css', 'MapLayers.css'].map((f) => readFileSync(resolve(STYLES, f), 'utf-8')).join('\n');
const LANE_TOKENS = BL_STACK_LANES.map((l) => l.token);

/** Every selector whose rule positions `bottom` from a STACK lane token, reduced to the last compound's class. */
function bottomConsumers(css: string): Map<string, string> {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  const out = new Map<string, string>();
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = rule.exec(text)) !== null) {
    const bm = /(?:^|;|\s)bottom:\s*(?:calc\(\s*)?var\(\s*(--luc-zone-bl-[a-z-]+)/.exec(m[2]);
    if (!bm || !LANE_TOKENS.includes(bm[1])) continue;
    for (const raw of m[1].split(',')) {
      const last = raw.trim().split(/\s+/).pop() ?? '';
      const cls = /\.[a-z0-9_-]+/i.exec(last)?.[0];
      if (cls) out.set(cls, bm[1]);
    }
  }
  return out;
}

function members(): Set<string> {
  return new Set(BL_STACK_LANES.flatMap((l) => l.selectors.split(',').map((s) => s.trim())));
}

function drift(css: string): { unmeasured: string[]; notConsumers: string[] } {
  const consumers = bottomConsumers(css);
  const mem = members();
  return {
    unmeasured: [...consumers.keys()].filter((c) => !mem.has(c)).sort(),
    notConsumers: [...mem].filter((s) => !consumers.has(s)).sort(),
  };
}

describe('the measured BL stack names exactly the elements the CSS stacks', () => {
  it('POSITIVE CONTROL: the census finds real consumers in both stylesheets', () => {
    const c = bottomConsumers(CSS);
    expect(c.get('.map-grid-status'), 'MapView.css toast family').toBe('--luc-zone-bl-toast');
    expect(c.get('.map-grid-refused'), 'MapLayers.css calc() consumer').toBe('--luc-zone-bl-toast');
    expect(c.has('.map-composite-downsampled'), 'MapLayers.css Overview banner').toBe(true);
    expect(c.has('.map-chip-zone--bl'), 'the chip lane is NOT a stack member and must not be counted').toBe(false);
    expect(c.size).toBeGreaterThanOrEqual(8);
  });

  it('every rule whose bottom reads a stack lane names a measured member, and every member is such a consumer', () => {
    expect(drift(CSS)).toEqual({ unmeasured: [], notConsumers: [] });
  });

  it('RED-FIRST: a new toast class added to the stylesheet but not to the list is caught', () => {
    const d = drift(`${CSS}\n.map-grid-new-thing { position: absolute; bottom: var(--luc-zone-bl-toast); }\n`);
    expect(d.unmeasured).toEqual(['.map-grid-new-thing']);
  });

  it('the member class set is derived from the lanes and the panel, bare names only', () => {
    expect(BL_STACK_MEMBER_CLASSES.has('map-grid-refused')).toBe(true);
    expect(BL_STACK_MEMBER_CLASSES.has('map-live-zoom-panel')).toBe(true);
    expect(BL_STACK_MEMBER_CLASSES.has('sheet-host'), 'increment 9: the sheet host is a BL panel').toBe(true);
    expect([...BL_STACK_MEMBER_CLASSES].every((c) => /^[a-z0-9_-]+$/i.test(c))).toBe(true);
  });

  it('the refused-toast offset in the list equals the calc() offset in the CSS', () => {
    const text = CSS.replace(/\/\*[\s\S]*?\*\//g, ' ');
    const m = /\.map-grid-refused\s*\{[^}]*bottom:\s*calc\(\s*var\(--luc-zone-bl-toast[^)]*\)\s*\+\s*([\d.]+)px/.exec(text);
    expect(m, 'could not read the .map-grid-refused offset - the check must fail, not skip').toBeTruthy();
    // No DOM needed: the offset reads only classList, so the check cannot depend on the lane's environment.
    const el = { classList: { contains: (c: string) => c === 'map-grid-refused' } } as unknown as Element;
    const toast = BL_STACK_LANES.find((l) => l.token === '--luc-zone-bl-toast');
    expect(toast?.extraAbovePx?.(el)).toBe(Number(m![1]));
  });
});

/** Every selector whose rule positions `bottom` from the BL sheet token, reduced to the last compound's class. */
function sheetSlotConsumers(css: string): Set<string> {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  const out = new Set<string>();
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = rule.exec(text)) !== null) {
    if (!new RegExp(`(?:^|;|\\s)bottom:\\s*var\\(\\s*${BL_SHEET_BOTTOM_TOKEN}(?![\\w-])`).test(m[2])) continue;
    for (const raw of m[1].split(',')) {
      const cls = /\.[a-z0-9_-]+/i.exec(raw.trim().split(/\s+/).pop() ?? '')?.[0];
      if (cls) out.add(cls);
    }
  }
  return out;
}

describe('every element placed in the BL panel slot is a measured BL panel', () => {
  const PANELS = new Set(BL_STACK_PANEL_SELECTOR.split(',').map((x) => x.trim()));

  it('POSITIVE CONTROL: the census finds the sheet host reading the slot token', () => {
    expect(sheetSlotConsumers(CSS).has('.sheet-host')).toBe(true);
  });

  it('every consumer of the slot token is a BL panel the stack measures', () => {
    expect([...sheetSlotConsumers(CSS)].filter((c) => !PANELS.has(c))).toEqual([]);
  });

  it('RED-FIRST: a new panel placed in the slot but not listed is caught', () => {
    const extra = `${CSS}\n.map-new-panel { position: absolute; bottom: var(${BL_SHEET_BOTTOM_TOKEN}, 56px); }\n`;
    expect([...sheetSlotConsumers(extra)].filter((c) => !PANELS.has(c))).toEqual(['.map-new-panel']);
  });
});
