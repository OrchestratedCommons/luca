// SPDX-License-Identifier: Apache-2.0
//
// Two source-placement checks.
//
// `SettingsLocalData.test.tsx` pins the runner zone AHEAD of its module imports (the `vi.hoisted`
// precedent in ResultsShell.processingTime.test.tsx), once, as that file's OWN pin rather than a global one.
// `Settings.tsx` carries no orphan InfoChip doc comment misdocumenting `sourceFormSeed`.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, it, expect } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));

describe('settings source hygiene', () => {
  it('pins the zone before the module imports, once, in SettingsLocalData.test.tsx', () => {
    const source = readFileSync(resolve(here, 'SettingsLocalData.test.tsx'), 'utf8');
    const assignment = 'process.env' + ".TZ = 'UTC'";
    const pin = source.indexOf(assignment);
    expect(pin).toBeGreaterThan(-1);
    // `vi.hoisted` is the ONLY construct that runs ahead of the hoisted ESM imports (the ResultsShell.processingTime
    // precedent); a bare assignment at the top of the module still runs AFTER every import.
    const hoisted = source.lastIndexOf('vi.hoisted(', pin);
    expect(hoisted).toBeGreaterThan(-1);
    expect(source.slice(hoisted, pin)).not.toContain('\n');
    expect(source).toContain('ResultsShell.processingTime');
    // exactly ONE zone assignment, as this file's own pin (never a global one in vitest.config.ts)
    expect(source.split('process.env' + '.TZ').length - 1).toBe(1);
  });

  it('carries no orphan InfoChip doc comment in Settings.tsx', () => {
    const source = readFileSync(resolve(here, 'Settings.tsx'), 'utf8');
    expect(source).not.toContain('an info chip: a real button');
    expect(source).not.toMatch(/\/\*\*[\s\S]*?InfoChip[\s\S]*?\*\/\s*const sourceFormSeed/);
  });
});
