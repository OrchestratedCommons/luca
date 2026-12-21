// SPDX-License-Identifier: Apache-2.0
//
// A v1 `.mpky` fixture written before the global-and-sticky selection change must still
// load and round-trip.
//
// Why a committed fixture file rather than an inline literal: *no format change intended*
// and *no format change occurred* are different claims, and only a fixture proves the
// second. The fixture lives on disk at `src/test/fixtures/mapKeyTemplate/v1-before-change.mpky`
// — the same bytes an earlier user could have saved and re-imported.
//
// This test goes red on a real format break:
//  - bump `MAP_KEY_TEMPLATE_VERSION` to 2 → `parseTemplate` returns `wrong-version` → the
//    "loads" assertion fails.
//  - drop a dimension from `serializeTemplateFile` (e.g. `color`) → the round-trip equality
//    fails on that dimension.
//  - change `parseTemplate` to silently drop a carried field (e.g. `basemap`) → the "every
//    dimension present" assertions fail.
// The fixture carries EVERY dimension the earlier app could write (visible, opacity,
// showPixelBoundaries, color, basemap, lossYears, alertRange), so a silent drop on any of
// them is caught.

import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  MAP_KEY_TEMPLATE_VERSION,
  parseTemplate,
  resolveTemplatePatch,
  serializeTemplateFile,
} from './mapKeyTemplate';

const FIXTURE_PATH = path.resolve(__dirname, '../test/fixtures/mapKeyTemplate/v1-before-change.mpky');

describe('v1 fixture (authored before the change) loads and round-trips', () => {
  const raw = fs.readFileSync(FIXTURE_PATH, 'utf-8');

  it('the fixture is a real committed file (not an inline construction)', () => {
    expect(fs.existsSync(FIXTURE_PATH)).toBe(true);
    // and it is still a v1 document — the format was not bumped.
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    expect(parsed.kind).toBe('lucanalytics.mapkey.template');
    expect(parsed.version).toBe(1);
    expect(MAP_KEY_TEMPLATE_VERSION).toBe(1);
  });

  it('the v1 fixture LOADS — parseTemplate accepts it whole', () => {
    const result = parseTemplate(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Every dimension the earlier app could write survives parse intact.
    expect(result.template.visible).toEqual({ parcels: true, 'pixel-jrc': false, 'pixel-sbtn': true });
    expect(result.template.opacity).toEqual({ 'pixel-jrc': 0.55, 'pixel-sbtn': 0.25 });
    expect(result.template.showPixelBoundaries).toBe(true);
    expect(result.template.color).toEqual({ parcels: '#c6ec6a', selection: '#ffd400' });
    expect(result.template.basemap).toBe('satellite');
    expect(result.template.lossYears).toEqual([2021, 2022, 2023]);
    expect(result.template.alertRange).toEqual({ start: '2021-01-01', end: '2023-12-31' });
  });

  it('the v1 fixture ROUND-TRIPS — re-serialize and re-parse, every dimension byte-equal', () => {
    const parsed = parseTemplate(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const patch = resolveTemplatePatch(
      parsed.template,
      ['parcels', 'pixel-jrc', 'pixel-sbtn'],
      ['pixel-jrc', 'pixel-sbtn'],
      ['parcels', 'selection'],
    );

    const json = serializeTemplateFile(
      patch.visible,
      patch.opacity,
      patch.showPixelBoundaries,
      `${parsed.template.name}.mpky`,
      patch.color,
      { basemap: parsed.template.basemap, lossYears: parsed.template.lossYears, alertRange: parsed.template.alertRange ?? null },
    );

    const re = parseTemplate(json);
    expect(re.ok).toBe(true);
    if (!re.ok) return;
    expect(re.template.visible).toEqual(parsed.template.visible);
    expect(re.template.opacity).toEqual(parsed.template.opacity);
    expect(re.template.showPixelBoundaries).toBe(parsed.template.showPixelBoundaries);
    expect(re.template.color).toEqual(parsed.template.color);
    expect(re.template.basemap).toBe(parsed.template.basemap);
    expect(re.template.lossYears).toEqual(parsed.template.lossYears);
    expect(re.template.alertRange).toEqual(parsed.template.alertRange);
    // the re-serialized document is still v1 (no version drift).
    expect(re.template.version).toBe(1);
  });
});
