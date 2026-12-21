// SPDX-License-Identifier: Apache-2.0

/**
 * Registry modules carry the i18n key, never English UI copy.
 *
 * The catalogs under `src/locales/<lng>/` are the single source of truth for
 * every registry-driven string. A registry that also carries the English text
 * is a second, drifting source (the i18n scanner surfaced 17 such findings).
 *
 * The first three groups pin the shape (key present, English absent, source file clean).
 * The fourth drives the real i18n instance so a typo'd key, which every source-grep
 * would happily pass, fails here.
 * The last is the failing negative control: the detector that surfaced this class
 * must still fire, so a regression is caught rather than silently absorbed.
 */
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore -- .mjs scanner, no type declarations (imported the same way i18nGuard.test.ts does)
import { scanText, scanFile } from '../../scripts/check-i18n.mjs';
import i18n from '../lib/i18n';
import { DRIVER_KEYS } from '../lib/drivers';
import { INFO_REGISTRY } from '../lib/infoRegistry';
import { buildLayerRegistry } from '../lib/layerRegistry';
import { GNW_DRIVER_GROUPS } from '../lib/lossChart';

const WEB_ROOT = process.cwd();
const LOCALES = ['en', 'es', 'pt', 'fr', 'id'] as const;

/** Dotted i18n key shape: `a.b` / `a.b.c` — never prose, never a bare word. */
const KEY_SHAPE = /^[a-z][\w]*(\.[a-zA-Z][\w]*)+$/;

const readSource = (rel: string) => readFileSync(join(WEB_ROOT, rel), 'utf-8');

/** The 9 English titles that lived in infoRegistry.ts before they moved to the catalogs. */
const BASELINE_INFO_TITLES = [
  'Post-2020 Forest Loss — SBTN',
  'Post-2020 Forest Loss — JRC',
  'Drivers of Tree Cover Loss 2001–2025',
  'Dominant Driver',
  'Recent Disturbance Alerts',
  'Alerts date range',
  '% OF LOCATION',
  'Loss years',
  'Order',
];

describe('registry single-source', () => {
  it('INFO_REGISTRY carries titleKey only — no English title survives', () => {
    const entries = Object.entries(INFO_REGISTRY);
    // 13 hand-written entries (aggregate_excluded added for the "All locations" totals note) + the
    // one-per-driver chips derived from DRIVER_KEYS.
    // Derived, not a literal, so adding a driver category cannot silently rot this
    // count, while a hand-written entry appearing or vanishing still fails here.
    expect(entries.length).toBe(13 + DRIVER_KEYS.length);

    for (const [id, entry] of entries) {
      expect(entry.titleKey, `${id}.titleKey`).toMatch(KEY_SHAPE);
      expect(Object.prototype.hasOwnProperty.call(entry, 'title'), `${id} still has a title`).toBe(false);
    }

    // Scope: the registry metadata (every field except `bodyKeys`). Popover bodies
    // are out of scope.
    //
    // Asserted as exact values, not substrings. A substring scan is wrong twice
    // over here: body prose legitimately contains title words ("Order shows the
    // sequence...") and the keys themselves embed them ("info.loadOrderVsId.title"
    // contains "Order"). Exact-value equality is the precise property: no
    // metadata field may be one of the baseline English titles, which is exactly
    // the duplication that was removed, and it still catches a rename such as
    // `heading: 'Dominant Driver'` re-adding one.
    const metadataValues = Object.values(INFO_REGISTRY).flatMap(({ bodyKeys: _body, ...rest }) =>
      Object.values(rest),
    );
    for (const title of BASELINE_INFO_TITLES) {
      expect(metadataValues, `English title still in INFO_REGISTRY metadata: ${title}`).not.toContain(title);
    }

    // The distinctive multi-word titles must not survive ANYWHERE in metadata,
    // including concatenated or embedded in a longer field.
    const serialized = JSON.stringify(
      Object.fromEntries(Object.entries(INFO_REGISTRY).map(([id, { bodyKeys: _b, ...rest }]) => [id, rest])),
    );
    for (const title of BASELINE_INFO_TITLES.filter((t) => t.split(' ').length > 2)) {
      expect(serialized, `English title still in INFO_REGISTRY metadata: ${title}`).not.toContain(title);
    }
  });

  it('buildLayerRegistry carries labelKey only — no English label in object or source', () => {
    const layers = buildLayerRegistry('alerts_validated');
    expect(layers.length).toBe(6);

    for (const layer of layers) {
      expect(layer.labelKey, `${layer.id}.labelKey`).toMatch(KEY_SHAPE);
      expect(Object.prototype.hasOwnProperty.call(layer, 'label'), `${layer.id} still has a label`).toBe(false);
    }

    const source = readSource('src/lib/layerRegistry.ts');
    for (const english of ['pixel window', 'Parcel boundaries', 'Selection halo']) {
      expect(source, `layerRegistry.ts still contains: ${english}`).not.toContain(english);
    }
  });

  it('GNW_DRIVER_GROUPS carry titleKey only — no English group title in object or source', () => {
    expect(GNW_DRIVER_GROUPS.map((g) => g.titleKey)).toEqual([
      'drawer.driverGroup.temporary',
      'drawer.driverGroup.deforestation',
    ]);

    for (const group of GNW_DRIVER_GROUPS) {
      expect(Object.prototype.hasOwnProperty.call(group, 'title'), `${group.groupKey} still has a title`).toBe(false);
    }

    const source = readSource('src/lib/lossChart.ts');
    expect(source).not.toContain('Drivers of temporary disturbances');
    expect(source).not.toContain('Drivers of deforestation');
  });

  // Real-code resolution, not a source grep. The namespace is the
  // per-registry constant fixed by the sole consumer's useTranslation(<ns>)
  // call; it is never inferred from the key text. Note
  // `table.colDominantDriver` and `format.pctOfLocation` are `common` keys
  // despite the non-`info.` prefix, which is why ns is pinned here.
  const registryKeySets: Array<{ registry: string; ns: string; keys: string[] }> = [
    { registry: 'INFO_REGISTRY', ns: 'common', keys: Object.values(INFO_REGISTRY).map((e) => e.titleKey) },
    { registry: 'buildLayerRegistry', ns: 'map', keys: buildLayerRegistry('alerts_validated').map((l) => l.labelKey) },
    { registry: 'GNW_DRIVER_GROUPS', ns: 'lists', keys: GNW_DRIVER_GROUPS.map((g) => g.titleKey) },
  ];

  describe.each(registryKeySets)('$registry keys resolve in ns=$ns for all 5 locales', ({ ns, keys }) => {
    it.each(LOCALES)('resolves every key in %s', (lng) => {
      expect(keys.length).toBeGreaterThan(0);

      for (const key of keys) {
        // (a) the locale's own bundle must define it: `fallbackLng: 'en'` would
        // otherwise mask a missing es/pt/fr/id key behind the English value.
        const raw = i18n.getResource(lng, ns, key);
        expect(typeof raw, `${lng}:${ns}:${key} missing from its own catalog`).toBe('string');
        expect(String(raw).trim(), `${lng}:${ns}:${key} is empty`).not.toBe('');

        // (b) the real i18n instance resolves it to a non-key, non-empty string.
        const resolved = i18n.t(key, { ns, lng });
        expect(resolved, `${lng}:${ns}:${key} resolved to the key itself`).not.toBe(key);
        expect(resolved.trim(), `${lng}:${ns}:${key} resolved empty`).not.toBe('');
      }
    });
  });

  it('failing negative control: the Class-A detector still fires on a re-introduced English label', () => {
    // Same shape as the earlier layerRegistry.ts entry, scanned by the real
    // scanner. If this ever goes quiet, the guard is dead and a regression
    // would slip in unseen, so this must stay an exact-text assertion.
    expect(scanText("      label: 'JRC pixel window',").map((f: { text: string }) => f.text)).toEqual([
      'JRC pixel window',
    ]);
    expect(scanText("    title: 'Drivers of deforestation',").map((f: { text: string }) => f.text)).toEqual([
      'Drivers of deforestation',
    ]);

    // ...and through the on-disk path, in the real registry file shape.
    const dir = mkdtempSync(join(tmpdir(), 'i18n-rs-nc-'));
    const fixture = join(dir, 'layerRegistryRegression.ts');
    writeFileSync(
      fixture,
      [
        'export const layers = [',
        '  {',
        "    id: 'pixel-jrc',",
        "    label: 'JRC pixel window',",
        "    type: 'pixel-window',",
        '  },',
        '];',
        '',
      ].join('\n'),
      'utf-8',
    );

    const found = scanFile(fixture).map((f: { text: string }) => f.text);
    rmSync(dir, { recursive: true, force: true });

    expect(found).toEqual(['JRC pixel window']);
  });
});
