// SPDX-License-Identifier: Apache-2.0
//
// Markdown -> HTML for the pages the app ships itself (the user guide and the license/notice files), rendered with
// `marked`. The source is first-party, and the output is still made safe: raw HTML in the source is shown as text
// (comments are dropped), images become their alt text, and every link goes through `resolveLink`, which keeps
// only the in-app, in-page, http(s) and mailto targets. Headings carry ids so in-page links (#...) work.

import { Marked, type Tokens } from 'marked';

/** Where a link in the source goes: an in-app route, an anchor on this page, an outside page, or nowhere (text). */
export type LinkTarget =
  | { kind: 'route'; to: string }
  | { kind: 'anchor'; id: string }
  | { kind: 'external'; href: string }
  | null;

export const HEADING_ID_PREFIX = 'md-';

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The GitHub-style heading anchor: lowercased, punctuation removed (letters of any script kept), spaces to "-". */
export function headingSlug(text: string): string {
  return text
    .replace(/[*_`]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s/g, '-');
}

/** The default link policy: same-page anchors, http(s) and mailto; anything else renders as plain text. */
export function defaultResolveLink(href: string): LinkTarget {
  if (href.startsWith('#')) return { kind: 'anchor', id: safeDecode(href.slice(1)) };
  if (/^(https?:\/\/|mailto:)/i.test(href)) return { kind: 'external', href };
  return null;
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Render `source` to an HTML string; links go through `resolveLink` (see LinkTarget). */
export function renderMarkdown(source: string, resolveLink: (href: string) => LinkTarget = defaultResolveLink): string {
  const marked = new Marked({ gfm: true, async: false });
  marked.use({
    renderer: {
      html({ text }: Tokens.HTML | Tokens.Tag) {
        return /^\s*<!--[\s\S]*-->\s*$/.test(text) ? '' : escapeHtml(text);
      },
      heading({ tokens, depth, text }: Tokens.Heading) {
        const id = HEADING_ID_PREFIX + headingSlug(text);
        return `<h${depth} id="${escapeHtml(id)}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
      },
      image({ text }: Tokens.Image) {
        return escapeHtml(text);
      },
      link({ href, tokens }: Tokens.Link) {
        const inner = this.parser.parseInline(tokens);
        const target = resolveLink(href);
        if (target === null) return inner;
        if (target.kind === 'route') {
          return `<a href="${escapeHtml(target.to)}" data-route="${escapeHtml(target.to)}">${inner}</a>`;
        }
        if (target.kind === 'anchor') {
          // The URL hash is the bare slug (what GuidePage looks up with the prefix); data-anchor is the element id.
          const id = HEADING_ID_PREFIX + target.id;
          return `<a href="#${escapeHtml(encodeURIComponent(target.id))}" data-anchor="${escapeHtml(id)}">${inner}</a>`;
        }
        return `<a href="${escapeHtml(target.href)}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
      },
    },
  });
  return marked.parse(source) as string;
}
