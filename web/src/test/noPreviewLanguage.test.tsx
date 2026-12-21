// SPDX-License-Identifier: Apache-2.0
//
// The "preview / not yet validated" language is gone from the map, the PDF and the CSV.
//   1  no locale catalog (every namespace, all five locales) carries the `key.previewFootnote` key;
//      every UI, PDF and CSV string on the web side is catalog-sourced, so this is the source-level guard.
//   2  the map key built from the real layer registry (alerts stay `validated: false`) renders its Alerts row with
//      no `*` mark and no footnote, in every locale.
//   3  no shipped web source file (non-test .ts/.tsx/.css) carries the preview marker classes or the footnote key.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import MapKey from '../components/MapKey';
import i18n from '../lib/i18n';
import { buildLayerRegistry } from '../lib/layerRegistry';

const LOCALES = ['en', 'es', 'fr', 'id', 'pt'] as const;
const SRC = resolve(__dirname, '..');


function leaves(node: unknown, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  if (node && typeof node === 'object') {
    return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) => leaves(v, prefix ? `${prefix}.${k}` : k));
  }
  return [];
}

describe('no locale catalog carries the preview language', () => {
  for (const lng of LOCALES) {
    it(`${lng}: no key.previewFootnote in any namespace`, () => {
      const dir = join(SRC, 'locales', lng);
      const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
      expect(files.length).toBeGreaterThanOrEqual(5); // the scan population is the whole catalog, never empty
      const found: string[] = [];
      for (const f of files) {
        for (const [key] of leaves(JSON.parse(readFileSync(join(dir, f), 'utf8')))) {
          if (key.endsWith('previewFootnote')) found.push(`${f}:${key} (key)`);
        }
      }
      expect(found).toEqual([]);
    });
  }
});

describe('the map key renders no preview marker, in every locale', () => {
  // The served state: alerts are still `validated: false`, exactly
  // the row the marker rendered on. The positive half proves the row is there and unvalidated.
  const layers = buildLayerRegistry('post2020_w2_validated');
  const alerts = layers.find((l) => l.id === 'pixel-alerts')!;
  const visible = Object.fromEntries(layers.map((l) => [l.id, true]));

  it('precondition: the registry still marks Alerts unvalidated at the served parity state', () => {
    expect(alerts).toBeTruthy();
    expect(alerts.validated).toBe(false);
  });

  for (const lng of LOCALES) {
    for (const section of [undefined, 'layers'] as const) {
      it(`${lng}${section ? ' (layers sheet)' : ' (panel)'}: Alerts row present; no * mark, no footnote`, () => {
        const inst = i18n.cloneInstance({ lng });
        const { container } = render(
          <I18nextProvider i18n={inst}>
            <MapKey
              layers={layers}
              visible={visible}
              opacity={{}}
              onToggle={() => {}}
              onOpacityChange={() => {}}
              {...(section ? { section } : {})}
            />
          </I18nextProvider>,
        );
        const alertsLabel = inst.t(alerts.labelKey, { ns: 'map' });
        const labels = Array.from(container.querySelectorAll('.map-key-label'));
        const alertsLabelEl = labels.find((el) => (el.textContent || '').includes(alertsLabel));
        expect(alertsLabelEl, `Alerts row "${alertsLabel}"`).toBeTruthy();
        expect(alertsLabelEl!.textContent).toBe(alertsLabel);
        expect(container.querySelector('.map-key-preview-mark')).toBeNull();
        expect(container.querySelector('.map-key-footnote')).toBeNull();
        expect(container.querySelector('sup')).toBeNull();
      });
    }
  }
});

describe('no shipped web source carries the preview language or its marker classes', () => {
  it('scans every non-test .ts/.tsx/.css under web/src', () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const name of readdirSync(d)) {
        const p = join(d, name);
        if (statSync(p).isDirectory()) { if (name !== 'test' && name !== 'locales') walk(p); continue; }
        if (!/\.(tsx?|css)$/.test(name) || /\.test\.tsx?$|browserTestHelpers/.test(name)) continue;
        files.push(p);
      }
    };
    walk(SRC);
    expect(files.length).toBeGreaterThan(50);
    const found: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      for (const h of ['map-key-preview-mark', 'map-key-footnote', 'previewFootnote']) {
        if (text.includes(h)) found.push(`${f.slice(SRC.length + 1)}: ${h}`);
      }
    }
    expect(found).toEqual([]);
  });
});
