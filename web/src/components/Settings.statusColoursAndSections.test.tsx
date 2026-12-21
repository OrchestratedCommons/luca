// SPDX-License-Identifier: Apache-2.0
//
// Settings polish: status colours, select-all label, copy-kind help, collapsible version sections + See
// versions, and the folded "Version not recorded" line.
vi.hoisted(() => { process.env.TZ = 'UTC'; });

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

import SettingsLocalData from './SettingsLocalData';
import { seeVersions } from '../lib/sourceCard';
import type { DatasetVersions, VersionRow, VersionedLocalDataResponse } from '../types/versionHome';

vi.mock('../api/endpoints', () => ({
  getLocalData: vi.fn(),
  deleteLocalData: vi.fn(),
  putLocalDataMaxSize: vi.fn(),
  getMapData: vi.fn(() => Promise.reject(new Error('unmocked getMapData'))),
  getMapDataDamaged: vi.fn(() => Promise.reject(new Error('unmocked getMapDataDamaged'))),
  getLists: vi.fn(() => Promise.reject(new Error('unmocked getLists'))),
}));

import { getLocalData } from '../api/endpoints';

const lst = (n: string) => ({ list_id: `id-${n}`, name: n });
const row = (r: Partial<VersionRow> & Pick<VersionRow, 'key'>): VersionRow => ({
  date: null, date_kind: null, current: false, wri: null, lists: [], copies: [], ...r,
});
const group = (cfg_key: string, versions: VersionRow[], extra: Partial<DatasetVersions> = {}): DatasetVersions => ({
  cfg_key, map_layer: null, configured: true, current_listed: true, lists_unrecorded: [], versions, ...extra,
});

const MANY = ['A', 'B', 'C', 'D', 'E'].map((n) => lst(`List ${n}`));
const payload = (): VersionedLocalDataResponse => ({
  entries: [],
  lists_state: 'ok',
  datasets: [
    group('pixel_area', []),
    group('int_dist', [row({ key: 'k1', date: '2026-01-02', date_kind: 'manifest_updatetime', current: true })]),
    group('tcl_year', [row({ key: 'k2', date: '2025-03-01', date_kind: 'manifest_updatetime' })], { lists_unrecorded: MANY }),
  ],
  cache_used_bytes: 0, other_bytes: 0, over_limit: false, max_gb: 50, max_gb_source: 'default',
});

async function mount() {
  vi.mocked(getLocalData).mockResolvedValue(payload() as never);
  render(<SettingsLocalData />);
  await screen.findByTestId('local-data-table');
}

beforeEach(() => { vi.resetAllMocks(); });

const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe('status colours', () => {
  const css = readFileSync(resolve(__dirname, '../styles/Settings.css'), 'utf-8');
  const colourOf = (cls: string) => new RegExp(`\\.settings-source-status-word\\.is-${cls}\\s*\\{\\s*color:\\s*(#[0-9a-f]{6})`, 'i').exec(css)?.[1] ?? '';
  it('up to date is green and newer is orange, both AA on the page background', () => {
    const green = colourOf('up_to_date');
    const orange = colourOf('newer');
    expect(green).not.toBe('');
    expect(orange).not.toBe('');
    expect(green).not.toBe(orange);
    expect(ratio(green, '#f7f9f8')).toBeGreaterThanOrEqual(4.5);
    expect(ratio(orange, '#f7f9f8')).toBeGreaterThanOrEqual(4.5);
    expect(ratio(green, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(ratio(orange, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(parseInt(green.slice(3, 5), 16)).toBeGreaterThan(parseInt(green.slice(1, 3), 16));
    expect(parseInt(orange.slice(1, 3), 16)).toBeGreaterThan(parseInt(orange.slice(5, 7), 16));
  });
});

describe('table header and help', () => {
  it('select-all has a visible label and a dataset-specific accessible name; column is renamed', async () => {
    await mount();
    const box = screen.getByTestId('local-select-all-tcl_year');
    expect(box.closest('label')?.textContent).toBe('Select all');
    expect(box.getAttribute('aria-label')).toContain('Tree-cover loss year');
    expect(box.getAttribute('aria-label')).toContain('Select all');
    expect(screen.getAllByText('Stored copy').length).toBeGreaterThan(0);
    expect(screen.queryByText('Copy')).toBeNull();
  });
  it('the copy-kinds help is one line per kind and says "space limit"', async () => {
    await mount();
    fireEvent.click(screen.getByTestId('local-chip-kinds-tcl_year'));
    const panel = screen.getByTestId('local-chip-panel-kinds-tcl_year');
    for (const k of ['shared', 'download', 'manual']) expect(panel.querySelector(`[data-testid="kinds-help-${k}"]`)).toBeTruthy();
    expect(panel.textContent).toContain('space limit');
    expect(panel.textContent).not.toContain('toward the limit');
  });
});

describe('collapsible sections', () => {
  it('collapsed unless the dataset needs attention; the toggle expands and collapses', async () => {
    await mount();
    expect(screen.getByTestId('local-section-body-int_dist').hidden).toBe(true);
    expect(screen.getByTestId('local-section-body-tcl_year').hidden).toBe(false);
    const t = screen.getByTestId('local-section-toggle-int_dist');
    expect(t.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(t);
    expect(t.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('local-section-body-int_dist').hidden).toBe(false);
    fireEvent.click(t);
    expect(screen.getByTestId('local-section-body-int_dist').hidden).toBe(true);
  });
  it('See versions expands the targeted section and focuses its heading', async () => {
    await mount();
    expect(screen.getByTestId('local-section-body-int_dist').hidden).toBe(true);
    act(() => { seeVersions('int_dist'); });
    expect(screen.getByTestId('local-section-body-int_dist').hidden).toBe(false);
    expect(document.activeElement).toBe(document.getElementById('versions-int_dist'));
  });
  it('the header line carries the current-version date', async () => {
    await mount();
    expect(screen.getByTestId('local-group-int_dist').textContent).toContain('Current version: 2026-01-02');
  });
});

describe('folded unrecorded Lists', () => {
  it('shows a one-line count with a show toggle, then the names', async () => {
    await mount();
    const line = screen.getByTestId('local-unrecorded-tcl_year');
    expect(line.textContent).toContain('Version not recorded for 5 Lists');
    expect(line.textContent).not.toContain("'List A'");
    const toggle = screen.getByTestId('local-unrecorded-toggle-tcl_year');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(line.textContent).toContain("'List A'");
    expect(line.textContent).toContain("'List E'");
  });
});
