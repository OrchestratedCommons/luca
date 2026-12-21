// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const mapLayersCss = readFileSync(resolve(__dirname, 'MapLayers.css'), 'utf-8');
export const mapLayersTsx = readFileSync(resolve(__dirname, '../components/MapLayers.tsx'), 'utf8');
const mapViewCssRaw = readFileSync(resolve(__dirname, 'MapView.css'), 'utf-8');
// Comments are stripped before any token scan. `--luc-zone-bl-block-extra` is published from JS and is never
// declared in this stylesheet, yet a "declared exactly once" loop once passed for it because a prose sentence in a
// comment read "MapView publishes --luc-zone-bl-block-extra: the block's height...", and
// `/--luc-zone-bl-[\w-]+\s*:/` matches that colon. Prose that documents a declaration contains the declaration, so
// scanning stripped CSS makes that whole family of false matches impossible.
export const mapViewCss = mapViewCssRaw.replace(/\/\*[\s\S]*?\*\//g, ' ');
export const listsTableCss = readFileSync(resolve(__dirname, 'ListsTable.css'), 'utf-8');
export const dataTableCss = readFileSync(resolve(__dirname, 'DataTable.css'), 'utf-8');

export function readStyleCss(fileName: string): string {
  return readFileSync(resolve(__dirname, fileName), 'utf-8');
}

// Anchored rule lookup: the selector list is the text between the previous brace (open or close) and
// this rule's `{`, split on commas, with whitespace collapsed. An entry must equal the selector exactly,
// so `.tab` never matches `.x .tab`. A missing rule throws instead of returning '', so a negative
// assertion cannot pass on a renamed selector.
export function requireRule(source: string, selector: string): string {
  const css = source.replace(/\/\*[\s\S]*?\*\//g, '');
  let from = 0;

  while (true) {
    const braceOpen = css.indexOf('{', from);
    if (braceOpen === -1) break;

    const previousClose = css.lastIndexOf('}', braceOpen - 1);
    const previousOpen = css.lastIndexOf('{', braceOpen - 1);
    const selectorStart = Math.max(previousClose, previousOpen);
    const selectorList = css
      .slice(selectorStart + 1, braceOpen)
      .split(',')
      .map((part) => part.trim().replace(/\s+/g, ' '));

    let depth = 0;
    let braceClose = -1;
    for (let i = braceOpen; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          braceClose = i;
          break;
        }
      }
    }

    if (braceClose === -1) break;
    if (selectorList.includes(selector)) return css.slice(braceOpen + 1, braceClose);
    from = braceOpen + 1;
  }

  throw new Error(`Missing rule: ${selector}`);
}

export function selectorBlocks(source: string, selector: string): string[] {
  // Strip /* ... */ comments first: comments may legitimately name class selectors
  // (e.g. a zone contract documenting which class occupies which lane) and the parser
  // below would otherwise mistake a comment mention for a rule, capturing the wrong
  // block.
  const css = source.replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks: string[] = [];
  let from = 0;

  while (true) {
    const selectorAt = css.indexOf(selector, from);
    if (selectorAt === -1) break;

    const braceOpen = css.indexOf('{', selectorAt + selector.length);
    if (braceOpen === -1) break;

    let depth = 0;
    let braceClose = -1;
    for (let i = braceOpen; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          braceClose = i;
          break;
        }
      }
    }

    if (braceClose === -1) break;
    blocks.push(css.slice(braceOpen + 1, braceClose));
    from = braceClose + 1;
  }

  return blocks;
}
