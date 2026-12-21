// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('tokens.css locked values', () => {
  const css = readFileSync(resolve(__dirname, 'tokens.css'), 'utf-8');

  it('contains all mandatory tokens', () => {
    const tokens = [
      '--luc-chrome',
      '--luc-chrome-strong',
      '--luc-chrome-soft',
      '--luc-chrome-soft-strong',
      '--oc-ink',
      '--oc-signal',
      '--luc-data-sbtn',
      '--luc-data-jrc',
      '--luc-data-tcl',
      '--luc-data-alert-highest',
      '--luc-data-alert-high',
      '--luc-data-alert-density',
      '--luc-data-parcels',
      '--luc-selection',
      '--luc-bg',
      '--luc-surface',
      '--luc-on-ink',
      '--luc-hairline',
      '--luc-border',
      '--luc-muted-light',
      '--luc-muted',
      '--luc-mid',
      '--luc-ink',
      '--luc-font',
      '--luc-err-strong',
      '--luc-err-border',
      '--luc-driver-perm-agric',
      '--luc-driver-hard-commod',
      '--luc-driver-shift-cult',
      '--luc-driver-logging',
      '--luc-driver-wildfire',
      '--luc-driver-settle-infra',
      '--luc-driver-other-nat'
    ];
    tokens.forEach(token => {
      expect(css).toContain(token);
    });
  });

  it('matches locked golden hex values exactly', () => {
    expect(css).toMatch(/--luc-chrome:[\s]*#1A6E7F/);
    expect(css).toMatch(/--luc-chrome-soft-strong:\s*#A9D3DC/);
    expect(css).toMatch(/--oc-ink:\s*#13233A/);
    expect(css).toMatch(/--oc-signal:\s*#E07A3A/);
    expect(css).toMatch(/--luc-err-strong:\s*#9e1c17/);
    expect(css).toMatch(/--luc-err-border:\s*#d4564d/);
    expect(css).toMatch(/--luc-data-sbtn:\s*#177e4e/);
    expect(css).toMatch(/--luc-data-jrc:\s*#6366f1/);
    expect(css).toMatch(/--luc-data-tcl:\s*#ff1db4/);
    expect(css).toMatch(/--luc-data-alert-highest:\s*#c92a6d/);
    expect(css).toMatch(/--luc-data-alert-high:\s*#dc6699/);
    expect(css).toMatch(/--luc-data-alert-density:\s*#cf2f74/);
    expect(css).toMatch(/--luc-data-parcels:\s*#c6ec6a/);
    expect(css).toMatch(/--luc-selection:\s*#ffd400/);
    expect(css).toMatch(/--luc-driver-perm-agric:\s*#e8710a/);
    expect(css).toMatch(/--luc-driver-hard-commod:\s*#d93025/);
    expect(css).toMatch(/--luc-driver-shift-cult:\s*#f9ab00/);
    expect(css).toMatch(/--luc-driver-logging:\s*#1a73e8/);
    expect(css).toMatch(/--luc-driver-wildfire:[\s]*#c5221f/);
    expect(css).toMatch(/--luc-driver-settle-infra:\s*#5f6368/);
    expect(css).toMatch(/--luc-driver-other-nat:\s*#188038/);
    expect(css).toMatch(/--luc-font:\s*['"]Inter['"]/);
  });

  it('satisfies anti-tautology (no dataset uses chrome hue)', () => {
    const dataChromePattern = /--luc-data-[a-z0-9-]*:\s*#1A6E7F/i;
    const dataChromeMatch = css.match(dataChromePattern);
    expect(dataChromeMatch).toBeNull();
    expect('--luc-data-x: #1a6e7f').toMatch(dataChromePattern);
  });

  it('no data or driver color equals the brand Signal', () => {
    const signal = css.match(/--oc-signal:\s*([^;]+);/)?.[1].trim();
    expect(signal).toBeTruthy();
    const dataOrDriverValues = [...css.matchAll(/--luc-(?:data|driver)-[\w-]*:\s*([^;]+);/g)].map(match => match[1].trim());
    expect(dataOrDriverValues.length).toBeGreaterThan(0);
    const equalsSignal = (value: string): boolean => value.toLowerCase() === signal!.toLowerCase();
    for (const value of dataOrDriverValues) expect(equalsSignal(value)).toBe(false);
    expect(equalsSignal('#e07a3a')).toBe(true);
  });
});
