// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { defaultResolveLink, headingSlug, renderMarkdown } from './markdown';
import { guideLinkTarget } from '../components/GuidePage';

describe('renderMarkdown', () => {
  it('renders headings with in-page ids, lists, tables and code', () => {
    const html = renderMarkdown('# Install and start\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\ndocker load -i "$f"\n```\n');
    expect(html).toContain('<h1 id="md-install-and-start">Install and start</h1>');
    expect(html).toContain('<li>one</li>');
    expect(html).toContain('<td>1</td>');
    expect(html).toContain('docker load -i &quot;$f&quot;');
  });

  it('shows raw HTML as text and drops comments', () => {
    const html = renderMarkdown('<!-- a note -->\n\n<script>alert(1)</script>\n\nText <b>bold</b>.\n');
    expect(html).not.toContain('a note');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<b>');
  });

  it('renders images as their alt text', () => {
    const html = renderMarkdown('![The map](map.png)');
    expect(html).toContain('The map');
    expect(html).not.toContain('<img');
  });

  it('keeps only safe link targets', () => {
    const html = renderMarkdown('[a](https://example.test) [b](javascript:alert(1)) [c](#step-2) [d](mailto:x@example.test) [e](file.txt)');
    expect(html).toContain('<a href="https://example.test" target="_blank" rel="noopener noreferrer">a</a>');
    expect(html).not.toContain('javascript:');
    // The hash is the bare slug (a copied link /guide/x#step-2 resolves once), the element id carries the prefix.
    expect(html).toContain('<a href="#step-2" data-anchor="md-step-2">c</a>');
    expect(html).toContain('href="mailto:x@example.test"');
    expect(html).not.toContain('file.txt');
    expect(html).toContain(' e');
  });

  it('renders routes from the resolver as in-app links', () => {
    const html = renderMarkdown('[next](02-lists.md)', () => ({ kind: 'route', to: '/guide/02-lists' }));
    expect(html).toContain('<a href="/guide/02-lists" data-route="/guide/02-lists">next</a>');
  });
});

describe('headingSlug', () => {
  it('follows the GitHub form and keeps accented letters', () => {
    expect(headingSlug('Check the image file')).toBe('check-the-image-file');
    expect(headingSlug('Instalar en una Mac (macOS)')).toBe('instalar-en-una-mac-macos');
    expect(headingSlug('Vérifier le fichier')).toBe('vérifier-le-fichier');
  });
});

describe('link policy', () => {
  it('defaultResolveLink refuses other schemes', () => {
    expect(defaultResolveLink('javascript:alert(1)')).toBeNull();
    expect(defaultResolveLink('data:text/html,x')).toBeNull();
    expect(defaultResolveLink('#a%20b')).toEqual({ kind: 'anchor', id: 'a b' });
  });

  it('guideLinkTarget maps guide pages to the guide route and keeps the edition', () => {
    expect(guideLinkTarget('02-lists.md', 'en')).toEqual({ kind: 'route', to: '/guide/02-lists' });
    expect(guideLinkTarget('01-install-and-start.md#check-the-image-file', 'es'))
      .toEqual({ kind: 'route', to: '/guide/01-install-and-start#check-the-image-file' });
    expect(guideLinkTarget('es/README.md', 'en')).toEqual({ kind: 'route', to: '/guide/README?lang=es' });
    expect(guideLinkTarget('../README.md', 'fr')).toEqual({ kind: 'route', to: '/guide/README?lang=en' });
    expect(guideLinkTarget('../es/README.md', 'fr')).toEqual({ kind: 'route', to: '/guide/README?lang=es' });
    expect(guideLinkTarget('xx/README.md', 'en')).toBeNull();
    expect(guideLinkTarget('STYLE.md', 'en')).toBeNull();
    expect(guideLinkTarget('#top', 'en')).toEqual({ kind: 'anchor', id: 'top' });
  });
});
