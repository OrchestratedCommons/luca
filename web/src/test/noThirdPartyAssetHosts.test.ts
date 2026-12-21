// SPDX-License-Identifier: Apache-2.0
//
// The app serves its own images and fonts: no shipped web source loads an asset from a public CDN host.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it, expect } from 'vitest';

const SRC = resolve(__dirname, '..');
// Built at run time so this file does not match a plain-text search for the hosts.
const CDN_HOSTS = [['unpkg', 'com'], ['cdn', 'jsdelivr', 'net'], ['cdnjs', 'cloudflare', 'com'], ['fonts', 'googleapis', 'com'], ['fonts', 'gstatic', 'com']]
  .map((parts) => parts.join('.'));

function shippedSources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== 'test') shippedSources(p, out); continue; }
    if (/\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

describe('no asset is loaded from a CDN host', () => {
  it('scans every non-test .ts/.tsx/.css under web/src', () => {
    const files = shippedSources(SRC);
    expect(files.length).toBeGreaterThan(50);
    const found = files.flatMap((f) => {
      const text = readFileSync(f, 'utf8');
      return CDN_HOSTS.filter((h) => text.includes(h)).map((h) => `${f.slice(SRC.length + 1)}: ${h}`);
    });
    expect(found).toEqual([]);
  });

  it('the scan fires on a CDN URL', () => {
    const url = `https://${CDN_HOSTS[0]}/leaflet/dist/images/marker-icon.png`;
    expect(CDN_HOSTS.filter((h) => url.includes(h))).toEqual([CDN_HOSTS[0]]);
  });
});
