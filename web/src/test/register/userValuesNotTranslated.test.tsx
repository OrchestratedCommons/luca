// SPDX-License-Identifier: Apache-2.0

/**
 * Negative guard: list name and commodity are never translated. Two arms:
 *   (a) data arm: a list whose name/commodity collides with a controlled-vocab string
 *       still renders verbatim in a non-EN locale (proving the value is not routed
 *       through t(); if it were, the collision would render as the translated vocab).
 *   (b) source arm: neither value is passed through t() in the component source, and
 *       no catalog key exists for either. The seeded-defect control below proves the
 *       source scan is capable of catching a `t(list.commodity)` regression.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../api/endpoints', () => ({
  getLists: vi.fn(),
  renameList: vi.fn(),
  deleteList: vi.fn(),
  getExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn((err: unknown) => (err instanceof Error ? err.message : 'Export failed.')),
  getUploadJobStatus: vi.fn(),
}));
vi.mock('../../components/ResumeUploadBanner', () => ({ default: () => null }));

import { getLists } from '../../api/endpoints';
import ListsTable from '../../components/ListsTable';
import i18n, { resources } from '../../lib/i18n';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_SRC = resolve(HERE, '../..');

const LNG = 'es';

// Deliberate collisions: the list is NAMED like an analysis tag, and its commodity is
// spelled exactly like a driver label. Both must survive verbatim.
const COLLIDING_NAME = String(i18n.t('analysisTags.post2020', { ns: 'common', lng: 'en' }));
const COLLIDING_COMMODITY = String(i18n.t('drivers.perm_agric.label', { ns: 'common', lng: 'en' }));

beforeEach(() => {
  vi.mocked(getLists).mockResolvedValue([
    {
      list_id: 'l1',
      name: COLLIDING_NAME,
      location_count: 1,
      commodity: COLLIDING_COMMODITY,
      analyses: ['post2020'],
      last_run: null,
      created_at: null,
      status: 'COMPLETE',
      computed: 1,
      total: 1,
    },
  ] as any);
});

describe('colliding List Name / Commodity render VERBATIM in a non-EN locale', () => {
  it('es: neither value is swapped for its controlled-vocab translation', async () => {
    render(
      <I18nextProvider i18n={i18n.cloneInstance({ lng: LNG })}>
        <MemoryRouter>
          <ListsTable />
        </MemoryRouter>
      </I18nextProvider>,
    );

    const nameCell = await waitFor(() => {
      const cell = document.querySelector('.list-name-cell');
      expect(cell).toBeTruthy();
      return cell as HTMLElement;
    });
    expect(nameCell.textContent?.trim()).toBe(COLLIDING_NAME);

    // The analysis badge is translated while the identically-spelled list name is not;
    // that difference is the whole point of the guard.
    const badge = document.querySelector('.analysis-badge');
    expect(badge?.textContent?.trim()).toBe(
      String(i18n.t('analysisTags.post2020', { ns: 'common', lng: LNG })),
    );

    // The commodity cell keeps the raw English-looking value even though a driver label
    // with the exact same spelling exists and IS translated in this locale.
    expect(screen.getByText(COLLIDING_COMMODITY)).toBeTruthy();
    expect(
      String(i18n.t('drivers.perm_agric.label', { ns: 'common', lng: LNG })),
    ).not.toBe(COLLIDING_COMMODITY);
  });
});

describe('neither value is routed through t(), and no catalog key exists', () => {
  const source = readFileSync(resolve(WEB_SRC, 'components/ListsTable.tsx'), 'utf-8');

  /** The scan under control: any `t(...)` call wrapping a list name / commodity value. */
  function tWrappedValueSites(code: string): string[] {
    const patterns = [
      /t\(\s*list\.name\s*[),]/g,
      /t\(\s*list\.commodity\s*[),]/g,
      /t\(\s*`?(lists\.)?commodity\.\$\{/g,
      /t\(\s*`?listName\.\$\{/g,
    ];
    return patterns.flatMap((re) => [...code.matchAll(re)].map((m) => m[0]));
  }

  it('the scan is capable of catching a regression (seeded-defect control)', () => {
    const seeded = source.replace('{list.commodity || \'—\'}', '{t(list.commodity) || \'—\'}');
    expect(seeded, 'the seeded defect did not apply — the source shape moved').not.toBe(source);
    // Red first: prove the scan sees the defect before trusting its clean verdict.
    expect(tWrappedValueSites(seeded).length).toBeGreaterThan(0);
  });

  it('ListsTable.tsx routes neither list.name nor list.commodity through t()', () => {
    expect(tWrappedValueSites(source)).toEqual([]);
  });

  it('no locale carries a commodity-value or list-name-value catalog key', () => {
    const flat = (node: unknown, prefix = ''): string[] =>
      node == null || typeof node !== 'object'
        ? [prefix]
        : Object.entries(node as Record<string, unknown>).flatMap(([k, v]) =>
            flat(v, prefix ? `${prefix}.${k}` : k),
          );

    for (const lng of ['en', 'es', 'pt', 'fr', 'id']) {
      const paths = Object.entries((resources as any)[lng] ?? {}).flatMap(([ns, catalog]) =>
        flat(catalog).map((p) => `${ns}:${p}`),
      );
      const offenders = paths.filter(
        (p) => /(^|[.:])commodity\.[a-z]/i.test(p) || /(^|[.:])listName\.[a-z]/i.test(p),
      );
      expect(offenders, `Option-A-OUT breach in ${lng}`).toEqual([]);
    }
  });
});
