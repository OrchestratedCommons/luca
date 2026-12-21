// SPDX-License-Identifier: Apache-2.0
//
// Excision guard for the retired presence-floor surface: `ui.presence_*` config keys, /api/meta
// fields, the on-screen readout and the floor's CSS are all gone. This test walks web/src and app/
// (plus the shared config example and the /api/meta golden fixtures) and fails if any retired
// identifier is still spelled anywhere.
//
// The PDF export disclosure is the one carve-out: it was re-derived and renamed to what it now
// means (`readSubPixelPresenceDisclosed`, `subPixelPresenceDisclosed`, `subPixelPresenceNote`,
// `report.subPixelPresenceLegend`, lib/subPixelPresence.ts), so none of the floor spellings need an
// exception. `cellDeviceFootprintPx` (the projection primitive the disclosure and the render-band
// parity tests read) and `MIN_LUMA_DELTA` / `S_FLOOR` (the value-channel ramp minimum) are not retired.
//
// The list is a denominator: a name is retired by appearing here, and the positive control proves
// the walker reads the same files the guard reads.

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const WEB_ROOT = join(__dirname, '..', '..');           // web/
const REPO_ROOT = join(WEB_ROOT, '..');                 // repo
const SCAN = [
  join(WEB_ROOT, 'src'),
  join(REPO_ROOT, 'app'),
  join(REPO_ROOT, 'config.example.yaml'),
  join(REPO_ROOT, 'tests', 'fixtures', 'api_meta_golden_default.json'),
  join(REPO_ROOT, 'tests', 'fixtures', 'api_meta_golden_nondefault.json'),
];
const EXTS = new Set(['.ts', '.tsx', '.css', '.json', '.py', '.yaml', '.yml', '.mjs']);
const THIS_FILE = __filename;

/** Every retired identifier, exactly as it was spelled in code, config, CSS, locale keys and /api/meta. */
export const RETIRED_IDENTIFIERS: readonly string[] = [
  // config keys / /api/meta fields / Python constants
  'presence_floor_min_device_px',
  'presence_footprint_weight',
  'presence_floor_min_effective_luma_delta',
  'presence_floor_antialias_attenuation',
  'PRESENCE_FLOOR_MIN_EFFECTIVE_LUMA_DELTA',
  'PRESENCE_FLOOR_ANTIALIAS_ATTENUATION',
  // TS types, constants, functions
  'PresenceFloor',
  'PRESENCE_FLOOR_DEFAULTS',
  'PRESENCE_MIN_DEVICE_PX',
  'PRESENCE_FOOTPRINT_WEIGHT',
  'usePresenceFloor',
  'snapCellBoundsToMinDevicePx',
  'computeFloorState',
  'PerCellFloorState',
  'FloorStateResult',
  'cellBelowScreenFloor',
  'cellBelowScreenFloorDisclosure',
  'belowLegibilityFloor',
  'effectiveLumaDelta',
  'deriveLiftedAlpha',
  'deriveLumaShiftedStrokeColor',
  'belowPitch',
  'belowLegibility',
  'liftedAlpha',
  'minEffectiveLumaDelta',
  'antialiasAttenuation',
  'footprintWeight',
  'minDevicePx',
  // React surface
  'BelowFloorNotice',
  'onBelowFloorChange',
  'belowFloor',
  'readBelowFloorDisclosed',
  'belowFloorDisclosed',
  'belowFloorNote',
  // locale keys, CSS classes, lane token
  'pixelScaleBelowFloor',
  'belowFloorLegend',
  'map-pixel-scale-below-floor',
  'luc-zone-bl-below-floor',
  // browser-lane floor instruments
  'opaquePixelCount',
  'opaqueExtent',
  'disclosurePresent',
];

function* walk(path: string): Generator<string> {
  const st = statSync(path);
  if (st.isFile()) {
    yield path;
    return;
  }
  for (const name of readdirSync(path)) {
    if (name === 'node_modules' || name === '__pycache__' || name === 'dist' || name.startsWith('.')) continue;
    yield* walk(join(path, name));
  }
}

function scanned(): string[] {
  const out: string[] = [];
  for (const root of SCAN) {
    for (const f of walk(root)) {
      if (f === THIS_FILE) continue;
      const dot = f.lastIndexOf('.');
      if (dot < 0 || !EXTS.has(f.slice(dot))) continue;
      out.push(f);
    }
  }
  return out;
}

describe('no presence-floor identifier remains in web/src, app/, config.example.yaml or the /api/meta goldens', () => {
  const files = scanned();

  it('POSITIVE CONTROL: the walker reads the files the guard is about (MapLayers.tsx, app/config.py, config.example.yaml)', () => {
    const rel = files.map((f) => relative(REPO_ROOT, f));
    expect(rel).toContain(join('web', 'src', 'components', 'MapLayers.tsx'));
    expect(rel).toContain(join('app', 'config.py'));
    expect(rel).toContain('config.example.yaml');
    expect(files.length).toBeGreaterThan(200);
    // and a known live identifier IS found, so an empty scan cannot pass vacuously
    const hits = files.filter((f) => readFileSync(f, 'utf-8').includes('cellPathAppearance'));
    expect(hits.length).toBeGreaterThan(0);
  });

  it('every retired identifier is absent from every scanned file', () => {
    const offenders: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf-8');
      for (const id of RETIRED_IDENTIFIERS) {
        let idx = text.indexOf(id);
        while (idx >= 0) {
          const line = text.slice(0, idx).split('\n').length;
          offenders.push(`${relative(REPO_ROOT, f)}:${line} ${id}`);
          idx = text.indexOf(id, idx + id.length);
        }
      }
    }
    expect(offenders, `retired presence-floor identifiers still present:\n${offenders.join('\n')}`).toEqual([]);
  });

  it('the carve-out is spelled as what it now means: the PDF disclosure identifiers exist', () => {
    const legend = readFileSync(join(WEB_ROOT, 'src', 'lib', 'pdfLegend.ts'), 'utf-8');
    expect(legend).toContain('readSubPixelPresenceDisclosed');
    expect(legend).toContain('subPixelPresenceDisclosed');
    const en = JSON.parse(readFileSync(join(WEB_ROOT, 'src', 'locales', 'en', 'map.json'), 'utf-8'));
    expect(typeof en.report.subPixelPresenceLegend).toBe('string');
  });
});
