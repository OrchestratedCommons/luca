// SPDX-License-Identifier: Apache-2.0
//
// State 2 is never named "negative".
//
// The state the server calls NEUTRAL means "all pixels calculated, none positive for this
// selection". Calling it "negative" would assert a finding the wire does not carry, which is
// why this is a test rather than a convention.
//
// Scope: the five `map.json` catalogs and `common.json` are scanned whole. Non-test source
// files are not scanned whole, because they contain unrelated prose (`vizgridWire.ts`'s "must
// be non-negative integers", `LocationDetailDrawer.tsx`'s "false negative"). The negative
// control below proves the checker can fail.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { resources } from './i18n';

const NEGATIVE = /negative/i;
const REPO_ROOT = resolve(process.cwd(), '..');

const LOCALES = ['en', 'es', 'fr', 'id', 'pt'] as const;
const NAMESPACES = ['map', 'common'] as const;

/** The feature's non-test source files. */
export const CARRIER_SOURCE_FILES = [
  'web/src/api/endpoints.ts',
  'web/src/types/results.ts',
  'web/src/lib/vizgridWire.ts',
  'web/src/lib/captureAnalysisInput.ts',
  'web/src/lib/prefs.ts',
  'web/src/components/MapView.tsx',
  'web/src/components/LocationDetailDrawer.tsx',
  'web/src/components/LocationMapSurface.tsx',
  'web/src/components/LocationBoundaryMap.tsx',
  'web/src/components/MapLayers.tsx',
  'web/src/components/MapKey.tsx',
  'web/src/hooks/useVizgridMap.ts',
] as const;

/** Every line of `text` that names state 2 "negative". */
export function negativeHits(text: string): string[] {
  return text.split('\n').filter((line) => NEGATIVE.test(line));
}

describe('state 2 is never negative', () => {
  it('state 2 is never negative', () => {
    for (const lng of LOCALES) {
      for (const ns of NAMESPACES) {
        const path = resolve(REPO_ROOT, 'web', 'src', 'locales', lng, `${ns}.json`);
        const text = readFileSync(path, 'utf-8');
        expect(negativeHits(text), `${lng}/${ns}.json`).toEqual([]);
      }
    }

    // The NEGATIVE CONTROL: the same check must reject a planted value, so a green run
    // above is evidence the scan works rather than evidence it looked at nothing.
    expect(negativeHits('"k": "Negative"').length).toBeGreaterThan(0);
  });
});

// Every key of the Texts table below exists in all five catalogs, translated.
//
// A key is exempt from the "differs from English" arm when its English value carries no word
// to translate (`vizgrid.cell.layer` is placeholders only) or when it is a layer name.
// Everything else must differ in every MT catalog; a mirrored English value is an untranslated
// string, not a translation.
const TEXTS_KEYS = [
  'view.gridLoading',
  'view.computing',
  'view.computeGaveUp',
  'surface.substituted',
  'vizgrid.latestDetail',
  'vizgrid.latestInfo',
  'vizgrid.notCapturedLabel',
  'vizgrid.partlyCapturedInfo',
  'vizgrid.partlyCaptured',
  'vizgrid.storageFull',
  'vizgrid.loadFailed',
  'vizgrid.emptyCalculated',
  'vizgrid.zoomFloor',
  'vizgrid.dataLine',
  'vizgrid.densityNote',
  'vizgrid.densityLayers.tcl',
  'vizgrid.densityLayers.alerts',
  'vizgrid.densityLayers.both',
  'vizgrid.layer.tcl',
  'vizgrid.layer.alerts',
  'vizgrid.layer.sbtn',
  'vizgrid.layer.jrc',
  'vizgrid.notice.zoomedOut',
  'vizgrid.notice.native',
  'vizgrid.key.showDensity',
  'vizgrid.key.gray',
  'vizgrid.key.edgeLine',
  'vizgrid.key.insideNeutral',
  'vizgrid.key.wholeViewMapped',
  'vizgrid.key.squareSize',
  'vizgrid.key.hoverHint',
  'vizgrid.key.alertsHighest',
  'vizgrid.key.alertsHigh',
  'vizgrid.key.alertsCoarse',
  'vizgrid.cell.position',
  'vizgrid.cell.neutral',
  'vizgrid.cell.notMapped',
  'vizgrid.cell.layer',
  'vizgrid.cell.phrase.loss',
  'vizgrid.cell.phrase.present',
  'vizgrid.cell.phrase.density',
  'vizgrid.cell.phrase.band.1',
  'vizgrid.cell.phrase.band.2',
  'vizgrid.cell.phrase.band.3',
  'vizgrid.cell.phrase.alertsHighest',
  'vizgrid.cell.phrase.alertsHigh',
  'vizgrid.cell.phrase.alertsDensityHighest',
  'vizgrid.cell.phrase.alertsDensityHigh',
  'vizgrid.cell.phrase.neutral',
  'vizgrid.cell.phrase.notCalculated',
  'vizgrid.cell.phrase.partial',
  'vizgrid.cell.phrase.rechecking',
  'vizgrid.cell.phrase.zoomHint',
  'vizgrid.datasets.latest',
] as const;

/** Exclusions: placeholder-only keys and the layer-name keys. */
const ENGLISH_ONLY_KEYS = new Set<string>([
  'vizgrid.cell.layer',
  'vizgrid.layer.tcl',
  'vizgrid.layer.alerts',
  'vizgrid.layer.sbtn',
  'vizgrid.layer.jrc',
  'vizgrid.densityLayers.tcl',
  'vizgrid.densityLayers.alerts',
]);

function catalogValue(lng: string, key: string): unknown {
  let node: unknown = (resources as Record<string, any>)[lng]?.map;
  for (const part of key.split('.')) {
    if (node == null || typeof node !== 'object') return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

function flatKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([key, value]) => {
    const next = prefix ? `${prefix}.${key}` : key;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? flatKeys(value as Record<string, unknown>, next)
      : [next];
  });
}

function placeholders(value: string): string[] {
  return (value.match(/\{\{[^}]+\}\}/g) ?? []).sort();
}

describe('catalogs', () => {
  it('catalogs', () => {
    for (const lng of LOCALES) {
      for (const key of TEXTS_KEYS) {
        expect(typeof catalogValue(lng, key), `${lng} is missing ${key}`).toBe('string');
      }
    }

    for (const lng of LOCALES) {
      if (lng === 'en') continue;
      for (const key of TEXTS_KEYS) {
        // The placeholders survive translation: a dropped {{...}} is a broken string even
        // when the words are translated.
        expect(
          placeholders(catalogValue(lng, key) as string),
          `${lng} ${key} lost a placeholder`,
        ).toEqual(placeholders(catalogValue('en', key) as string));
        if (ENGLISH_ONLY_KEYS.has(key)) continue;
        expect(catalogValue(lng, key), `${lng} ${key} is byte-identical to English`).not.toBe(
          catalogValue('en', key),
        );
      }
    }

    // The key SETS agree (the full five-catalog parity test is `i18n.parity.test.ts`; this
    // arm covers the vizgrid subtree).
    const enKeys = flatKeys((resources as Record<string, any>).en.map.vizgrid).sort();
    for (const lng of LOCALES) {
      if (lng === 'en') continue;
      expect(flatKeys((resources as Record<string, any>)[lng].map.vizgrid).sort()).toEqual(enKeys);
    }
  });
});
