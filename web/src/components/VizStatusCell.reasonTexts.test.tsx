// SPDX-License-Identifier: Apache-2.0
//
// The List page's Visualization column says, verbatim, why a tag did not finish. This file
// owns the reason texts; the real table at 1280/390 px is the sibling browser test
// (listVizColumn.visible.browser.test.tsx).
//
//   - the cell's visible text equals the expected sentence for every Idle reason,
//     `cleared` on the browser-local date of `updated_at` (the test pins a zone where the UTC
//     and local dates differ), `version_unavailable:*` on `version_date` or "Date unknown"
//     when it is null;
//   - every Idle row (with or without a reason) shows Tag;
//   - a row without `failure_reason` renders as a plain Idle row;
//   - every key exists in all five catalogs with the same placeholders;
//   - the hook carries failure_reason / version_date / updated_at
//     (src/hooks/useVizStatuses.test.ts).
//
// The English strings are written here as literals and asserted against the catalog: a
// catalog that merely resolves a key is not enough, it must carry the exact sentence.
import { render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n from '../lib/i18n';
import en from '../locales/en/common.json';
import es from '../locales/es/common.json';
import fr from '../locales/fr/common.json';
import id from '../locales/id/common.json';
import pt from '../locales/pt/common.json';
import VizStatusCell, {
  IDLE_REASON_KEYS,
  VERSION_UNAVAILABLE_PREFIX,
  idleReasonKey,
  localDateText,
} from './VizStatusCell';

/** The expected reason texts, verbatim. */
const L5 = {
  cleared: 'Not requested · cleared {{date}}',
  lost: 'Not requested · map data missing, tag again',
  storageFull: 'Not saved · map storage full',
  versionUnavailable: 'Not available · data version {{date}} can no longer be read',
  formatChanged: 'Not requested · map format updated, tag again',
  dateUnknown: 'Date unknown',
} as const;

const CATALOGS = { en, es, fr, id, pt } as const;
type Catalog = (typeof CATALOGS)[keyof typeof CATALOGS];
const reasonCatalog = (cat: Catalog): Record<string, string> =>
  (cat as unknown as { viz: { reason: Record<string, string> } }).viz.reason;

const placeholders = (text: string): string[] =>
  [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();

function renderCell(overrides: Partial<ComponentProps<typeof VizStatusCell>> = {}) {
  const onTag = vi.fn();
  const onRetry = vi.fn();
  const onCancel = vi.fn();
  const { container, unmount } = render(
    <VizStatusCell
      status="Idle"
      acting={false}
      disabled={false}
      onTag={onTag}
      onRetry={onRetry}
      onCancel={onCancel}
      {...overrides}
    />,
  );
  return { container, unmount, onTag };
}

/** The badge's VISIBLE text (the icon is a sibling, aria-hidden). */
const badgeText = (container: HTMLElement): string =>
  container.querySelector('.viz-badge__text')?.textContent ?? '';

describe('VizStatusCell reason texts', () => {
  // Pins a time zone: 03:30Z on 2026-01-01 is 2025-12-31 in Los Angeles, so a UTC-based date
  // (or a bare `YYYY-MM-DD` split) shows the user the wrong day. Restored afterwards.
  const originalTz = process.env.TZ;

  beforeAll(async () => {
    process.env.TZ = 'America/Los_Angeles';
    await i18n.changeLanguage('en');
  });

  afterAll(async () => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
    await i18n.changeLanguage('en');
  });

  it('each failure reason has its own text', () => {
    const cases: Array<[string, Partial<ComponentProps<typeof VizStatusCell>>, string]> = [
      ['cleared', { failureReason: 'cleared', updatedAt: '2026-01-01T03:30:00Z' }, 'Not requested · cleared 12/31/2025'],
      ['lost', { failureReason: 'lost' }, 'Not requested · map data missing, tag again'],
      ['storage_full', { failureReason: 'storage_full' }, 'Not saved · map storage full'],
      [
        'version_unavailable:edition_not_current',
        { failureReason: 'version_unavailable:edition_not_current', versionDate: '2025-03-04' },
        'Not available · data version 2025-03-04 can no longer be read',
      ],
      [
        'version_unavailable:source_unreadable (no date)',
        { failureReason: 'version_unavailable:source_unreadable', versionDate: null },
        'Not available · data version Date unknown can no longer be read',
      ],
      ['format_changed', { failureReason: 'format_changed' }, 'Not requested · map format updated, tag again'],
      ['cleared (no timestamp)', { failureReason: 'cleared', updatedAt: null }, 'Not requested · cleared Date unknown'],
    ];

    for (const [label, props, expected] of cases) {
      const { container, unmount, onTag } = renderCell(props);
      expect(badgeText(container), `${label}: cell visible text`).toBe(expected);
      // Every Idle row — with or without a reason — still offers Tag.
      const tag = screen.getByRole('button', { name: i18n.t('viz.actions.tag', { ns: 'common' }) });
      expect(tag, `${label}: Tag present`).toBeTruthy();
      expect(onTag).not.toHaveBeenCalled();
      unmount();
    }

    // The LOCAL date determination, with its negative control: a UTC read of the same instant
    // is the NEXT day, so an implementation that formats in UTC cannot pass the case above.
    expect(localDateText('2026-01-01T03:30:00Z', 'en')).toBe('12/31/2025');
    expect(new Date('2026-01-01T03:30:00Z').toLocaleDateString('en', { timeZone: 'UTC' })).toBe('1/1/2026');
  });

  it('a row without failure_reason renders exactly as today, and a non-Idle reason is not rendered', () => {
    // No reason -> the plain Idle cell (VizStatusCell.test.tsx asserts the rest of the shape).
    const plain = renderCell({ status: 'Idle' });
    expect(badgeText(plain.container)).toBe('Not requested');
    expect(screen.getByRole('button', { name: i18n.t('viz.actions.tag', { ns: 'common' }) })).toBeTruthy();
    plain.unmount();

    // The reason texts are the Idle-with-a-reason family: a FAILED row keeps its badge
    // and its Retry action even though the wire carries a failure reason on the same field.
    const failed = renderCell({ status: 'Failed', failureReason: 'timeout' });
    expect(badgeText(failed.container)).toBe('Failed');
    expect(screen.queryByText(/map data missing|map storage full|map format updated/)).toBeNull();
    expect(screen.getByRole('button', { name: i18n.t('viz.actions.retry', { ns: 'common' }) })).toBeTruthy();
    failed.unmount();

    // An unknown reason value (a newer server) must not crash or leak the raw token.
    const unknown = renderCell({ status: 'Idle', failureReason: 'brand_new_reason' });
    expect(badgeText(unknown.container)).toBe('Not requested');
    unknown.unmount();
  });

  it('reason keys in five catalogs', () => {
    const keys = ['cleared', 'lost', 'storageFull', 'versionUnavailable', 'formatChanged', 'dateUnknown'];
    const enReason = reasonCatalog(en);

    for (const [lang, cat] of Object.entries(CATALOGS)) {
      const reason = reasonCatalog(cat as Catalog);
      expect(reason, `${lang}: viz.reason missing`).toBeTruthy();
      for (const key of keys) {
        expect(typeof reason[key], `${lang}: viz.reason.${key}`).toBe('string');
        expect(reason[key].length, `${lang}: viz.reason.${key} empty`).toBeGreaterThan(0);
        expect(placeholders(reason[key]), `${lang}: viz.reason.${key} placeholders`).toEqual(placeholders(enReason[key]));
      }
      // Every reason sentence keeps the " · " separator (only dateUnknown has none).
      for (const key of ['cleared', 'lost', 'storageFull', 'versionUnavailable', 'formatChanged']) {
        expect(reason[key], `${lang}: viz.reason.${key} separator`).toContain('·');
      }
    }

    // English is the exact text, not merely a key that resolves to something.
    expect(enReason.cleared).toBe(L5.cleared);
    expect(enReason.lost).toBe(L5.lost);
    expect(enReason.storageFull).toBe(L5.storageFull);
    expect(enReason.versionUnavailable).toBe(L5.versionUnavailable);
    expect(enReason.formatChanged).toBe(L5.formatChanged);
    expect(enReason.dateUnknown).toBe(L5.dateUnknown);
  });

  it('the client text covers every server IDLE_REASONS value', () => {
    // The reason-to-message mapping must agree with the SERVER vocabulary, derived from the
    // real Python source at test time (the same derivation discipline as
    // src/test/backendVocabSources.ts) so a value the server can send cannot render as a bare
    // "Not requested" and the client cannot invent a value the server never sends.
    const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
    const src = readFileSync(resolve(REPO_ROOT, 'app/results/viz_status_vocab.py'), 'utf-8');

    const fixed = ['IDLE_CLEARED', 'IDLE_LOST', 'IDLE_STORAGE_FULL', 'IDLE_FORMAT_CHANGED'].map((name) => {
      const m = src.match(new RegExp(`^${name} = "([^"]+)"$`, 'm'));
      if (!m) throw new Error(`${name} not found in app/results/viz_status_vocab.py`);
      return m[1];
    });
    const prefix = src.match(/^VERSION_UNAVAILABLE_PREFIX = "([^"]+)"$/m);
    const causes = src.match(/^VERSION_UNAVAILABLE_CAUSES: tuple\[str, \.\.\.\] = \(([^)]*)\)$/m);
    if (!prefix || !causes) throw new Error('version_unavailable vocabulary not found in viz_status_vocab.py');
    const serverReasons = [
      ...fixed,
      ...[...causes[1].matchAll(/"([^"]+)"/g)].map((m) => `${prefix[1]}${m[1]}`),
    ];

    expect(serverReasons.length, 'the closed Idle vocabulary has 6 values').toBe(6);
    for (const reason of serverReasons) {
      const key = idleReasonKey(reason);
      expect(key, `no client text for the server reason "${reason}"`).toBeTruthy();
      const catalogKey = key!.split('.').pop()!;
      expect(typeof reasonCatalog(en)[catalogKey], `viz.reason.${catalogKey} missing in en`).toBe('string');
    }
    // And no drift the other way: the client's table names only server values.
    for (const reason of Object.keys(IDLE_REASON_KEYS)) {
      expect(serverReasons, `"${reason}" is not a server IDLE_REASON`).toContain(reason);
    }
    expect(serverReasons.some((r) => r.startsWith(VERSION_UNAVAILABLE_PREFIX))).toBe(true);
    expect(idleReasonKey(`${VERSION_UNAVAILABLE_PREFIX}whatever`)).toBe('viz.reason.versionUnavailable');
  });
});
