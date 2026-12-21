// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('react-router-dom', () => ({
  Link: ({ children, to }: any) => <a href={to}>{children}</a>,
}));

vi.mock('../../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/endpoints')>()),
  submitUpload: vi.fn(),
  getUploadJobStatus: vi.fn(),
  getLists: vi.fn(),
  commitUpload: vi.fn(),
  discardUpload: vi.fn(),
  haltUpload: vi.fn(),
  inspectUpload: vi.fn(),
}));

import NewListShell from '../../components/NewListShell';
import * as endpoints from '../../api/endpoints';
import i18n from '../../lib/i18n';
import { MetaValueProvider } from '../../lib/meta';
import { clearPendingUploadJobId } from '../../lib/uploadSession';
import type { AppMeta } from '../../types/results';

const WEB_ROOT = process.cwd();
const css = readFileSync(join(WEB_ROOT, 'src/styles/NewListShell.css'), 'utf-8');
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ruleBody = (selector: string): string => {
  const re = new RegExp(`(?:^|\\})\\s*${escapeRe(selector)}\\s*\\{([^}]*)\\}`, 'g');
  const all = [...css.matchAll(re)];
  expect(all.length, `no CSS rule for ${selector}`).toBeGreaterThan(0);
  return all[all.length - 1][1];
};
const declSet = (selector: string): string[] => ruleBody(selector)
  .split(';')
  .map((d) => d.trim().replace(/\s+/g, ' '))
  .filter(Boolean)
  .sort();

const DEFAULT_UNITS = { area: ['ha'], radius: ['km'], buffer: ['km'] };

const metaWith = (units: Record<string, string[]>): AppMeta => ({
  loss_years: [2024, 2025],
  driver_keys: [],
  driver_labels: {},
  none_floor_ha: 0.01,
  mixed_threshold: 0.5,
  show_eudr_badge: false,
  units,
});

const renderShell = (units: Record<string, string[]> = DEFAULT_UNITS) => render(
  <MetaValueProvider value={metaWith(units)}>
    <NewListShell />
  </MetaValueProvider>,
);

const sizeEntryProposal = {
  format: 'csv',
  supported: true,
  header: ['Plot', 'Lat', 'Long'],
  targets: [
    {
      target: 'latitude',
      column: 'Lat',
      method: 'exact',
      sample_values: ['1.0', '2.0'],
      suggested_column: null,
      required: true,
      group: 'geometry',
    },
    {
      target: 'longitude',
      column: 'Long',
      method: 'exact',
      sample_values: ['10.0', '20.0'],
      suggested_column: null,
      required: true,
      group: 'geometry',
    },
    {
      target: 'geometry',
      column: null,
      method: 'none',
      sample_values: [],
      suggested_column: null,
      required: false,
      group: 'geometry',
    },
  ],
  geometry_source: 'point',
  notes: [],
  sample_rows: [
    ['A', '1.0', '10.0'],
    ['B', '2.0', '20.0'],
  ],
  size_suggestion: null,
  size_entry_enabled: true,
};

const uploadCsv = () => {
  const input = screen.getByLabelText(i18n.t('upload.fieldFileAriaLabel', { ns: 'lists' }));
  const file = new File(['Plot,Lat,Long\nA,1,10\n'], 'plots.csv', { type: 'text/csv' });
  fireEvent.change(input, { target: { files: [file] } });
};

const expectKindLabelRowClass = (testId: string) => {
  const radio = screen.getByTestId(testId);
  const label = radio.closest('label');
  expect(label).toBeTruthy();
  expect(label?.classList.contains('new-list-size-kind-option')).toBe(true);
  expect(label?.classList.contains('new-list-field')).toBe(false);
  const spanChildren = Array.from(label?.children ?? []).filter((el) => el.tagName === 'SPAN');
  expect(spanChildren).toHaveLength(1);
};

const showSizeEntry = async (units: Record<string, string[]> = DEFAULT_UNITS) => {
  vi.mocked(endpoints.inspectUpload).mockResolvedValue(sizeEntryProposal as never);
  const view = renderShell(units);
  uploadCsv();
  await screen.findByTestId('size-entry');
  return view;
};

describe('cluster-crs-selector-ui-fixes register', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    clearPendingUploadJobId();
  });

  it('size kind radios use row labels on both call sites and preserve typography declarations', async () => {
    const sizeEntryView = await showSizeEntry();

    fireEvent.click(screen.getByTestId('size-source-manual'));
    expectKindLabelRowClass('size-kind-area');
    expectKindLabelRowClass('size-kind-radius');

    sizeEntryView.unmount();

    renderShell();
    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.expand', { ns: 'lists' })));
    fireEvent.click(screen.getByLabelText(i18n.t('upload.size.sourceManual', { ns: 'lists' })));

    expectKindLabelRowClass('general-size-kind-area');
    expectKindLabelRowClass('general-size-kind-radius');

    fireEvent.click(screen.getByTestId('general-size-kind-radius'));
    expect((screen.getByTestId('general-size-kind-radius') as HTMLInputElement).checked).toBe(true);

    const kindLayoutDecls = declSet('.new-list-size-kind-option');
    expect(kindLayoutDecls).toContain('display: flex');
    expect(kindLayoutDecls).toContain('align-items: center');
    expect(kindLayoutDecls).not.toContain('flex-direction: column');

    const kindSpanDecls = declSet('.new-list-size-kind-option > span');
    const fieldSpanDecls = declSet('.new-list-field > span');
    expect(kindSpanDecls).toEqual(fieldSpanDecls);

    // Selector discrimination guard (layout and typography remain separate carriers).
    expect(kindLayoutDecls).not.toContain('font-weight: 500');
    expect(kindSpanDecls).not.toContain('display: flex');
  });

  it('single-unit buffer arm renders value + unit inline and keeps size-buffer-unit as SPAN + data-unit', async () => {
    await showSizeEntry();

    fireEvent.click(screen.getByTestId('size-buffer-toggle'));

    const value = screen.getByTestId('size-buffer-value');
    const unit = screen.getByTestId('size-buffer-unit');
    expect(value.parentElement).toBe(unit.parentElement);
    expect(value.parentElement?.classList.contains('new-list-size-unit-inline')).toBe(true);

    expect(unit.tagName).toBe('SPAN');
    expect(unit.getAttribute('data-unit')).toBe('km');

    expect(screen.queryByText(i18n.t('upload.size.bufferUnitLabel', { ns: 'lists' }))).toBeNull();

    const valueLabel = screen.getByText(i18n.t('upload.size.bufferValueLabel', { ns: 'lists' })).closest('label');
    expect(valueLabel?.classList.contains('new-list-field')).toBe(true);

    const inlineDecls = declSet('.new-list-size-unit-inline');
    expect(inlineDecls).toContain('display: flex');
    expect(inlineDecls).toContain('align-items: center');
  });

  it('multi-unit arm keeps the separate labeled unit row and UnitControl select', async () => {
    await showSizeEntry({ area: ['ha'], radius: ['km'], buffer: ['km', 'mi'] });

    fireEvent.click(screen.getByTestId('size-buffer-toggle'));

    expect(screen.getByText(i18n.t('upload.size.bufferUnitLabel', { ns: 'lists' }))).toBeTruthy();

    const unit = screen.getByTestId('size-buffer-unit');
    expect(unit.tagName).toBe('SELECT');
    expect(unit.closest('.new-list-size-unit-inline')).toBeNull();

    const values = Array.from((unit as HTMLSelectElement).options).map((o) => o.value);
    expect(values[0]).toBe('');
    expect(values.slice(1)).toEqual(['km', 'mi']);
  });

  it('upload.size.bufferUnitLabel key remains resolvable in all catalogs', () => {
    for (const lng of ['en', 'es', 'fr', 'id', 'pt']) {
      const resolved = i18n.t('upload.size.bufferUnitLabel', { ns: 'lists', lng });
      expect(resolved).not.toBe('upload.size.bufferUnitLabel');
      expect(typeof resolved).toBe('string');
      expect(resolved.length).toBeGreaterThan(0);
    }
  });
});
